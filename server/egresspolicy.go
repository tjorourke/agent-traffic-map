package main

// Egress allow and deny from the page. What sandboxes reached and what was
// refused comes from the atenet-egress records the app already holds. A change
// is an edit of one EgressPolicy (api.kagent.dev/v1alpha3): it is previewed with
// a server-side dry run, applied only by a signed-in admin and only as it was
// previewed, and the state before it is kept so that it can be put back.
//
// The schema is an allow list and nothing else: spec.destinations[].origin, at
// least one of them, each a scheme, a DNS name and an optional port. There is no
// deny field, so "deny" here means taking an origin out of the list. The app may
// create and update policies and never deletes one.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	kruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic"
	"sigs.k8s.io/yaml"
)

const (
	egressAPIVersion = "api.kagent.dev/v1alpha3"
	egressKind       = "EgressPolicy"
	// The schema wants at least one destination and the app may not delete, so a
	// policy that should grant nothing holds this one origin. ".invalid" is
	// reserved (RFC 2606) and never resolves.
	egressPlaceholder     = "https://no-egress.invalid"
	egressDefaultPolicy   = "allowed-egress"
	egressPreviewTTL      = 5 * time.Minute
	egressHistoryFile     = "egress-history.json"
	maxEgressRevisions    = 200
	maxEgressToggles      = 32
	maxEgressDestinations = 64 // maxItems of spec.destinations
	lastAppliedAnnotation = "kubectl.kubernetes.io/last-applied-configuration"
)

var (
	egressGVR = gvr("api.kagent.dev", "v1alpha3", "egresspolicies")
	// The pattern of spec.destinations[].origin in the CRD, read from the cluster
	// on 30 December 2026. The API server is still the judge: this only gives a
	// shorter answer sooner.
	egressOriginRe = regexp.MustCompile(`^https?://(\*\.([a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\.)+|([a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\.)*)[a-z]([-a-z0-9]{0,61}[a-z0-9])?(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$`)
	k8sNameRe      = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)
)

// egressAdmin is the state behind the egress writes.
type egressAdmin struct {
	client dynamic.Interface // replaces the cluster client in tests
	dir    string            // replaces DATA_DIR in tests

	mu     sync.Mutex // one write at a time, and guards the history
	loaded bool
	revs   []EgressRevision
}

// ---- origins ----

type egressOrigin struct {
	raw, scheme, host, port string
}

func parseEgressOrigin(raw string) (egressOrigin, bool) {
	if !egressOriginRe.MatchString(raw) {
		return egressOrigin{}, false
	}
	o := egressOrigin{raw: raw}
	rest := ""
	o.scheme, rest, _ = strings.Cut(raw, "://")
	o.host = rest
	if h, p, err := net.SplitHostPort(rest); err == nil {
		o.host, o.port = h, p
	}
	return o, true
}

func (o egressOrigin) effectivePort() string {
	if o.port != "" {
		return o.port
	}
	if o.scheme == "http" {
		return "80"
	}
	return "443"
}

func (o egressOrigin) wildcard() bool { return strings.HasPrefix(o.host, "*.") }

// grants says whether the origin covers a host. A wildcard stands for exactly
// one leftmost label. The records carry no scheme, so the port is compared only
// when the record has one.
func (o egressOrigin) grants(host, port string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if port != "" && port != o.effectivePort() {
		return false
	}
	if !o.wildcard() {
		return host == o.host
	}
	label, ok := strings.CutSuffix(host, o.host[1:])
	return ok && label != "" && !strings.Contains(label, ".")
}

// egressToggle is one entry of allow or deny: a full origin, or a bare host
// with an optional port.
type egressToggle struct {
	in         string
	origin     string // what an allow adds
	full       bool   // the caller gave the scheme
	host, port string
}

func parseEgressToggle(in string) (egressToggle, error) {
	s := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(in)), "/")
	t := egressToggle{in: s}
	if s == "" || len(s) > 270 {
		return t, bad("a host is empty or too long")
	}
	if strings.Contains(s, "://") {
		o, ok := parseEgressOrigin(s)
		if !ok {
			return t, bad("%q is not an origin an EgressPolicy can hold: it takes http or https, a DNS name and an optional port, with no path", s)
		}
		t.origin, t.full, t.host, t.port = o.raw, true, o.host, o.port
		return t, nil
	}
	t.host = s
	if h, p, err := net.SplitHostPort(s); err == nil {
		t.host, t.port = h, p
	}
	if net.ParseIP(strings.Trim(t.host, "[]")) != nil {
		return t, bad("%s is an IP address. An EgressPolicy origin is a DNS name, so an address can be neither granted nor removed", t.host)
	}
	switch t.port {
	case "", "443":
		t.origin = "https://" + t.host
	case "80":
		t.origin = "http://" + t.host
	default:
		t.origin = "https://" + t.host + ":" + t.port
	}
	if !egressOriginRe.MatchString(t.origin) {
		return t, bad("%q is not a host an EgressPolicy can hold: it takes a lower-case DNS name with an optional port", s)
	}
	return t, nil
}

// matches says whether a deny entry names this origin of the list.
func (t egressToggle) matches(o egressOrigin) bool {
	if t.full {
		return o.raw == t.origin
	}
	return o.host == t.host && (t.port == "" || t.port == o.effectivePort())
}

func destinationsOf(spec map[string]any) []any {
	l, _ := spec["destinations"].([]any)
	return l
}

func originOf(d any) string { s, _ := asMap(d)["origin"].(string); return s }

func originsOf(spec map[string]any) []string {
	out := []string{}
	for _, d := range destinationsOf(spec) {
		out = append(out, originOf(d))
	}
	return out
}

func placeholderOnly(spec map[string]any) bool {
	o := originsOf(spec)
	return len(o) == 1 && o[0] == egressPlaceholder
}

func neutralEgressSpec() map[string]any {
	return map[string]any{"destinations": []any{map[string]any{"origin": egressPlaceholder}}}
}

// ---- objects ----

func deepMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return kruntime.DeepCopyJSON(m)
}

