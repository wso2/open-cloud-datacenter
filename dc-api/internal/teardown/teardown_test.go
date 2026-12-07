package teardown

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rs/zerolog"

	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers/common"
)

// fakeRepo records which deletes were finished.
type fakeRepo struct {
	mu               sync.Mutex
	projects         []models.Project
	tenants          []models.Tenant
	finishedProjects []uuid.UUID
	finishedTenants  []uuid.UUID
	finishErr        error
	sharedNamespace  bool
	liveUUIDs        map[uuid.UUID]bool
	done             map[uuid.UUID]bool // finished deletes, as the row would be gone
}

// withDeleting mimics db.withDeleting: a finished delete stops at once,
// otherwise step runs and, once the namespace is gone, the rows are removed.
func (r *fakeRepo) withDeleting(u uuid.UUID, step func(context.Context) (bool, error), finished *[]uuid.UUID) (bool, error) {
	r.mu.Lock()
	if r.done[u] {
		r.mu.Unlock()
		return true, nil
	}
	r.mu.Unlock()
	gone, err := step(context.Background())
	if err != nil || !gone {
		return false, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.finishErr != nil {
		return false, r.finishErr
	}
	*finished = append(*finished, u)
	if r.done == nil {
		r.done = map[uuid.UUID]bool{}
	}
	r.done[u] = true
	return true, nil
}

func (r *fakeRepo) WithDeletingProject(_ context.Context, u uuid.UUID, step func(context.Context) (bool, error)) (bool, error) {
	return r.withDeleting(u, step, &r.finishedProjects)
}

func (r *fakeRepo) WithDeletingTenant(_ context.Context, u uuid.UUID, step func(context.Context) (bool, error)) (bool, error) {
	return r.withDeleting(u, step, &r.finishedTenants)
}

func (r *fakeRepo) ListDeletingProjects(context.Context) ([]models.Project, error) {
	return r.projects, nil
}

func (r *fakeRepo) ListDeletingTenants(context.Context) ([]models.Tenant, error) {
	return r.tenants, nil
}

func (r *fakeRepo) NamespaceShared(context.Context, string, string, string) (bool, error) {
	return r.sharedNamespace, nil
}

func (r *fakeRepo) ProjectUUIDExists(_ context.Context, u uuid.UUID) (bool, error) {
	return r.liveUUIDs[u], nil
}

func (r *fakeRepo) TenantUUIDExists(_ context.Context, u uuid.UUID) (bool, error) {
	return r.liveUUIDs[u], nil
}

func (r *fakeRepo) finished() (projects, tenants int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.finishedProjects), len(r.finishedTenants)
}

// fakeNS is a namespace provisioner whose namespaces need `callsUntilGone`
// delete calls before they report gone.
type fakeNS struct {
	mu             sync.Mutex
	callsUntilGone int
	err            error
	calls          int
	labelOwner     uuid.UUID // when set, deletes for any other UUID are refused
	deletedAs      []string
}

func (f *fakeNS) step(as interface{ String() string }) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.labelOwner != uuid.Nil && as.String() != f.labelOwner.String() {
		return false, &common.NamespaceOwnerError{Namespace: "dc-ns", Owner: f.labelOwner.String()}
	}
	f.deletedAs = append(f.deletedAs, as.String())
	f.calls++
	if f.err != nil {
		return false, f.err
	}
	return f.calls >= f.callsUntilGone, nil
}

func (f *fakeNS) EnsureProjectNamespace(context.Context, string, string, interface{ String() string }, int, int, int, int) error {
	return nil
}

func (f *fakeNS) DeleteProjectNamespace(_ context.Context, _, _ string, as interface{ String() string }) (bool, error) {
	return f.step(as)
}

func (f *fakeNS) EnsureTenantNamespace(context.Context, string, interface{ String() string }) error {
	return nil
}

func (f *fakeNS) DeleteTenantNamespace(_ context.Context, _ string, as interface{ String() string }) (bool, error) {
	return f.step(as)
}

func project() models.Project {
	return models.Project{ID: "web", TenantID: "acme", ProjectUUID: uuid.New(), Status: models.LifecycleDeleting}
}

func tenant() models.Tenant {
	return models.Tenant{ID: "acme", TenantUUID: uuid.New(), Status: models.LifecycleDeleting}
}

func TestFinishProjectWaitsForNamespace(t *testing.T) {
	repo := &fakeRepo{}
	ns := &fakeNS{callsUntilGone: 2}
	s := New(repo, ns, ns, zerolog.Nop())
	p := project()

	done, err := s.FinishProject(context.Background(), p)
	if err != nil || done {
		t.Fatalf("first call: done=%v err=%v, want not done while the namespace terminates", done, err)
	}
	if n, _ := repo.finished(); n != 0 {
		t.Fatalf("rows removed before the namespace was gone")
	}
	done, err = s.FinishProject(context.Background(), p)
	if err != nil || !done {
		t.Fatalf("second call: done=%v err=%v, want done", done, err)
	}
	if repo.finishedProjects[0] != p.ProjectUUID {
		t.Errorf("finished %v, want %v", repo.finishedProjects[0], p.ProjectUUID)
	}
}

func TestFinishProjectNamespaceError(t *testing.T) {
	repo := &fakeRepo{}
	ns := &fakeNS{err: errors.New("namespace belongs to someone else")}
	s := New(repo, ns, ns, zerolog.Nop())
	if done, err := s.FinishProject(context.Background(), project()); err == nil || done {
		t.Fatalf("done=%v err=%v, want the namespace error", done, err)
	}
	if n, _ := repo.finished(); n != 0 {
		t.Fatal("rows removed although the namespace delete failed")
	}
}

