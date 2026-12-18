//go:build integration

package db

import (
	"context"
	"reflect"
	"testing"
	"time"

	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
)

// TestSetRegionReservedCIDRs: the configured list replaces the schema seed for
// an existing region and creates the row for a region the seed doesn't know.
func TestSetRegionReservedCIDRs(t *testing.T) {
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
	if err := Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	repo := NewRepository(pool)

	for _, region := range []string{"lk", "new-region"} {
		want := []string{"10.42.0.0/16:host-pod-network", "198.51.100.0/25:external-ip-pool"}
		if err := repo.SetRegionReservedCIDRs(ctx, region, want); err != nil {
			t.Fatalf("set %s: %v", region, err)
		}
		got, err := repo.GetRegionReservedCIDRs(ctx, region)
		if err != nil {
			t.Fatalf("get %s: %v", region, err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("%s reserved_cidrs = %v, want %v", region, got, want)
		}
	}
}
