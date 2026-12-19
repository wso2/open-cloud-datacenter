package imagecatalog

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/rs/zerolog"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
)

// fakeZone is one zone's Harvester image namespace. The embedded nil
// ComputeProvider makes any non-image method panic.
type fakeZone struct {
	providers.ComputeProvider
	images    map[string]*models.Image
	inUse     map[string]bool // DeleteImage refuses these
	createErr error
	listErr   error

	creates, updates, deletes int
}

func newFakeZone(imgs ...*models.Image) *fakeZone {
	z := &fakeZone{images: map[string]*models.Image{}, inUse: map[string]bool{}}
	for _, img := range imgs {
		z.images[img.Name] = img
	}
	return z
}

// testCatalogID is the catalog the test Syncers belong to.
const testCatalogID = "catalog-a"

// ours is a zone copy of c that this catalog created.
func ours(c models.CatalogImage, status string) *models.Image {
	return &models.Image{Name: c.Name, DisplayName: c.DisplayName, URL: c.URL, Status: status, CatalogID: testCatalogID}
}

// theirs is a zone copy of c that another deployment's catalog created.
func theirs(c models.CatalogImage, status string) *models.Image {
	img := ours(c, status)
	img.CatalogID = "catalog-b"
	return img
}

func (z *fakeZone) ListImages(context.Context) ([]*models.Image, error) {
	if z.listErr != nil {
		return nil, z.listErr
	}
	var out []*models.Image
	for _, img := range z.images {
		cp := *img
		out = append(out, &cp)
	}
	return out, nil
}

func (z *fakeZone) CreateImage(_ context.Context, c models.CatalogImage, catalogID string) error {
	z.creates++
	if z.createErr != nil {
		return z.createErr
	}
	if _, ok := z.images[c.Name]; ok {
		return k8serrors.NewAlreadyExists(schema.GroupResource{Group: "harvesterhci.io", Resource: "virtualmachineimages"}, c.Name)
	}
	z.images[c.Name] = &models.Image{Name: c.Name, DisplayName: c.DisplayName, URL: c.URL, Status: models.ImageStatusImporting, CatalogID: catalogID}
	return nil
}

func (z *fakeZone) UpdateImage(_ context.Context, name, displayName string) error {
	z.updates++
	z.images[name].DisplayName = displayName
	return nil
}

func (z *fakeZone) DeleteImage(_ context.Context, name string) error {
	z.deletes++
	if z.inUse[name] {
		return k8serrors.NewInvalid(schema.GroupKind{Group: "harvesterhci.io", Kind: "VirtualMachineImage"}, name, nil)
	}
	delete(z.images, name)
	return nil
}

type fakeStore struct{ images []models.CatalogImage }

func (s *fakeStore) ListCatalogImages(context.Context) ([]models.CatalogImage, error) {
	return s.images, nil
}

func (s *fakeStore) ImageCatalogID(context.Context) (string, error) { return testCatalogID, nil }

type resolverFunc func(region, zone string) (*providers.ProviderSet, error)

func (f resolverFunc) For(region, zone string) (*providers.ProviderSet, error) {
	return f(region, zone)
}

// newTestSyncer wires a Syncer over the given zones, keyed by zone name.
func newTestSyncer(store Store, zones map[string]*fakeZone) *Syncer {
	resolve := resolverFunc(func(_, zone string) (*providers.ProviderSet, error) {
		z, ok := zones[zone]
		if !ok {
			return nil, errors.New("unknown zone")
		}
		return &providers.ProviderSet{Compute: z}, nil
	})
	list := func(context.Context) ([]Zone, error) {
		var out []Zone
		for name := range zones {
			out = append(out, Zone{Region: "lk", Zone: name})
		}
		return out, nil
	}
	return NewSyncer(store, resolve, list, zerolog.Nop())
}

var (
	ubuntu = models.CatalogImage{Name: "ubuntu-24-04", DisplayName: "Ubuntu 24.04 LTS", URL: "https://example.com/noble.img"}
	debian = models.CatalogImage{Name: "debian-12", DisplayName: "Debian 12", URL: "https://example.com/debian.qcow2"}
)

// A new zone gets every catalog image; an existing zone gets only what it
// lacks.
func TestSyncer_DownloadsMissingImagesInEveryZone(t *testing.T) {
	newZone := newFakeZone()
	oldZone := newFakeZone(ours(ubuntu, models.ImageStatusReady))
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu, debian}},
		map[string]*fakeZone{"zone-1": oldZone, "zone-2": newZone})

	s.Pass(context.Background())

	for _, n := range []string{"ubuntu-24-04", "debian-12"} {
		if newZone.images[n] == nil {
			t.Errorf("new zone is missing %s", n)
		}
	}
	if oldZone.creates != 1 || oldZone.images["debian-12"] == nil {
		t.Errorf("existing zone: %d creates, want only debian-12", oldZone.creates)
	}

	// A second pass with everything in place does nothing.
	s.Pass(context.Background())
	if newZone.creates != 2 || oldZone.creates != 1 {
		t.Errorf("second pass created again: new=%d old=%d", newZone.creates, oldZone.creates)
	}
}

