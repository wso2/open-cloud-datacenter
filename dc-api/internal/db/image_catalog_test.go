//go:build integration

package db

import (
	"context"
	"errors"
	"testing"
	"time"

	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"

	"github.com/wso2/dc-api/internal/models"
)

func setupImageCatalogDB(t *testing.T) *Repository {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	pgc, err := tcpostgres.Run(ctx,
		"postgres:16-alpine",
		tcpostgres.WithDatabase("dc_api_images_test"),
		tcpostgres.WithUsername("dc_api"),
		tcpostgres.WithPassword("testpass"),
		tcpostgres.BasicWaitStrategies(),
	)
	if err != nil {
		t.Fatalf("start postgres: %v", err)
	}
	t.Cleanup(func() { _ = pgc.Terminate(context.Background()) })
	connStr, err := pgc.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatalf("conn string: %v", err)
	}
	pool, err := Connect(ctx, connStr)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return NewRepository(pool)
}

func TestImageCatalog_CRUD(t *testing.T) {
	repo := setupImageCatalogDB(t)
	ctx := context.Background()

	ubuntu := models.CatalogImage{Name: "ubuntu-24-04", DisplayName: "Ubuntu 24.04 LTS", URL: "https://example.com/noble.img"}
	if _, err := repo.CreateCatalogImage(ctx, ubuntu); err != nil {
		t.Fatalf("create: %v", err)
	}
	// Name and display name are each unique.
	for _, dup := range []models.CatalogImage{
		{Name: "ubuntu-24-04", DisplayName: "Other", URL: "https://example.com/x"},
		{Name: "other", DisplayName: "Ubuntu 24.04 LTS", URL: "https://example.com/x"},
	} {
		if _, err := repo.CreateCatalogImage(ctx, dup); !errors.Is(err, ErrCatalogImageExists) {
			t.Errorf("duplicate %+v: err = %v, want ErrCatalogImageExists", dup, err)
		}
	}

	for _, ref := range []string{"ubuntu-24-04", "dc-images/ubuntu-24-04", "Ubuntu 24.04 LTS"} {
		img, err := repo.GetCatalogImage(ctx, ref)
		if err != nil || img.Name != "ubuntu-24-04" {
			t.Errorf("GetCatalogImage(%q) = %+v, %v", ref, img, err)
		}
	}
	for _, ref := range []string{"default/ubuntu-24-04", "missing"} {
		if _, err := repo.GetCatalogImage(ctx, ref); !errors.Is(err, ErrCatalogImageNotFound) {
			t.Errorf("GetCatalogImage(%q): err = %v, want ErrCatalogImageNotFound", ref, err)
		}
	}

	img, err := repo.UpdateCatalogImageDisplayName(ctx, "ubuntu-24-04", "Ubuntu 24.04")
	if err != nil || img.DisplayName != "Ubuntu 24.04" || img.URL != ubuntu.URL {
		t.Errorf("update = %+v, %v", img, err)
	}
	if _, err := repo.UpdateCatalogImageDisplayName(ctx, "missing", "x"); !errors.Is(err, ErrCatalogImageNotFound) {
		t.Errorf("update missing: err = %v", err)
	}

	if err := repo.DeleteCatalogImage(ctx, "ubuntu-24-04"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if err := repo.DeleteCatalogImage(ctx, "ubuntu-24-04"); !errors.Is(err, ErrCatalogImageNotFound) {
		t.Errorf("second delete: err = %v, want ErrCatalogImageNotFound", err)
	}
}

// A catalog's ID is created once and then stays the same.
func TestImageCatalog_ID(t *testing.T) {
	repo := setupImageCatalogDB(t)
	ctx := context.Background()
	first, err := repo.ImageCatalogID(ctx)
	if err != nil || len(first) != 36 {
		t.Fatalf("ImageCatalogID = %q, %v; want a UUID", first, err)
	}
	if _, err := repo.SeedCatalogImages(ctx, nil); err != nil {
		t.Fatal(err)
	}
	again, err := repo.ImageCatalogID(ctx)
	if err != nil || again != first {
		t.Errorf("ImageCatalogID changed: %q then %q (%v)", first, again, err)
	}
}

// Seeding happens once per database: images an admin deletes afterwards stay
// deleted, even across restarts.
func TestImageCatalog_SeedOnce(t *testing.T) {
	repo := setupImageCatalogDB(t)
	ctx := context.Background()
	builtins := []models.CatalogImage{
		{Name: "ubuntu-24-04", DisplayName: "Ubuntu 24.04 LTS", URL: "https://example.com/a"},
		{Name: "debian-12", DisplayName: "Debian 12", URL: "https://example.com/b"},
	}

	seeded, err := repo.SeedCatalogImages(ctx, builtins)
	if err != nil || !seeded {
		t.Fatalf("first seed: seeded=%v err=%v", seeded, err)
	}
	if err := repo.DeleteCatalogImage(ctx, "debian-12"); err != nil {
		t.Fatal(err)
	}
	seeded, err = repo.SeedCatalogImages(ctx, builtins)
	if err != nil || seeded {
		t.Fatalf("second seed: seeded=%v err=%v, want a no-op", seeded, err)
	}
	all, err := repo.ListCatalogImages(ctx)
	if err != nil || len(all) != 1 || all[0].Name != "ubuntu-24-04" {
		t.Errorf("catalog = %+v, %v; want only ubuntu-24-04", all, err)
	}
}