// cleanEgress is a policy without what the cluster adds to it: the form that is
// shown, compared and hashed.
func cleanEgress(u *unstructured.Unstructured) map[string]any {
	meta := map[string]any{"name": u.GetName(), "namespace": u.GetNamespace()}
	if l := u.GetLabels(); len(l) > 0 {
		m := map[string]any{}
		for k, v := range l {
			m[k] = v
		}
		meta["labels"] = m
	}
	notes := map[string]any{}
	for k, v := range u.GetAnnotations() {
		if k != lastAppliedAnnotation {
			notes[k] = v
		}
	}
	if len(notes) > 0 {
		meta["annotations"] = notes
	}
	return map[string]any{"apiVersion": u.GetAPIVersion(), "kind": u.GetKind(), "metadata": meta, "spec": deepMap(asMap(u.Object["spec"]))}
}

func newEgress(ns, name string, spec map[string]any) map[string]any {
	return map[string]any{"apiVersion": egressAPIVersion, "kind": egressKind,
		"metadata": map[string]any{"name": name, "namespace": ns, "labels": map[string]any{managedByLabel: "agent-flow-ui"}},
		"spec":     spec}
}

// egressYAML has its keys in alphabetical order, which puts apiVersion, kind,
// metadata and spec in the usual one.
func egressYAML(clean map[string]any) string {
	if clean == nil {
		return ""
	}
	b, err := yaml.Marshal(clean)
	if err != nil {
		return ""
	}
	return string(b)
}

func egressHash(clean map[string]any, rv string) string {
	b, _ := json.Marshal(clean) // map keys are sorted
	sum := sha256.Sum256(append(b, []byte("\n"+rv)...))
	return hex.EncodeToString(sum[:])
}