// An image deleted on the Harvester side comes back.
func TestSyncer_RestoresAnImageDeletedInTheZone(t *testing.T) {
	zone := newFakeZone()
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": zone})
	s.Pass(context.Background())
	delete(zone.images, "ubuntu-24-04")
	s.Pass(context.Background())
	if zone.images["ubuntu-24-04"] == nil || zone.creates != 2 {
		t.Errorf("image not restored: creates=%d", zone.creates)
	}
}

func TestSyncer_CorrectsDisplayName(t *testing.T) {
	renamed := ours(ubuntu, models.ImageStatusReady)
	renamed.DisplayName = "Ubuntu 24.04"
	zone := newFakeZone(renamed)
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": zone})
	s.Pass(context.Background())
	if zone.images["ubuntu-24-04"].DisplayName != "Ubuntu 24.04 LTS" || zone.updates != 1 {
		t.Errorf("display name = %q after %d updates", zone.images["ubuntu-24-04"].DisplayName, zone.updates)
	}
}

// An image that left the catalog is deleted once no disk uses it; until then
// every pass retries. Images this catalog did not create are never touched:
// not ones made by hand, not another deployment's.
func TestSyncer_RemovesImagesThatLeftTheCatalog(t *testing.T) {
	rocky := models.CatalogImage{Name: "rocky-9", DisplayName: "Rocky 9", URL: "https://example.com/rocky.qcow2"}
	zone := newFakeZone(
		ours(ubuntu, models.ImageStatusReady),
		ours(debian, models.ImageStatusReady),
		theirs(rocky, models.ImageStatusImporting),
		&models.Image{Name: "hand-made", DisplayName: "Hand made", Status: models.ImageStatusReady},
	)
	zone.inUse["debian-12"] = true
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": zone})

	s.Pass(context.Background())
	if zone.images["debian-12"] == nil {
		t.Fatal("deleted an image still in use")
	}
	if zone.images["hand-made"] == nil {
		t.Fatal("deleted an image dc-api did not create")
	}
	if zone.images["rocky-9"] == nil {
		t.Fatal("deleted another catalog's image")
	}

	zone.inUse["debian-12"] = false
	s.Pass(context.Background())
	if zone.images["debian-12"] != nil {
		t.Error("image that left the catalog not removed once free")
	}
	if zone.images["ubuntu-24-04"] == nil {
		t.Error("removed a catalog image")
	}
}

// A failed download is retried after the back-off, by deleting the image so
// the next pass downloads it again.
func TestSyncer_RetriesFailedDownloadAfterBackoff(t *testing.T) {
	zone := newFakeZone(ours(ubuntu, models.ImageStatusFailed))
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": zone})
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	s.Pass(context.Background()) // first seen failed: start the clock
	now = now.Add(DefaultFailedRetry / 2)
	s.Pass(context.Background())
	if zone.deletes != 0 {
		t.Fatalf("retried before the back-off: %d deletes", zone.deletes)
	}

	now = now.Add(DefaultFailedRetry)
	s.Pass(context.Background()) // deletes the failed copy
	if zone.images["ubuntu-24-04"] != nil {
		t.Fatal("failed image not deleted after the back-off")
	}
	s.Pass(context.Background()) // downloads it again
	if img := zone.images["ubuntu-24-04"]; img == nil || img.Status != models.ImageStatusImporting {
		t.Errorf("failed image not downloaded again: %+v", img)
	}
}

// A failed copy that disappears (deleted by hand, or a delete whose reply was
// lost) is downloaded again, and the new copy gets the full back-off if it
// fails too: the old copy's timer must not carry over and delete it at once.
func TestSyncer_NewCopyGetsItsOwnBackoff(t *testing.T) {
	zone := newFakeZone(ours(ubuntu, models.ImageStatusFailed))
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": zone})
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }

	s.Pass(context.Background()) // first seen failed: start the clock
	delete(zone.images, "ubuntu-24-04")
	now = now.Add(DefaultFailedRetry)
	s.Pass(context.Background()) // missing: downloads a new copy
	zone.images["ubuntu-24-04"].Status = models.ImageStatusFailed
	s.Pass(context.Background()) // the new copy failed: start a new clock
	if zone.deletes != 0 || zone.images["ubuntu-24-04"] == nil {
		t.Fatalf("new copy deleted on its first failure (%d deletes); want the full back-off", zone.deletes)
	}
}

// An unreachable zone is skipped; the others still sync.
func TestSyncer_UnreachableZoneDoesNotBlockOthers(t *testing.T) {
	down := newFakeZone()
	down.listErr = errors.New("no live agent session for the zone")
	up := newFakeZone()
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": down, "zone-2": up})
	s.Pass(context.Background())
	if up.images["ubuntu-24-04"] == nil {
		t.Error("reachable zone not synced")
	}
	if down.creates != 0 {
		t.Error("tried to write to an unreachable zone")
	}
}

