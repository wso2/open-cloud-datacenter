// Repository methods for the platform's VM image catalog (table
// image_catalog). The catalog is the desired state; internal/imagecatalog
// keeps every zone's Harvester cluster in line with it.
package db

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/wso2/dc-api/internal/models"
)

// ErrCatalogImageNotFound means no catalog image matches the reference.
var ErrCatalogImageNotFound = errors.New("image is not in the image catalog")

// ErrCatalogImageExists means another catalog image already has the name or
// display name.
var ErrCatalogImageExists = errors.New("an image with this name or display name already exists")

const catalogImageColumns = `name, display_name, url, created_at, updated_at`

func scanCatalogImage(row pgx.Row) (*models.CatalogImage, error) {
	var img models.CatalogImage
	if err := row.Scan(&img.Name, &img.DisplayName, &img.URL, &img.CreatedAt, &img.UpdatedAt); err != nil {
		return nil, err
	}
	return &img, nil
}

// ListCatalogImages returns every catalog image, ordered by display name.
func (r *Repository) ListCatalogImages(ctx context.Context) ([]models.CatalogImage, error) {
	rows, err := r.pool.Query(ctx, `SELECT `+catalogImageColumns+` FROM image_catalog ORDER BY display_name`)
	if err != nil {
		return nil, fmt.Errorf("db list catalog images: %w", err)
	}
	defer rows.Close()
	var out []models.CatalogImage
	for rows.Next() {
		img, err := scanCatalogImage(rows)
		if err != nil {
			return nil, fmt.Errorf("db scan catalog image: %w", err)
		}
		out = append(out, *img)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("db list catalog images: %w", err)
	}
	return out, nil
}

// GetCatalogImage finds a catalog image by the references callers use: its
// ID ("dc-images/<name>"), its name or its display name. An ID in any other
// namespace never matches.
func (r *Repository) GetCatalogImage(ctx context.Context, ref string) (*models.CatalogImage, error) {
	name := ref
	if ns, n, ok := strings.Cut(ref, "/"); ok {
		if ns != models.ImageCatalogNamespace {
			return nil, ErrCatalogImageNotFound
		}
		name = n
	}
	// Prefer an exact name match over a display-name match, so a display name
	// that happens to equal another image's name cannot shadow it.
	const q = `SELECT ` + catalogImageColumns + ` FROM image_catalog
		WHERE name = $1 OR display_name = $2
		ORDER BY (name = $1) DESC
		LIMIT 1`
	img, err := scanCatalogImage(r.pool.QueryRow(ctx, q, name, ref))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrCatalogImageNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("db get catalog image %q: %w", ref, err)
	}
	return img, nil
}

// CreateCatalogImage adds an image to the catalog.
func (r *Repository) CreateCatalogImage(ctx context.Context, img models.CatalogImage) (*models.CatalogImage, error) {
	const q = `INSERT INTO image_catalog (name, display_name, url) VALUES ($1, $2, $3)
		RETURNING ` + catalogImageColumns
	created, err := scanCatalogImage(r.pool.QueryRow(ctx, q, img.Name, img.DisplayName, img.URL))
	if isUniqueViolation(err) {
		return nil, ErrCatalogImageExists
	}
	if err != nil {
		return nil, fmt.Errorf("db create catalog image %q: %w", img.Name, err)
	}
	return created, nil
}

// UpdateCatalogImageDisplayName renames a catalog image. The URL is fixed for
// the image's life: a different source is a different image.
func (r *Repository) UpdateCatalogImageDisplayName(ctx context.Context, name, displayName string) (*models.CatalogImage, error) {
	const q = `UPDATE image_catalog SET display_name = $2, updated_at = NOW() WHERE name = $1
		RETURNING ` + catalogImageColumns
	img, err := scanCatalogImage(r.pool.QueryRow(ctx, q, name, displayName))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return nil, ErrCatalogImageNotFound
	case isUniqueViolation(err):
		return nil, ErrCatalogImageExists
	case err != nil:
		return nil, fmt.Errorf("db update catalog image %q: %w", name, err)
	}
	return img, nil
}

// DeleteCatalogImage removes an image from the catalog. The zones drop their
// copies asynchronously, each once no disk there uses it.
func (r *Repository) DeleteCatalogImage(ctx context.Context, name string) error {
	tag, err := r.pool.Exec(ctx, `DELETE FROM image_catalog WHERE name = $1`, name)
	if err != nil {
		return fmt.Errorf("db delete catalog image %q: %w", name, err)
	}
	if tag.RowsAffected() == 0 {
		return ErrCatalogImageNotFound
	}
	return nil
}

// ImageCatalogID returns this catalog's ID, creating it on first use. The
// sync labels the images it creates in each zone with it.
func (r *Repository) ImageCatalogID(ctx context.Context) (string, error) {
	if _, err := r.pool.Exec(ctx, `INSERT INTO image_catalog_state (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING`); err != nil {
		return "", fmt.Errorf("db image catalog id: %w", err)
	}
	var id string
	if err := r.pool.QueryRow(ctx, `SELECT catalog_id::text FROM image_catalog_state`).Scan(&id); err != nil {
		return "", fmt.Errorf("db image catalog id: %w", err)
	}
	return id, nil
}

// SeedCatalogImages adds images to the catalog the first time it is called
// for this database, and never again: image_catalog_state.seeded_at records
// it. An image already in the catalog under the same name or display name is
// skipped. seeded reports whether this call did the seeding.
func (r *Repository) SeedCatalogImages(ctx context.Context, images []models.CatalogImage) (seeded bool, err error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("db seed catalog images: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `INSERT INTO image_catalog_state (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING`); err != nil {
		return false, fmt.Errorf("db seed catalog images: state: %w", err)
	}
	// The row lock makes concurrent replicas seed one at a time; the second
	// sees seeded_at set and does nothing.
	var seededAt *time.Time
	if err := tx.QueryRow(ctx, `SELECT seeded_at FROM image_catalog_state FOR UPDATE`).Scan(&seededAt); err != nil {
		return false, fmt.Errorf("db seed catalog images: state: %w", err)
	}
	if seededAt != nil {
		return false, nil // seeded before
	}
	for _, img := range images {
		if _, err := tx.Exec(ctx,
			`INSERT INTO image_catalog (name, display_name, url) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
			img.Name, img.DisplayName, img.URL); err != nil {
			return false, fmt.Errorf("db seed catalog image %q: %w", img.Name, err)
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE image_catalog_state SET seeded_at = NOW()`); err != nil {
		return false, fmt.Errorf("db seed catalog images: mark seeded: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("db seed catalog images: commit: %w", err)
	}
	return true, nil
}