// unifiedDiff is a line diff with three lines of context, or "" when a and b
// are the same.
func unifiedDiff(a, b, from, to string) string {
	x, y := splitLines(a), splitLines(b)
	n, m := len(x), len(y)
	lcs := make([][]int, n+1)
	for i := range lcs {
		lcs[i] = make([]int, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if x[i] == y[j] {
				lcs[i][j] = lcs[i+1][j+1] + 1
			} else {
				lcs[i][j] = max(lcs[i+1][j], lcs[i][j+1])
			}
		}
	}
	type op struct {
		kind byte
		text string
		a, b int // line numbers, from 1
	}
	ops, changed := []op{}, false
	for i, j := 0, 0; i < n || j < m; {
		switch {
		case i < n && j < m && x[i] == y[j]:
			ops = append(ops, op{' ', x[i], i + 1, j + 1})
			i, j = i+1, j+1
		case i < n && (j == m || lcs[i+1][j] >= lcs[i][j+1]):
			ops, changed = append(ops, op{'-', x[i], i + 1, j + 1}), true
			i++
		default:
			ops, changed = append(ops, op{'+', y[j], i + 1, j + 1}), true
			j++
		}
	}
	if !changed {
		return ""
	}
	const ctx = 3
	var out strings.Builder
	fmt.Fprintf(&out, "--- %s\n+++ %s\n", from, to)
	for i := 0; i < len(ops); {
		if ops[i].kind == ' ' {
			i++
			continue
		}
		start, end, quiet := max(i-ctx, 0), i, 0
		for k := i; k < len(ops) && quiet <= 2*ctx; k++ {
			if ops[k].kind == ' ' {
				quiet++
			} else {
				quiet, end = 0, k
			}
		}
		end = min(end+ctx+1, len(ops))
		na, nb := 0, 0
		for _, o := range ops[start:end] {
			if o.kind != '+' {
				na++
			}
			if o.kind != '-' {
				nb++
			}
		}
		sa, sb := ops[start].a, ops[start].b
		if na == 0 {
			sa--
		}
		if nb == 0 {
			sb--
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", sa, na, sb, nb)
		for _, o := range ops[start:end] {
			out.WriteByte(o.kind)
			out.WriteString(o.text)
			out.WriteByte('\n')
		}
		i = end
	}
	return out.String()
}

func splitLines(s string) []string {
	s = strings.TrimSuffix(s, "\n")
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}

// ---- where a write may go ----

func (s *Server) egressClient() (dynamic.Interface, error) {
	if s.eg.client != nil {
		return s.eg.client, nil
	}
	if s.Builder != nil {
		if k, ok := s.Builder.Lister.(*kube); ok {
			return k.client, nil
		}
	}
	return nil, &apiError{http.StatusServiceUnavailable, "no cluster client"}
}

func systemNamespace(ns string) bool {
	return ns == "default" || ns == gatewayNamespace || strings.HasPrefix(ns, "kube-") || strings.HasSuffix(ns, "-system")
}

// egressAgents is the kagent Agents by namespace, and for each namespace which
// agents name which EgressPolicy in spec.egressPolicyRefs.
func (s *Server) egressAgents() (agents map[string][]string, refs map[string]map[string][]string) {
	agents, refs = map[string][]string{}, map[string]map[string][]string{}
	if s.Builder == nil || s.Builder.Lister == nil {
		return
	}
	for _, o := range s.Builder.Lister.List("agents") {
		ns := o.GetNamespace()
		agents[ns] = append(agents[ns], o.GetName())
		for _, ref := range items(o.Object, "spec", "egressPolicyRefs") {
			group, kind, name := str(ref, "group"), str(ref, "kind"), str(ref, "name")
			if name == "" || (group != "" && group != "api.kagent.dev") || (kind != "" && kind != egressKind) {
				continue
			}
			if refs[ns] == nil {
				refs[ns] = map[string][]string{}
			}
			refs[ns][name] = append(refs[ns][name], o.GetName())
		}
	}
	for _, l := range agents {
		sort.Strings(l)
	}
	for _, m := range refs {
		for _, l := range m {
			sort.Strings(l)
		}
	}
	return
}

// egressEditable says why a namespace's policies may not be changed, or "".
func (s *Server) egressEditable(ns string, agents map[string][]string) string {
	switch {
	case !k8sNameRe.MatchString(ns):
		return "not a namespace name"
	case systemNamespace(ns):
		return "a system namespace is never changed from here"
	case s.Builder != nil && !s.Builder.Scope.Has(ns):
		return "outside the watched namespaces"
	case len(agents[ns]) == 0:
		return "no kagent Agent lives in this namespace"
	}
	return ""
}

func (s *Server) egressNamespace(ns string) error {
	agents, _ := s.egressAgents()
	if why := s.egressEditable(ns, agents); why != "" {
		return bad("namespace %q: %s", cut(ns, 80), why)
	}
	return nil
}

func egressKubeErr(what string, err error) error {
	// The API server's message can quote the object; a network error has no reason.
	why := string(apierrors.ReasonForError(err))
	if why == "" {
		why = err.Error()
	}
	log.Printf("egress: %s: %s", what, why)
	switch {
	case apierrors.IsForbidden(err):
		return &apiError{http.StatusServiceUnavailable, what + ": the app's service account is not allowed to (writes are granted by WRITE_NAMESPACES, see k8s/agent-writes.yaml)"}
	case apierrors.IsConflict(err):
		return &apiError{http.StatusConflict, "the policy changed while this was being written; preview again"}
	}
	return &apiError{http.StatusInternalServerError, what + " failed"}
}

// dryRunText is what the API server said about a refused dry run.
func dryRunText(err error) string {
	if apierrors.IsForbidden(err) {
		return "the app's service account may not write EgressPolicy in this namespace (set WRITE_NAMESPACES, see k8s/agent-writes.yaml)"
	}
	var st apierrors.APIStatus
	if errors.As(err, &st) && st.Status().Message != "" {
		return cut(st.Status().Message, 1200)
	}
	return cut(err.Error(), 1200)
}

// egressWrite creates the policy, or updates live to carry spec. live holds the
// resourceVersion it was read at, so a change in between is a conflict.
func egressWrite(ctx context.Context, c dynamic.Interface, live *unstructured.Unstructured, clean map[string]any, dry bool) (*unstructured.Unstructured, error) {
	var dr []string
	if dry {
		dr = []string{metav1.DryRunAll}
	}
	ns := str(clean, "metadata", "namespace")
	if live == nil {
		return c.Resource(egressGVR).Namespace(ns).Create(ctx, &unstructured.Unstructured{Object: deepMap(clean)}, metav1.CreateOptions{DryRun: dr})
	}
	obj := live.DeepCopy()
	obj.Object["spec"] = deepMap(asMap(clean["spec"]))
	return c.Resource(egressGVR).Namespace(ns).Update(ctx, obj, metav1.UpdateOptions{DryRun: dr})
}

// ---- the plan: the live policy plus the toggles ----

type egressPlan struct {
	Namespace, Policy string
	Live              *unstructured.Unstructured // nil when the policy is to be created
	LiveClean         map[string]any
	Proposed          map[string]any
	Added, Removed    []string
	Placeholder       bool
	Warnings          []string
}

func (p *egressPlan) rv() string {
	if p.Live == nil {
		return ""
	}
	return p.Live.GetResourceVersion()
}

func (p *egressPlan) action() string {
	if p.Live == nil {
		return "create"
	}
	return "update"
}

func (p *egressPlan) changed() bool {
	return p.Live == nil || egressHash(p.LiveClean, "") != egressHash(p.Proposed, "")
}

func egressSummary(added, removed []string) string {
	parts := []string{}
	if len(removed) > 0 {
		parts = append(parts, "denied "+strings.Join(removed, ", "))
	}
	if len(added) > 0 {
		parts = append(parts, "allowed "+strings.Join(added, ", "))
	}
	if len(parts) == 0 {
		return "no change"
	}
	return strings.Join(parts, "; ")
}

func parseToggles(what string, in []string) ([]egressToggle, error) {
	out := []egressToggle{}
	for _, raw := range in {
		t, err := parseEgressToggle(raw)
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(out, func(x egressToggle) bool { return x.in == t.in }) {
			out = append(out, t)
		}
	}
	if len(out) > maxEgressToggles {
		return nil, bad("%s: at most %d hosts in one change", what, maxEgressToggles)
	}
	return out, nil
}

// plan reads the namespace's live policies and works out the object that the
// toggles ask for. policy may be empty when the namespace has one policy or none.
func (s *Server) egressPlan(ctx context.Context, c dynamic.Interface, ns, policy string, allowIn, denyIn []string) (*egressPlan, error) {
	if err := s.egressNamespace(ns); err != nil {
		return nil, err
	}
	allow, err := parseToggles("allow", allowIn)
	if err != nil {
		return nil, err
	}
	deny, err := parseToggles("deny", denyIn)
	if err != nil {
		return nil, err
	}
	if len(allow)+len(deny) == 0 {
		return nil, bad("nothing to change: give allow, deny or both")
	}
	for _, a := range allow {
		for _, d := range deny {
			if a.host == d.host {
				return nil, bad("%s is in both allow and deny", a.host)
			}
		}
	}
	list, err := c.Resource(egressGVR).Namespace(ns).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, egressKubeErr("reading the EgressPolicies of "+ns, err)
	}
	names := []string{}
	for _, o := range list.Items {
		names = append(names, o.GetName())
	}
	sort.Strings(names)
	if policy == "" {
		switch len(names) {
		case 0:
			policy = egressDefaultPolicy
		case 1:
			policy = names[0]
		default:
			return nil, bad("namespace %s has more than one EgressPolicy; name one of: %s", ns, strings.Join(names, ", "))
		}
	}
	if !k8sNameRe.MatchString(policy) {
		return nil, bad("policy is not a valid name")
	}
	p := &egressPlan{Namespace: ns, Policy: policy, Added: []string{}, Removed: []string{}, Warnings: []string{}}
	for i := range list.Items {
		if list.Items[i].GetName() == policy {
			p.Live = &list.Items[i]
		}
	}
	dests := []any{}
	if p.Live != nil {
		p.LiveClean = cleanEgress(p.Live)
		dests = destinationsOf(deepMap(asMap(p.LiveClean["spec"])))
	}
	_, refs := s.egressAgents()

	for _, d := range deny {
		kept, removed := dests[:0:0], false
		for _, x := range dests {
			o, ok := parseEgressOrigin(originOf(x))
			if ok && o.raw != egressPlaceholder && d.matches(o) {
				removed = true
				p.Removed = append(p.Removed, o.raw)
				if m := asMap(x); m["rules"] != nil || m["authentication"] != nil {
					p.Warnings = append(p.Warnings, "Removing "+o.raw+" also removes its credential rules. Reverting puts them back.")
				}
				continue
			}
			kept = append(kept, x)
		}
		if !removed {
			return nil, s.cannotDeny(d, policy, dests, list.Items)
		}
		dests = kept
		// Another policy of the namespace may still let the same agents out.
		for _, o := range list.Items {
			if o.GetName() == policy {
				continue
			}
			for _, raw := range originsOf(asMap(o.Object["spec"])) {
				if og, ok := parseEgressOrigin(raw); ok && og.grants(d.host, d.port) {
					p.Warnings = append(p.Warnings, fmt.Sprintf("EgressPolicy %s also grants %s (%s), so an agent that names it can still reach the host.", o.GetName(), d.host, raw))
				}
			}
		}
	}
	for _, a := range allow {
		covered := ""
		for _, x := range dests {
			if o, ok := parseEgressOrigin(originOf(x)); ok && (o.raw == a.origin || (!a.full && !strings.HasPrefix(a.host, "*.") && o.grants(a.host, a.port))) {
				covered = o.raw
			}
		}
		if covered != "" {
			p.Warnings = append(p.Warnings, a.in+" is already granted by "+covered+".")
			continue
		}
		dests = append(dests, map[string]any{"origin": a.origin})
		p.Added = append(p.Added, a.origin)
	}
	// The placeholder is there only while nothing else is.
	if len(dests) > 1 {
		dests = slices.DeleteFunc(dests, func(x any) bool { return originOf(x) == egressPlaceholder })
	}
	if len(dests) == 0 {
		dests = []any{map[string]any{"origin": egressPlaceholder}}
	}
	if len(dests) > maxEgressDestinations {
		return nil, bad("an EgressPolicy holds at most %d destinations", maxEgressDestinations)
	}
	p.Placeholder = len(dests) == 1 && originOf(dests[0]) == egressPlaceholder
	if p.Placeholder {
		p.Warnings = append(p.Warnings, "Nothing is left to grant. The schema wants at least one destination and the app never deletes a policy, so the policy keeps the placeholder "+egressPlaceholder+", which resolves nowhere.")
	}
	if p.Live != nil {
		p.Proposed = deepMap(p.LiveClean)
		spec := deepMap(asMap(p.Proposed["spec"]))
		spec["destinations"] = dests
		p.Proposed["spec"] = spec
	} else {
		p.Proposed = newEgress(ns, policy, map[string]any{"destinations": dests})
	}
	if len(refs[ns][policy]) == 0 {
		p.Warnings = append(p.Warnings, "No Agent in "+ns+" names "+policy+" in spec.egressPolicyRefs, so the policy applies to no sandbox until one does. The app does not change Agents.")
	}
	return p, nil
}

