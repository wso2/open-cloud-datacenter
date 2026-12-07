// Package handlers — vnet.go
//
// VNetHandler implements the /v1/vnets endpoints.
//
// Mirrors the VMHandler pattern exactly:
//   - struct holds repo + provider + log
//   - constructor NewVNetHandler
//   - Create: validate → quota → DB insert PENDING → async goroutine → 202
//   - Get/List: tenant-isolated reads → 200
//   - Delete: DELETING in DB → async goroutine → 202
//
// The VNet is the top-level isolation boundary. KubeOVN sees it as a Vpc CRD;
// DC-API owns the address_space enforcement (KubeOVN Vpc has no CIDR field).
package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/rs/zerolog"
	"github.com/wso2/dc-api/internal/api/middleware"
	"github.com/wso2/dc-api/internal/async"
	"github.com/wso2/dc-api/internal/db"
	"github.com/wso2/dc-api/internal/models"
	"github.com/wso2/dc-api/internal/providers"
	"github.com/wso2/dc-api/internal/rbac"
)

// VNetHandler handles all /v1/vnets endpoints.
type VNetHandler struct {
	repo *db.Repository
	// resolve maps a VNet's (region, zone) to that zone's NetworkProvider. A VNet
	// is a root network resource; its children (subnet/nsg/peering/dns) inherit
	// its zone. In a single-zone deployment every lookup is a cache hit on the
	// same local set.
	resolve       providers.Resolver
	defaultRegion string
	defaultZone   string
	// nat/dns are the LOCAL-zone VPC NAT/CoreDNS provisioners (kubeovn driver
	// against the local kubeconfig). They have no agent path yet, so they are a
	// documented local-only constraint: the handler only invokes them for a VNet
	// in the local zone (see isLocalZone). nil = disabled (tests).
	nat providers.VPCNATProvisioner // nil = SNAT disabled (e.g. in tests)
	dns providers.VPCDNSProvisioner // nil = F20 DNS disabled (e.g. in tests)
	// tasks tracks the async provisioning goroutines so shutdown can drain
	// them (bounded). May be nil (tests) — async.Group is nil-receiver-safe.
	tasks *async.Group
	log   zerolog.Logger
}

// NewVNetHandler creates a VNetHandler with injected dependencies.
// nat and dns may be nil — when nil, the respective provisioning is skipped.
func NewVNetHandler(repo *db.Repository, resolve providers.Resolver, defaultRegion, defaultZone string, nat providers.VPCNATProvisioner, dns providers.VPCDNSProvisioner, tasks *async.Group, log zerolog.Logger) *VNetHandler {
	return &VNetHandler{repo: repo, resolve: resolve, defaultRegion: defaultRegion, defaultZone: defaultZone, nat: nat, dns: dns, tasks: tasks, log: log}
}

// network resolves the NetworkProvider for a VNet's (region, zone). Empty
// region/zone resolves to the local zone (cache hit).
func (h *VNetHandler) network(region, zone string) (providers.NetworkProvider, error) {
	set, err := h.resolve.For(region, zone)
	if err != nil {
		return nil, err
	}
	return set.Network, nil
}

// isLocalZone reports whether (region, zone) is the local zone (where dc-api
// holds direct credentials and the local NAT/DNS provisioners apply). Empty
// region/zone means "unspecified" → the local zone. The NAT/DNS plumbing has no
// agent path yet, so it is only run for local-zone VNets.
func (h *VNetHandler) isLocalZone(region, zone string) bool {
	r := region
	if r == "" {
		r = h.defaultRegion
	}
	z := zone
	if z == "" {
		z = h.defaultZone
	}
	return r == h.defaultRegion && z == h.defaultZone
}

// ── DTOs ──────────────────────────────────────────────────────────────────────

type createVNetRequest struct {
	Name         string   `json:"name"`
	AddressSpace []string `json:"address_space"`
	Region       string   `json:"region"`
	Zone         string   `json:"zone,omitempty"`
	Description  string   `json:"description"`
}

