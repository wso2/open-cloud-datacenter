// Package imagecatalog keeps every zone's VM images in line with the
// platform's image catalog.
//
// The catalog (table image_catalog) is the desired state, managed by platform
// admins through /v1/admin/images. Each zone's Harvester cluster holds its
// copies in one namespace (models.ImageCatalogNamespace). The Syncer compares
// the two for every reachable zone and, through the cluster-access seam (the
// zone's dc-agent, or the direct client for the local zone):
//
//   - downloads catalog images the zone does not have,
//   - corrects a changed display name,
//   - downloads again an image whose import failed, after a back-off,
//   - replaces a copy whose source URL is no longer the catalog's (an admin
//     removed the image and added it back with a new URL),
//   - deletes images it created that are no longer in the catalog.
//     Harvester refuses while a disk still uses one; the next pass retries.
//
// It changes and deletes only images labelled with its own catalog ID
// (models.ImageCatalogLabel). Two deployments with separate databases can
// share a Harvester cluster, as in local development against a shared one:
// each leaves the other's images alone, and an image of the same name and
// source made by the other still serves this catalog's VMs.
//
// It runs every Interval, immediately when an agent connects (a new zone
// comes up, or one comes back), and after every admin change. dc-agent takes
// no part in deciding what a zone should hold: it only carries out the calls.
package imagecatalog

import (
	"context"
	"sort"
	"time"

	"github.com/rs/zerolog"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/wso2/dc-api/internal/db"
	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
)

// Builtins are the images dc-api adds to a new deployment's catalog, once
// (db.SeedCatalogImages). Platform admins may delete them like any other.
// ubuntu-22-04 is also the default bastion and database image
// (DCAPI_BASTION_IMAGE, DCAPI_DBAAS_OS_IMAGE).
var Builtins = []models.CatalogImage{
	{
		Name:        "ubuntu-24-04",
		DisplayName: "Ubuntu 24.04 LTS",
		URL:         "https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img",
	},
	{
		Name:        "ubuntu-22-04",
		DisplayName: "Ubuntu 22.04 LTS",
		URL:         "https://cloud-images.ubuntu.com/jammy/current/jammy-server-cloudimg-amd64.img",
	},
	{
		Name:        "debian-12",
		DisplayName: "Debian 12",
		URL:         "https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2",
	},
}

// Namespace is the Harvester namespace that holds the catalog's images in
// every zone.
const Namespace = models.ImageCatalogNamespace

// Defaults for a Syncer.
const (
	// DefaultInterval is the time between full passes.
	DefaultInterval = 2 * time.Minute
	// DefaultFailedRetry is how long an image stays failed in a zone before
	// the Syncer deletes it so the next pass downloads it again. Harvester
	// has already retried the download a few times by then.
	DefaultFailedRetry = 30 * time.Minute
)

// Store reads the catalog. *db.Repository satisfies it.
type Store interface {
	ListCatalogImages(ctx context.Context) ([]models.CatalogImage, error)
	// ImageCatalogID returns the ID this catalog labels its zone images with.
	ImageCatalogID(ctx context.Context) (string, error)
}

// Zone identifies one Harvester cluster.
type Zone struct {
	Region string
	Zone   string
}

func (z Zone) key() string { return z.Region + "/" + z.Zone }

// Syncer keeps each zone's images matching the catalog. Run starts it; Kick
// asks for a pass now.
type Syncer struct {
	store       Store
	resolve     providers.Resolver
	zones       func(ctx context.Context) ([]Zone, error)
	interval    time.Duration
	failedRetry time.Duration
	now         func() time.Time
	log         zerolog.Logger
	kick        chan struct{}

	// catalogID is read from the store on the first pass that can.
	catalogID string

	// failedSince records when an image was first seen failed in a zone
	// ("region/zone/name"). Only Pass touches it, and passes never overlap.
	failedSince map[string]time.Time
	// noted records conditions already logged for an image in a zone (a
	// refused delete, a foreign image), so each is logged once rather than
	// every pass. The key is "region/zone/name".
	noted map[string]string
}

// NewSyncer returns a Syncer for the given catalog, zones and providers.
func NewSyncer(store Store, resolve providers.Resolver, zones func(ctx context.Context) ([]Zone, error), log zerolog.Logger) *Syncer {
	return &Syncer{
		store:       store,
		resolve:     resolve,
		zones:       zones,
		interval:    DefaultInterval,
		failedRetry: DefaultFailedRetry,
		now:         time.Now,
		log:         log.With().Str("component", "image-catalog-sync").Logger(),
		kick:        make(chan struct{}, 1),
		failedSince: map[string]time.Time{},
		noted:       map[string]string{},
	}
}