// cannotDeny explains a deny that this schema cannot express against policy.
func (s *Server) cannotDeny(d egressToggle, policy string, dests []any, all []unstructured.Unstructured) error {
	for _, x := range dests {
		if o, ok := parseEgressOrigin(originOf(x)); ok && o.wildcard() && o.grants(d.host, d.port) {
			return &apiError{http.StatusUnprocessableEntity, fmt.Sprintf("%s is granted by the wildcard %s. An EgressPolicy has no deny rule and no exception, so one host cannot be taken out of a wildcard: deny %s itself.", d.host, o.raw, o.raw)}
		}
	}
	for _, o := range all {
		if o.GetName() == policy {
			continue
		}
		for _, raw := range originsOf(asMap(o.Object["spec"])) {
			if og, ok := parseEgressOrigin(raw); ok && og.grants(d.host, d.port) {
				return &apiError{http.StatusUnprocessableEntity, fmt.Sprintf("%s is granted by EgressPolicy %s (%s), not by %s. Change that policy.", d.host, o.GetName(), raw, policy)}
			}
		}
	}
	return &apiError{http.StatusUnprocessableEntity, fmt.Sprintf("%s is not granted by EgressPolicy %s, so there is nothing to remove. An EgressPolicy only adds access: what a sandbox reaches without one (its model, its MCP servers, the kagent controller) cannot be denied with it.", d.in, policy)}
}

// ---- GET /api/egress ----

type EgressGrant struct {
	Policy string `json:"policy"`
	Origin string `json:"origin"`
}

type EgressDestination struct {
	Host     string    `json:"host"`
	Port     string    `json:"port,omitempty"`
	External bool      `json:"external"`
	Allowed  int       `json:"allowed"`
	Blocked  int       `json:"blocked"`
	Errors   int       `json:"errors"` // let out, then failed upstream; counted in allowed too
	LastSeen time.Time `json:"lastSeen"`
	Agents   []string  `json:"agents"`
	// Granted: an EgressPolicy of the namespace lists an origin that covers the
	// host. GrantedFor: the agents above that name such a policy.
	Granted    bool          `json:"granted"`
	GrantedBy  []EgressGrant `json:"grantedBy"`
	GrantedFor []string      `json:"grantedFor"`
	CanAllow   bool          `json:"canAllow"`
	CanDeny    bool          `json:"canDeny"`
	Note       string        `json:"note,omitempty"`
}

type EgressPolicyView struct {
	Name            string         `json:"name"`
	Namespace       string         `json:"namespace"`
	Kind            string         `json:"kind"`
	APIVersion      string         `json:"apiVersion"`
	ResourceVersion string         `json:"resourceVersion"`
	Spec            map[string]any `json:"spec"`
	Origins         []string       `json:"origins"`
	Agents          []string       `json:"agents"` // Agents that name it in spec.egressPolicyRefs
	Placeholder     bool           `json:"placeholder"`
	Editable        bool           `json:"editable"`
	YAML            string         `json:"yaml"`
}

