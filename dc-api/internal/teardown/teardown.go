// Package teardown finishes tenant and project deletes.
//
// A delete request only marks the tenant or project DELETING (see
// db.MarkProjectDeleting / db.MarkTenantDeleting) and returns 202. This
// package does the rest: it deletes the Kubernetes namespace, waits for it to
// be gone, then removes the database rows (db.WithDeleting*).
//
// Two callers drive it. The handler follows its own delete for a few minutes
// (Follow*), so a typical delete completes promptly. Run is a background loop
// that resumes every tenant and project left DELETING, which covers a dc-api
// restart mid-delete and a namespace that takes longer to terminate. Both
// paths are idempotent, so running them together is safe.
package teardown

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/rs/zerolog"

	"github.com/wso2/dc-api/internal/audit"
	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
	"github.com/wso2/dc-api/internal/providers/common"
)

// Repo is the subset of db.Repository teardown needs.
type Repo interface {
	WithDeletingProject(ctx context.Context, projectUUID uuid.UUID, step func(context.Context) (bool, error)) (bool, error)
	WithDeletingTenant(ctx context.Context, tenantUUID uuid.UUID, step func(context.Context) (bool, error)) (bool, error)
	ListDeletingProjects(ctx context.Context) ([]models.Project, error)
	ListDeletingTenants(ctx context.Context) ([]models.Tenant, error)
	NamespaceShared(ctx context.Context, ns, selfTenant, selfProject string) (bool, error)
	ProjectUUIDExists(ctx context.Context, u uuid.UUID) (bool, error)
	TenantUUIDExists(ctx context.Context, u uuid.UUID) (bool, error)
}

const (
	defaultInterval = 60 * time.Second
	followFor       = 3 * time.Minute
	followEvery     = 5 * time.Second
	stepTimeout     = 30 * time.Second
)

// Service finishes tenant and project deletes.
type Service struct {
	repo        Repo
	projectNS   providers.ProjectNamespaceProvisioner // nil: no namespaces to remove
	tenantNS    providers.TenantNamespaceProvisioner  // nil: no namespaces to remove
	interval    time.Duration
	followFor   time.Duration
	followEvery time.Duration
	log         zerolog.Logger
}

// New returns a Service. Either provisioner may be nil when dc-api runs
// without Kubernetes; the delete then only removes database rows.
func New(repo Repo, projectNS providers.ProjectNamespaceProvisioner, tenantNS providers.TenantNamespaceProvisioner, log zerolog.Logger) *Service {
	return &Service{
		repo:        repo,
		projectNS:   projectNS,
		tenantNS:    tenantNS,
		interval:    defaultInterval,
		followFor:   followFor,
		followEvery: followEvery,
		log:         log.With().Str("component", "teardown").Logger(),
	}
}

// WithInterval overrides Run's polling interval (tests).
func (s *Service) WithInterval(d time.Duration) *Service {
	s.interval = d
	return s
}

// FinishProject runs one teardown step for a DELETING project: it deletes the
// project's namespace and, once it is gone, the project's rows. The step runs
// under the project's row lock (Repo.WithDeletingProject), so a second worker
// for the same project waits, and then stops without touching Kubernetes once
// the first has finished. It reports whether the project is fully deleted.
func (s *Service) FinishProject(ctx context.Context, p models.Project) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, stepTimeout)
	defer cancel()
	return s.repo.WithDeletingProject(ctx, p.ProjectUUID, func(ctx context.Context) (bool, error) {
		if s.projectNS == nil {
			return true, nil
		}
		ns := common.NamespaceForProject(p.TenantID, p.ID)
		shared, err := s.repo.NamespaceShared(ctx, ns, p.TenantID, p.ID)
		if err != nil {
			return false, err
		}
		if shared {
			// A collision from before create-time checks existed: the
			// namespace still belongs to another tenant or project.
			s.log.Warn().Str("namespace", ns).Str("tenant", p.TenantID).Str("project", p.ID).
				Msg("namespace is shared with another tenant or project; leaving it")
			return true, nil
		}
		return s.deleteNamespace(ctx, p.ProjectUUID, s.repo.ProjectUUIDExists,
			func(owner uuid.UUID) (bool, error) {
				return s.projectNS.DeleteProjectNamespace(ctx, p.TenantID, p.ID, owner)
			})
	})
}

