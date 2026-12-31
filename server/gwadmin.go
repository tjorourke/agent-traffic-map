package main

// Adding, changing and removing external gateways. An entry lives in the
// ConfigMap agent-flow-ui/external-gateways, its admin token in a Secret of its
// own. The token is write-only: it goes into the Secret and to the gateway's
// admin URL, never into a response or a log line. Only Secrets this app made,
// which carry its label, are ever updated or deleted.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
)

const (
	gatewaySecretPrefix = "agw-gw-"
	gatewayTokenLabel   = "agent-flow-ui/gateway-token"
	managedByLabel      = "app.kubernetes.io/managed-by"
	maxTrafficURLs      = 8
	maxGatewayNames     = 32
	maxTokenBytes       = 4096
)

var (
	configMapGVR   = gvr("", "v1", "configmaps")
	secretGVR      = gvr("", "v1", "secrets")
	gatewayNameRe  = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$`)
	gatewayLabelRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,64}$`)
)

// apiError is an error with the status it is answered with.
type apiError struct {
	status int
	msg    string
}

func (e *apiError) Error() string { return e.msg }

func bad(format string, a ...any) error {
	return &apiError{http.StatusBadRequest, fmt.Sprintf(format, a...)}
}

func failAPI(w http.ResponseWriter, err error) {
	var e *apiError
	if errors.As(err, &e) {
		fail(w, e.status, e)
		return
	}
	fail(w, http.StatusInternalServerError, err)
}

// ---- storage ----

// gatewayStore is the registry and its token Secrets.
type gatewayStore interface {
	registry(ctx context.Context) ([]ExternalGateway, error)
	// mutate rewrites the registry. fn may run more than once.
	mutate(ctx context.Context, fn func([]ExternalGateway) ([]ExternalGateway, error)) error
	// secret returns nil when there is none of that name.
	secret(ctx context.Context, name string) (*unstructured.Unstructured, error)
	// putSecret creates the labelled Secret or updates one that carries the label.
	putSecret(ctx context.Context, ref SecretRef, token string) (created bool, err error)
	// dropSecret deletes a Secret that carries the label and leaves any other alone.
	dropSecret(ctx context.Context, name string) error
}

type kubeStore struct{ c dynamic.Interface }

func managed(sec *unstructured.Unstructured) bool {
	return sec != nil && sec.GetLabels()[gatewayTokenLabel] == "true"
}

// kubeErr logs what the API server said and answers with something shorter.
func kubeErr(what string, err error) error {
	log.Printf("gateways: %s: %v", what, err)
	if apierrors.IsForbidden(err) {
		return &apiError{http.StatusServiceUnavailable, what + ": the app's service account is not allowed to (see k8s/rbac.yaml)"}
	}
	return &apiError{http.StatusInternalServerError, what + " failed"}
}

func (k kubeStore) read(ctx context.Context) (*unstructured.Unstructured, []ExternalGateway, error) {
	cm, err := k.c.Resource(configMapGVR).Namespace(gatewayNamespace).Get(ctx, gatewayConfigMap, metav1.GetOptions{})
	if err != nil {
		return nil, nil, kubeErr("reading ConfigMap "+gatewayNamespace+"/"+gatewayConfigMap, err)
	}
	reg := []ExternalGateway{}
	if raw := str(cm.Object, "data", "gateways.json"); strings.TrimSpace(raw) != "" {
		if err := json.Unmarshal([]byte(raw), &reg); err != nil {
			return nil, nil, &apiError{http.StatusInternalServerError, "gateways.json is not a JSON list"}
		}
	}
	return cm, reg, nil
}

func (k kubeStore) registry(ctx context.Context) ([]ExternalGateway, error) {
	_, reg, err := k.read(ctx)
	return reg, err
}

func (k kubeStore) mutate(ctx context.Context, fn func([]ExternalGateway) ([]ExternalGateway, error)) error {
	for try := 0; try < 3; try++ {
		cm, reg, err := k.read(ctx)
		if err != nil {
			return err
		}
		if reg, err = fn(reg); err != nil {
			return err
		}
		if reg == nil {
			reg = []ExternalGateway{}
		}
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(reg); err != nil {
			return err
		}
		if err := unstructured.SetNestedField(cm.Object, buf.String(), "data", "gateways.json"); err != nil {
			return err
		}
		// cm carries the resourceVersion it was read at.
		_, err = k.c.Resource(configMapGVR).Namespace(gatewayNamespace).Update(ctx, cm, metav1.UpdateOptions{})
		if err == nil {
			return nil
		}
		if !apierrors.IsConflict(err) {
			return kubeErr("writing ConfigMap "+gatewayNamespace+"/"+gatewayConfigMap, err)
		}
	}
	return &apiError{http.StatusConflict, "the registry changed while it was being saved, try again"}
}

