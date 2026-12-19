package harvester

// image_catalog_test.go covers dc-api's VM image catalog on the Harvester
// client: every image operation is confined to the catalog namespace, image
// status comes from Harvester's conditions, and each operation routes through
// the cluster-access seam (c.access) so it works for an agent-only zone.

import (
	"context"
	"errors"
	"testing"

	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers/clusteraccess"
	"github.com/wso2/dc-api/internal/providers/common"
)

// recordingImageAccessor is a synthetic Accessor that serves a seeded image
// list, reports NotFound for Get unless the name is in existing, and records
// every write.
type recordingImageAccessor struct {
	existing map[string]bool

	getCalls int

	createCalls int
	lastCreated *unstructured.Unstructured
	lastCreNS   string
	lastCreGVR  schema.GroupVersionResource

	listCalls  int
	lastListNS string
	listItems  []unstructured.Unstructured

	applyCalls    int
	lastApplied   *unstructured.Unstructured
	lastApplyNS   string
	lastApplyMgr  string
	lastApplyForc bool

	deleteCalls  int
	lastDelNS    string
	lastDelName  string
	deleteResult error
}

var _ clusteraccess.Accessor = (*recordingImageAccessor)(nil)

func (a *recordingImageAccessor) Get(_ context.Context, gvr schema.GroupVersionResource, ns, name string, _ metav1.GetOptions) (*unstructured.Unstructured, error) {
	a.getCalls++
	if a.existing[name] {
		obj := catalogImage(name, name, true)
		return &obj, nil
	}
	return nil, k8serrors.NewNotFound(gvr.GroupResource(), name)
}

func (a *recordingImageAccessor) List(_ context.Context, _ schema.GroupVersionResource, ns string, _ metav1.ListOptions) (*unstructured.UnstructuredList, error) {
	a.listCalls++
	a.lastListNS = ns
	return &unstructured.UnstructuredList{Items: a.listItems}, nil
}

func (a *recordingImageAccessor) Create(_ context.Context, gvr schema.GroupVersionResource, ns string, obj *unstructured.Unstructured, _ metav1.CreateOptions) (*unstructured.Unstructured, error) {
	a.createCalls++
	a.lastCreated = obj
	a.lastCreNS = ns
	a.lastCreGVR = gvr
	return obj, nil
}

func (a *recordingImageAccessor) Apply(_ context.Context, _ schema.GroupVersionResource, ns string, obj *unstructured.Unstructured, fieldManager string, force bool) (*unstructured.Unstructured, error) {
	a.applyCalls++
	a.lastApplied = obj
	a.lastApplyNS = ns
	a.lastApplyMgr = fieldManager
	a.lastApplyForc = force
	return obj, nil
}

func (a *recordingImageAccessor) Update(_ context.Context, _ schema.GroupVersionResource, _ string, obj *unstructured.Unstructured, _ metav1.UpdateOptions) (*unstructured.Unstructured, error) {
	return obj, nil
}

func (a *recordingImageAccessor) Delete(_ context.Context, _ schema.GroupVersionResource, ns, name string, _ metav1.DeleteOptions) error {
	a.deleteCalls++
	a.lastDelNS = ns
	a.lastDelName = name
	return a.deleteResult
}

// catalogImage builds a VirtualMachineImage in the catalog namespace. A ready
// image has the Imported condition and a StorageClass, as Harvester sets them.
func catalogImage(name, displayName string, ready bool) unstructured.Unstructured {
	status := map[string]interface{}{"progress": int64(40)}
	if ready {
		status = map[string]interface{}{
			"progress":         int64(100),
			"storageClassName": "longhorn-" + name,
			"conditions": []interface{}{
				map[string]interface{}{"type": "Imported", "status": "True"},
			},
		}
	}
	return unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "harvesterhci.io/v1beta1",
		"kind":       "VirtualMachineImage",
		"metadata": map[string]interface{}{
			"name": name, "namespace": common.ImageCatalogNamespace,
			"labels": map[string]interface{}{models.ImageCatalogLabel: "catalog-a"},
		},
		"spec":   map[string]interface{}{"displayName": displayName, "url": "https://example.com/" + name + ".img"},
		"status": status,
	}}
}

