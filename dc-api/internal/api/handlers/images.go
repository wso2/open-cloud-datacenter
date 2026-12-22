package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/wso2/dc-api/internal/agentgw"
	"github.com/wso2/dc-api/internal/db"
	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
)

// catalogLookup resolves an image reference in the platform's image catalog.
// *db.Repository satisfies it.
type catalogLookup interface {
	GetCatalogImage(ctx context.Context, ref string) (*models.CatalogImage, error)
}

// lookupReadyImage checks that ref names a catalog image that is ready in the
// zone, before anything is written, so a create with an unknown or unready
// image fails with a clear status instead of leaving a FAILED resource
// behind. ref may be the image ID ("dc-images/<name>"), name or display name.
//
// On failure it returns the HTTP status and message to send: 400 when ref is
// not in the catalog; 409 when the zone has no ready copy from the catalog's
// source yet (still downloading, failed, or an old copy awaiting
// replacement); 503 when the zone's agent is not connected; 500 when a lookup
// itself failed (err is set for logging).
func lookupReadyImage(ctx context.Context, catalog catalogLookup, compute providers.ComputeProvider, ref string) (img *models.Image, status int, msg string, err error) {
	entry, err := catalog.GetCatalogImage(ctx, ref)
	if errors.Is(err, db.ErrCatalogImageNotFound) {
		return nil, http.StatusBadRequest,
			fmt.Sprintf("image %q is not in the image catalog; run `dcctl image list` to see the available images", ref), nil
	}
	if err != nil {
		return nil, http.StatusInternalServerError, "failed to look up image", err
	}
	// Look the zone copy up by its full ID: the catalog entry is already
	// resolved, so no display name may match instead.
	img, err = compute.GetImage(ctx, models.ImageCatalogNamespace+"/"+entry.Name)
	var nf *providers.NotFoundError
	switch {
	case errors.As(err, &nf):
		img = nil
	case errors.Is(err, agentgw.ErrAgentUnavailable):
		return nil, http.StatusServiceUnavailable,
			fmt.Sprintf("cannot check image %q: the zone's agent is not connected; try again later", ref), nil
	case err != nil:
		return nil, http.StatusInternalServerError, "failed to look up image", err
	}
	if !img.IsCopyOf(*entry) {
		return nil, http.StatusConflict,
			fmt.Sprintf("image %q is not available in this zone yet; try again in a few minutes", ref), nil
	}
	if img.Status != models.ImageStatusReady {
		return nil, http.StatusConflict,
			fmt.Sprintf("image %q is %s in this zone; only a ready image can be used", ref, img.Status), nil
	}
	return img, 0, "", nil
}

// catalogImagesForZone joins the catalog with one zone's copies: every
// catalog image, with its state in that zone. readable false means the zone
// could not be read, so every state is unknown. A zone copy from another
// source does not count: that image is pending.
func catalogImagesForZone(catalog []models.CatalogImage, zoneImages []*models.Image, readable bool) []*models.Image {
	var have map[string]*models.Image
	if readable {
		have = make(map[string]*models.Image, len(zoneImages))
		for _, img := range zoneImages {
			have[img.Name] = img
		}
	}
	out := make([]*models.Image, 0, len(catalog))
	for _, c := range catalog {
		img := &models.Image{
			ID:          models.ImageCatalogNamespace + "/" + c.Name,
			Name:        c.Name,
			DisplayName: c.DisplayName,
			Namespace:   models.ImageCatalogNamespace,
		}
		switch z := have[c.Name]; {
		case have == nil:
			img.Status = models.ImageStatusUnknown
		case !z.IsCopyOf(c):
			img.Status = models.ImageStatusPending
		default:
			img.Status, img.Progress = z.Status, z.Progress
		}
		out = append(out, img)
	}
	return out
}
