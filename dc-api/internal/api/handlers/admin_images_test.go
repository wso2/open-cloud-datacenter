package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/rs/zerolog"

	"github.com/wso2/dc-api/internal/agentgw"
	"github.com/wso2/dc-api/internal/api/middleware"
	"github.com/wso2/dc-api/internal/db"
	"github.com/wso2/dc-api/internal/imagecatalog"
	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
)

// fakeCatalogStore is an in-memory image catalog.
type fakeCatalogStore struct {
	images map[string]models.CatalogImage
	err    error
}

func newFakeCatalogStore(imgs ...models.CatalogImage) *fakeCatalogStore {
	s := &fakeCatalogStore{images: map[string]models.CatalogImage{}}
	for _, img := range imgs {
		s.images[img.Name] = img
	}
	return s
}

func (s *fakeCatalogStore) ListCatalogImages(context.Context) ([]models.CatalogImage, error) {
	if s.err != nil {
		return nil, s.err
	}
	var out []models.CatalogImage
	for _, img := range s.images {
		out = append(out, img)
	}
	return out, nil
}

func (s *fakeCatalogStore) GetCatalogImage(_ context.Context, ref string) (*models.CatalogImage, error) {
	if s.err != nil {
		return nil, s.err
	}
	// Like the database: an exact name beats a display name.
	if img, ok := s.images[strings.TrimPrefix(ref, models.ImageCatalogNamespace+"/")]; ok {
		return &img, nil
	}
	for _, img := range s.images {
		if img.DisplayName == ref {
			return &img, nil
		}
	}
	return nil, db.ErrCatalogImageNotFound
}

func (s *fakeCatalogStore) CreateCatalogImage(_ context.Context, img models.CatalogImage) (*models.CatalogImage, error) {
	for _, have := range s.images {
		if have.Name == img.Name || have.DisplayName == img.DisplayName {
			return nil, db.ErrCatalogImageExists
		}
	}
	s.images[img.Name] = img
	return &img, nil
}

func (s *fakeCatalogStore) UpdateCatalogImageDisplayName(_ context.Context, name, displayName string) (*models.CatalogImage, error) {
	img, ok := s.images[name]
	if !ok {
		return nil, db.ErrCatalogImageNotFound
	}
	img.DisplayName = displayName
	s.images[name] = img
	return &img, nil
}

func (s *fakeCatalogStore) DeleteCatalogImage(_ context.Context, name string) error {
	if _, ok := s.images[name]; !ok {
		return db.ErrCatalogImageNotFound
	}
	delete(s.images, name)
	return nil
}

// fakeZoneImages implements the image half of providers.ComputeProvider for
// one zone. The embedded nil interface makes any other method panic.
type fakeZoneImages struct {
	providers.ComputeProvider
	images  map[string]*models.Image
	listErr error
}

func (f *fakeZoneImages) ListImages(context.Context) ([]*models.Image, error) {
	if f.listErr != nil {
		return nil, f.listErr
	}
	var out []*models.Image
	for _, img := range f.images {
		out = append(out, img)
	}
	return out, nil
}

// GetImage takes the full ID lookupReadyImage passes, or a bare name.
func (f *fakeZoneImages) GetImage(_ context.Context, ref string) (*models.Image, error) {
	if f.listErr != nil {
		return nil, f.listErr
	}
	if img, ok := f.images[strings.TrimPrefix(ref, models.ImageCatalogNamespace+"/")]; ok {
		return img, nil
	}
	return nil, &providers.NotFoundError{Kind: "image", Name: ref}
}

// zoneCopy is a zone's copy of a catalog image, from the catalog's source.
func zoneCopy(c models.CatalogImage, status string, progress int) *models.Image {
	return &models.Image{
		ID: models.ImageCatalogNamespace + "/" + c.Name, Name: c.Name, DisplayName: c.DisplayName,
		URL: c.URL, Status: status, Progress: progress,
	}
}

// resolverFunc adapts a function to providers.Resolver.
type resolverFunc func(region, zone string) (*providers.ProviderSet, error)

func (f resolverFunc) For(region, zone string) (*providers.ProviderSet, error) {
	return f(region, zone)
}

