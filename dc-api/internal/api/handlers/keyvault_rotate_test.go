// Package handlers — keyvault_rotate_test.go
//
// The order of a credential rotation, with a fake rotator: no DB, no cluster.
package handlers

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeRotator records every call in order so a test can assert what happened
// before what, and fails the calls a test asks it to.
type fakeRotator struct {
	old []string
	// order is one entry per call: "list", "mint", "patch", "destroy:<accessor>".
	order []string

	mintErr    error
	patchErr   error
	listErr    error
	destroyErr map[string]error
}

func (f *fakeRotator) ListSecretIDAccessors(_ context.Context, _, _, _, _ string) ([]string, error) {
	f.order = append(f.order, "list")
	if f.listErr != nil {
		return nil, f.listErr
	}
	return f.old, nil
}

func (f *fakeRotator) GenerateSecretID(_ context.Context, _, _, _, _ string) (string, string, error) {
	f.order = append(f.order, "mint")
	if f.mintErr != nil {
		return "", "", f.mintErr
	}
	return "new-secret-id", "new-accessor", nil
}

func (f *fakeRotator) PatchCredentialsSecret(_ context.Context, _, _ string, data map[string][]byte) error {
	f.order = append(f.order, "patch")
	if f.patchErr != nil {
		return f.patchErr
	}
	if string(data["secret_id"]) != "new-secret-id" {
		return errors.New("patch carried the wrong secret_id")
	}
	return nil
}

func (f *fakeRotator) DestroySecretIDAccessor(_ context.Context, _, _, _, accessor, _ string) error {
	f.order = append(f.order, "destroy:"+accessor)
	if err := f.destroyErr[accessor]; err != nil {
		return err
	}
	return nil
}

func rotate(f *fakeRotator) (string, string, []string, error) {
	return rotateSecretID(context.Background(), f, "tenant", "openbao-0", "kv-vault",
		"ns", "kv-creds", "token")
}

func TestRotateSecretID_MintsBeforeItRevokes(t *testing.T) {
	f := &fakeRotator{old: []string{"acc-1", "acc-2"}}

	secretID, accessor, stranded, err := rotate(f)
	require.NoError(t, err)
	assert.Equal(t, "new-secret-id", secretID)
	assert.Equal(t, "new-accessor", accessor)
	assert.Empty(t, stranded)
	assert.Equal(t, []string{"list", "mint", "patch", "destroy:acc-1", "destroy:acc-2"}, f.order,
		"the new credential must be minted and stored before the old ones are revoked")
}

func TestRotateSecretID_MintFailureRevokesNothing(t *testing.T) {
	f := &fakeRotator{old: []string{"acc-1"}, mintErr: errors.New("openbao said no")}

	_, _, _, err := rotate(f)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "failed to mint new credentials")
	assert.Equal(t, []string{"list", "mint"}, f.order,
		"a failed mint must leave the existing credential alone")
}

func TestRotateSecretID_SecretPatchFailureRevokesNothing(t *testing.T) {
	f := &fakeRotator{old: []string{"acc-1", "acc-2"}, patchErr: errors.New("conflict")}

	secretID, _, _, err := rotate(f)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "ns/kv-creds")
	assert.Equal(t, "new-secret-id", secretID, "the minted secret_id is returned for the caller to log")
	assert.Equal(t, []string{"list", "mint", "patch"}, f.order,
		"the old accessors stay valid when the Secret write fails")
}

func TestRotateSecretID_AccessorThatCannotBeRevokedIsReported(t *testing.T) {
	f := &fakeRotator{
		old:        []string{"acc-1", "acc-2"},
		destroyErr: map[string]error{"acc-1": errors.New("403")},
	}

	secretID, _, stranded, err := rotate(f)
	require.NoError(t, err, "the new credential is live, so rotation itself succeeded")
	assert.Equal(t, "new-secret-id", secretID)
	assert.Equal(t, []string{"acc-1"}, stranded)
	assert.True(t, strings.HasSuffix(f.order[len(f.order)-1], "acc-2"), "every old accessor is attempted")
}

func TestRotateSecretID_ListFailureMintsNothing(t *testing.T) {
	f := &fakeRotator{listErr: errors.New("403")}

	_, _, _, err := rotate(f)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "failed to enumerate existing credentials")
	assert.Equal(t, []string{"list"}, f.order)
}

// The handler picks the client message by stage, so each failure has to keep
// its sentinel wrapped while carrying the provider detail for the log.
func TestRotateSecretID_FailuresKeepTheirStage(t *testing.T) {
	cases := []struct {
		name    string
		f       *fakeRotator
		target  error
		carries string
	}{
		{"enumerate", &fakeRotator{listErr: errors.New("403")}, errRotateEnumerate, "403"},
		{"mint", &fakeRotator{mintErr: errors.New("403")}, errRotateMint, "403"},
		{"patch", &fakeRotator{patchErr: errors.New("conflict")}, errRotatePatch, "conflict"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, _, _, err := rotate(c.f)
			require.Error(t, err)
			assert.ErrorIs(t, err, c.target)
			assert.Contains(t, err.Error(), c.carries,
				"the provider detail stays in the wrapped error for the log")
		})
	}
}