// An admin removed an image and added it back under the same name with a new
// source. The zone's old copy is replaced once no disk uses it, never kept as
// if it were the new image.
func TestSyncer_ReplacesCopyFromOldSource(t *testing.T) {
	old := ours(ubuntu, models.ImageStatusReady)
	old.URL = "https://example.com/old-noble.img"
	zone := newFakeZone(old)
	zone.inUse["ubuntu-24-04"] = true
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu}}, map[string]*fakeZone{"zone-1": zone})

	s.Pass(context.Background())
	if zone.images["ubuntu-24-04"].URL != old.URL {
		t.Fatal("replaced a copy a disk still uses")
	}

	zone.inUse["ubuntu-24-04"] = false
	s.Pass(context.Background()) // deletes the old copy
	s.Pass(context.Background()) // downloads from the new source
	if img := zone.images["ubuntu-24-04"]; img == nil || img.URL != ubuntu.URL {
		t.Errorf("zone copy = %+v, want one from %s", img, ubuntu.URL)
	}
}

// Two deployments with separate databases share a Harvester cluster. Each
// leaves the other's images alone; an image of the same name and source made
// by the other serves both, and is neither re-created nor renamed.
func TestSyncer_SharesAZoneWithAnotherCatalog(t *testing.T) {
	shared := theirs(ubuntu, models.ImageStatusReady)
	shared.DisplayName = "Ubuntu 24.04 (theirs)"
	otherSource := theirs(debian, models.ImageStatusReady)
	otherSource.URL = "https://mirror.example.com/debian.qcow2"
	zone := newFakeZone(shared, otherSource)
	s := newTestSyncer(&fakeStore{images: []models.CatalogImage{ubuntu, debian}}, map[string]*fakeZone{"zone-1": zone})

	s.Pass(context.Background())
	s.Pass(context.Background())
	if zone.creates != 0 || zone.updates != 0 || zone.deletes != 0 {
		t.Errorf("touched another catalog's images: creates=%d updates=%d deletes=%d", zone.creates, zone.updates, zone.deletes)
	}
	statuses := ZoneStatuses(context.Background(), resolverFunc(func(_, _ string) (*providers.ProviderSet, error) {
		return &providers.ProviderSet{Compute: zone}, nil
	}), []Zone{{"lk", "zone-1"}}, []models.CatalogImage{ubuntu, debian})
	if got := statuses["ubuntu-24-04"][0].Status; got != models.ImageStatusReady {
		t.Errorf("shared copy with the same source: status %q, want ready", got)
	}
	if got := statuses["debian-12"][0].Status; got != models.ImageStatusPending {
		t.Errorf("foreign copy from another source: status %q, want pending", got)
	}
}

func TestSyncer_KickNeverBlocks(t *testing.T) {
	s := newTestSyncer(&fakeStore{}, map[string]*fakeZone{})
	for i := 0; i < 5; i++ {
		s.Kick()
	}
	if len(s.kick) != 1 {
		t.Errorf("pending kicks = %d, want them folded into 1", len(s.kick))
	}
}

func TestZoneStatuses(t *testing.T) {
	ready := newFakeZone(ours(ubuntu, models.ImageStatusReady))
	down := newFakeZone()
	down.listErr = errors.New("unreachable")
	resolve := resolverFunc(func(_, zone string) (*providers.ProviderSet, error) {
		if zone == "zone-1" {
			return &providers.ProviderSet{Compute: ready}, nil
		}
		return &providers.ProviderSet{Compute: down}, nil
	})
	got := ZoneStatuses(context.Background(), resolve,
		[]Zone{{"lk", "zone-1"}, {"lk", "zone-2"}}, []models.CatalogImage{ubuntu, debian})
	want := map[string][]string{
		"ubuntu-24-04": {"ready", "unknown"},
		"debian-12":    {"pending", "unknown"},
	}
	for name, statuses := range want {
		for i, st := range statuses {
			if got[name][i].Status != st {
				t.Errorf("%s in zone %d = %q, want %q", name, i+1, got[name][i].Status, st)
			}
		}
	}
}

func TestZonesFrom(t *testing.T) {
	known := func(context.Context) ([]Zone, error) {
		return []Zone{{"us", "zone-1"}, {"lk", "zone-1"}, {"eu", "zone-1"}}, nil
	}
	got, err := ZonesFrom("lk", "zone-1", known)(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []Zone{{"lk", "zone-1"}, {"eu", "zone-1"}, {"us", "zone-1"}}
	if len(got) != len(want) {
		t.Fatalf("zones = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("zones = %v, want %v (local first, no duplicates)", got, want)
			break
		}
	}

	failing := func(context.Context) ([]Zone, error) { return nil, errors.New("db down") }
	got, err = ZonesFrom("lk", "zone-1", failing)(context.Background())
	if err == nil || len(got) != 1 || got[0] != (Zone{"lk", "zone-1"}) {
		t.Errorf("on a catalog error: zones=%v err=%v, want the local zone and the error", got, err)
	}
}