func staticZones(zones ...imagecatalog.Zone) func(context.Context) ([]imagecatalog.Zone, error) {
	return func(context.Context) ([]imagecatalog.Zone, error) { return zones, nil }
}

// adminImgRequest builds an /v1/admin/images request, with the image path
// param when image is set.
func adminImgRequest(method, image, body string, admin bool) *http.Request {
	path := "/v1/admin/images"
	if image != "" {
		path += "/" + image
	}
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rctx := chi.NewRouteContext()
	if image != "" {
		rctx.URLParams.Add("image", image)
	}
	ctx := context.WithValue(req.Context(), chi.RouteCtxKey, rctx)
	if admin {
		ctx = context.WithValue(ctx, middleware.ContextKeyIsAdmin, true)
	}
	return req.WithContext(ctx)
}

var ubuntu = models.CatalogImage{Name: "ubuntu-24-04", DisplayName: "Ubuntu 24.04 LTS", URL: "https://example.com/noble.img"}

const validCreateBody = `{"name":"debian-12","display_name":"Debian 12","url":"https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2"}`

func newTestAdminImages(store *fakeCatalogStore, kicks *int) *AdminImageHandler {
	resolve := resolverFunc(func(string, string) (*providers.ProviderSet, error) {
		return &providers.ProviderSet{Compute: &fakeZoneImages{}}, nil
	})
	return NewAdminImageHandler(store, resolve, staticZones(), func() { *kicks++ }, zerolog.Nop())
}

func TestAdminImages_NonAdminForbidden(t *testing.T) {
	store := newFakeCatalogStore(ubuntu)
	kicks := 0
	h := newTestAdminImages(store, &kicks)
	for _, tc := range []struct {
		name    string
		handler http.HandlerFunc
		req     *http.Request
	}{
		{"list", h.List, adminImgRequest(http.MethodGet, "", "", false)},
		{"create", h.Create, adminImgRequest(http.MethodPost, "", validCreateBody, false)},
		{"update", h.Update, adminImgRequest(http.MethodPatch, "ubuntu-24-04", `{"display_name":"x"}`, false)},
		{"delete", h.Delete, adminImgRequest(http.MethodDelete, "ubuntu-24-04", "", false)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			tc.handler(rr, tc.req)
			if rr.Code != http.StatusForbidden {
				t.Errorf("status = %d, want 403", rr.Code)
			}
		})
	}
	if len(store.images) != 1 || store.images["ubuntu-24-04"].DisplayName != "Ubuntu 24.04 LTS" || kicks != 0 {
		t.Errorf("a non-admin changed the catalog: %v (kicks %d)", store.images, kicks)
	}
}

func TestAdminImages_CreateUpdateDelete(t *testing.T) {
	store := newFakeCatalogStore(ubuntu)
	kicks := 0
	h := newTestAdminImages(store, &kicks)

	rr := httptest.NewRecorder()
	h.Create(rr, adminImgRequest(http.MethodPost, "", validCreateBody, true))
	if rr.Code != http.StatusAccepted || store.images["debian-12"].DisplayName != "Debian 12" {
		t.Fatalf("create: status %d body %s; catalog %v", rr.Code, rr.Body, store.images)
	}

	rr = httptest.NewRecorder()
	h.Update(rr, adminImgRequest(http.MethodPatch, "debian-12", `{"display_name":"Debian 12 (bookworm)"}`, true))
	if rr.Code != http.StatusOK || store.images["debian-12"].DisplayName != "Debian 12 (bookworm)" {
		t.Fatalf("update: status %d body %s", rr.Code, rr.Body)
	}

	rr = httptest.NewRecorder()
	h.Delete(rr, adminImgRequest(http.MethodDelete, "debian-12", "", true))
	if rr.Code != http.StatusAccepted {
		t.Fatalf("delete: status %d, want 202", rr.Code)
	}
	if _, ok := store.images["debian-12"]; ok {
		t.Error("delete left the image in the catalog")
	}
	if kicks != 3 {
		t.Errorf("sync kicks = %d, want one per change (3)", kicks)
	}
}

