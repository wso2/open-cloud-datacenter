package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/rs/zerolog"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/wso2/dc-api/internal/api/middleware"
	"github.com/wso2/dc-api/internal/db"
	"github.com/wso2/dc-api/internal/imagecatalog"
	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
)

// maxImageDisplayNameLen bounds an image's display name. Harvester sets no
// limit; this keeps the catalog readable in the CLI and portal.
const maxImageDisplayNameLen = 128

// zoneStatusTimeout bounds the admin list's reads of every zone's images.
const zoneStatusTimeout = 15 * time.Second

// imageCatalogStore is the catalog persistence the admin handler needs.
// *db.Repository satisfies it.
type imageCatalogStore interface {
	ListCatalogImages(ctx context.Context) ([]models.CatalogImage, error)
	CreateCatalogImage(ctx context.Context, img models.CatalogImage) (*models.CatalogImage, error)
	UpdateCatalogImageDisplayName(ctx context.Context, name, displayName string) (*models.CatalogImage, error)
	DeleteCatalogImage(ctx context.Context, name string) error
}

// AdminImageHandler serves the platform's VM image catalog to platform
// admins. There is one catalog for every zone; dc-api downloads each image
// into every zone and removes images that leave the catalog
// (internal/imagecatalog):
//
//	GET    /v1/admin/images          the catalog, with each image's state per zone
//	POST   /v1/admin/images          add an image
//	PATCH  /v1/admin/images/{image}  change its display name
//	DELETE /v1/admin/images/{image}  remove it
//
// Tenants only read the catalog (GET /v1/tenants/{tenant_id}/images); they
// cannot add, change or delete images, the way a public cloud's marketplace
// images are curated by the provider.
type AdminImageHandler struct {
	store   imageCatalogStore
	resolve providers.Resolver
	zones   func(ctx context.Context) ([]imagecatalog.Zone, error)
	kick    func()
	log     zerolog.Logger
}

// NewAdminImageHandler returns an AdminImageHandler. kick, if not nil, asks
// the catalog sync for an immediate pass after a change.
func NewAdminImageHandler(store imageCatalogStore, resolve providers.Resolver, zones func(ctx context.Context) ([]imagecatalog.Zone, error), kick func(), log zerolog.Logger) *AdminImageHandler {
	if kick == nil {
		kick = func() {}
	}
	return &AdminImageHandler{store: store, resolve: resolve, zones: zones, kick: kick, log: log}
}

// CreateImageRequest is the body of POST /v1/admin/images.
type CreateImageRequest struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	URL         string `json:"url"`
}

// UpdateImageRequest is the body of PATCH /v1/admin/images/{image}.
type UpdateImageRequest struct {
	DisplayName string `json:"display_name"`
}

