package openbao

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// ── KV-v2 secret maintenance ────────────────────────────────────────────────
//
// The operator does not read or write secret values. These calls exist so it
// can enforce a vault's recovery window: find secrets whose latest version
// was deleted long enough ago, and purge them.

// KVVersion is one entry of a secret's version metadata.
type KVVersion struct {
	// DeletionTime is RFC 3339, or empty when the version is not deleted.
	// It can lie in the future: older mounts stamped every version with a
	// scheduled deletion time.
	DeletionTime string `json:"deletion_time"`
	Destroyed    bool   `json:"destroyed"`
}

// KVMetadata is the subset of GET /v1/<mount>/metadata/<key> the operator
// reads. Versions is keyed by version number.
type KVMetadata struct {
	CurrentVersion int                  `json:"current_version"`
	Versions       map[string]KVVersion `json:"versions"`
}

// ListKVKeys lists the keys directly under prefix ("" for the mount root).
// Entries ending in "/" are folders. Returns nil when there is nothing
// under prefix.
func (c *Client) ListKVKeys(ctx context.Context, mountPath, prefix string) ([]string, error) {
	var resp struct {
		Data struct {
			Keys []string `json:"keys"`
		} `json:"data"`
	}
	path := "/v1/" + mountPath + "/metadata/" + strings.TrimPrefix(prefix, "/")
	_, err := c.doQuery(ctx, http.MethodGet, path, url.Values{"list": {"true"}}, nil, &resp)
	if isHTTPStatus(err, http.StatusNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("list %s keys under %q: %w", mountPath, prefix, err)
	}
	return resp.Data.Keys, nil
}

// ReadKVMetadata reads a secret's version metadata (never its value).
func (c *Client) ReadKVMetadata(ctx context.Context, mountPath, key string) (*KVMetadata, error) {
	var resp struct {
		Data KVMetadata `json:"data"`
	}
	if _, err := c.do(ctx, http.MethodGet, "/v1/"+mountPath+"/metadata/"+key, nil, &resp); err != nil {
		return nil, fmt.Errorf("read metadata of %q: %w", key, err)
	}
	return &resp.Data, nil
}

// UndeleteKVVersions clears the deletion time of the given versions.
func (c *Client) UndeleteKVVersions(ctx context.Context, mountPath, key string, versions []int) error {
	body := map[string]any{"versions": versions}
	if _, err := c.do(ctx, http.MethodPost, "/v1/"+mountPath+"/undelete/"+key, body, nil); err != nil {
		return fmt.Errorf("undelete versions %v of %q: %w", versions, key, err)
	}
	return nil
}

// PurgeKVSecret permanently removes a secret: every version and its
// metadata. A secret that is already gone counts as purged.
func (c *Client) PurgeKVSecret(ctx context.Context, mountPath, key string) error {
	_, err := c.do(ctx, http.MethodDelete, "/v1/"+mountPath+"/metadata/"+key, nil, nil)
	if err == nil || isHTTPStatus(err, http.StatusNotFound) {
		return nil
	}
	return fmt.Errorf("purge %q: %w", key, err)
}