// ── CreateImage ──────────────────────────────────────────────────────────────

func TestCreateImage_CatalogNamespaceWithCallerName(t *testing.T) {
	rec := &recordingImageAccessor{}
	// A REMOTE client has no dynamic; every op must go through the accessor.
	c := NewRemoteClient(rec, "lk", "zone-1")

	img, err := c.CreateImage(context.Background(), models.CatalogImage{Name: "ubuntu-24-04", DisplayName: "Ubuntu 24.04 LTS", URL: "https://example.com/noble.img"}, "catalog-a")
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	if rec.createCalls != 1 || rec.lastCreGVR != vmImageGVR {
		t.Fatalf("accessor Create calls = %d on %v, want 1 on %v", rec.createCalls, rec.lastCreGVR, vmImageGVR)
	}
	if rec.lastCreNS != "dc-images" {
		t.Errorf("create namespace = %q, want dc-images", rec.lastCreNS)
	}
	if got := rec.lastCreated.GetName(); got != "ubuntu-24-04" {
		t.Errorf("metadata.name = %q, want ubuntu-24-04", got)
	}
	if got := rec.lastCreated.GetLabels()["dc-api/managed"]; got != "true" {
		t.Errorf("dc-api/managed label = %q, want true", got)
	}
	if got := rec.lastCreated.GetLabels()[models.ImageCatalogLabel]; got != "catalog-a" {
		t.Errorf("%s label = %q, want the catalog ID", models.ImageCatalogLabel, got)
	}
	dn, _, _ := unstructured.NestedString(rec.lastCreated.Object, "spec", "displayName")
	url, _, _ := unstructured.NestedString(rec.lastCreated.Object, "spec", "url")
	st, _, _ := unstructured.NestedString(rec.lastCreated.Object, "spec", "sourceType")
	if dn != "Ubuntu 24.04 LTS" || url != "https://example.com/noble.img" || st != "download" {
		t.Errorf("spec = {displayName:%q url:%q sourceType:%q}", dn, url, st)
	}
	if img.ID != "dc-images/ubuntu-24-04" || img.Name != "ubuntu-24-04" || img.Status != models.ImageStatusImporting ||
		img.CatalogID != "catalog-a" || img.URL != "https://example.com/noble.img" {
		t.Errorf("image = %+v, want dc-images/ubuntu-24-04, importing, owned by catalog-a, from noble.img", img)
	}
}

// The agent path creates by server-side apply, which would overwrite an image
// of the same name. CreateImage must refuse instead, and never call Create.
func TestCreateImage_RefusesExistingName(t *testing.T) {
	rec := &recordingImageAccessor{existing: map[string]bool{"ubuntu-24-04": true}}
	c := NewRemoteClient(rec, "lk", "zone-1")

	_, err := c.CreateImage(context.Background(), models.CatalogImage{Name: "ubuntu-24-04", DisplayName: "Ubuntu", URL: "https://example.com/a"}, "catalog-a")
	if !k8serrors.IsAlreadyExists(err) {
		t.Fatalf("CreateImage over an existing name: err = %v, want AlreadyExists", err)
	}
	if rec.createCalls != 0 {
		t.Errorf("accessor Create called %d times, want 0", rec.createCalls)
	}
}

// The Routed decision gates CreateImage per verb and family: with VerbCreate
// routed for images the create goes to the agent, otherwise to Direct.
func TestCreateImage_Routed_TogglesBetweenAgentAndDirect(t *testing.T) {
	newRouted := func(agent, direct clusteraccess.Accessor, allow bool) *clusteraccess.Routed {
		return clusteraccess.NewRouted(direct, func(v clusteraccess.Verb, gvr schema.GroupVersionResource) (clusteraccess.Accessor, bool) {
			if allow && v == clusteraccess.VerbCreate && gvr == vmImageGVR {
				return agent, true
			}
			return nil, false
		})
	}
	for _, tc := range []struct {
		name          string
		allow         bool
		agent, direct int
	}{
		{"on routes to agent", true, 1, 0},
		{"off uses direct", false, 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent := &recordingImageAccessor{}
			direct := &recordingImageAccessor{}
			c := &Client{access: newRouted(agent, direct, tc.allow)}
			if _, err := c.CreateImage(context.Background(), models.CatalogImage{Name: "ubuntu", DisplayName: "Ubuntu", URL: "https://example.com/a"}, "catalog-a"); err != nil {
				t.Fatalf("CreateImage: %v", err)
			}
			if agent.createCalls != tc.agent || direct.createCalls != tc.direct {
				t.Errorf("Create calls agent=%d direct=%d, want %d/%d", agent.createCalls, direct.createCalls, tc.agent, tc.direct)
			}
		})
	}
}