// List handles GET /v1/admin/images.
func (h *AdminImageHandler) List(w http.ResponseWriter, r *http.Request) {
	if !requirePlatformAdmin(w, r) {
		return
	}
	images, err := h.store.ListCatalogImages(r.Context())
	if err != nil {
		h.log.Error().Err(err).Msg("list catalog images")
		writeError(w, http.StatusInternalServerError, "failed to list images")
		return
	}
	zones, err := h.zones(r.Context())
	if err != nil {
		// Without the zone list the response would silently leave zones out.
		h.log.Error().Err(err).Msg("list zones for image status")
		writeError(w, http.StatusInternalServerError, "failed to list zones")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), zoneStatusTimeout)
	defer cancel()
	statuses := imagecatalog.ZoneStatuses(ctx, h.resolve, zones, images)

	out := make([]models.AdminImage, len(images))
	for i, img := range images {
		out[i] = models.AdminImage{CatalogImage: img, Zones: statuses[img.Name]}
		if out[i].Zones == nil {
			out[i].Zones = []models.ImageZoneStatus{}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// Create handles POST /v1/admin/images. The zones download the image in the
// background; GET shows the progress.
func (h *AdminImageHandler) Create(w http.ResponseWriter, r *http.Request) {
	if !requirePlatformAdmin(w, r) {
		return
	}
	var req CreateImageRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	for _, msg := range []string{
		validateImageName(req.Name),
		validateImageDisplayName(req.DisplayName),
		validateImageURL(req.URL),
	} {
		if msg != "" {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
	}
	img, err := h.store.CreateCatalogImage(r.Context(), models.CatalogImage{
		Name: req.Name, DisplayName: req.DisplayName, URL: req.URL,
	})
	if err != nil {
		h.writeStoreError(w, err, "add image", req.Name)
		return
	}
	h.log.Info().Str("image", img.Name).Str("url", img.URL).Msg("image added to catalog")
	h.kick()
	writeJSON(w, http.StatusAccepted, img)
}

// Update handles PATCH /v1/admin/images/{image}: change the display name.
// The URL cannot change: a different source is a different image.
func (h *AdminImageHandler) Update(w http.ResponseWriter, r *http.Request) {
	if !requirePlatformAdmin(w, r) {
		return
	}
	name := chi.URLParam(r, "image")
	if msg := validateImageName(name); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	var req UpdateImageRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if msg := validateImageDisplayName(req.DisplayName); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	img, err := h.store.UpdateCatalogImageDisplayName(r.Context(), name, req.DisplayName)
	if err != nil {
		h.writeStoreError(w, err, "update image", name)
		return
	}
	h.kick()
	writeJSON(w, http.StatusOK, img)
}

// Delete handles DELETE /v1/admin/images/{image}. The image leaves the
// catalog at once, so no new VM can use it; each zone deletes its copy once no
// disk there uses it. Hence 202.
func (h *AdminImageHandler) Delete(w http.ResponseWriter, r *http.Request) {
	if !requirePlatformAdmin(w, r) {
		return
	}
	name := chi.URLParam(r, "image")
	if msg := validateImageName(name); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	if err := h.store.DeleteCatalogImage(r.Context(), name); err != nil {
		h.writeStoreError(w, err, "delete image", name)
		return
	}
	h.log.Info().Str("image", name).Msg("image removed from catalog")
	h.kick()
	w.WriteHeader(http.StatusAccepted)
}

func (h *AdminImageHandler) writeStoreError(w http.ResponseWriter, err error, op, name string) {
	switch {
	case errors.Is(err, db.ErrCatalogImageNotFound):
		writeError(w, http.StatusNotFound, "image "+name+" is not in the image catalog")
	case errors.Is(err, db.ErrCatalogImageExists):
		writeError(w, http.StatusConflict, err.Error())
	default:
		h.log.Error().Err(err).Str("image", name).Msg(op)
		writeError(w, http.StatusInternalServerError, "failed to "+op)
	}
}

// requirePlatformAdmin writes 403 unless the caller is a platform admin.
func requirePlatformAdmin(w http.ResponseWriter, r *http.Request) bool {
	if !middleware.IsAdminFromContext(r.Context()) {
		writeError(w, http.StatusForbidden, "insufficient permissions for this action")
		return false
	}
	return true
}

// validateImageName returns a message when name cannot be an image resource
// name. A DNS-1123 label keeps it valid as a Kubernetes name and short enough
// to type in `--image <name>`.
func validateImageName(name string) string {
	if name == "" {
		return "name is required"
	}
	if errs := validation.IsDNS1123Label(name); len(errs) > 0 {
		return "name must be a lowercase DNS label (letters, digits and '-', at most 63 characters): " + strings.Join(errs, "; ")
	}
	return ""
}

func validateImageDisplayName(displayName string) string {
	if strings.TrimSpace(displayName) == "" {
		return "display_name is required"
	}
	if utf8.RuneCountInString(displayName) > maxImageDisplayNameLen {
		return "display_name must be at most 128 characters"
	}
	// Image references read "<namespace>/<name>" as an ID, so a display name
	// with a slash could never be used as one.
	if strings.Contains(displayName, "/") {
		return "display_name must not contain '/'"
	}
	return ""
}

// validateImageURL accepts an absolute http or https URL, the sources
// Harvester's download importer supports.
func validateImageURL(raw string) string {
	if raw == "" {
		return "url is required"
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "url must be an absolute http or https URL"
	}
	return ""
}