func (k kubeStore) secret(ctx context.Context, name string) (*unstructured.Unstructured, error) {
	sec, err := k.c.Resource(secretGVR).Namespace(gatewayNamespace).Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, kubeErr("reading Secret "+name, err)
	}
	return sec, nil
}

func (k kubeStore) putSecret(ctx context.Context, ref SecretRef, token string) (bool, error) {
	res := k.c.Resource(secretGVR).Namespace(gatewayNamespace)
	value := base64.StdEncoding.EncodeToString([]byte(token))
	cur, err := k.secret(ctx, ref.Name)
	if err != nil {
		return false, err
	}
	if cur == nil {
		sec := &unstructured.Unstructured{Object: map[string]any{
			"apiVersion": "v1",
			"kind":       "Secret",
			"metadata": map[string]any{
				"name":      ref.Name,
				"namespace": gatewayNamespace,
				"labels":    map[string]any{managedByLabel: "agent-flow-ui", gatewayTokenLabel: "true"},
			},
			"type": "Opaque",
			"data": map[string]any{ref.Key: value},
		}}
		if _, err := res.Create(ctx, sec, metav1.CreateOptions{}); err != nil {
			return false, kubeErr("creating Secret "+ref.Name, err)
		}
		return true, nil
	}
	if !managed(cur) {
		return false, &apiError{http.StatusConflict, "Secret " + ref.Name + " exists and was not made by this app"}
	}
	if err := unstructured.SetNestedField(cur.Object, value, "data", ref.Key); err != nil {
		return false, err
	}
	if _, err := res.Update(ctx, cur, metav1.UpdateOptions{}); err != nil {
		return false, kubeErr("updating Secret "+ref.Name, err)
	}
	return false, nil
}

func (k kubeStore) dropSecret(ctx context.Context, name string) error {
	cur, err := k.secret(ctx, name)
	if err != nil || !managed(cur) {
		return err
	}
	// Only the object that was seen to carry the label.
	uid, rv := cur.GetUID(), cur.GetResourceVersion()
	opts := metav1.DeleteOptions{}
	if uid != "" && rv != "" {
		opts.Preconditions = &metav1.Preconditions{UID: &uid, ResourceVersion: &rv}
	}
	err = k.c.Resource(secretGVR).Namespace(gatewayNamespace).Delete(ctx, name, opts)
	if err != nil && !apierrors.IsNotFound(err) {
		return kubeErr("deleting Secret "+name, err)
	}
	return nil
}

func (s *Server) gatewayStore() (gatewayStore, error) {
	if s.auth != nil && s.auth.gw != nil {
		return s.auth.gw, nil
	}
	if s.Builder != nil {
		if k, ok := s.Builder.Lister.(*kube); ok {
			return kubeStore{k.client}, nil
		}
	}
	return nil, &apiError{http.StatusServiceUnavailable, "no cluster client"}
}

// storedToken reads an entry's token the way the registry reader does.
func storedToken(ctx context.Context, st gatewayStore, ref SecretRef) (string, error) {
	if ref.Name == "" {
		return "", nil
	}
	sec, err := st.secret(ctx, ref.Name)
	if err != nil || sec == nil {
		return "", errors.New("the admin Secret could not be read")
	}
	v, err := base64.StdEncoding.DecodeString(str(sec.Object, "data", ref.Key))
	if err != nil || strings.TrimSpace(string(v)) == "" {
		return "", errors.New("the admin Secret could not be read")
	}
	return strings.TrimSpace(string(v)), nil
}

// ---- request and response ----

type gatewayRequest struct {
	Name        string   `json:"name"`
	TrafficURLs []string `json:"trafficUrls"`
	Listeners   []string `json:"listeners"`
	Keys        []string `json:"keys"`
	AdminURL    string   `json:"adminUrl"`
	AdminToken  string   `json:"adminToken"`
	// UIURL is optional. Left out of an update, the stored one is kept; sent
	// empty, it is cleared.
	UIURL *string `json:"uiUrl"`
}