func TestCreateImage_Local_UsesDirect(t *testing.T) {
	dyn := newEmptyFakeDynamic()
	c := &Client{dynamic: dyn, access: clusteraccess.NewDirect(dyn)}

	if _, err := c.CreateImage(context.Background(), models.CatalogImage{Name: "debian-12", DisplayName: "Debian 12", URL: "https://example.com/d.qcow2"}, "catalog-a"); err != nil {
		t.Fatalf("CreateImage (local): %v", err)
	}
	got, err := dyn.Resource(vmImageGVR).Namespace("dc-images").Get(context.Background(), "debian-12", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("image not in the direct store's dc-images namespace: %v", err)
	}
	if dn, _, _ := unstructured.NestedString(got.Object, "spec", "displayName"); dn != "Debian 12" {
		t.Errorf("stored displayName = %q, want Debian 12", dn)
	}
}

// ── ListImages / GetImage / resolveImage ─────────────────────────────────────

func TestListImages_CatalogOnlyWithStatus(t *testing.T) {
	rec := &recordingImageAccessor{listItems: []unstructured.Unstructured{
		catalogImage("ubuntu-24-04", "Ubuntu 24.04 LTS", true),
		catalogImage("debian-12", "Debian 12", false),
	}}
	c := NewRemoteClient(rec, "lk", "zone-1")

	imgs, err := c.ListImages(context.Background())
	if err != nil {
		t.Fatalf("ListImages: %v", err)
	}
	if rec.lastListNS != "dc-images" {
		t.Errorf("list namespace = %q, want dc-images (never all namespaces)", rec.lastListNS)
	}
	if len(imgs) != 2 {
		t.Fatalf("images = %d, want 2", len(imgs))
	}
	if imgs[0].Status != models.ImageStatusReady || imgs[0].Progress != 100 {
		t.Errorf("ubuntu = %+v, want ready at 100%%", imgs[0])
	}
	if imgs[0].CatalogID != "catalog-a" || imgs[0].URL != "https://example.com/ubuntu-24-04.img" {
		t.Errorf("ubuntu owner/source = %q %q, want catalog-a and its URL", imgs[0].CatalogID, imgs[0].URL)
	}
	if imgs[1].Status != models.ImageStatusImporting || imgs[1].Progress != 40 {
		t.Errorf("debian = %+v, want importing at 40%%", imgs[1])
	}
}

