package main

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// Publish the evidence and the lookup tables together. A reader never sees a
// mixture of two refreshes, even while the next DNS lookup is outstanding.
type Evidence struct {
	Source    string `json:"source"`
	Gateway   string `json:"gateway,omitempty"`
	Listener  string `json:"listener,omitempty"`
	Address   string `json:"address,omitempty"`
	Issuer    string `json:"issuer,omitempty"`
	Namespace string `json:"namespace,omitempty"`
}

func canonical(h string) string {
	h = strings.TrimSuffix(strings.ToLower(strings.Trim(strings.TrimSpace(h), "[]")), ".")
	if ip := net.ParseIP(h); ip != nil {
		return ip.String()
	}
	return h
}
func address(host, port string) string {
	if h, p, err := net.SplitHostPort(host); err == nil {
		host, port = h, p
	}
	h := canonical(host)
	if port == "" || h == "" {
		return h
	}
	return net.JoinHostPort(h, port)
}
func urlAddress(u *url.URL) string {
	p := u.Port()
	if p == "" {
		p = map[string]string{"https": "443", "http": "80"}[u.Scheme]
	}
	return address(u.Hostname(), p)
}
func own(m map[string]string, key, name string) {
	if key == "" {
		return
	}
	if had, ok := m[key]; ok && had != name {
		name = ""
	}
	m[key] = name
}
func (r *gatewayRegistry) endpoint(name, host, port, listener, source string) {
	host = canonical(host)
	if host == "" || host == "none" || strings.Contains(host, "*") {
		return
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		return
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
		return
	}
	ep := net.JoinHostPort(host, port)
	r.hosts[host], r.endpoints[ep] = true, true
	own(r.byEndpoint, ep, name)
	own(r.byEndpoint, host, name)
	r.evidence = append(r.evidence, Evidence{Gateway: name, Source: source, Address: ep, Listener: listener})
}

func (g GatewayState) listenerSource() string {
	if g.local {
		return "Standalone configuration"
	}
	return "Admin listener"
}
func (r *gatewayRegistry) standalone(g GatewayState) {
	if g.Summary != nil {
		for _, l := range g.Summary.Listeners {
			r.endpoint(g.Name, l.Host, l.Port, l.Name, g.listenerSource())
		}
	}
	for _, raw := range append([]string{g.TrafficURL}, g.TrafficURLs...) {
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" {
			continue
		}
		_, p, _ := net.SplitHostPort(urlAddress(u))
		source := "External gateway registry"
		if g.local {
			source = g.listenerSource()
		}
		r.endpoint(g.Name, u.Hostname(), p, "", source)
		if g.Summary == nil {
			for _, port := range g.lastPorts {
				r.endpoint(g.Name, u.Hostname(), port, "", "Last admin summary")
			}
			continue
		}
		for _, l := range g.Summary.Listeners {
			r.endpoint(g.Name, u.Hostname(), l.Port, l.Name, g.listenerSource())
		}
	}
	if g.Summary != nil && g.Summary.LLM != nil {
		for _, iss := range g.Summary.LLM.Issuers {
			r.issuer(g.Name, iss, g.listenerSource())
		}
	}
}
func (r *gatewayRegistry) issuer(name, raw, source string) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil {
		return
	}
	u.RawQuery = ""
	u.Fragment = ""
	r.evidence = append(r.evidence, Evidence{Gateway: name, Source: source, Issuer: u.String()})
}
func (r *gatewayRegistry) policyIssuers(v any, src string) {
	switch x := v.(type) {
	case map[string]any:
		for k, v := range x {
			if k == "issuer" {
				if s, ok := v.(string); ok {
					r.issuer("", s, src)
				}
			} else {
				r.policyIssuers(v, src)
			}
		}
	case []any:
		for _, v := range x {
			r.policyIssuers(v, src)
		}
	}
}