type EgressNamespace struct {
	Namespace    string              `json:"namespace"`
	Editable     bool                `json:"editable"`
	Reason       string              `json:"reason,omitempty"`
	Agents       []string            `json:"agents"`
	Policies     []EgressPolicyView  `json:"policies"`
	Destinations []EgressDestination `json:"destinations"`
}

type EgressReport struct {
	GeneratedAt time.Time         `json:"generatedAt"`
	Range       string            `json:"range"`
	Kind        string            `json:"kind"`
	APIVersion  string            `json:"apiVersion"`
	Placeholder string            `json:"placeholder"`
	Namespaces  []EgressNamespace `json:"namespaces"`
	Notes       []string          `json:"notes"`
}

func (s *Server) egressReport(now time.Time, name string, only string) EgressReport {
	out := EgressReport{GeneratedAt: now, Range: name, Kind: egressKind, APIVersion: egressAPIVersion, Placeholder: egressPlaceholder,
		Namespaces: []EgressNamespace{}, Notes: []string{
			"An EgressPolicy is an allow list. Denying a host removes its origin from the list; there is no deny rule.",
			"A name that no policy grants does not resolve inside the sandbox and may leave no record, so a denied host can show no blocked count.",
			"The records carry no scheme, so a host counts as granted when any origin of a policy covers it.",
		}}
	b := s.Builder
	agents, refs := s.egressAgents()
	scope := b.Scope
	byNS := map[string]*EgressNamespace{}
	get := func(ns string) *EgressNamespace {
		if ns == "" || !scope.Has(ns) || (only != "" && ns != only) {
			return nil
		}
		if byNS[ns] == nil {
			why := s.egressEditable(ns, agents)
			byNS[ns] = &EgressNamespace{Namespace: ns, Editable: why == "", Reason: why, Agents: append([]string{}, agents[ns]...),
				Policies: []EgressPolicyView{}, Destinations: []EgressDestination{}}
		}
		return byNS[ns]
	}
	for ns := range agents {
		get(ns)
	}
	for _, kind := range []string{"egresspolicies", "entegresspolicies"} {
		for _, o := range b.Lister.List(kind) {
			n := get(o.GetNamespace())
			if n == nil {
				continue
			}
			clean := cleanEgress(o)
			v := EgressPolicyView{Name: o.GetName(), Namespace: o.GetNamespace(), Kind: o.GetKind(), APIVersion: o.GetAPIVersion(),
				ResourceVersion: o.GetResourceVersion(), Spec: asMap(clean["spec"]), Origins: originsOf(asMap(clean["spec"])),
				Agents: []string{}, YAML: egressYAML(clean)}
			if kind == "egresspolicies" {
				v.Agents = append(v.Agents, refs[o.GetNamespace()][o.GetName()]...)
				v.Editable = n.Editable
				v.Placeholder = placeholderOnly(v.Spec)
			}
			n.Policies = append(n.Policies, v)
		}
	}

	// An agent name says where it lives when the record does not.
	home := map[string]string{}
	for ns, l := range agents {
		for _, a := range l {
			if _, dup := home[a]; dup {
				home[a] = ""
			} else {
				home[a] = ns
			}
		}
	}
	from := now.Add(-ranges[name])
	type key struct{ ns, host string }
	dests := map[key]*EgressDestination{}
	for _, e := range b.visibility().Events(b.Store.Recent(maxEvents)) {
		if (e.FlowType != FlowEgressAllow && e.FlowType != FlowEgressBlock) || e.Ts.Before(from) || e.Target == "" {
			continue
		}
		n := get(orDefault(e.Atespace, home[e.Actor]))
		if n == nil {
			continue
		}
		target := strings.ToLower(e.Target)
		d := dests[key{n.Namespace, target}]
		if d == nil {
			d = &EgressDestination{Host: bareHost(target), External: isExternal(target), Agents: []string{}, GrantedBy: []EgressGrant{}, GrantedFor: []string{}}
			if _, p, err := net.SplitHostPort(target); err == nil {
				d.Port = p
			}
			dests[key{n.Namespace, target}] = d
		}
		switch e.Verdict {
		case VerdictBlock:
			d.Blocked++
		case VerdictError:
			d.Allowed++
			d.Errors++
		default:
			d.Allowed++
		}
		if e.Ts.After(d.LastSeen) {
			d.LastSeen = e.Ts
		}
		d.Agents = addUnique(d.Agents, e.Actor)
	}
	for k, d := range dests {
		n := byNS[k.ns]
		wild := false
		for _, p := range n.Policies {
			if p.Kind != egressKind {
				continue
			}
			for _, raw := range p.Origins {
				o, ok := parseEgressOrigin(raw)
				if !ok || !o.grants(d.Host, d.Port) {
					continue
				}
				d.GrantedBy = append(d.GrantedBy, EgressGrant{Policy: p.Name, Origin: raw})
				wild = wild || o.wildcard()
				d.CanDeny = d.CanDeny || (!o.wildcard() && n.Editable)
				for _, a := range d.Agents {
					if slices.Contains(p.Agents, a) {
						d.GrantedFor = addUnique(d.GrantedFor, a)
					}
				}
			}
		}
		d.Granted = len(d.GrantedBy) > 0
		sort.Strings(d.Agents)
		sort.Strings(d.GrantedFor)
		_, tErr := parseEgressToggle(d.Host)
		d.CanAllow = n.Editable && !d.Granted && tErr == nil
		switch {
		case !n.Editable:
			d.Note = "This namespace is not changed from here: " + n.Reason + "."
		case d.Granted && !d.CanDeny && wild:
			d.Note = "Granted by a wildcard origin. One host cannot be taken out of a wildcard; the wildcard itself can be denied."
		case d.Granted:
		case tErr != nil && net.ParseIP(d.Host) != nil:
			d.Note = "An IP address cannot be granted: an EgressPolicy origin is a DNS name."
		case tErr != nil:
			d.Note = "This host cannot be written as an EgressPolicy origin."
		case d.Allowed > 0:
			d.Note = "Reached without an EgressPolicy (the platform lets a sandbox reach its model, its MCP servers and the kagent controller), so there is no grant to remove."
		}
		n.Destinations = append(n.Destinations, *d)
	}
	for _, n := range byNS {
		sort.Slice(n.Policies, func(i, j int) bool { return n.Policies[i].Name < n.Policies[j].Name })
		sort.Slice(n.Destinations, func(i, j int) bool {
			a, c := n.Destinations[i], n.Destinations[j]
			if a.External != c.External {
				return a.External
			}
			if !a.LastSeen.Equal(c.LastSeen) {
				return a.LastSeen.After(c.LastSeen)
			}
			return a.Host+a.Port < c.Host+c.Port
		})
		out.Namespaces = append(out.Namespaces, *n)
	}
	sort.Slice(out.Namespaces, func(i, j int) bool { return out.Namespaces[i].Namespace < out.Namespaces[j].Namespace })
	return out
}