func (req *createVNetRequest) validate(reserved []ReservedCIDR) error {
	if err := validateResourceName(req.Name); err != nil {
		return err
	}
	if len(req.AddressSpace) == 0 {
		return fmt.Errorf("address_space is required; provide at least one RFC1918 CIDR")
	}
	if len(req.AddressSpace) > 5 {
		return fmt.Errorf("address_space may contain at most 5 CIDRs in M2")
	}
	if req.Region == "" {
		return fmt.Errorf("region is required")
	}
	if len(req.Description) > 256 {
		return fmt.Errorf("description must be 256 characters or fewer")
	}
	for _, cidr := range req.AddressSpace {
		if err := validateRFC1918CIDR(cidr, 8, 28); err != nil {
			return err
		}
		if err := checkNotReserved(cidr, reserved); err != nil {
			return err
		}
	}
	return nil
}

// vnetResponse is the JSON representation of a VNet resource.
// Matches the shape in §4 of the design doc.
type vnetResponse struct {
	ID           string   `json:"id"`
	TenantID     string   `json:"tenant_id"`
	Name         string   `json:"name"`
	Region       string   `json:"region"`
	Zone         string   `json:"zone,omitempty"`
	AddressSpace []string `json:"address_space"`
	Description  string   `json:"description,omitempty"`
	Status       string   `json:"status"`
	ProviderType string   `json:"provider_type"`
	Message      string   `json:"message,omitempty"`
	CreatedAt    string   `json:"created_at"`
	UpdatedAt    string   `json:"updated_at"`
}

func vnetToResponse(v *models.VNet) vnetResponse {
	return vnetResponse{
		ID:           v.ID.String(),
		TenantID:     v.TenantID,
		Name:         v.Name,
		Region:       v.Region,
		Zone:         v.Zone,
		AddressSpace: v.AddressSpace,
		Description:  v.Description,
		Status:       string(v.Status),
		ProviderType: v.ProviderType,
		Message:      v.Message,
		CreatedAt:    v.CreatedAt.Format(time.RFC3339),
		UpdatedAt:    v.UpdatedAt.Format(time.RFC3339),
	}
}

// ── Handlers ──────────────────────────────────────────────────────────────────