// gatewayView is an entry as the browser sees it. TrafficURLs is every traffic
// URL, the first being TrafficURL, the same list a write is given.
type gatewayView struct {
	Name        string    `json:"name"`
	TrafficURL  string    `json:"trafficUrl"`
	TrafficURLs []string  `json:"trafficUrls"`
	Listeners   []string  `json:"listeners"`
	Keys        []string  `json:"keys"`
	AdminURL    string    `json:"adminUrl"`
	Token       SecretRef `json:"tokenSecret"`
	HasToken    bool      `json:"hasToken"`
	Managed     bool      `json:"managed"`
	UIURL       string    `json:"uiUrl,omitempty"`
}

func checkURL(what, raw string) error {
	u, err := url.Parse(raw)
	odd := func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }
	if err != nil || len(raw) > 2048 || strings.ContainsFunc(raw, odd) || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return bad("%s must be an absolute http or https URL", what)
	}
	if u.User != nil {
		return bad("%s must not carry a user name or password", what)
	}
	if strings.Contains(raw, "#") {
		return bad("%s must not carry a fragment", what)
	}
	return nil
}

func checkToken(t string) error {
	if len(t) > maxTokenBytes {
		return bad("adminToken is longer than %d bytes", maxTokenBytes)
	}
	if strings.ContainsFunc(t, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == unicode.ReplacementChar }) {
		return bad("adminToken must not contain spaces or control characters")
	}
	return nil
}

// checkNames validates and de-duplicates listener or key names.
func checkNames(what string, in []string) ([]string, error) {
	out := []string{}
	for _, n := range in {
		if !gatewayLabelRe.MatchString(n) {
			return nil, bad("%s: each name is 1 to 64 of letters, digits and . _ / -", what)
		}
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	if len(out) > maxGatewayNames {
		return nil, bad("%s: at most %d names", what, maxGatewayNames)
	}
	return out, nil
}

func (q *gatewayRequest) validate() error {
	if !gatewayNameRe.MatchString(q.Name) {
		return bad("name must be 1 to 50 lower-case letters, digits or hyphens, starting and ending with a letter or digit")
	}
	if len(q.TrafficURLs) == 0 {
		return bad("trafficUrls needs at least one URL")
	}
	if len(q.TrafficURLs) > maxTrafficURLs {
		return bad("trafficUrls: at most %d URLs", maxTrafficURLs)
	}
	for _, u := range q.TrafficURLs {
		if err := checkURL("each of trafficUrls", u); err != nil {
			return err
		}
	}
	if q.AdminURL == "" {
		return bad("adminUrl is required")
	}
	if err := checkURL("adminUrl", q.AdminURL); err != nil {
		return err
	}
	var err error
	if q.Listeners, err = checkNames("listeners", q.Listeners); err != nil {
		return err
	}
	if q.Keys, err = checkNames("keys", q.Keys); err != nil {
		return err
	}
	if q.UIURL != nil && *q.UIURL != "" {
		if err := checkURL("uiUrl", *q.UIURL); err != nil {
			return err
		}
	}
	return checkToken(q.AdminToken)
}

func (q *gatewayRequest) entry(ref SecretRef) ExternalGateway {
	g := ExternalGateway{Name: q.Name, TrafficURL: q.TrafficURLs[0], TrafficURLs: slices.Clone(q.TrafficURLs[1:]),
		Listeners: q.Listeners, Keys: q.Keys, AdminURL: q.AdminURL, Token: ref}
	if q.UIURL != nil {
		g.UIURL = *q.UIURL
	}
	return g
}

// linkURL is a stored address as the page may link to it: empty unless it is a
// plain http or https URL with no credentials. The ConfigMap and the
// environment can be edited by hand, so this is checked again on the way out.
func linkURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || checkURL("the URL", raw) != nil {
		return ""
	}
	return raw
}

// kagentUIBase is KAGENT_UI_URL as the page uses it: no trailing slash, and
// empty when it is not a link.
func kagentUIBase(raw string) string { return strings.TrimRight(linkURL(raw), "/") }

func orEmpty(l []string) []string {
	if l == nil {
		return []string{}
	}
	return l
}

func viewOf(ctx context.Context, st gatewayStore, g ExternalGateway) gatewayView {
	v := gatewayView{Name: g.Name, TrafficURL: g.TrafficURL, TrafficURLs: []string{}, Listeners: orEmpty(g.Listeners), Keys: orEmpty(g.Keys), AdminURL: g.AdminURL, Token: g.Token, UIURL: linkURL(g.UIURL)}
	if g.TrafficURL != "" {
		v.TrafficURLs = append(v.TrafficURLs, g.TrafficURL)
	}
	v.TrafficURLs = append(v.TrafficURLs, g.TrafficURLs...)
	if g.Token.Name != "" {
		if sec, err := st.secret(ctx, g.Token.Name); err == nil && sec != nil {
			v.Managed, v.HasToken = managed(sec), str(sec.Object, "data", g.Token.Key) != ""
		}
	}
	return v
}

