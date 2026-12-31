package main

// Credential and capture posture, read from objects the app may already list.
// Only names leave here: the env variable or volume an agent is given, never a
// Secret's name or a value. Secrets themselves are not readable by this app.

import (
	"regexp"
	"sort"
)

// Exposure is one credential an agent (or an MCP server pod) holds itself.
type Exposure struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Role      string `json:"role"` // agent | mcp
	Source    string `json:"source"`
	Via       string `json:"via"` // env variable or volume name
	// GatewayOnly marks a key that only opens agentgateway: the provider's own
	// key stays at the gateway.
	GatewayOnly bool `json:"gatewayOnly,omitempty"`
}

// Posture says what could be checked as well as what was found, so that an
// empty list is never read as a clean one.
type Posture struct {
	Exposures []Exposure `json:"exposures"`
	// Checked lists the object kinds that were read for this answer, Unread the
	// ones that could not be.
	Checked []string        `json:"checked"`
	Unread  []string        `json:"unread"`
	Synced  map[string]bool `json:"synced"`
}

// A variable named for a credential, by whole words: MAX_TOKENS and
// TOKENIZERS_PARALLELISM are settings. One named for where a credential is, or
// for a property of it, holds none.
var (
	secretName    = regexp.MustCompile(`(?i)((^|_)(secret|token|(private|access|secret)_?key)(_|$)|api_?key|password|passwd)`)
	secretSetting = regexp.MustCompile(`(?i)_(file|path|dir|url|uri|name|endpoint|ttl|issuer|audience|type|limit|count|budget|expiry|enabled|header)$`)
	plainSetting  = regexp.MustCompile(`(?i)^(true|false|\d{1,6})$`)
)

func literalSecret(name, value string) bool {
	return value != "" && secretName.MatchString(name) && !secretSetting.MatchString(name) && !plainSetting.MatchString(value)
}

// podExposures lists the Secret-backed env variables and volumes of a pod spec,
// and literal values held in variables named like a credential.
func podExposures(spec map[string]any) []string {
	out := []string{}
	for _, c := range append(items(spec, "containers"), items(spec, "initContainers")...) {
		for _, e := range items(c, "env") {
			name, _ := e["name"].(string)
			literal, _ := e["value"].(string)
			if str(e, "valueFrom", "secretKeyRef", "name") != "" || literalSecret(name, literal) {
				out = append(out, "env "+name)
			}
		}
		for _, e := range items(c, "envFrom") {
			if str(e, "secretRef", "name") != "" {
				out = append(out, "envFrom a Secret")
			}
		}
	}
	for _, v := range items(spec, "volumes") {
		_, ok := v["secret"]
		for _, src := range items(v, "projected", "sources") {
			_, has := src["secret"]
			ok = ok || has
		}
		if ok {
			n, _ := v["name"].(string)
			out = append(out, "volume "+n)
		}
	}
	return out
}

func (b *Builder) posture() Posture {
	p := Posture{Exposures: []Exposure{}, Checked: []string{}, Unread: []string{}, Synced: map[string]bool{}}
	s, can := b.Lister.(synced)
	read := func(kind string) bool { return !can || s.Synced(kind) }
	for _, k := range []string{"pods", "agents", "harnesses", "agenttemplates", "modelconfigs", "sandboxtemplates"} {
		if read(k) {
			p.Checked = append(p.Checked, k)
		} else {
			p.Unread = append(p.Unread, k)
		}
	}
	for _, k := range []string{"egresspolicies", "entegresspolicies", "policies", "entpolicies"} {
		p.Synced[k] = read(k)
	}

	type key struct{ ns, name string }
	templates, models, harnesses := map[key]map[string]any{}, map[key]map[string]any{}, map[key]map[string]any{}
	for kind, m := range map[string]map[key]map[string]any{"agenttemplates": templates, "modelconfigs": models, "harnesses": harnesses} {
		for _, o := range b.Lister.List(kind) {
			m[key{o.GetNamespace(), o.GetName()}] = o.Object
		}
	}
	agents := map[key]bool{}
	for _, o := range b.Lister.List("agents") {
		ns, name := o.GetNamespace(), o.GetName()
		if !b.Scope.Has(ns) {
			continue
		}
		agents[key{ns, name}] = true
		add := func(source, via string, gatewayOnly bool) {
			p.Exposures = append(p.Exposures, Exposure{ns, name, "agent", source, via, gatewayOnly})
		}
		model := str(o.Object, "spec", "template", "inline", "modelConfig", "name")
		if t := templates[key{ns, str(o.Object, "spec", "template", "ref", "name")}]; model == "" && t != nil {
			model = str(t, "spec", "modelConfig", "name")
		}
		if m := models[key{ns, model}]; m != nil && str(m, "spec", "apiKeySecret") != "" {
			base := str(m, "spec", "openAI", "baseUrl") + str(m, "spec", "anthropic", "baseUrl")
			add("ModelConfig "+model, "env "+orDefault(str(m, "spec", "apiKeySecretKey"), "API key"), gatewayURL(base))
		}
		if h := harnesses[key{ns, str(o.Object, "spec", "harnessRef", "name")}]; h != nil {
			spec, _ := h["spec"].(map[string]any)
			for _, via := range podExposures(map[string]any{"containers": []any{map[string]any{"env": spec["env"]}}}) {
				add("Harness "+str(o.Object, "spec", "harnessRef", "name"), via, false)
			}
		}
	}
	for _, o := range b.Lister.List("pods") {
		ns := o.GetNamespace()
		role := podRole(ns, o.GetName(), o.GetLabels())
		spec, _ := o.Object["spec"].(map[string]any)
		if spec == nil || !b.Scope.Has(ns) {
			continue
		}
		// A pod belongs to an agent when it carries the agent's name. Sandboxed
		// agents have no pod of their own; their templates are read above.
		owner := ""
		for k := range agents {
			if k.ns == ns && (o.GetLabels()["app.kubernetes.io/name"] == k.name || o.GetLabels()["kagent"] == k.name) {
				owner = k.name
			}
		}
		if owner == "" && role != "mcp" {
			continue
		}
		for _, via := range podExposures(spec) {
			x := Exposure{Namespace: ns, Name: owner, Role: "agent", Source: "Pod " + o.GetName(), Via: via}
			if owner == "" {
				x.Name, x.Role = o.GetName(), "mcp"
			}
			p.Exposures = append(p.Exposures, x)
		}
	}
	sort.Slice(p.Exposures, func(i, j int) bool {
		a, b := p.Exposures[i], p.Exposures[j]
		return a.Role+a.Namespace+a.Name+a.Source+a.Via < b.Role+b.Namespace+b.Name+b.Source+b.Via
	})
	return p
}
