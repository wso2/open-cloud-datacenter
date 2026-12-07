package kubeovn

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/wso2/dc-api/internal/providers/common"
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
		map[schema.GroupVersionResource]string{
			namespacesGVR:    "NamespaceList",
			namespaceVMGVR:   "VirtualMachineList",
			namespacePVCGVR:  "PersistentVolumeClaimList",
			resourceQuotaGVR: "ResourceQuotaList",
		}, objs...)
	return &Client{dynamic: dyn}, dyn
}

func namespacedObj(apiVersion, kind, ns, name string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": apiVersion,
		"kind":       kind,
		"metadata":   map[string]interface{}{"name": name, "namespace": ns},
	}}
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

	t.Run("namespace without an owner label is left alone", func(t *testing.T) {
		// e.g. tenant "acme"'s namespace dc-tenant-acme, which project "acme"
		// of tenant "tenant" also maps to.
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", map[string]string{"dc-api/managed": "true"}))
		_, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err == nil || !strings.Contains(err.Error(), "leaving it") {
			t.Fatalf("got err=%v, want a missing-owner error", err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("namespace that still holds a VM is left alone", func(t *testing.T) {
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", managed),
			namespacedObj("kubevirt.io/v1", "VirtualMachine", "dc-acme-web", "someone-elses-vm"))
		_, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID)
		if err == nil || !strings.Contains(err.Error(), "1 VMs and 0 volumes") {
			t.Fatalf("got err=%v, want a workloads error", err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("volumes already being deleted don't block", func(t *testing.T) {
		pvc := namespacedObj("v1", "PersistentVolumeClaim", "dc-acme-web", "old-disk")
		now := metav1.Now()
		pvc.SetDeletionTimestamp(&now)
		c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", managed), pvc)
		if _, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", projectUUID); err != nil {
			t.Fatalf("got err=%v, want the delete to go ahead", err)
		}
		if n := deleteActions(dyn); n != 1 {
			t.Errorf("issued %d deletes, want 1", n)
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

	t.Run("own namespace with backend volumes is deleted", func(t *testing.T) {
		c, dyn := newNamespaceClient(namespaceObj("dc-tenant-acme", map[string]string{
			"dc-api/managed":              "true",
			"dc-api.wso2.com/tenant-uuid": tenantUUID.String(),
		}), namespacedObj("v1", "PersistentVolumeClaim", "dc-tenant-acme", "openbao-data-0"))
		gone, err := c.DeleteTenantNamespace(context.Background(), "acme", tenantUUID)
		if err != nil || gone {
			t.Fatalf("got gone=%v err=%v, want gone=false (delete issued)", gone, err)
		}
		if n := deleteActions(dyn); n != 1 {
			t.Fatalf("issued %d deletes, want 1", n)
		}
	})

	t.Run("own namespace holding a VM is left alone", func(t *testing.T) {
		// A VM here means a project's namespace name collided with it.
		c, dyn := newNamespaceClient(namespaceObj("dc-tenant-acme", map[string]string{
			"dc-api/managed":              "true",
			"dc-api.wso2.com/tenant-uuid": tenantUUID.String(),
		}), namespacedObj("kubevirt.io/v1", "VirtualMachine", "dc-tenant-acme", "a-project-vm"))
		_, err := c.DeleteTenantNamespace(context.Background(), "acme", tenantUUID)
		if err == nil || !strings.Contains(err.Error(), "1 VMs") {
			t.Fatalf("got err=%v, want a workloads error", err)
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})

	t.Run("a project namespace with the same name is left alone", func(t *testing.T) {
		// Project "acme" of tenant "tenant" maps to dc-tenant-acme too.
		c, dyn := newNamespaceClient(namespaceObj("dc-tenant-acme", map[string]string{
			"dc-api/managed":               "true",
			"dc-api.wso2.com/project-uuid": uuid.NewString(),
		}))
		if _, err := c.DeleteTenantNamespace(context.Background(), "acme", tenantUUID); err == nil {
			t.Fatal("want an ownership error")
		}
		if n := deleteActions(dyn); n != 0 {
			t.Errorf("issued %d deletes, want 0", n)
		}
	})
}

func TestDeleteNamespaceRemoteZone(t *testing.T) {
	c := &Client{} // remote-zone client: no direct Kubernetes access
	if _, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", uuid.New()); err == nil {
		t.Fatal("want an error for a remote-zone client")
	}
}

// TestEnsureProjectNamespaceLeavesOtherOwners: a stale task for a deleted
// project (old UUID) must not modify a replacement project's namespace, even an
// empty one: no relabel and no ResourceQuota change.
func TestEnsureProjectNamespaceLeavesOtherOwners(t *testing.T) {
	staleUUID, replacementUUID := uuid.New(), uuid.New()
	c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", map[string]string{
		"dc-api/managed":               "true",
		"dc-api.wso2.com/project-uuid": replacementUUID.String(),
	}))
	err := c.EnsureProjectNamespace(context.Background(), "acme", "web", staleUUID, 4, 8, 100, 10)
	var owned *common.NamespaceOwnerError
	if !errors.As(err, &owned) || owned.Owner != replacementUUID.String() {
		t.Fatalf("got err=%v, want a NamespaceOwnerError naming the replacement", err)
	}
	got, _ := dyn.Resource(namespacesGVR).Get(context.Background(), "dc-acme-web", metav1.GetOptions{})
	if l := got.GetLabels()["dc-api.wso2.com/project-uuid"]; l != replacementUUID.String() {
		t.Errorf("owner label changed to %q", l)
	}
	for _, a := range dyn.Actions() {
		if a.GetResource() == resourceQuotaGVR && a.GetVerb() != "get" && a.GetVerb() != "list" {
			t.Errorf("stale task touched the ResourceQuota: %s", a.GetVerb())
		}
	}
	// And the stale task's follow-up delete leaves it alone too.
	if _, err := c.DeleteProjectNamespace(context.Background(), "acme", "web", staleUUID); !errors.As(err, &owned) {
		t.Fatalf("delete with the stale UUID: got %v, want a NamespaceOwnerError", err)
	}
	if n := deleteActions(dyn); n != 0 {
		t.Errorf("issued %d deletes, want 0", n)
	}
}

// TestEnsureProjectNamespaceCreateRace: the namespace doesn't exist at the
// first lookup, then a replacement project creates it before our Create. The
// stale call must see AlreadyExists, check the owner, and leave the
// replacement's ResourceQuota alone.
func TestEnsureProjectNamespaceCreateRace(t *testing.T) {
	staleUUID, replacementUUID := uuid.New(), uuid.New()
	c, dyn := newNamespaceClient(namespaceObj("dc-acme-web", map[string]string{
		"dc-api/managed":               "true",
		"dc-api.wso2.com/project-uuid": replacementUUID.String(),
	}))
	// The first namespace Get happens "before" the replacement's create.
	first := true
	dyn.PrependReactor("get", "namespaces", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if first {
			first = false
			return true, nil, k8serrors.NewNotFound(schema.GroupResource{Resource: "namespaces"}, "dc-acme-web")
		}
		return false, nil, nil
	})
	err := c.EnsureProjectNamespace(context.Background(), "acme", "web", staleUUID, 4, 8, 100, 10)
	var owned *common.NamespaceOwnerError
	if !errors.As(err, &owned) || owned.Owner != replacementUUID.String() {
		t.Fatalf("got err=%v, want a NamespaceOwnerError naming the replacement", err)
	}
	for _, a := range dyn.Actions() {
		if a.GetResource() == resourceQuotaGVR {
			t.Errorf("stale call touched the ResourceQuota: %s", a.GetVerb())
		}
	}
}
