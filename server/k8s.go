package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/tools/clientcmd"
)

func gvr(g, v, r string) schema.GroupVersionResource {
	return schema.GroupVersionResource{Group: g, Version: v, Resource: r}
}

// Every resource here must appear in k8s/rbac.yaml with get/list/watch. The one
// writes beyond the app's own namespace are EgressPolicy (server/egresspolicy.go)
// and an Agent's spec (server/fixit.go), both in agent namespaces only.
var clusterName = os.Getenv("CLUSTER_NAME")
var resources = map[string]schema.GroupVersionResource{
	"nodes":             gvr("", "v1", "nodes"),
	"services":          gvr("", "v1", "services"),
	"namespaces":        gvr("", "v1", "namespaces"),
	"endpointslices":    gvr("discovery.k8s.io", "v1", "endpointslices"),
	"entbackends":       gvr("enterpriseagentgateway.solo.io", "v1alpha1", "enterpriseagentgatewaybackends"),
	"pods":              gvr("", "v1", "pods"),
	"replicasets":       gvr("apps", "v1", "replicasets"),
	"jobs":              gvr("batch", "v1", "jobs"),
	"workerpools":       gvr("ate.dev", "v1", "workerpools"),
	"agents":            gvr("api.kagent.dev", "v1alpha3", "agents"),
	"harnesses":         gvr("api.kagent.dev", "v1alpha3", "harnesses"),
	"mcpservers":        gvr("api.kagent.dev", "v1alpha3", "remotemcpservers"),
	"egresspolicies":    gvr("api.kagent.dev", "v1alpha3", "egresspolicies"),
	"entegresspolicies": gvr("kagent-enterprise.solo.io", "v1alpha1", "enterpriseegresspolicies"),
	"gateways":          gvr("gateway.networking.k8s.io", "v1", "gateways"),
	"gatewayclasses":    gvr("gateway.networking.k8s.io", "v1", "gatewayclasses"),
	"httproutes":        gvr("gateway.networking.k8s.io", "v1", "httproutes"),
	"backends":          gvr("agentgateway.dev", "v1alpha1", "agentgatewaybackends"),
	"policies":          gvr("agentgateway.dev", "v1alpha1", "agentgatewaypolicies"),
	"entpolicies":       gvr("enterpriseagentgateway.solo.io", "v1alpha1", "enterpriseagentgatewaypolicies"),
	"modelconfigs":      gvr("api.kagent.dev", "v1alpha3", "modelconfigs"),
	"agenttemplates":    gvr("api.kagent.dev", "v1alpha3", "agenttemplates"),
	"sandboxtemplates":  gvr("api.kagent.dev", "v1alpha3", "sandboxtemplates"),
}

// Read only for the credential posture. Without them the rest still works, and
// the posture says what it could not see.
var optional = map[string]bool{"modelconfigs": true, "agenttemplates": true, "sandboxtemplates": true, "replicasets": true, "jobs": true}

// synced is a Lister that can say whether a kind has been read at all.
type synced interface{ Synced(kind string) bool }

func (k *kube) Synced(kind string) bool {
	return k.factory.ForResource(resources[kind]).Informer().HasSynced()
}

// Lister returns cached objects of one kind.
type Lister interface {
	List(kind string) []*unstructured.Unstructured
}

type kube struct {
	factory dynamicinformer.DynamicSharedInformerFactory
	client  dynamic.Interface
}

func newKube(ctx context.Context, store *Store) (*kube, error) {
	cfg, err := rest.InClusterConfig()
	if err != nil {
		loader := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(
			clientcmd.NewDefaultClientConfigLoadingRules(),
			&clientcmd.ConfigOverrides{CurrentContext: os.Getenv("KUBE_CONTEXT")})
		cfg, err = loader.ClientConfig()
		if raw, e := loader.RawConfig(); e == nil && clusterName == "" {
			clusterName = env("KUBE_CONTEXT", raw.CurrentContext)
		}
		if err != nil {
			return nil, err
		}
	}
	client, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	k := &kube{dynamicinformer.NewDynamicSharedInformerFactory(client, 10*time.Minute), client}
	for _, r := range resources {
		k.factory.ForResource(r).Informer()
	}
	k.factory.Start(ctx.Done())
	// Give the initial registry a chance to see the cluster before ingesting
	// traffic. Missing Gateway API CRDs must not hold up startup indefinitely.
	initial, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cache.WaitForCacheSync(initial.Done(), func() bool {
		return k.Synced("services") && k.Synced("endpointslices") && k.Synced("nodes") && k.Synced("gateways")
	})
	go every(ctx, 10*time.Second, func() {
		var err error
		for name, r := range resources {
			if r.Group == "" && !optional[name] && !k.factory.ForResource(r).Informer().HasSynced() {
				err = fmt.Errorf("%s not synced", name)
				log.Print(err)
				break
			}
		}
		store.SetHealth("kubernetes", err)
	})
	return k, nil
}

func (k *kube) List(kind string) []*unstructured.Unstructured {
	if kind == "backends" {
		return append(k.listKind(kind), k.listKind("entbackends")...)
	}
	return k.listKind(kind)
}
func (k *kube) listKind(kind string) []*unstructured.Unstructured {
	objs, err := k.factory.ForResource(resources[kind]).Lister().List(labels.Everything())
	if err != nil {
		return nil
	}
	out := make([]*unstructured.Unstructured, 0, len(objs))
	for _, o := range objs {
		if u, ok := o.(*unstructured.Unstructured); ok {
			out = append(out, u)
		}
	}
	return out
}