func named(name string) func(ExternalGateway) bool {
	return func(g ExternalGateway) bool { return g.Name == name }
}

// sameHost says whether two admin URLs are the same scheme, host and port. A
// stored token is only ever sent where it was registered for.
func sameHost(a, b string) bool {
	x, err1 := url.Parse(a)
	y, err2 := url.Parse(b)
	return err1 == nil && err2 == nil && x.Host != "" && x.Scheme == y.Scheme && strings.EqualFold(x.Host, y.Host)
}

// gatewayWritten makes the registry reread at once and logs who did what.
func (s *Server) gatewayWritten(r *http.Request, action, name string) {
	c := &s.Builder.ext
	c.mu.Lock()
	c.at = time.Time{}
	c.mu.Unlock()
	ses := sessionOf(r)
	log.Printf("gateways: %q (%s) %s %q", ses.Name, ses.Sub, action, name)
}

// ---- handlers ----

func (s *Server) listGateways(w http.ResponseWriter, r *http.Request) {
	st, err := s.gatewayStore()
	if err != nil {
		failAPI(w, err)
		return
	}
	reg, err := st.registry(r.Context())
	if err != nil {
		failAPI(w, err)
		return
	}
	out := []gatewayView{}
	for _, g := range reg {
		out = append(out, viewOf(r.Context(), st, g))
	}
	writeJSON(w, 200, out)
}