func serviceNames(o *unstructured.Unstructured) []string {
	short := o.GetName() + "." + o.GetNamespace()
	names := []string{short, short + ".svc", str(o.Object, "spec", "clusterIP"), str(o.Object, "spec", "externalName")}
	for _, k := range []string{"clusterIPs", "externalIPs"} {
		names = append(names, stringList(asMap(o.Object["spec"])[k])...)
	}
	for _, a := range items(o.Object, "status", "loadBalancer", "ingress") {
		names = append(names, str(a, "ip"), str(a, "hostname"))
	}
	return names
}
func (r *gatewayRegistry) cluster(l Lister, scope Scope) {
	for _, ns := range l.List("namespaces") {
		if scope.Has(ns.GetName()) {
			r.evidence = append(r.evidence, Evidence{Namespace: ns.GetName(), Source: "Kubernetes Namespace"})
		}
	}
	for _, kind := range []string{"policies", "entpolicies"} {
		for _, p := range l.List(kind) {
			if scope.Has(p.GetNamespace()) {
				r.policyIssuers(p.Object["spec"], p.GetKind()+" "+p.GetNamespace()+"/"+p.GetName())
			}
		}
	}
	r.issuer("", os.Getenv("AUTH_ISSUER"), "Sign-in configuration")
	nodes := []string{}
	for _, o := range l.List("nodes") {
		nodes = append(nodes, o.GetName())
		for _, a := range items(o.Object, "status", "addresses") {
			nodes = append(nodes, str(a, "address"))
		}
	}
	services := l.List("services")
	counts := map[string]int{}
	for _, svc := range services {
		counts[svc.GetName()]++
		for _, h := range serviceNames(svc) {
			// An ExternalName points out of the cluster: the name it stands for is not inside.
			if h != "" && h != str(svc.Object, "spec", "externalName") {
				r.internal[canonical(h)] = true
			}
		}
	}
	slicesByService := map[string][]*unstructured.Unstructured{}
	for _, s := range l.List("endpointslices") {
		k := s.GetNamespace() + "/" + s.GetLabels()["kubernetes.io/service-name"]
		slicesByService[k] = append(slicesByService[k], s)
	}
	mine := agentgatewayClass(l)
	for _, gw := range l.List("gateways") {
		class := str(gw.Object, "spec", "gatewayClassName")
		if !mine(class) {
			continue
		}
		ns, n := gw.GetNamespace(), gw.GetName()
		id := ns + "/" + n
		r.clusterNames[id] = true
		src := "Gateway API · " + class
		r.evidence = append(r.evidence, Evidence{Gateway: id, Source: src})
		hosts := []string{}
		for _, section := range []string{"spec", "status"} {
			for _, a := range items(gw.Object, section, "addresses") {
				hosts = append(hosts, str(a, "value"))
			}
		}
		listeners := map[string]string{}
		for _, ln := range items(gw.Object, "spec", "listeners") {
			port, name := fmt.Sprint(ln["port"]), str(ln, "name")
			listeners[port] = name
			own(r.byListener, name, id)
			r.evidence = append(r.evidence, Evidence{Gateway: id, Source: src, Listener: name + " · " + str(ln, "protocol") + " " + port})
			for _, h := range append(slices.Clone(hosts), str(ln, "hostname")) {
				r.endpoint(id, h, port, name, src)
			}
		}
		for _, svc := range services {
			if svc.GetNamespace() != ns {
				continue
			}
			names := serviceNames(svc)
			label := svc.GetLabels()["gateway.networking.k8s.io/gateway-name"]
			match := label == n || label == "" && svc.GetName() == n
			for _, ref := range svc.GetOwnerReferences() {
				if ref.Kind == "Gateway" {
					match = ref.Name == n
					break
				}
			}
			if label == "" {
				for _, h := range hosts {
					if h != "" && slices.Contains(names, h) {
						match = true
					}
				}
			}
			if !match {
				continue
			}
			if counts[svc.GetName()] == 1 {
				names = append(names, svc.GetName())
			}
			own(r.byService, svc.GetName(), id)
			key := ns + "/" + svc.GetName()
			for _, p := range items(svc.Object, "spec", "ports") {
				port, target := fmt.Sprint(p["port"]), fmt.Sprint(p["targetPort"])
				listener, ok := listeners[port]
				if !ok {
					listener, ok = listeners[target]
				}
				if !ok {
					for _, ln := range listeners {
						if ln != "" && ln == str(p, "name") {
							listener, ok = ln, true
						}
					}
				}
				if !ok && len(listeners) > 0 {
					continue
				}
				for _, h := range names {
					r.endpoint(id, h, port, listener, "Service "+key)
				}
				if np := fmt.Sprint(p["nodePort"]); p["nodePort"] != nil {
					for _, node := range nodes {
						r.endpoint(id, node, np, listener, "NodePort "+key)
					}
				}
				for _, s := range slicesByService[key] {
					for _, sp := range items(s.Object, "ports") {
						if str(sp, "name") != str(p, "name") {
							continue
						}
						for _, ep := range items(s.Object, "endpoints") {
							for _, h := range stringList(ep["addresses"]) {
								r.endpoint(id, h, fmt.Sprint(sp["port"]), listener, "EndpointSlice "+s.GetName())
							}
						}
					}
				}
			}
		}
	}
	r.routes = clusterRoutes(l)
	for _, x := range r.routes {
		if x.kind != "" {
			own(r.routeKind, x.id, x.kind)
		}
		for _, h := range x.hosts {
			if h = canonical(h); h != "" && !strings.Contains(h, "*") {
				r.candidates[h] = append(r.candidates[h], x.gateways...)
			}
		}
	}
}

