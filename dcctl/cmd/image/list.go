package image

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"

	"github.com/spf13/cobra"
	"github.com/wso2/dcctl/cmd/internal/cliutil"
	"github.com/wso2/dcctl/internal/client"
	dcapi "github.com/wso2/dcctl/internal/client/generated"
	dcconfig "github.com/wso2/dcctl/internal/config"
)

func newListCmd() *cobra.Command {
	var outputJSON bool
	var region, zone string

	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the VM image catalog",
		Long: `List the images VMs and clusters can boot from, with each image's state in
one zone: --region/--zone (for example your VNet's zone), else the local zone.
A VM or cluster can use an image once it is ready in its zone. Pass the NAME
(or the display name) to --image. Platform admins manage the catalog
('dcctl admin image').

Example:
  dcctl image list
  dcctl image list --region lk --zone zone-2
  dcctl vm create --name web-01 --image ubuntu-24-04 ...`,
		RunE: func(cmd *cobra.Command, args []string) error {
			tenantFlag, _ := cmd.Root().PersistentFlags().GetString("tenant")
			tenantID, err := dcconfig.GetTenantID(tenantFlag)
			if err != nil {
				return err
			}
			if (region == "") != (zone == "") {
				return fmt.Errorf("--region and --zone must be given together")
			}
			return runListImages(cmd.Context(), tenantID, region, zone, outputJSON)
		},
	}
	cmd.Flags().BoolVar(&outputJSON, "json", false, "Output as JSON")
	cmd.Flags().StringVar(&region, "region", "", "Region of the zone to show image states for (with --zone)")
	cmd.Flags().StringVar(&zone, "zone", "", "Zone to show image states for (with --region; default: the local zone)")
	return cmd
}

func runListImages(ctx context.Context, tenantID, region, zone string, outputJSON bool) error {
	creds, err := dcconfig.LoadCredentials()
	if err != nil {
		return err
	}
	apiClient := client.New(creds)

	params := &dcapi.ListImagesParams{}
	if region != "" {
		params.Region, params.Zone = &region, &zone
	}
	resp, err := apiClient.Typed.ListImagesWithResponse(ctx, tenantID, params)
	if err != nil {
		return fmt.Errorf("GET /v1/tenants/%s/images: %w", tenantID, err)
	}
	if resp.StatusCode() != http.StatusOK || resp.JSON200 == nil {
		return cliutil.APIErrorf(resp.StatusCode(), resp.Body)
	}
	images := *resp.JSON200

	if outputJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(images)
	}

	if len(images) == 0 {
		fmt.Println("The image catalog is empty. Ask a platform admin to add images.")
		return nil
	}

	fmt.Printf("%-20s  %-28s  %s\n", "NAME", "DISPLAY NAME", "STATUS")
	for _, im := range images {
		status := string(im.Status)
		if im.Status == dcapi.ImageStatusImporting {
			status += fmt.Sprintf(" %d%%", im.Progress)
		}
		fmt.Printf("%-20s  %-28s  %s\n", im.Name, im.DisplayName, status)
	}
	return nil
}