func (s *Server) testGateway(w http.ResponseWriter, r *http.Request) {
	type listener struct {
		Name   string `json:"name"`
		Port   string `json:"port"`
		Routes int    `json:"routes"`
	}
	type result struct {
		OK        bool       `json:"ok"`
		Error     string     `json:"error,omitempty"`
		Version   string     `json:"version,omitempty"`
		Listeners []listener `json:"listeners"`
	}
	var q struct {
		Name       string `json:"name"`
		AdminURL   string `json:"adminUrl"`
		AdminToken string `json:"adminToken"`
	}
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	if q.AdminURL == "" {
		fail(w, 400, errors.New("adminUrl is required"))
		return
	}
	if err := errors.Join(checkURL("adminUrl", q.AdminURL), checkToken(q.AdminToken)); err != nil {
		fail(w, 400, err)
		return
	}
	no := func(msg string) { writeJSON(w, 200, result{Error: msg, Listeners: []listener{}}) }
	token := q.AdminToken
	if token == "" && q.Name != "" {
		st, err := s.gatewayStore()
		if err != nil {
			no(err.Error())
			return
		}
		reg, err := st.registry(r.Context())
		if err != nil {
			no(err.Error())
			return
		}
		if i := slices.IndexFunc(reg, named(q.Name)); i >= 0 && reg[i].Token.Name != "" {
			if !sameHost(reg[i].AdminURL, q.AdminURL) {
				no("enter the token again to test a different admin host")
				return
			}
			if token, err = storedToken(r.Context(), st, reg[i].Token); err != nil {
				no(err.Error())
				return
			}
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	sum, err := readSummary(ctx, q.AdminURL, token)
	if err != nil {
		no(err.Error())
		return
	}
	out := result{OK: true, Version: sum.Version, Listeners: []listener{}}
	for _, l := range sum.Listeners {
		out.Listeners = append(out.Listeners, listener{Name: l.Name, Port: l.Port, Routes: len(l.Routes)})
	}
	writeJSON(w, 200, out)
}

func (s *Server) createGateway(w http.ResponseWriter, r *http.Request) {
	var q gatewayRequest
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	if err := q.validate(); err != nil {
		failAPI(w, err)
		return
	}
	st, err := s.gatewayStore()
	if err != nil {
		failAPI(w, err)
		return
	}
	s.auth.gwMu.Lock()
	defer s.auth.gwMu.Unlock()
	ctx := r.Context()
	exists := &apiError{http.StatusConflict, "a gateway named " + q.Name + " already exists"}
	reg, err := st.registry(ctx)
	if err != nil {
		failAPI(w, err)
		return
	}
	if slices.ContainsFunc(reg, named(q.Name)) {
		failAPI(w, exists)
		return
	}
	// The Secret first: an entry must never name a token that is not there yet.
	g, made := q.entry(SecretRef{}), false
	if q.AdminToken != "" {
		g.Token = SecretRef{Name: gatewaySecretPrefix + q.Name, Key: "token"}
		if made, err = st.putSecret(ctx, g.Token, q.AdminToken); err != nil {
			failAPI(w, err)
			return
		}
	}
	err = st.mutate(ctx, func(reg []ExternalGateway) ([]ExternalGateway, error) {
		if slices.ContainsFunc(reg, named(q.Name)) {
			return nil, exists
		}
		return append(reg, g), nil
	})
	if err != nil {
		if made {
			_ = st.dropSecret(ctx, g.Token.Name)
		}
		failAPI(w, err)
		return
	}
	s.gatewayWritten(r, "created", q.Name)
	writeJSON(w, http.StatusCreated, viewOf(ctx, st, g))
}

func (s *Server) updateGateway(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var q gatewayRequest
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		fail(w, 400, errors.New("invalid JSON"))
		return
	}
	if q.Name != "" && q.Name != name {
		fail(w, 400, errors.New("the name cannot change"))
		return
	}
	q.Name = name
	if err := q.validate(); err != nil {
		failAPI(w, err)
		return
	}
	st, err := s.gatewayStore()
	if err != nil {
		failAPI(w, err)
		return
	}
	s.auth.gwMu.Lock()
	defer s.auth.gwMu.Unlock()
	ctx := r.Context()
	missing := &apiError{http.StatusNotFound, "no gateway named " + name}
	reg, err := st.registry(ctx)
	if err != nil {
		failAPI(w, err)
		return
	}
	i := slices.IndexFunc(reg, named(name))
	if i < 0 {
		failAPI(w, missing)
		return
	}
	ref := reg[i].Token
	switch {
	case q.AdminToken == "" && ref.Name != "" && !sameHost(reg[i].AdminURL, q.AdminURL):
		// Otherwise the stored token would be sent to wherever the entry now points.
		fail(w, 400, errors.New("enter the admin token again when the admin URL moves to another host"))
		return
	case q.AdminToken != "":
		// A Secret without the label is someone else's: the token goes into one of
		// our own and the entry is pointed at that.
		var cur *unstructured.Unstructured
		if ref.Name != "" {
			if cur, err = st.secret(ctx, ref.Name); err != nil {
				failAPI(w, err)
				return
			}
		}
		if !managed(cur) || ref.Key == "" {
			ref = SecretRef{Name: gatewaySecretPrefix + name, Key: "token"}
		}
		if _, err := st.putSecret(ctx, ref, q.AdminToken); err != nil {
			failAPI(w, err)
			return
		}
	}
	g := q.entry(ref)
	err = st.mutate(ctx, func(reg []ExternalGateway) ([]ExternalGateway, error) {
		i := slices.IndexFunc(reg, named(name))
		if i < 0 {
			return nil, missing
		}
		// The form has no field for it, so a service name set in the ConfigMap is kept.
		g.ServiceName = reg[i].ServiceName
		if q.UIURL == nil {
			g.UIURL = reg[i].UIURL
		}
		reg[i] = g
		return reg, nil
	})
	if err != nil {
		failAPI(w, err)
		return
	}
	s.gatewayWritten(r, "updated", name)
	writeJSON(w, 200, viewOf(ctx, st, g))
}

func (s *Server) deleteGateway(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	st, err := s.gatewayStore()
	if err != nil {
		failAPI(w, err)
		return
	}
	s.auth.gwMu.Lock()
	defer s.auth.gwMu.Unlock()
	ctx := r.Context()
	// The entry first: nothing may be left naming a Secret that is gone.
	var gone ExternalGateway
	shared := false
	err = st.mutate(ctx, func(reg []ExternalGateway) ([]ExternalGateway, error) {
		i := slices.IndexFunc(reg, named(name))
		if i < 0 {
			return nil, &apiError{http.StatusNotFound, "no gateway named " + name}
		}
		gone = reg[i]
		reg = slices.Delete(reg, i, i+1)
		shared = slices.ContainsFunc(reg, func(g ExternalGateway) bool { return g.Token.Name == gone.Token.Name })
		return reg, nil
	})
	if err != nil {
		failAPI(w, err)
		return
	}
	s.gatewayWritten(r, "deleted", name)
	out := map[string]string{"deleted": name}
	if gone.Token.Name != "" && !shared {
		if err := st.dropSecret(ctx, gone.Token.Name); err != nil {
			out["warning"] = "the entry is gone, but its token Secret could not be removed"
		}
	}
	writeJSON(w, 200, out)
}