func (s *Server) egressGet(w http.ResponseWriter, r *http.Request) {
	name := orDefault(r.URL.Query().Get("range"), "24h")
	if _, ok := ranges[name]; !ok {
		fail(w, 400, errors.New("range must be 15m, 1h, 6h, 24h or 7d"))
		return
	}
	ns := r.URL.Query().Get("namespace")
	if ns != "" && !k8sNameRe.MatchString(ns) {
		fail(w, 400, errors.New("invalid namespace"))
		return
	}
	writeJSON(w, 200, s.egressReport(s.auth.now().UTC(), name, ns))
}

// ---- preview and apply ----

// egressClaim is what a preview token says: the request, and the hash of the
// object it led to at one resourceVersion. Apply builds the object again from
// the live policy and writes it only if the hash is the same.
type egressClaim struct {
	Namespace string   `json:"ns"`
	Policy    string   `json:"policy"`
	Allow     []string `json:"allow,omitempty"`
	Deny      []string `json:"deny,omitempty"`
	RV        string   `json:"rv"`
	Hash      string   `json:"hash"`
	Exp       int64    `json:"exp"`
}

type egressDryRun struct {
	Passed bool   `json:"passed"`
	Error  string `json:"error,omitempty"`
}

type EgressPreview struct {
	Namespace       string       `json:"namespace"`
	Policy          string       `json:"policy"`
	Kind            string       `json:"kind"`
	APIVersion      string       `json:"apiVersion"`
	Action          string       `json:"action"` // create | update | none
	Changed         bool         `json:"changed"`
	Summary         string       `json:"summary"`
	Added           []string     `json:"added"`
	Removed         []string     `json:"removed"`
	Placeholder     bool         `json:"placeholder"`
	ResourceVersion string       `json:"resourceVersion"` // of the live policy; "" when it is to be created
	LiveYAML        string       `json:"liveYaml"`
	YAML            string       `json:"yaml"`
	Diff            string       `json:"diff"`
	DryRun          egressDryRun `json:"dryRun"`
	Warnings        []string     `json:"warnings"`
	PreviewToken    string       `json:"previewToken,omitempty"`
	ExpiresAt       *time.Time   `json:"expiresAt,omitempty"`
}

func diffNames(ns, policy, rv string) (string, string) {
	from := "live " + ns + "/" + policy
	if rv == "" {
		from += " (does not exist)"
	} else {
		from += " (resourceVersion " + rv + ")"
	}
	return from, "proposed " + ns + "/" + policy
}

func (s *Server) egressPreview(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Namespace string   `json:"namespace"`
		Policy    string   `json:"policy"`
		Allow     []string `json:"allow"`
		Deny      []string `json:"deny"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	c, err := s.egressClient()
	if err != nil {
		failAPI(w, err)
		return
	}
	p, err := s.egressPlan(r.Context(), c, req.Namespace, req.Policy, req.Allow, req.Deny)
	if err != nil {
		failAPI(w, err)
		return
	}
	from, to := diffNames(p.Namespace, p.Policy, p.rv())
	out := EgressPreview{Namespace: p.Namespace, Policy: p.Policy, Kind: egressKind, APIVersion: egressAPIVersion, Action: p.action(),
		Changed: p.changed(), Summary: egressSummary(p.Added, p.Removed), Added: p.Added, Removed: p.Removed, Placeholder: p.Placeholder,
		ResourceVersion: p.rv(), LiveYAML: egressYAML(p.LiveClean), YAML: egressYAML(p.Proposed), Warnings: p.Warnings}
	out.Diff = unifiedDiff(out.LiveYAML, out.YAML, from, to)
	if !out.Changed {
		out.Action = "none"
		writeJSON(w, 200, out)
		return
	}
	if _, err := egressWrite(r.Context(), c, p.Live, p.Proposed, true); err != nil {
		log.Printf("egress: dry run of %s/%s refused: %v", p.Namespace, p.Policy, err)
		out.DryRun.Error = dryRunText(err)
		writeJSON(w, 200, out)
		return
	}
	out.DryRun.Passed = true
	exp := s.auth.now().Add(egressPreviewTTL)
	out.ExpiresAt = &exp
	out.PreviewToken = s.auth.seal("egress-preview", egressClaim{Namespace: p.Namespace, Policy: p.Policy, Allow: req.Allow, Deny: req.Deny,
		RV: p.rv(), Hash: egressHash(p.Proposed, p.rv()), Exp: exp.Unix()})
	writeJSON(w, 200, out)
}

func (s *Server) egressApply(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Namespace    string `json:"namespace"`
		PreviewToken string `json:"previewToken"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	if req.PreviewToken == "" {
		fail(w, 400, errors.New("previewToken is required: preview the change first"))
		return
	}
	var claim egressClaim
	if !s.auth.open("egress-preview", req.PreviewToken, &claim) {
		fail(w, http.StatusForbidden, errors.New("the preview token is not one this server issued; preview again"))
		return
	}
	if claim.Namespace != req.Namespace {
		fail(w, 400, errors.New("the preview was for another namespace"))
		return
	}
	if s.auth.now().Unix() >= claim.Exp {
		fail(w, http.StatusConflict, errors.New("the preview has expired; preview again"))
		return
	}
	c, err := s.egressClient()
	if err != nil {
		failAPI(w, err)
		return
	}
	s.eg.mu.Lock()
	defer s.eg.mu.Unlock()
	p, err := s.egressPlan(r.Context(), c, claim.Namespace, claim.Policy, claim.Allow, claim.Deny)
	if err != nil {
		var e *apiError
		if errors.As(err, &e) && (e.status == 400 || e.status == 422) {
			err = &apiError{http.StatusConflict, "the policy changed since the preview (" + e.msg + "); preview again"}
		}
		failAPI(w, err)
		return
	}
	if p.rv() != claim.RV || egressHash(p.Proposed, p.rv()) != claim.Hash {
		was := orDefault(claim.RV, "none")
		fail(w, http.StatusConflict, fmt.Errorf("the policy changed since the preview (resourceVersion %s, previewed at %s); preview again", orDefault(p.rv(), "none"), was))
		return
	}
	rev := EgressRevision{Action: p.action(), Summary: egressSummary(p.Added, p.Removed)}
	res, err := s.egressCommit(r, c, p.Live, p.Proposed, rev)
	if err != nil {
		failAPI(w, err)
		return
	}
	writeJSON(w, 200, res)
}