// DNS is bounded per refresh, never per traffic record. Only resolve configured
// names, not arbitrary destinations from logs.
type lookupHost func(context.Context, string) ([]string, error)

func (r *gatewayRegistry) resolve(ctx context.Context, lookup lookupHost) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	names := map[string][]string{}
	for h := range r.hosts {
		if net.ParseIP(h) == nil {
			names[h] = nil
		}
	}
	for h := range r.candidates {
		names[h] = nil
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	jobs := make(chan string)
	hosts := keysOfHosts(names)
	for range min(8, len(hosts)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for h := range jobs {
				ips, _ := lookup(ctx, h)
				mu.Lock()
				names[h] = ips
				mu.Unlock()
			}
		}()
	}
	for _, h := range hosts {
		jobs <- h
	}
	close(jobs)
	wg.Wait()
	for _, ev := range slices.Clone(r.evidence) {
		h, p, _ := net.SplitHostPort(ev.Address)
		for _, ip := range names[h] {
			r.endpoint(ev.Gateway, ip, p, ev.Listener, "DNS · "+h)
		}
	}
	// A route's hostname is the gateway only where it resolves to it. A route may
	// also be named for the upstream it fronts, and a direct call there is a bypass.
	for h, gateways := range r.candidates {
		for _, ip := range names[h] {
			for ep := range r.endpoints {
				at, port, _ := net.SplitHostPort(ep)
				if gw := r.byEndpoint[ep]; at == canonical(ip) && slices.Contains(gateways, gw) {
					r.endpoint(gw, h, port, "", "HTTPRoute hostname")
				}
			}
		}
	}
	sort.Slice(r.evidence, func(i, j int) bool {
		a, b := r.evidence[i], r.evidence[j]
		return a.Gateway+a.Source+a.Address+a.Listener+a.Namespace+a.Issuer < b.Gateway+b.Source+b.Address+b.Listener+b.Namespace+b.Issuer
	})
	r.evidence = slices.Compact(r.evidence)
}
func keysOfHosts(m map[string][]string) []string {
	out := []string{}
	for h := range m {
		out = append(out, h)
	}
	return out
}

// Optional read-only telemetry. Ambiguous labels or ports require an explicit
// URL. Never infer where to send credentials, including ClickHouse logins.
func telemetryURL(l Lister, variable, product string) string {
	if value, ok := os.LookupEnv(variable); ok {
		return value
	}
	var found string
	for _, svc := range l.List("services") {
		labels := svc.GetLabels()
		if orDefault(labels["app.kubernetes.io/name"], labels["app"]) != product || str(svc.Object, "spec", "type") == "ExternalName" {
			continue
		}
		ports := items(svc.Object, "spec", "ports")
		for _, p := range ports {
			protocol := str(p, "appProtocol")
			name := str(p, "name")
			if str(p, "protocol") == "UDP" {
				continue
			}
			if protocol != "http" && protocol != "https" {
				if name == "https" || strings.HasPrefix(name, "https-") {
					protocol = "https"
				} else if name == "http" || strings.HasPrefix(name, "http-") || name == "web" || (len(ports) == 1 && name == "") {
					protocol = "http"
				} else {
					continue
				}
			}
			if found != "" {
				return ""
			}
			found = protocol + "://" + address(svc.GetName()+"."+svc.GetNamespace()+".svc", fmt.Sprint(p["port"]))
		}
	}
	return found
}