func TestImageStatus(t *testing.T) {
	cond := func(typ, status string) interface{} {
		return map[string]interface{}{"type": typ, "status": status}
	}
	for _, tc := range []struct {
		name   string
		status map[string]interface{}
		want   string
	}{
		{"no status yet", nil, models.ImageStatusImporting},
		{"imported with storage class", map[string]interface{}{
			"storageClassName": "sc", "conditions": []interface{}{cond("Imported", "True")},
		}, models.ImageStatusReady},
		{"imported but no storage class yet", map[string]interface{}{
			"conditions": []interface{}{cond("Imported", "True")},
		}, models.ImageStatusImporting},
		{"still downloading", map[string]interface{}{
			"storageClassName": "sc", "conditions": []interface{}{cond("Imported", "Unknown")},
		}, models.ImageStatusImporting},
		{"retry limit exceeded", map[string]interface{}{
			"conditions": []interface{}{cond("Imported", "False"), cond("RetryLimitExceeded", "True")},
		}, models.ImageStatusFailed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			obj := &unstructured.Unstructured{Object: map[string]interface{}{}}
			if tc.status != nil {
				obj.Object["status"] = tc.status
			}
			if got := imageStatus(obj); got != tc.want {
				t.Errorf("imageStatus = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGetImage_MatchesIDNameOrDisplayName(t *testing.T) {
	rec := &recordingImageAccessor{listItems: []unstructured.Unstructured{
		catalogImage("ubuntu-24-04", "Ubuntu 24.04 LTS", true),
	}}
	c := NewRemoteClient(rec, "lk", "zone-1")
	for _, ref := range []string{"dc-images/ubuntu-24-04", "ubuntu-24-04", "Ubuntu 24.04 LTS"} {
		img, err := c.GetImage(context.Background(), ref)
		if err != nil {
			t.Fatalf("GetImage(%q): %v", ref, err)
		}
		if img.ID != "dc-images/ubuntu-24-04" {
			t.Errorf("GetImage(%q).ID = %q, want dc-images/ubuntu-24-04", ref, img.ID)
		}
	}
}

// An exact ID or name beats a display name: an image whose display name
// equals another image's name must not shadow it, whatever the list order.
func TestGetImage_NamePreferredOverDisplayName(t *testing.T) {
	rec := &recordingImageAccessor{listItems: []unstructured.Unstructured{
		catalogImage("custom-ubuntu", "ubuntu-24-04", true), // sorts first
		catalogImage("ubuntu-24-04", "Ubuntu 24.04 LTS", true),
	}}
	c := NewRemoteClient(rec, "lk", "zone-1")
	for _, ref := range []string{"ubuntu-24-04", "dc-images/ubuntu-24-04"} {
		img, err := c.GetImage(context.Background(), ref)
		if err != nil || img.ID != "dc-images/ubuntu-24-04" {
			t.Errorf("GetImage(%q) = %+v, %v; want dc-images/ubuntu-24-04", ref, img, err)
		}
	}
	// The display name still works when no name matches.
	if img, err := c.GetImage(context.Background(), "Ubuntu 24.04 LTS"); err != nil || img.Name != "ubuntu-24-04" {
		t.Errorf("GetImage(display name) = %+v, %v", img, err)
	}
}

// An ID in another namespace is never a catalog image, even if an image of
// the same name exists in the catalog. It is refused without listing.
func TestGetImage_RefusesOtherNamespaces(t *testing.T) {
	rec := &recordingImageAccessor{listItems: []unstructured.Unstructured{
		catalogImage("ubuntu-24-04", "Ubuntu 24.04 LTS", true),
	}}
	c := NewRemoteClient(rec, "lk", "zone-1")
	for _, ref := range []string{"default/ubuntu-24-04", "images/ubuntu-24-04", "kube-system/x"} {
		_, err := c.GetImage(context.Background(), ref)
		var nf *common.NotFoundError
		if !errors.As(err, &nf) {
			t.Errorf("GetImage(%q): err = %v, want *NotFoundError", ref, err)
		}
	}
	if rec.listCalls != 0 {
		t.Errorf("accessor List called %d times for out-of-catalog IDs, want 0", rec.listCalls)
	}
}

func TestResolveImage_ReadyCatalogImage(t *testing.T) {
	rec := &recordingImageAccessor{listItems: []unstructured.Unstructured{
		catalogImage("ubuntu-22-04", "Ubuntu 22.04 LTS", true),
	}}
	// REMOTE client: the lookup must route through the seam (c.dynamic is nil).
	c := NewRemoteClient(rec, "lk", "zone-1")

	id, sc, err := c.resolveImage(context.Background(), "Ubuntu 22.04 LTS")
	if err != nil {
		t.Fatalf("resolveImage: %v", err)
	}
	if id != "dc-images/ubuntu-22-04" || sc != "longhorn-ubuntu-22-04" {
		t.Errorf("resolveImage = (%q, %q), want (dc-images/ubuntu-22-04, longhorn-ubuntu-22-04)", id, sc)
	}
	if rec.lastListNS != "dc-images" {
		t.Errorf("resolveImage list namespace = %q, want dc-images", rec.lastListNS)
	}
}

func TestResolveImage_NotReady(t *testing.T) {
	rec := &recordingImageAccessor{listItems: []unstructured.Unstructured{
		catalogImage("debian-12", "Debian 12", false),
	}}
	c := NewRemoteClient(rec, "lk", "zone-1")
	if _, _, err := c.resolveImage(context.Background(), "debian-12"); !errors.Is(err, common.ErrImageNotReady) {
		t.Fatalf("resolveImage of an importing image: err = %v, want ErrImageNotReady", err)
	}
}

func TestResolveImage_NotFound(t *testing.T) {
	c := NewRemoteClient(&recordingImageAccessor{}, "lk", "zone-1")
	_, _, err := c.resolveImage(context.Background(), "missing")
	var nf *common.NotFoundError
	if !errors.As(err, &nf) {
		t.Fatalf("resolveImage of a missing image: err = %v, want *NotFoundError", err)
	}
}

// ── UpdateImage / DeleteImage ────────────────────────────────────────────────

// UpdateImage applies only spec.displayName, under its own field manager, so
// it can never prune the URL or labels the create set.
func TestUpdateImage_AppliesDisplayNameOnly(t *testing.T) {
	rec := &recordingImageAccessor{existing: map[string]bool{"ubuntu-24-04": true}}
	c := NewRemoteClient(rec, "lk", "zone-1")

	if _, err := c.UpdateImage(context.Background(), "ubuntu-24-04", "Ubuntu 24.04"); err != nil {
		t.Fatalf("UpdateImage: %v", err)
	}
	if rec.applyCalls != 1 || rec.lastApplyNS != "dc-images" {
		t.Fatalf("Apply calls = %d in %q, want 1 in dc-images", rec.applyCalls, rec.lastApplyNS)
	}
	if rec.lastApplyMgr != imageDisplayNameManager || !rec.lastApplyForc {
		t.Errorf("Apply manager=%q force=%v, want %q forced", rec.lastApplyMgr, rec.lastApplyForc, imageDisplayNameManager)
	}
	spec, _, _ := unstructured.NestedMap(rec.lastApplied.Object, "spec")
	if len(spec) != 1 || spec["displayName"] != "Ubuntu 24.04" {
		t.Errorf("applied spec = %v, want only displayName", spec)
	}
}

func TestUpdateImage_NotFound(t *testing.T) {
	rec := &recordingImageAccessor{}
	c := NewRemoteClient(rec, "lk", "zone-1")
	_, err := c.UpdateImage(context.Background(), "missing", "x")
	var nf *common.NotFoundError
	if !errors.As(err, &nf) {
		t.Fatalf("UpdateImage of a missing image: err = %v, want *NotFoundError", err)
	}
	if rec.applyCalls != 0 {
		t.Errorf("Apply called %d times for a missing image, want 0", rec.applyCalls)
	}
}

func TestDeleteImage(t *testing.T) {
	t.Run("deletes in the catalog namespace", func(t *testing.T) {
		rec := &recordingImageAccessor{}
		c := NewRemoteClient(rec, "lk", "zone-1")
		if err := c.DeleteImage(context.Background(), "debian-12"); err != nil {
			t.Fatalf("DeleteImage: %v", err)
		}
		if rec.lastDelNS != "dc-images" || rec.lastDelName != "debian-12" {
			t.Errorf("deleted %s/%s, want dc-images/debian-12", rec.lastDelNS, rec.lastDelName)
		}
	})
	t.Run("missing image is NotFoundError", func(t *testing.T) {
		rec := &recordingImageAccessor{deleteResult: k8serrors.NewNotFound(vmImageGVR.GroupResource(), "x")}
		c := NewRemoteClient(rec, "lk", "zone-1")
		var nf *common.NotFoundError
		if err := c.DeleteImage(context.Background(), "x"); !errors.As(err, &nf) {
			t.Errorf("err = %v, want *NotFoundError", err)
		}
	})
	t.Run("refusal is returned as is", func(t *testing.T) {
		refusal := k8serrors.NewInvalid(schema.GroupKind{Group: "harvesterhci.io", Kind: "VirtualMachineImage"}, "x", nil)
		rec := &recordingImageAccessor{deleteResult: refusal}
		c := NewRemoteClient(rec, "lk", "zone-1")
		if err := c.DeleteImage(context.Background(), "x"); !k8serrors.IsInvalid(err) {
			t.Errorf("err = %v, want the Invalid refusal", err)
		}
	})
}