type egressApplied struct {
	Applied         bool           `json:"applied"`
	Namespace       string         `json:"namespace"`
	Policy          string         `json:"policy"`
	Action          string         `json:"action"`
	Summary         string         `json:"summary"`
	ResourceVersion string         `json:"resourceVersion"`
	Revision        EgressRevision `json:"revision"`
	Note            string         `json:"note,omitempty"`
}

// egressCommit dry-runs the write once more, keeps the state before it as a
// revision, and writes. The caller holds eg.mu.
func (s *Server) egressCommit(r *http.Request, c dynamic.Interface, live *unstructured.Unstructured, clean map[string]any, rev EgressRevision) (*egressApplied, error) {
	ctx := r.Context()
	ns, name := str(clean, "metadata", "namespace"), str(clean, "metadata", "name")
	if _, err := egressWrite(ctx, c, live, clean, true); err != nil {
		if apierrors.IsConflict(err) {
			return nil, egressKubeErr("writing EgressPolicy "+ns+"/"+name, err)
		}
		log.Printf("egress: dry run of %s/%s refused: %v", ns, name, err)
		return nil, &apiError{http.StatusUnprocessableEntity, "the dry run did not pass: " + dryRunText(err)}
	}
	ses := sessionOf(r)
	rev.ID = "rev-" + s.auth.now().UTC().Format("20060102T150405") + "-" + randomHex(3)
	rev.Time, rev.User = s.auth.now().UTC(), ses.Name
	rev.Namespace, rev.Policy, rev.Kind, rev.APIVersion = ns, name, egressKind, egressAPIVersion
	rev.Existed = live != nil
	if live != nil {
		rev.Previous = deepMap(asMap(live.Object["spec"]))
	}
	rev.Applied = deepMap(asMap(clean["spec"]))
	// The revision is on disk before the cluster changes, so there is always a
	// way back; it is taken out again if the write does not happen.
	if err := s.eg.push(rev); err != nil {
		log.Printf("egress: history: %v", err)
		return nil, &apiError{http.StatusInternalServerError, "the revision could not be stored, so nothing was changed"}
	}
	got, err := egressWrite(ctx, c, live, clean, false)
	if err != nil {
		s.eg.drop(rev.ID)
		return nil, egressKubeErr("writing EgressPolicy "+ns+"/"+name, err)
	}
	rev.ResourceVersion = got.GetResourceVersion()
	s.eg.setRV(rev.ID, rev.ResourceVersion)
	log.Printf("egress: %q (%s) %s EgressPolicy %s/%s: %s (revision %s)", ses.Name, ses.Sub, rev.Action, ns, name, rev.Summary, rev.ID)
	return &egressApplied{Applied: true, Namespace: ns, Policy: name, Action: rev.Action, Summary: rev.Summary,
		ResourceVersion: rev.ResourceVersion, Revision: rev}, nil
}

// ---- history and revert ----

// EgressRevision is one applied change and the state it replaced.
type EgressRevision struct {
	ID         string    `json:"id"`
	Time       time.Time `json:"time"`
	User       string    `json:"user"`
	Namespace  string    `json:"namespace"`
	Policy     string    `json:"policy"`
	Kind       string    `json:"kind"`
	APIVersion string    `json:"apiVersion"`
	Action     string    `json:"action"` // create | update | revert
	Summary    string    `json:"summary"`
	// Existed and Previous are the policy before the change; Applied is its spec after.
	Existed         bool           `json:"existed"`
	Previous        map[string]any `json:"previous"`
	Applied         map[string]any `json:"applied"`
	RevertOf        string         `json:"revertOf,omitempty"`
	ResourceVersion string         `json:"resourceVersion,omitempty"`
}

func (e *egressAdmin) path() string {
	return filepath.Join(orDefault(e.dir, env("DATA_DIR", os.TempDir())), egressHistoryFile)
}

// load reads the history once. The caller holds mu.
func (e *egressAdmin) load() {
	if e.loaded {
		return
	}
	e.loaded = true
	if b, err := os.ReadFile(e.path()); err == nil {
		if err := json.Unmarshal(b, &e.revs); err != nil {
			log.Printf("egress: history file is not readable JSON and starts empty: %v", err)
			e.revs = nil
		}
	}
}