func TestAdminImages_CreateValidation(t *testing.T) {
	for _, tc := range []struct {
		name, body, wantMsg string
	}{
		{"missing name", `{"display_name":"U","url":"https://x/y.img"}`, "name is required"},
		{"name not a DNS label", `{"name":"Ubuntu_24","display_name":"U","url":"https://x/y.img"}`, "DNS label"},
		{"missing display name", `{"name":"u","display_name":" ","url":"https://x/y.img"}`, "display_name is required"},
		{"display name too long", `{"name":"u","display_name":"` + strings.Repeat("a", 129) + `","url":"https://x/y.img"}`, "at most 128"},
		{"display name too long in characters", `{"name":"u","display_name":"` + strings.Repeat("界", 129) + `","url":"https://x/y.img"}`, "at most 128"},
		{"display name with a slash", `{"name":"u","display_name":"Ubuntu / minimal","url":"https://x/y.img"}`, "must not contain '/'"},
		{"missing url", `{"name":"u","display_name":"U"}`, "url is required"},
		{"file url", `{"name":"u","display_name":"U","url":"file:///etc/passwd"}`, "http or https"},
		{"relative url", `{"name":"u","display_name":"U","url":"/y.img"}`, "http or https"},
		{"bad json", `{`, "invalid JSON"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newFakeCatalogStore()
			kicks := 0
			h := newTestAdminImages(store, &kicks)
			rr := httptest.NewRecorder()
			h.Create(rr, adminImgRequest(http.MethodPost, "", tc.body, true))
			if rr.Code != http.StatusBadRequest || !strings.Contains(rr.Body.String(), tc.wantMsg) {
				t.Errorf("status %d body %s, want 400 mentioning %q", rr.Code, rr.Body, tc.wantMsg)
			}
			if len(store.images) != 0 || kicks != 0 {
				t.Errorf("invalid request changed the catalog: %v", store.images)
			}
		})
	}
}

// The limit counts characters, not bytes: 128 three-byte characters fit.
func TestAdminImages_DisplayNameLimitCountsCharacters(t *testing.T) {
	kicks := 0
	h := newTestAdminImages(newFakeCatalogStore(), &kicks)
	rr := httptest.NewRecorder()
	h.Create(rr, adminImgRequest(http.MethodPost, "", `{"name":"u","display_name":"`+strings.Repeat("界", 128)+`","url":"https://x/y.img"}`, true))
	if rr.Code != http.StatusAccepted {
		t.Errorf("status = %d, want 202; body %s", rr.Code, rr.Body)
	}
}

func TestAdminImages_StoreErrors(t *testing.T) {
	kicks := 0
	h := newTestAdminImages(newFakeCatalogStore(ubuntu), &kicks)
	for _, tc := range []struct {
		name     string
		call     func(rr *httptest.ResponseRecorder)
		wantCode int
	}{
		{"create a duplicate name", func(rr *httptest.ResponseRecorder) {
			h.Create(rr, adminImgRequest(http.MethodPost, "", `{"name":"ubuntu-24-04","display_name":"Other","url":"https://x/y.img"}`, true))
		}, http.StatusConflict},
		{"create a duplicate display name", func(rr *httptest.ResponseRecorder) {
			h.Create(rr, adminImgRequest(http.MethodPost, "", `{"name":"other","display_name":"Ubuntu 24.04 LTS","url":"https://x/y.img"}`, true))
		}, http.StatusConflict},
		{"update a missing image", func(rr *httptest.ResponseRecorder) {
			h.Update(rr, adminImgRequest(http.MethodPatch, "missing", `{"display_name":"X"}`, true))
		}, http.StatusNotFound},
		{"delete a missing image", func(rr *httptest.ResponseRecorder) {
			h.Delete(rr, adminImgRequest(http.MethodDelete, "missing", "", true))
		}, http.StatusNotFound},
		{"delete with an invalid name", func(rr *httptest.ResponseRecorder) {
			h.Delete(rr, adminImgRequest(http.MethodDelete, "Not_A_Name", "", true))
		}, http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			tc.call(rr)
			if rr.Code != tc.wantCode {
				t.Errorf("status = %d, want %d; body %s", rr.Code, tc.wantCode, rr.Body)
			}
		})
	}
	if kicks != 0 {
		t.Errorf("failed changes kicked the sync %d times", kicks)
	}
}