// Create handles POST /v1/vnets.
// Async: inserts PENDING row, spawns goroutine to call KubeOVN, returns 202.
func (h *VNetHandler) Create(w http.ResponseWriter, r *http.Request) {
	tenantID, ok := middleware.TenantFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "no tenant in context")
		return
	}
	if !requireAction(w, r, h.repo, rbac.ActionVNetWrite) {
		return
	}
	userID, _ := middleware.UserFromContext(r.Context())

	var req createVNetRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}

	// Validate region and load reserved CIDRs from the DB.
	rawCIDRs, err := h.repo.GetRegionReservedCIDRs(r.Context(), req.Region)
	if err != nil {
		h.log.Error().Err(err).Str("region", req.Region).Msg("get region reserved CIDRs")
		writeError(w, http.StatusInternalServerError, "failed to validate region")
		return
	}
	if rawCIDRs == nil {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("region %q is not a known region", req.Region))
		return
	}
	reserved, err := ParseReservedCIDRs(rawCIDRs)
	if err != nil {
		h.log.Error().Err(err).Msg("parse reserved CIDRs")
		writeError(w, http.StatusInternalServerError, "reserved CIDR configuration error")
		return
	}

	if err := req.validate(reserved); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	// Optional zone selector: when supplied it must exist in the regions/zones
	// catalog for the requested region. An empty zone stays empty and is stamped
	// to the local default in CreateVNet (byte-identical to the prior behaviour).
	if req.Zone != "" {
		known, err := h.repo.IsKnownZone(r.Context(), req.Region, req.Zone)
		if err != nil {
			h.log.Error().Err(err).Str("region", req.Region).Str("zone", req.Zone).Msg("validate zone")
			writeError(w, http.StatusInternalServerError, "failed to validate zone")
			return
		}
		if !known {
			writeError(w, http.StatusBadRequest,
				fmt.Sprintf("zone %q is not available in region %q", req.Zone, req.Region))
			return
		}
	}

	tenantUUID, ok := middleware.TenantUUIDFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "no tenant UUID in context")
		return
	}
	_, projectUUID, okP := lookupProjectUUID(w, r)
	if !okP {
		return
	}
	projectID, _ := middleware.ProjectFromContext(r.Context())

	// Quota check — use project-level quota when available.
	pq, _ := h.repo.GetProjectQuota(r.Context(), projectUUID)
	count, err := h.repo.CountVNetsByProject(r.Context(), projectUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "quota check failed")
		return
	}
	if pq != nil && count >= pq.MaxVNets {
		writeError(w, http.StatusForbidden,
			fmt.Sprintf("VNet quota exceeded: %d/%d VNets in use for this project", count, pq.MaxVNets))
		return
	}

	// Resolve the VNet's network provider for its (region, zone) before the
	// PENDING row. A VNet is a root resource; req.Zone is the optional caller
	// selector (validated above) and an empty zone resolves to the local default.
	// An unknown region/zone fails clearly here instead of stranding a PENDING row.
	network, err := h.network(req.Region, req.Zone)
	if err != nil {
		h.log.Error().Err(err).Str("region", req.Region).Str("zone", req.Zone).Msg("resolve VNet provider for region/zone")
		writeError(w, http.StatusBadRequest, "cannot place VNet in the requested region: "+err.Error())
		return
	}

	// Insert PENDING row. An empty Zone is stamped to the local default in
	// CreateVNet (byte-identical to the prior behaviour); a supplied zone is
	// persisted as-is.
	vnet := &models.VNet{
		TenantID:     tenantID,
		TenantUUID:   tenantUUID,
		ProjectID:    projectID,
		ProjectUUID:  projectUUID,
		Name:         req.Name,
		Region:       req.Region,
		Zone:         req.Zone,
		AddressSpace: req.AddressSpace,
		Description:  req.Description,
		Status:       models.StatusPending,
		ProviderType: network.Name(),
	}
	vnet, err = h.repo.CreateVNet(r.Context(), vnet)
	if err != nil {
		h.log.Error().Err(err).Str("tenant", tenantID).Msg("create vnet in DB")
		if strings.Contains(err.Error(), "23505") || strings.Contains(err.Error(), "duplicate key") {
			writeError(w, http.StatusConflict, fmt.Sprintf("a VNet named %q already exists for this tenant", req.Name))
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to register VNet")
		return
	}


	h.tasks.Go(func() {
		h.asyncProvisionVNet(network, vnet.ID, tenantID, projectID, userID, models.VNetSpec{
			Name:         req.Name,
			AddressSpace: req.AddressSpace,
			Region:       req.Region,
			Description:  req.Description,
		})
	})

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	json.NewEncoder(w).Encode(map[string]interface{}{
		"resource": vnetToResponse(vnet),
		"note":     "VNet is being provisioned. Poll GET /v1/vnets/" + vnet.ID.String() + " for status.",
	})
}

// Get handles GET /v1/tenants/{tid}/projects/{pid}/vnets/{vnet_id}.
func (h *VNetHandler) Get(w http.ResponseWriter, r *http.Request) {
	tenantUUID, ok := middleware.TenantUUIDFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "no tenant UUID in context")
		return
	}
	_, projectUUID, okP := lookupProjectUUID(w, r)
	if !okP {
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "vnet_id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid VNet ID")
		return
	}
	vnet, err := h.repo.GetVNet(r.Context(), id, tenantUUID, projectUUID)
	if err != nil {
		writeError(w, http.StatusNotFound, "VNet not found")
		return
	}
	writeJSON(w, http.StatusOK, vnetToResponse(vnet))
}

