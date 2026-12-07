package kubeovn

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"
)

func namespaceObj(name string, labels map[string]string) *unstructured.Unstructured {
	ns := &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "v1",
		"kind":       "Namespace",
		"metadata":   map[string]interface{}{"name": name},
	}}
	ns.SetLabels(labels)
	ns.SetUID(types.UID("uid-" + name))
	return ns
}

func newNamespaceClient(objs ...runtime.Object) (*Client, *dynamicfake.FakeDynamicClient) {
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{namespacesGVR: "NamespaceList"}, objs...)
	return &Client{dynamic: dyn}, dyn
}

func deleteActions(dyn *dynamicfake.FakeDynamicClient) int {
	n := 0
	for _, a := range dyn.Actions() {
		if a.GetVerb() == "delete" {
			n++
		}
	}
	return n
}

func TestDeleteProjectNamespace(t *testing.T) {
	projectUUID := uuid.New()
	managed := map[string]string{
		"dc-api/managed":               "true",
		"dc-api.wso2.com/project-uuid": projectUUID.String(),
	}

	t.Run("already gone", func(t *testing.T) {
		c, dyn := newNamespaceClient()
		gone, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err != nil || !gone {
			t.Fatalf("got gone=%v err=%v, want gone=true", gone, err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("managed namespace is deleted, then reported gone", func(t *testing.T) {
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", managed))
		gone, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err != nil || gone {
			t.Fatalf("first call: got gone=%v err=%v, want gone=false (delete issued)", gone, err)
		}
		if n := deleteActions(dyn); n != 1 {
			t.Fatalf("issued %d deletes, want 1", n)
		}
		// The fake deletes immediately, like a namespace with nothing to drain.
		gone, err = c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err != nil || !gone {
			t.Fatalf("second call: got gone=%v err=%v, want gone=true", gone, err)
		}
	})

	t.Run("terminating namespace is not deleted again", func(t *testing.T) {
		ns := namespaceObj("dc-acme-web", managed)
		now := metav1.Now()
		ns.SetDeletionTimestamp(&now)
		c, dyn := newNamespaceClient(ns)
		gone, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err != nil || gone {
			t.Fatalf("got gone=%v err=%v, want gone=false", gone, err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("unmanaged namespace is left alone", func(t *testing.T) {
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", map[string]string{"team": "other"}))
		_, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err == nil || !strings.Contains(err.Error(), "not managed by dc-api") {
			t.Fatalf("got err=%v, want a not-managed error", err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("namespace of another project UUID is left alone", func(t *testing.T) {
		other := map[string]string{
			"dc-api/managed":               "true",
			"dc-api.wso2.com/project-uuid": uuid.NewString(),
		}
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", other))
		_, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err == nil || !strings.Contains(err.Error(), "leaving it") {
			t.Fatalf("got err=%v, want a UUID-mismatch error", err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("delete is preconditioned on the checked UID", func(t *testing.T) {
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", managed))
		if _, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID); err != nil {
			t.Fatal(err)
		}
		for _, a := range dyn.Actions() {
			if d, ok := a.(k8stesting.DeleteAction); ok {
				pre := d.GetDeleteOptions().Preconditions
				if pre == nil || pre.UID == nil || string(*pre.UID) != "uid-dc-acme-web" {
					t.Errorf("delete preconditions = %+v, want UID uid-dc-acme-web", pre)
				}
			}
		}
	})
}

func TestDeleteTenantNamespace(t *testing.T) {
	tenantUUID := uuid.New()
	c, dyn := newNamespaceClient(namespaceObj("dc-tenant-acme", map[string]string{
		"dc-api/managed":              "true",
		"dc-api.wso2.com/tenant-uuid": tenantUUID.String(),
	}))
	gone, err := c.DeleteTenantNamespace(context.Background(), "acme", tenantUUID)
	if err != nil || gone {
		t.Fatalf("got gone=%v err=%v, want gone=false (delete issued)", gone, err)
	}
	if n := deleteActions(dyn); n != 1 {
		t.Fatalf("issued %d deletes, want 1", n)
	}
}

func TestDeleteNamespaceRemoteZone(t *testing.T) {
	c := &Client{} // remote-zone client: no direct Kubernetes access
	if _, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", uuid.New()); err == nil {
		t.Fatal("want an error for a remote-zone client")
	}
}
