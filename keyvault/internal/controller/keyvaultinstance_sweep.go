package controller

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	keyvaultv1alpha1 "github.com/wso2/keyvault-operator/api/v1alpha1"
	"github.com/wso2/keyvault-operator/internal/controller/openbao"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
)

// sweepInterval is how often an instance's secrets are checked against its
// recovery window.
const sweepInterval = time.Hour

// sweepResult counts what one sweep changed.
type sweepResult struct {
	Purged      int // secrets removed for good
	Unscheduled int // secrets whose scheduled deletion times were cleared
}

// maybeSweep runs sweepDeletedSecrets for cr unless it ran less than
// sweepInterval ago. A failed sweep is logged and retried on the next
// reconcile; it does not affect the instance's phase.
func (r *KeyVaultInstanceReconciler) maybeSweep(ctx context.Context, cr *keyvaultv1alpha1.KeyVaultInstance, cli *openbao.Client, mountPath string, softDeleteDays int) {
	log := logf.FromContext(ctx)
	now := time.Now()
	if last, ok := r.lastSweep.Load(cr.UID); ok && now.Sub(last.(time.Time)) < sweepInterval {
		return
	}
	res, err := sweepDeletedSecrets(ctx, cli, mountPath, time.Duration(softDeleteDays)*24*time.Hour, now)
	if res.Purged > 0 || res.Unscheduled > 0 {
		log.Info("swept deleted secrets", "mount", mountPath, "purged", res.Purged, "unscheduled", res.Unscheduled)
	}
	if err != nil {
		log.Error(err, "sweep deleted secrets", "mount", mountPath)
		return
	}
	r.lastSweep.Store(cr.UID, now)
}

// sweepDeletedSecrets enforces a vault's recovery window. For every secret
// in the mount:
//
//   - if its latest version was deleted more than retention ago, the secret
//     is purged with all its versions. Until then it can be restored, and
//     its older versions stay readable;
//   - otherwise, versions whose deletion time is still in the future are
//     undeleted. Those times were scheduled by the expiry setting older
//     operator versions applied, not by anyone deleting the secret, and
//     undeleting clears them.
//
// It reads metadata only, never secret values. A failure on one secret does
// not stop the others; all failures are returned together.
func sweepDeletedSecrets(ctx context.Context, cli *openbao.Client, mountPath string, retention time.Duration, now time.Time) (sweepResult, error) {
	var (
		res  sweepResult
		errs []error
	)
	cutoff := now.Add(-retention)

	var walk func(prefix string)
	walk = func(prefix string) {
		keys, err := cli.ListKVKeys(ctx, mountPath, prefix)
		if err != nil {
			errs = append(errs, err)
			return
		}
		for _, k := range keys {
			key := prefix + k
			if strings.HasSuffix(k, "/") {
				walk(key)
				continue
			}
			md, err := cli.ReadKVMetadata(ctx, mountPath, key)
			if err != nil {
				errs = append(errs, err)
				continue
			}
			purge, scheduled := classifySecret(md, now, cutoff)
			switch {
			case purge:
				if err := cli.PurgeKVSecret(ctx, mountPath, key); err != nil {
					errs = append(errs, err)
					continue
				}
				res.Purged++
			case len(scheduled) > 0:
				if err := cli.UndeleteKVVersions(ctx, mountPath, key, scheduled); err != nil {
					errs = append(errs, err)
					continue
				}
				res.Unscheduled++
			}
		}
	}
	walk("")
	return res, errors.Join(errs...)
}

// classifySecret decides what the sweep does with one secret. purge is true
// when the latest version was deleted before cutoff. Otherwise scheduled
// lists the versions, oldest first, whose deletion time is still in the
// future.
func classifySecret(md *openbao.KVMetadata, now, cutoff time.Time) (purge bool, scheduled []int) {
	if cur, ok := md.Versions[strconv.Itoa(md.CurrentVersion)]; ok && !cur.Destroyed {
		if t, ok := parseDeletionTime(cur.DeletionTime); ok && t.Before(cutoff) {
			return true, nil
		}
	}
	for v, meta := range md.Versions {
		if meta.Destroyed {
			continue
		}
		t, ok := parseDeletionTime(meta.DeletionTime)
		if !ok || !t.After(now) {
			continue
		}
		if n, err := strconv.Atoi(v); err == nil {
			scheduled = append(scheduled, n)
		}
	}
	slices.Sort(scheduled)
	return false, scheduled
}

// parseDeletionTime parses a KV-v2 deletion_time. ok is false when the
// version has none.
func parseDeletionTime(s string) (t time.Time, ok bool) {
	if s == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	return t, err == nil
}