// The admin list shows each image's state in every zone: ready, still
// downloading, not there yet, or unknown when the zone can't be read.
var debian = models.CatalogImage{Name: "debian-12", DisplayName: "Debian 12", URL: "https://example.com/debian.qcow2"}

func TestAdminImages_ListShowsZoneStatus(t *testing.T) {
	store := newFakeCatalogStore(ubuntu, debian)
	zone1 := &fakeZoneImages{images: map[string]*models.Image{
		"ubuntu-24-04": zoneCopy(ubuntu, models.ImageStatusReady, 100),
		"debian-12":    zoneCopy(debian, models.ImageStatusImporting, 30),
	}}
	zone2 := &fakeZoneImages{images: map[string]*models.Image{}}
	zone3 := &fakeZoneImages{listErr: errors.New("no live agent session for the zone")}
	resolve := resolverFunc(func(_, zone string) (*providers.ProviderSet, error) {
		switch zone {
		case "zone-1":
			return &providers.ProviderSet{Compute: zone1}, nil
		case "zone-2":
			return &providers.ProviderSet{Compute: zone2}, nil
		}
		return &providers.ProviderSet{Compute: zone3}, nil
	})
	zones := staticZones(imagecatalog.Zone{Region: "lk", Zone: "zone-1"}, imagecatalog.Zone{Region: "lk", Zone: "zone-2"}, imagecatalog.Zone{Region: "lk", Zone: "zone-3"})
	h := NewAdminImageHandler(store, resolve, zones, nil, zerolog.Nop())

	rr := httptest.NewRecorder()
	h.List(rr, adminImgRequest(http.MethodGet, "", "", true))
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d; body %s", rr.Code, rr.Body)
	}
	var got []models.AdminImage
	if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	status := map[string]string{}
	for _, img := range got {
		for _, z := range img.Zones {
			status[img.Name+"@"+z.Zone] = z.Status
		}
	}
	want := map[string]string{
		"ubuntu-24-04@zone-1": "ready", "debian-12@zone-1": "importing",
		"ubuntu-24-04@zone-2": "pending", "debian-12@zone-2": "pending",
		"ubuntu-24-04@zone-3": "unknown", "debian-12@zone-3": "unknown",
	}
	for k, v := range want {
		if status[k] != v {
			t.Errorf("%s = %q, want %q (all: %v)", k, status[k], v, status)
		}
	}
}

// Without the zone list, a 200 would silently leave zones out of the view.
func TestAdminImages_ListFailsWithoutZones(t *testing.T) {
	resolve := resolverFunc(func(string, string) (*providers.ProviderSet, error) {
		return &providers.ProviderSet{Compute: &fakeZoneImages{}}, nil
	})
	zones := func(context.Context) ([]imagecatalog.Zone, error) {
		return []imagecatalog.Zone{{Region: "lk", Zone: "zone-1"}}, errors.New("regions table unreadable")
	}
	h := NewAdminImageHandler(newFakeCatalogStore(ubuntu), resolve, zones, nil, zerolog.Nop())
	rr := httptest.NewRecorder()
	h.List(rr, adminImgRequest(http.MethodGet, "", "", true))
	if rr.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500; body %s", rr.Code, rr.Body)
	}
}