// Kick asks for a pass as soon as possible without blocking. Kicks that
// arrive while one is already pending fold into it.
func (s *Syncer) Kick() {
	select {
	case s.kick <- struct{}{}:
	default:
	}
}

// Run makes a pass immediately, then every interval and on every Kick, until
// ctx is cancelled.
func (s *Syncer) Run(ctx context.Context) {
	s.log.Info().Dur("interval", s.interval).Msg("image catalog sync started")
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	for {
		s.Pass(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-s.kick:
		}
	}
}

// Pass syncs every zone once. Exported for tests.
func (s *Syncer) Pass(ctx context.Context) {
	if s.catalogID == "" {
		id, err := s.store.ImageCatalogID(ctx)
		if err != nil {
			s.log.Warn().Err(err).Msg("read image catalog ID")
			return
		}
		s.catalogID = id
	}
	desired, err := s.store.ListCatalogImages(ctx)
	if err != nil {
		s.log.Warn().Err(err).Msg("read image catalog")
		return
	}
	// On error the lister still returns what it could (at least the local
	// zone), so sync those rather than skipping the pass.
	zones, err := s.zones(ctx)
	if err != nil {
		s.log.Warn().Err(err).Msg("list zones for image catalog sync")
	}
	for _, z := range zones {
		if ctx.Err() != nil {
			return
		}
		s.syncZone(ctx, z, desired)
	}
}

func (s *Syncer) syncZone(ctx context.Context, z Zone, desired []models.CatalogImage) {
	log := s.log.With().Str("region", z.Region).Str("zone", z.Zone).Logger()
	set, err := s.resolve.For(z.Region, z.Zone)
	if err != nil {
		log.Debug().Err(err).Msg("zone not reachable; images not synced")
		return
	}
	actual, err := set.Compute.ListImages(ctx)
	if err != nil {
		// Typically no agent connected for the zone yet. Its connection
		// kicks a new pass.
		log.Debug().Err(err).Msg("read zone images; not synced")
		return
	}
	have := make(map[string]*models.Image, len(actual))
	for _, img := range actual {
		have[img.Name] = img
	}

	want := make(map[string]bool, len(desired))
	for _, d := range desired {
		want[d.Name] = true
		key := z.key() + "/" + d.Name
		img, ok := have[d.Name]
		switch {
		case !ok:
			// A new copy gets the full back-off if it fails, even when an
			// earlier copy's failure was still being timed.
			delete(s.failedSince, key)
			if err := set.Compute.CreateImage(ctx, d, s.catalogID); err != nil && !k8serrors.IsAlreadyExists(err) {
				log.Warn().Err(err).Str("image", d.Name).Msg("download catalog image")
				continue
			}
			s.clear(key)
			log.Info().Str("image", d.Name).Msg("downloading catalog image into zone")
		case img.CatalogID != s.catalogID:
			// Made by another deployment's catalog or by hand. Not ours to
			// change; it serves this catalog's VMs only if it has the same
			// source (models.Image.IsCopyOf).
			if !img.IsCopyOf(d) {
				s.note(log, key, "foreign", "zone has an image of this name from another source that this catalog did not create; leaving it, so the image is unavailable in this zone", d.Name)
			}
		case !img.IsCopyOf(d):
			// The admin replaced the image with a new source. Delete the old
			// copy; the next pass downloads the new one.
			s.deleteImage(ctx, log, set.Compute, key, d.Name, "replace the image's copy from its old source")
		case img.Status == models.ImageStatusFailed:
			s.retryFailed(ctx, log, set.Compute, key, d.Name)
		default:
			delete(s.failedSince, key)
			s.clear(key)
			if img.DisplayName != d.DisplayName {
				if err := set.Compute.UpdateImage(ctx, d.Name, d.DisplayName); err != nil {
					log.Warn().Err(err).Str("image", d.Name).Msg("update image display name")
				}
			}
		}
	}

	for _, img := range actual {
		if want[img.Name] || img.CatalogID != s.catalogID {
			continue
		}
		s.deleteImage(ctx, log, set.Compute, z.key()+"/"+img.Name, img.Name, "remove an image that left the catalog")
	}
}

