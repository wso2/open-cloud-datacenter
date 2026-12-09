package admin

import (
	"bufio"
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/wso2/dcctl/internal/auth"
	"github.com/wso2/dcctl/internal/client"
	dcconfig "github.com/wso2/dcctl/internal/config"
)

// How often and how long `admin tenant delete` polls; vars so tests can
// shorten them.
var (
	tenantDeletePoll    = 2 * time.Second
	tenantDeleteTimeout = 5 * time.Minute
)

func newAdminTenantDeleteCmd() *cobra.Command {
	var skipConfirm, noWait bool

	cmd := &cobra.Command{
		Use:   "delete <tenant-id>",
		Short: "Delete a tenant (platform-admin only)",
		Long: `Delete a tenant. The tenant must have no projects: if any remain, the delete is
refused and the error lists them. Delete them first with 'dcctl project delete'.

The tenant's service accounts and role assignments are deleted with it; its audit
history is kept. By default dcctl waits until the tenant is gone; --no-wait returns
once the delete is accepted.

This action cannot be undone.

Examples:
  dcctl admin tenant delete old-team
  dcctl admin tenant delete old-team --yes --no-wait`,
		Args:         cobra.ExactArgs(1),
		SilenceUsage: true,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runAdminTenantDelete(cmd.Context(), args[0], skipConfirm, noWait)
		},
	}
	cmd.Flags().BoolVarP(&skipConfirm, "yes", "y", false, "Skip confirmation prompt")
	cmd.Flags().BoolVar(&noWait, "no-wait", false, "Return once the delete is accepted instead of waiting until the tenant is gone")
	return cmd
}

func runAdminTenantDelete(ctx context.Context, tenantID string, skipConfirm, noWait bool) error {
	if !skipConfirm {
		fmt.Printf("Delete tenant %s? This cannot be undone. [y/N] ", tenantID)
		answer, _ := bufio.NewReader(os.Stdin).ReadString('\n')
		if a := strings.ToLower(strings.TrimSpace(answer)); a != "y" && a != "yes" {
			fmt.Println("Cancelled.")
			return nil
		}
	}

	creds, err := dcconfig.LoadCredentials()
	if err != nil {
		return err
	}
	apiClient := client.New(creds)

	resp, err := apiClient.Typed.AdminDeleteTenantWithResponse(ctx, tenantID)
	if err != nil {
		return fmt.Errorf("DELETE /v1/admin/tenants/%s: %w", tenantID, err)
	}
	if resp.StatusCode() != http.StatusAccepted {
		return apiErrorf(resp.StatusCode(), resp.Body)
	}
	if noWait {
		fmt.Printf("Deleting tenant %s.\n", tenantID)
		return nil
	}

	// GET .../cap-usage answers 404 once the tenant is gone.
	fmt.Printf("Deleting tenant %s", tenantID)
	deadline := time.Now().Add(tenantDeleteTimeout)
	for time.Now().Before(deadline) {
		time.Sleep(tenantDeletePoll)
		fmt.Print(".")
		get, err := apiClient.Typed.GetTenantCapUsageWithResponse(ctx, tenantID)
		if auth.IsSessionError(err) {
			fmt.Println()
			return fmt.Errorf("the delete was accepted, but checking on it stopped: %w", err)
		}
		if err != nil {
			continue
		}
		switch get.StatusCode() {
		case http.StatusNotFound:
			fmt.Println(" done!")
			fmt.Printf("Tenant %s deleted.\n", tenantID)
			return nil
		case http.StatusUnauthorized, http.StatusForbidden:
			fmt.Println()
			return fmt.Errorf("the delete was accepted, but checking on it failed with HTTP %d; run dcctl login and check again",
				get.StatusCode())
		}
	}
	fmt.Println()
	return fmt.Errorf("tenant %s is still being deleted after %s", tenantID, tenantDeleteTimeout)
}
