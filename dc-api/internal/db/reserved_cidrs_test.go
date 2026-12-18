//go:build integration

package db

import (
	"context"
	"reflect"
	"testing"
	"time"

	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
)

// TestMigrateWith_ReservedCIDRs: a configured list replaces the seed for a
// seeded region and creates the row for a region the seed doesn't know. With
// no list, the seeded region gets the built-in list back and the other keeps
// its own.
func TestMigrateWith_ReservedCIDRs(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	pgc, err := tcpostgres.Run(ctx,
		"postgres:16-alpine",
		tcpostgres.WithDatabase("dc_api_test"),
		tcpostgres.WithUsername("dc_api"),
		tcpostgres.WithPassword("testpass"),
		tcpostgres.BasicWaitStrategies(),
	)
	if err != nil {
		t.Fatalf("start postgres: %v", err)
	}
	t.Cleanup(func() { _ = pgc.Terminate(ctx) })

	connStr, err := pgc.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatalf("conn string: %v", err)
	}
	pool, err := Connect(ctx, connStr)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	repo := NewRepository(pool)
	get := func(region string) []string {
		t.Helper()
		got, err := repo.GetRegionReservedCIDRs(ctx, region)
		if err != nil {
			t.Fatalf("get %s: %v", region, err)
		}
		return got
	}

	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	seeded := get("lk")
	if len(seeded) == 0 {
		t.Fatal("schema seed must give lk a reserved list")
	}

	want := []string{"10.42.0.0/16:host-pod-network", "198.51.100.0/25:external-ip-pool"}
	// lk last, so the empty-list run below starts from lk's custom list.
	for _, region := range []string{"new-region", "lk"} {
		if err := MigrateWith(ctx, pool, MigrateOptions{Region: region, ReservedCIDRs: want}); err != nil {
			t.Fatalf("migrate with %s list: %v", region, err)
		}
		if got := get(region); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s reserved_cidrs = %v, want %v", region, got, want)
		}
	}

	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate without a list: %v", err)
	}
	if got := get("lk"); !reflect.DeepEqual(got, seeded) {
		t.Fatalf("lk without a list = %v, want the seed %v", got, seeded)
	}
	if got := get("new-region"); !reflect.DeepEqual(got, want) {
		t.Fatalf("new-region without a list = %v, want its own %v", got, want)
	}

	if err := MigrateWith(ctx, pool, MigrateOptions{ReservedCIDRs: want}); err == nil {
		t.Fatal("a list without a region must be refused")
	}
}