// deleteImage deletes one of this catalog's images from a zone. Harvester
// refuses while a disk still uses the image; that is logged once and the next
// pass tries again.
func (s *Syncer) deleteImage(ctx context.Context, log zerolog.Logger, compute providers.ComputeProvider, key, name, why string) {
	if err := compute.DeleteImage(ctx, name); err != nil {
		s.note(log, key, "delete-refused", why+": the zone refused the delete (usually a disk still uses the image); retrying each pass", name, err)
		return
	}
	s.clear(key)
	delete(s.failedSince, key)
	log.Info().Str("image", name).Msg(why + ": deleted")
}

// note logs a lasting condition of an image in a zone once, until clear.
func (s *Syncer) note(log zerolog.Logger, key, kind, msg, name string, err ...error) {
	if s.noted[key] == kind {
		return
	}
	s.noted[key] = kind
	ev := log.Warn().Str("image", name)
	if len(err) > 0 {
		ev = ev.Err(err[0])
	}
	ev.Msg(msg)
}

func (s *Syncer) clear(key string) { delete(s.noted, key) }

// retryFailed deletes an image that has stayed failed for failedRetry, so the
// next pass downloads it again. Harvester refuses the delete while a disk
// uses the image, which a failed image never has.
func (s *Syncer) retryFailed(ctx context.Context, log zerolog.Logger, compute providers.ComputeProvider, key, name string) {
	since, seen := s.failedSince[key]
	if !seen {
		s.failedSince[key] = s.now()
		log.Warn().Str("image", name).Dur("retry_in", s.failedRetry).Msg("catalog image failed to download in zone")
		return
	}
	if s.now().Sub(since) < s.failedRetry {
		return
	}
	if err := compute.DeleteImage(ctx, name); err != nil {
		log.Warn().Err(err).Str("image", name).Msg("delete failed image for a fresh download")
		return
	}
	delete(s.failedSince, key)
	log.Info().Str("image", name).Msg("deleted failed image; the next pass downloads it again")
}

// ZoneStatuses reports each catalog image's state in every zone, for the
// admin view, keyed by image name. A zone that cannot be read reports unknown
// for every image; a zone without a copy from the catalog's source, pending.
func ZoneStatuses(ctx context.Context, resolve providers.Resolver, zones []Zone, catalog []models.CatalogImage) map[string][]models.ImageZoneStatus {
	out := make(map[string][]models.ImageZoneStatus, len(catalog))
	for _, z := range zones {
		var have map[string]*models.Image
		if set, err := resolve.For(z.Region, z.Zone); err == nil {
			if imgs, err := set.Compute.ListImages(ctx); err == nil {
				have = make(map[string]*models.Image, len(imgs))
				for _, img := range imgs {
					have[img.Name] = img
				}
			}
		}
		for _, c := range catalog {
			st := models.ImageZoneStatus{Region: z.Region, Zone: z.Zone}
			switch img := have[c.Name]; {
			case have == nil:
				st.Status = models.ImageStatusUnknown
			case !img.IsCopyOf(c):
				st.Status = models.ImageStatusPending
			default:
				st.Status, st.Progress = img.Status, img.Progress
			}
			out[c.Name] = append(out[c.Name], st)
		}
	}
	return out
}

// ZonesFrom returns a zone lister: the local zone first (it exists even
// before any agent token is minted), then every other zone whose dc-agent has
// connected at least once, without duplicates. Zones only listed in the
// regions catalog, never served by an agent, are skipped.
func ZonesFrom(localRegion, localZone string, known func(ctx context.Context) ([]Zone, error)) func(ctx context.Context) ([]Zone, error) {
	return func(ctx context.Context) ([]Zone, error) {
		out := []Zone{{Region: localRegion, Zone: localZone}}
		seen := map[string]bool{out[0].key(): true}
		more, err := known(ctx)
		if err != nil {
			// Still serve the local zone when the catalog read fails.
			return out, err
		}
		sort.Slice(more, func(i, j int) bool { return more[i].key() < more[j].key() })
		for _, z := range more {
			if !seen[z.key()] {
				seen[z.key()] = true
				out = append(out, z)
			}
		}
		return out, nil
	}
}

// AgentZones lists the zones in the regions catalog that a dc-agent has
// connected from, for ZonesFrom.
func AgentZones(repo *db.Repository) func(ctx context.Context) ([]Zone, error) {
	return func(ctx context.Context) ([]Zone, error) {
		rows, err := repo.ListRegionsWithZones(ctx)
		if err != nil {
			return nil, err
		}
		var out []Zone
		for _, region := range rows {
			for _, zone := range region.Zones {
				if zone.Agent != nil {
					out = append(out, Zone{Region: region.Name, Zone: zone.Name})
				}
			}
		}
		return out, nil
	}
}
