// Package handlers — keyvault_rotate.go
//
// The ordering of a Key Vault credential rotation, kept out of the HTTP
// handler so it can be tested without a database or a cluster.
package handlers

import (
	"context"
	"errors"
	"fmt"
)

// The stages a rotation can fail at. The handler turns these into fixed
// client messages: the wrapped error carries provider detail (Secret names,
// the API-server URL, the pod-proxy path) that must not leave the process.
var (
	errRotateEnumerate = errors.New("failed to enumerate existing credentials")
	errRotateMint      = errors.New("failed to mint new credentials")
	errRotatePatch     = errors.New("new credentials minted but in-cluster Secret patch failed; retry rotate")
)

// secretIDRotator is the part of providers.KVIProvisioner that rotation uses.
type secretIDRotator interface {
	ListSecretIDAccessors(ctx context.Context, tenantSlug, podName, role, token string) ([]string, error)
	DestroySecretIDAccessor(ctx context.Context, tenantSlug, podName, role, accessor, token string) error
	GenerateSecretID(ctx context.Context, tenantSlug, podName, role, token string) (secretID, accessor string, err error)
	PatchCredentialsSecret(ctx context.Context, namespace, name string, data map[string][]byte) error
}

// rotateSecretID mints a new secret_id, writes it to the credentials Secret,
// and only then revokes the accessors it replaces.
//
// Minting first means a failure at any step leaves a working credential
// behind: if the mint fails nothing has been revoked, and if the Secret patch
// fails the old accessors are still valid and the new secret_id is simply
// never handed out. Revoking first, as this used to, could leave the vault
// with no working credentials at all.
//
// An accessor that cannot be revoked does not fail the rotation, since the new
// credential is already live; it comes back in stranded so the caller can log
// it and the next rotation retries.
func rotateSecretID(ctx context.Context, kvi secretIDRotator, tenantSlug, podName, role,
	namespace, secretName, token string) (secretID, accessor string, stranded []string, err error) {
	old, err := kvi.ListSecretIDAccessors(ctx, tenantSlug, podName, role, token)
	if err != nil {
		return "", "", nil, fmt.Errorf("%w: %w", errRotateEnumerate, err)
	}

	secretID, accessor, err = kvi.GenerateSecretID(ctx, tenantSlug, podName, role, token)
	if err != nil {
		return "", "", nil, fmt.Errorf("%w: %w", errRotateMint, err)
	}

	if err := kvi.PatchCredentialsSecret(ctx, namespace, secretName, map[string][]byte{
		"secret_id": []byte(secretID),
	}); err != nil {
		return secretID, accessor, nil, fmt.Errorf("%w (Secret %s/%s): %w",
			errRotatePatch, namespace, secretName, err)
	}

	for _, acc := range old {
		if err := kvi.DestroySecretIDAccessor(ctx, tenantSlug, podName, role, acc, token); err != nil {
			stranded = append(stranded, acc)
		}
	}
	return secretID, accessor, stranded, nil
}