func (e *egressAdmin) save() error {
	b, err := json.Marshal(e.revs)
	if err != nil {
		return err
	}
	path := e.path()
	if err := os.WriteFile(path+".tmp", b, 0o600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

func (e *egressAdmin) push(r EgressRevision) error {
	e.load()
	e.revs = append(e.revs, r)
	if len(e.revs) > maxEgressRevisions {
		e.revs = e.revs[len(e.revs)-maxEgressRevisions:]
	}
	return e.save()
}

func (e *egressAdmin) drop(id string) {
	e.revs = slices.DeleteFunc(e.revs, func(r EgressRevision) bool { return r.ID == id })
	if err := e.save(); err != nil {
		log.Printf("egress: history: %v", err)
	}
}

func (e *egressAdmin) setRV(id, rv string) {
	for i := range e.revs {
		if e.revs[i].ID == id {
			e.revs[i].ResourceVersion = rv
		}
	}
	if err := e.save(); err != nil {
		log.Printf("egress: history: %v", err)
	}
}

func (s *Server) egressHistory(w http.ResponseWriter, r *http.Request) {
	ns := r.URL.Query().Get("namespace")
	if ns != "" && !k8sNameRe.MatchString(ns) {
		fail(w, 400, errors.New("invalid namespace"))
		return
	}
	s.eg.mu.Lock()
	defer s.eg.mu.Unlock()
	s.eg.load()
	out := []EgressRevision{}
	for i := len(s.eg.revs) - 1; i >= 0; i-- { // newest first
		rev := s.eg.revs[i]
		if (ns == "" || rev.Namespace == ns) && (s.Builder == nil || s.Builder.Scope.Has(rev.Namespace)) {
			out = append(out, rev)
		}
	}
	writeJSON(w, 200, map[string]any{"revisions": out, "limit": maxEgressRevisions})
}

type egressRevertView struct {
	egressApplied
	Reverted string       `json:"reverted"` // the revision that was undone
	Preview  bool         `json:"preview"`
	Changed  bool         `json:"changed"`
	LiveYAML string       `json:"liveYaml"`
	YAML     string       `json:"yaml"`
	Diff     string       `json:"diff"`
	DryRun   egressDryRun `json:"dryRun"`
}

// egressRevert puts back the state a revision replaced. With "preview": true it
// only shows what that would do. A policy that did not exist before cannot be
// deleted by the app, so it is left holding the placeholder origin instead.
func (s *Server) egressRevert(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Namespace string `json:"namespace"`
		Revision  string `json:"revision"`
		Preview   bool   `json:"preview"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	if err := s.egressNamespace(req.Namespace); err != nil {
		failAPI(w, err)
		return
	}
	c, err := s.egressClient()
	if err != nil {
		failAPI(w, err)
		return
	}
	s.eg.mu.Lock()
	defer s.eg.mu.Unlock()
	s.eg.load()
	i := slices.IndexFunc(s.eg.revs, func(x EgressRevision) bool { return x.ID == req.Revision && x.Namespace == req.Namespace })
	if i < 0 {
		fail(w, 404, errors.New("no such revision in this namespace"))
		return
	}
	old := s.eg.revs[i]
	live, err := c.Resource(egressGVR).Namespace(old.Namespace).Get(r.Context(), old.Policy, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		live, err = nil, nil
	}
	if err != nil {
		failAPI(w, egressKubeErr("reading EgressPolicy "+old.Namespace+"/"+old.Policy, err))
		return
	}
	out := egressRevertView{Reverted: old.ID, Preview: req.Preview}
	out.Namespace, out.Policy, out.Action = old.Namespace, old.Policy, "revert"
	target := deepMap(old.Previous)
	switch {
	case !old.Existed && live == nil:
		fail(w, http.StatusConflict, errors.New("the policy did not exist before that change and does not exist now, so there is nothing to revert"))
		return
	case !old.Existed:
		target = neutralEgressSpec()
		out.Note = "The policy did not exist before that change. The app never deletes a policy and the schema wants at least one destination, so it now grants only the placeholder " + egressPlaceholder + ", which resolves nowhere. Delete it with kubectl to remove it."
	case live == nil:
		out.Note = "The policy had been deleted, so it is created again as it was."
	}
	var liveClean, proposed map[string]any
	if live != nil {
		liveClean = cleanEgress(live)
		proposed = deepMap(liveClean)
		proposed["spec"] = target
		out.ResourceVersion = live.GetResourceVersion()
	} else {
		proposed = newEgress(old.Namespace, old.Policy, target)
	}
	from, to := diffNames(old.Namespace, old.Policy, out.ResourceVersion)
	out.LiveYAML, out.YAML = egressYAML(liveClean), egressYAML(proposed)
	out.Diff = unifiedDiff(out.LiveYAML, out.YAML, from, to)
	out.Changed = out.Diff != ""
	var before []string
	if live != nil {
		before = originsOf(asMap(liveClean["spec"]))
	}
	after := originsOf(target)
	added := slices.DeleteFunc(slices.Clone(after), func(o string) bool { return slices.Contains(before, o) || o == egressPlaceholder })
	removed := slices.DeleteFunc(slices.Clone(before), func(o string) bool { return slices.Contains(after, o) || o == egressPlaceholder })
	out.Summary = "reverted " + old.ID + ": " + egressSummary(added, removed)
	if !out.Changed {
		fail(w, http.StatusConflict, errors.New("the policy is already as it was before that change"))
		return
	}
	if req.Preview {
		if _, err := egressWrite(r.Context(), c, live, proposed, true); err != nil {
			log.Printf("egress: dry run of %s/%s refused: %v", old.Namespace, old.Policy, err)
			out.DryRun.Error = dryRunText(err)
		} else {
			out.DryRun.Passed = true
		}
		writeJSON(w, 200, out)
		return
	}
	res, err := s.egressCommit(r, c, live, proposed, EgressRevision{Action: "revert", Summary: out.Summary, RevertOf: old.ID})
	if err != nil {
		failAPI(w, err)
		return
	}
	note := out.Note
	out.egressApplied = *res
	out.Note = note
	out.DryRun.Passed = true
	writeJSON(w, 200, out)
}

func (s *Server) egressRoutes(mux *http.ServeMux) {
	if s.auth == nil {
		s.auth = newAuthState()
	}
	mux.HandleFunc("GET /api/egress", s.egressGet)
	mux.HandleFunc("GET /api/egress/history", s.egressHistory)
	// A preview changes nothing (the API server is asked with dryRun=All), so it
	// is open like the reads. Only a preview that passed yields a token.
	mux.HandleFunc("POST /api/egress/preview", guard(s.egressPreview))
	mux.HandleFunc("POST /api/egress/apply", s.auth.admin(s.egressApply))
	mux.HandleFunc("POST /api/egress/revert", s.auth.admin(s.egressRevert))
}
