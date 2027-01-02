package main

import "strings"

// historicalGatewayHosts recognises addresses of in-cluster gateways that are no
// longer present. Names come from discovery and the remembered gateway list.
func historicalGatewayHosts(in v5Input) func(string) bool {
	known := map[string]bool{}
	goneMu.Lock()
	for n := range goneNames {
		known[n] = true
	}
	goneMu.Unlock()
	current, services := map[string]bool{}, map[string]bool{}
	if in.lister != nil {
		mine := agentgatewayClass(in.lister)
		for _, o := range in.lister.List("gateways") {
			if mine(str(o.Object, "spec", "gatewayClassName")) {
				current[o.GetNamespace()+"/"+o.GetName()] = true
			}
		}
		for _, o := range in.lister.List("services") {
			services[o.GetNamespace()+"/"+o.GetName()] = true
		}
	}
	namespaces := map[string]bool{}
	for n := range known {
		ns, _, ok := strings.Cut(n, "/")
		if ok {
			namespaces[ns] = true
		}
	}
	return func(host string) bool {
		h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
		if i := strings.Index(h, "://"); i >= 0 {
			h = h[i+3:]
		}
		if i := strings.IndexAny(h, "/?"); i >= 0 {
			h = h[:i]
		}
		h = bareHost(h)
		parts := strings.Split(h, ".")
		if len(parts) < 2 {
			return false
		}
		suffix := strings.Join(parts[2:], ".")
		if suffix != "" && suffix != "svc" && suffix != "svc.cluster.local" {
			return false
		}
		id := parts[1] + "/" + parts[0]
		if current[id] {
			return false
		}
		if known[id] {
			return true
		}
		// An earlier name of the gateway in that namespace, before discovery first
		// recorded it. Other services in the namespace remain destinations.
		return namespaces[parts[1]] && !services[id] && strings.Contains(parts[0], "gateway")
	}
}

func markHistoricalGateways(in v5Input, out *V5) {
	if len(out.Gateways) == 0 {
		return
	}
	historical := historicalGatewayHosts(in)
	targets := map[string]bool{}
	gw := &out.Gateways[0]
	// Put the history on the standalone gateway that took over, when there is one.
	for i := range out.Gateways {
		if out.Gateways[i].Kind == "external" {
			gw = &out.Gateways[i]
			break
		}
	}
	for i := range out.Routes {
		r := &out.Routes[i]
		host := r.To
		switch {
		case strings.HasPrefix(r.To, "bypass-"):
			host = strings.TrimPrefix(r.To, "bypass-")
		case strings.HasPrefix(r.To, "egress-"):
			host = strings.TrimPrefix(r.To, "egress-")
		}
		if historical(host) {
			r.HistoricalGateway = true
			targets[r.To] = true
			gw.HistoryCalls += r.Calls
			if r.Denied != nil {
				gw.HistoryDenied += r.Calls
			}
		}
	}
	for i := range out.Events {
		e := &out.Events[i]
		if targets[e.To] {
			e.Title = "History: agentgateway"
			e.Detail = "Earlier request to agentgateway"
			e.Item = "History: agentgateway"
		}
	}
	if len(out.Gateways) == 1 {
		for i := range out.Unavailable {
			out.Unavailable[i].What = strings.Replace(out.Unavailable[i].What, "External gateway", "agentgateway", 1)
		}
	}
}