func TestFinishWithoutKubernetes(t *testing.T) {
	repo := &fakeRepo{}
	s := New(repo, nil, nil, zerolog.Nop())
	if done, err := s.FinishProject(context.Background(), project()); err != nil || !done {
		t.Fatalf("project: done=%v err=%v, want done", done, err)
	}
	if done, err := s.FinishTenant(context.Background(), tenant()); err != nil || !done {
		t.Fatalf("tenant: done=%v err=%v, want done", done, err)
	}
}

func TestFinishRepoError(t *testing.T) {
	repo := &fakeRepo{finishErr: errors.New("foreign key violation")}
	s := New(repo, nil, nil, zerolog.Nop())
	if done, err := s.FinishTenant(context.Background(), tenant()); err == nil || done {
		t.Fatalf("done=%v err=%v, want the repo error", done, err)
	}
}

func TestResumeAll(t *testing.T) {
	repo := &fakeRepo{
		projects: []models.Project{project(), project()},
		tenants:  []models.Tenant{tenant()},
	}
	s := New(repo, &fakeNS{callsUntilGone: 1}, &fakeNS{callsUntilGone: 1}, zerolog.Nop())
	s.ResumeAll(context.Background())
	projects, tenants := repo.finished()
	if projects != 2 || tenants != 1 {
		t.Fatalf("finished %d projects and %d tenants, want 2 and 1", projects, tenants)
	}
}

func TestFollowProjectRetriesUntilDone(t *testing.T) {
	repo := &fakeRepo{}
	ns := &fakeNS{callsUntilGone: 2}
	s := New(repo, ns, ns, zerolog.Nop())
	s.followEvery = 10 * time.Millisecond
	s.FollowProject("tester", project())
	if n, _ := repo.finished(); n != 1 {
		t.Fatalf("finished %d projects, want 1", n)
	}
	if ns.calls != 2 {
		t.Errorf("namespace delete called %d times, want 2", ns.calls)
	}
}

func TestFollowTenantGivesUp(t *testing.T) {
	repo := &fakeRepo{}
	ns := &fakeNS{callsUntilGone: 1 << 30} // never gone
	s := New(repo, ns, ns, zerolog.Nop())
	s.followFor = 50 * time.Millisecond
	s.followEvery = 10 * time.Millisecond
	s.FollowTenant("tester", tenant())
	if _, n := repo.finished(); n != 0 {
		t.Fatal("tenant finished although its namespace never went away")
	}
}

func TestFinishLeavesSharedNamespace(t *testing.T) {
	repo := &fakeRepo{sharedNamespace: true}
	ns := &fakeNS{callsUntilGone: 1}
	s := New(repo, ns, ns, zerolog.Nop())
	if done, err := s.FinishProject(context.Background(), project()); err != nil || !done {
		t.Fatalf("project: done=%v err=%v, want done", done, err)
	}
	if done, err := s.FinishTenant(context.Background(), tenant()); err != nil || !done {
		t.Fatalf("tenant: done=%v err=%v, want done", done, err)
	}
	if ns.calls != 0 {
		t.Errorf("namespace delete called %d times; a shared namespace must be left alone", ns.calls)
	}
	if p, tn := repo.finished(); p != 1 || tn != 1 {
		t.Errorf("finished %d projects and %d tenants, want 1 and 1", p, tn)
	}
}

func TestFinishRemovesStrayOfGoneOwner(t *testing.T) {
	stray := uuid.New() // labelled owner, no longer in the database
	repo := &fakeRepo{}
	ns := &fakeNS{callsUntilGone: 1, labelOwner: stray}
	s := New(repo, ns, ns, zerolog.Nop())
	if done, err := s.FinishProject(context.Background(), project()); err != nil || !done {
		t.Fatalf("done=%v err=%v, want the stray removed and the project finished", done, err)
	}
	if len(ns.deletedAs) != 1 || ns.deletedAs[0] != stray.String() {
		t.Errorf("deleted as %v, want once as the stray's owner %s", ns.deletedAs, stray)
	}
}

func TestFinishLeavesLiveOwnersNamespace(t *testing.T) {
	other := uuid.New()
	repo := &fakeRepo{liveUUIDs: map[uuid.UUID]bool{other: true}}
	ns := &fakeNS{callsUntilGone: 1, labelOwner: other}
	s := New(repo, ns, ns, zerolog.Nop())
	done, err := s.FinishProject(context.Background(), project())
	var owned *common.NamespaceOwnerError
	if done || !errors.As(err, &owned) {
		t.Fatalf("done=%v err=%v, want not done with a NamespaceOwnerError", done, err)
	}
	if len(ns.deletedAs) != 0 {
		t.Errorf("deleted %v; a live owner's namespace must be left alone", ns.deletedAs)
	}
	if n, _ := repo.finished(); n != 0 {
		t.Error("project rows removed although its namespace couldn't be")
	}
}

func TestStaleWorkerStopsWithoutTouchingNamespace(t *testing.T) {
	repo := &fakeRepo{}
	ns := &fakeNS{callsUntilGone: 1}
	s := New(repo, ns, ns, zerolog.Nop())
	p := project()
	if done, err := s.FinishProject(context.Background(), p); err != nil || !done {
		t.Fatalf("first worker: done=%v err=%v", done, err)
	}
	calls := ns.calls
	// A second worker still holding p (e.g. the loop after the follow-up
	// task finished it) must stop before any namespace call.
	if done, err := s.FinishProject(context.Background(), p); err != nil || !done {
		t.Fatalf("second worker: done=%v err=%v, want done", done, err)
	}
	if ns.calls != calls {
		t.Errorf("second worker called the namespace delete %d more times; want 0", ns.calls-calls)
	}
}