// List handles GET /v1/tenants/{tid}/projects/{pid}/vnets.
func (h *VNetHandler) List(w http.ResponseWriter, r *http.Request) {
	tenantUUID, ok := middleware.TenantUUIDFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "no tenant UUID in context")
		return
	}
	_, projectUUID, okP := lookupProjectUUID(w, r)
	if !okP {
		return
	}
	vnets, err := h.repo.ListVNetsByProject(r.Context(), tenantUUID, projectUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list VNets")
		return
	}
	resp := make([]vnetResponse, 0, len(vnets))
	for _, v := range vnets {
		resp = append(resp, vnetToResponse(v))
	}
	writeJSON(w, http.StatusOK, resp)
}

// Delete handles DELETE /v1/tenants/{tid}/projects/{pid}/vnets/{vnet_id}.
// Returns 409 if the VNet has active dependents (subnets, route tables, peerings).
func (h *VNetHandler) Delete(w http.ResponseWriter, r *http.Request) {
	if _, ok := middleware.TenantFromContext(r.Context()); !ok {
		writeError(w, http.StatusUnauthorized, "no tenant in context")
		return
	}
	if !requireAction(w, r, h.repo, rbac.ActionVNetDelete) {
		return
	}

	tenantUUID, ok := middleware.TenantUUIDFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "no tenant UUID in context")
		return
	}
	_, projectUUID, okP := lookupProjectUUID(w, r)
	if !okP {
		return
	}

	id, err := uuid.Parse(chi.URLParam(r, "vnet_id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid VNet ID")
		return
	}
	vnet, err := h.repo.GetVNet(r.Context(), id, tenantUUID, projectUUID)
	if err != nil {
		writeError(w, http.StatusNotFound, "VNet not found")
		return
	}

	// Delete guard: reject while subnets exist. A FAILED subnet only lets the
	// delete through if it never reached the cluster (no backend_uid): one
	// whose delete failed still has its KubeOVN Subnet, which would be
	// orphaned when the VPC goes.
	subnets, err := h.repo.ListSubnetsByVNet(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check VNet dependencies")
		return
	}
	var remaining []string
	for _, s := range subnets {
		if s.Status != models.StatusFailed || s.BackendUID != "" {
			remaining = append(remaining, s.ID.String())
		}
	}
	if len(remaining) > 0 {
		writeError(w, http.StatusConflict,
			fmt.Sprintf("VNet still has subnets; delete them first: %s", strings.Join(remaining, ", ")))
		return
	}

	// Delete guard: reject if route tables exist.
	routeTables, err := h.repo.ListRouteTablesByVNet(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check VNet dependencies")
		return
	}
	if len(routeTables) > 0 {
		ids := make([]string, len(routeTables))
		for i, rt := range routeTables {
			ids[i] = rt.ID.String()
		}
		writeError(w, http.StatusConflict,
			fmt.Sprintf("VNet has route tables; delete them first: %s", strings.Join(ids, ", ")))
		return
	}

	// Delete guard: reject if active peerings exist.
	peerings, err := h.repo.ListPeeringsByVNet(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check VNet dependencies")
		return
	}
	if len(peerings) > 0 {
		ids := make([]string, len(peerings))
		for i, p := range peerings {
			ids[i] = p.ID.String()
		}
		writeError(w, http.StatusConflict,
			fmt.Sprintf("VNet has active peerings; delete them first: %s", strings.Join(ids, ", ")))
		return
	}

	// Resolve the VNet's network provider for its OWN zone before marking
	// DELETING, so an unknown / unreachable zone surfaces clearly.
	network, err := h.network(vnet.Region, vnet.Zone)
	if err != nil && vnet.BackendUID != "" {
		h.log.Error().Err(err).Str("zone", vnet.Zone).Msg("resolve VNet provider for delete")
		writeError(w, http.StatusBadGateway, "cannot reach the VNet's zone to delete it: "+err.Error())
		return
	}
	// The NAT/DNS plumbing is local-only (no agent path). Only run it for a VNet
	// in the local zone; a remote VNet never had local NAT/DNS to clean up.
	localZone := h.isLocalZone(vnet.Region, vnet.Zone)

	// Mark DELETING.
	if err := h.repo.UpdateVNetStatus(r.Context(), id, models.StatusDeleting, "deletion requested", ""); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update VNet status")
		return
	}

	h.tasks.Go(func() {
		// DeleteVpcNAT alone may wait up to 3 min for the NAT objects to go.
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()

		if vnet.BackendUID == "" {
			_ = h.repo.DeleteVNet(ctx, id)
			return
		}

		// F15: remove NAT resources BEFORE deleting the VPC.
		// Doing it after means the VPC controller may have already torn down
		// dependent objects, leaving orphaned NAT resources or controller confusion.
		// No external-IP release needed — KubeOVN owns the IP and frees it when
		// IptablesEIP is deleted. Local-zone only (NAT plumbing has no agent path).
		// If the NAT can't be removed, stop: the user can retry the delete.
		if h.nat != nil && localZone {
			if natErr := h.nat.DeleteVpcNAT(ctx, vnet.BackendUID); natErr != nil {
				h.log.Error().Err(natErr).Str("vpc", vnet.BackendUID).Msg("kubeovn DeleteVpcNAT failed")
				_ = h.repo.UpdateVNetStatus(ctx, id, models.StatusFailed,
					"deletion failed: removing the NAT gateway: "+natErr.Error(), "")
				return
			}
		}

		// F20: remove the per-VPC CoreDNS Deployment BEFORE deleting the VPC.
		// The Multus secondary NIC is released when the pod terminates; no
		// separate cleanup is needed for the IP pin. Local-zone only.
		if h.dns != nil && localZone {
			if dnsErr := h.dns.DeleteVpcDNS(ctx, vnet.BackendUID); dnsErr != nil {
				h.log.Warn().Err(dnsErr).Str("vpc", vnet.BackendUID).Msg("kubeovn DeleteVpcDNS failed; proceeding with VPC delete anyway")
			}
		}

		if err := network.DeleteVNet(ctx, vnet.BackendUID); err != nil {
			h.log.Error().Err(err).Str("backend_uid", vnet.BackendUID).Msg("kubeovn DeleteVNet failed")
			_ = h.repo.UpdateVNetStatus(ctx, id, models.StatusFailed, "deletion failed: "+err.Error(), "")
			return
		}
		_ = h.repo.DeleteVNet(ctx, id)
	})

	w.WriteHeader(http.StatusAccepted)
}

// ── Async Provisioner ────────────────────────────────────────────────────────

func (h *VNetHandler) asyncProvisionVNet(network providers.NetworkProvider, resourceID uuid.UUID, tenantID, projectID, userID string, spec models.VNetSpec) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()

	fail := func(msg string, err error) {
		h.log.Error().Err(err).Str("vnet", spec.Name).Msg(msg)
		_ = h.repo.UpdateVNetStatus(ctx, resourceID, models.StatusFailed,
			msg+": "+err.Error(), "")
	}

	// ── 1. Create KubeOVN VPC ─────────────────────────────────────────────────
	providerRes, err := network.CreateVNet(ctx, tenantID, projectID, spec)
	if err != nil {
		fail("kubeovn CreateVNet failed", err)
		return
	}
	vpcName := providerRes.BackendUID

	// VPC SNAT is provisioned by the subnet handler when the first subnet on
	// this VPC reaches ACTIVE — not here. VNet creation alone has no subnet
	// to route to, so there's nothing for the NAT chain to wire up yet.

	_ = h.repo.UpdateVNetStatus(ctx, resourceID, models.StatusActive,
		"VNet provisioned", vpcName)
}