func TestLookupReadyImage(t *testing.T) {
	rocky := models.CatalogImage{Name: "rocky-9", DisplayName: "Rocky 9", URL: "https://example.com/rocky.qcow2"}
	alma := models.CatalogImage{Name: "alma-9", DisplayName: "Alma 9", URL: "https://example.com/alma-new.qcow2"}
	// An image whose display name is another image's name.
	shadow := models.CatalogImage{Name: "custom-ubuntu", DisplayName: "ubuntu-24-04", URL: "https://example.com/custom.img"}
	store := newFakeCatalogStore(ubuntu, debian, rocky, alma, shadow)

	oldAlma := zoneCopy(alma, models.ImageStatusReady, 100)
	oldAlma.URL = "https://example.com/alma-old.qcow2"
	zone := &fakeZoneImages{images: map[string]*models.Image{
		"ubuntu-24-04":  zoneCopy(ubuntu, models.ImageStatusReady, 100),
		"custom-ubuntu": zoneCopy(shadow, models.ImageStatusReady, 100),
		"debian-12":     zoneCopy(debian, models.ImageStatusImporting, 40),
		"alma-9":        oldAlma,
		// "windows" is in the zone's namespace but not in the catalog.
		"windows": {ID: "dc-images/windows", Name: "windows", Status: models.ImageStatusReady},
	}}
	for _, tc := range []struct {
		ref        string
		wantStatus int
		wantID     string
	}{
		{"Ubuntu 24.04 LTS", 0, "dc-images/ubuntu-24-04"},
		{"ubuntu-24-04", 0, "dc-images/ubuntu-24-04"}, // the name wins over custom-ubuntu's display name
		{"dc-images/ubuntu-24-04", 0, "dc-images/ubuntu-24-04"},
		{"custom-ubuntu", 0, "dc-images/custom-ubuntu"},
		{"debian-12", http.StatusConflict, ""},           // still downloading
		{"rocky-9", http.StatusConflict, ""},             // in the catalog, not in this zone yet
		{"alma-9", http.StatusConflict, ""},              // the zone only has a copy from the old source
		{"windows", http.StatusBadRequest, ""},           // in the zone, not in the catalog
		{"default/image-abc", http.StatusBadRequest, ""}, // another namespace
	} {
		img, status, _, _ := lookupReadyImage(context.Background(), store, zone, tc.ref)
		if status != tc.wantStatus {
			t.Errorf("lookupReadyImage(%q) status = %d, want %d", tc.ref, status, tc.wantStatus)
		}
		if tc.wantStatus == 0 && (img == nil || img.ID != tc.wantID) {
			t.Errorf("lookupReadyImage(%q) = %+v, want %s", tc.ref, img, tc.wantID)
		}
	}

	// A zone whose agent is not connected: 503, try again later.
	zone.listErr = fmt.Errorf("list images: %w", agentgw.ErrAgentUnavailable)
	if _, status, _, _ := lookupReadyImage(context.Background(), store, zone, "ubuntu-24-04"); status != http.StatusServiceUnavailable {
		t.Errorf("zone without an agent: status %d, want 503", status)
	}
	// Any other lookup failure: 500, with the error for the log.
	zone.listErr = errors.New("boom")
	if _, status, _, err := lookupReadyImage(context.Background(), store, zone, "ubuntu-24-04"); status != http.StatusInternalServerError || err == nil {
		t.Errorf("zone lookup failure: status %d err %v, want 500 with the error", status, err)
	}
}

func TestCatalogImagesForZone(t *testing.T) {
	catalog := []models.CatalogImage{ubuntu, debian}
	oldDebian := zoneCopy(debian, models.ImageStatusReady, 100)
	oldDebian.URL = "https://example.com/old-debian.qcow2"
	zone := []*models.Image{zoneCopy(ubuntu, models.ImageStatusReady, 100), oldDebian, {Name: "windows", Status: models.ImageStatusReady}}

	got := catalogImagesForZone(catalog, zone, true)
	if len(got) != 2 {
		t.Fatalf("images = %d, want the 2 catalog images only", len(got))
	}
	if got[0].ID != "dc-images/ubuntu-24-04" || got[0].DisplayName != "Ubuntu 24.04 LTS" || got[0].Status != "ready" {
		t.Errorf("ubuntu = %+v", got[0])
	}
	if got[1].Status != "pending" {
		t.Errorf("debian (zone copy from an old source) status = %q, want pending", got[1].Status)
	}
	// A readable zone with no images at all: everything pending.
	for _, img := range catalogImagesForZone(catalog, nil, true) {
		if img.Status != "pending" {
			t.Errorf("empty zone: %s status = %q, want pending", img.Name, img.Status)
		}
	}
	for _, img := range catalogImagesForZone(catalog, nil, false) {
		if img.Status != "unknown" {
			t.Errorf("unreadable zone: %s status = %q, want unknown", img.Name, img.Status)
		}
	}
}