// deleteNamespace deletes a namespace as owner want. If the namespace is
// labelled for a different owner that no longer exists in the database, it is
// a stray left by an earlier tenant or project with the same name (e.g. one
// deleted while its namespace was still being created): it is deleted as that
// owner, still subject to the provider's VM and volume guard. A namespace
// labelled for a live owner, or with no owner label, is left alone.
func (s *Service) deleteNamespace(ctx context.Context, want uuid.UUID,
	exists func(context.Context, uuid.UUID) (bool, error),
	del func(owner uuid.UUID) (bool, error)) (bool, error) {
	gone, err := del(want)
	var owned *common.NamespaceOwnerError
	if err == nil || !errors.As(err, &owned) || owned.Owner == "" {
		return gone, err
	}
	other, perr := uuid.Parse(owned.Owner)
	if perr != nil {
		return false, err
	}
	live, lerr := exists(ctx, other)
	if lerr != nil {
		return false, lerr
	}
	if live {
		return false, err
	}
	s.log.Warn().Str("namespace", owned.Namespace).Str("previous_owner", owned.Owner).
		Msg("removing a namespace left by an earlier owner that no longer exists")
	return del(other)
}

// FinishTenant is FinishProject for a DELETING tenant.
func (s *Service) FinishTenant(ctx context.Context, t models.Tenant) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, stepTimeout)
	defer cancel()
	return s.repo.WithDeletingTenant(ctx, t.TenantUUID, func(ctx context.Context) (bool, error) {
		if s.tenantNS == nil {
			return true, nil
		}
		ns := common.NamespaceForTenant(t.ID)
		shared, err := s.repo.NamespaceShared(ctx, ns, t.ID, "")
		if err != nil {
			return false, err
		}
		if shared {
			s.log.Warn().Str("namespace", ns).Str("tenant", t.ID).
				Msg("namespace is shared with a project; leaving it")
			return true, nil
		}
		return s.deleteNamespace(ctx, t.TenantUUID, s.repo.TenantUUIDExists,
			func(owner uuid.UUID) (bool, error) {
				return s.tenantNS.DeleteTenantNamespace(ctx, t.ID, owner)
			})
	})
}

// FollowProject finishes p in the foreground of a background task: it retries
// for a few minutes and leaves anything slower to Run. actor is recorded on
// the audit trail. Call it from a tracked goroutine.
func (s *Service) FollowProject(actor string, p models.Project) {
	s.follow(actor, s.log.With().Str("tenant", p.TenantID).Str("project", p.ID).Logger(),
		func(ctx context.Context) (bool, error) { return s.FinishProject(ctx, p) })
}

// FollowTenant is FollowProject for a tenant.
func (s *Service) FollowTenant(actor string, t models.Tenant) {
	s.follow(actor, s.log.With().Str("tenant", t.ID).Logger(),
		func(ctx context.Context) (bool, error) { return s.FinishTenant(ctx, t) })
}

func (s *Service) follow(actor string, log zerolog.Logger, step func(context.Context) (bool, error)) {
	ctx, cancel := context.WithTimeout(audit.WithActor(context.Background(), actor), s.followFor)
	defer cancel()
	for {
		done, err := step(ctx)
		if done {
			log.Info().Msg("delete finished")
			return
		}
		if err != nil {
			log.Warn().Err(err).Msg("delete step failed; retrying")
		}
		select {
		case <-ctx.Done():
			log.Info().Msg("delete still in progress; the teardown loop will finish it")
			return
		case <-time.After(s.followEvery):
		}
	}
}

// Run resumes every DELETING project and tenant now and then on each tick,
// until ctx is cancelled.
func (s *Service) Run(ctx context.Context) {
	ctx = audit.WithActor(ctx, "teardown")
	s.log.Info().Dur("interval", s.interval).Msg("teardown loop started")
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	for {
		s.ResumeAll(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// ResumeAll makes one pass over every DELETING project and tenant.
func (s *Service) ResumeAll(ctx context.Context) {
	projects, err := s.repo.ListDeletingProjects(ctx)
	if err != nil {
		s.log.Error().Err(err).Msg("list deleting projects")
	}
	for _, p := range projects {
		if done, err := s.FinishProject(ctx, p); err != nil {
			s.log.Warn().Err(err).Str("tenant", p.TenantID).Str("project", p.ID).Msg("project delete step failed")
		} else if done {
			s.log.Info().Str("tenant", p.TenantID).Str("project", p.ID).Msg("project delete finished")
		}
	}
	tenants, err := s.repo.ListDeletingTenants(ctx)
	if err != nil {
		s.log.Error().Err(err).Msg("list deleting tenants")
	}
	for _, t := range tenants {
		if done, err := s.FinishTenant(ctx, t); err != nil {
			s.log.Warn().Err(err).Str("tenant", t.ID).Msg("tenant delete step failed")
		} else if done {
			s.log.Info().Str("tenant", t.ID).Msg("tenant delete finished")
		}
	}
}
