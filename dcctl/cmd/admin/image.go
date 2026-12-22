package admin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wso2/dcctl/internal/client"
	dcapi "github.com/wso2/dcctl/internal/client/generated"
	dcconfig "github.com/wso2/dcctl/internal/config"
)

// newAdminImageCmd returns `dcctl admin image`: the platform's VM image
// catalog. One catalog serves every zone; dc-api downloads each image into
// every zone's Harvester cluster and removes images that leave the catalog.
func newAdminImageCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "image",
		Short: "Manage the VM image catalog (platform-admin only)",
		Long: `Manage the platform's VM image catalog. One catalog serves every zone: dc-api
downloads each image into every zone's Harvester cluster, including zones added
later, and deletes images that leave the catalog. Tenants can only list the
catalog ('dcctl image list') and boot VMs from its images.`,
	}
	cmd.AddCommand(
		newAdminImageListCmd(),
		newAdminImageCreateCmd(),
		newAdminImageUpdateCmd(),
		newAdminImageDeleteCmd(),
	)
	return cmd
}

func adminClient() (*client.Client, error) {
	creds, err := dcconfig.LoadCredentials()
	if err != nil {
		return nil, err
	}
	return client.New(creds), nil
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func newAdminImageListCmd() *cobra.Command {
	var outputJSON bool
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the catalog with each image's state per zone",
		Long: `List the image catalog. ZONES shows each image's state in every zone:
pending (not downloaded there yet), importing (with progress), ready, failed
(retried automatically) or unknown (the zone could not be reached).`,
		Args:         cobra.NoArgs,
		SilenceUsage: true,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runAdminImageList(cmd.Context(), outputJSON)
		},
	}
	cmd.Flags().BoolVar(&outputJSON, "json", false, "Output as JSON")
	return cmd
}

func runAdminImageList(ctx context.Context, outputJSON bool) error {
	c, err := adminClient()
	if err != nil {
		return err
	}
	resp, err := c.Typed.ListCatalogImagesWithResponse(ctx)
	if err != nil {
		return fmt.Errorf("GET /v1/admin/images: %w", err)
	}
	if resp.StatusCode() != http.StatusOK || resp.JSON200 == nil {
		return apiErrorf(resp.StatusCode(), resp.Body)
	}
	images := *resp.JSON200
	if outputJSON {
		return printJSON(images)
	}
	if len(images) == 0 {
		fmt.Println("The image catalog is empty. Add one with 'dcctl admin image create'.")
		return nil
	}
	fmt.Printf("%-20s  %-28s  %s\n", "NAME", "DISPLAY NAME", "ZONES")
	for _, img := range images {
		fmt.Printf("%-20s  %-28s  %s\n", img.Name, img.DisplayName, zoneSummary(img.Zones))
	}
	return nil
}

// zoneSummary renders per-zone states as "lk/zone-1 ready, lk/zone-2 importing 40%".
func zoneSummary(zones []dcapi.ImageZoneStatus) string {
	if len(zones) == 0 {
		return "-"
	}
	parts := make([]string, 0, len(zones))
	for _, z := range zones {
		s := z.Region + "/" + z.Zone + " " + string(z.Status)
		if z.Status == dcapi.ImageStatusImporting {
			s += fmt.Sprintf(" %d%%", z.Progress)
		}
		parts = append(parts, s)
	}
	return strings.Join(parts, ", ")
}

func newAdminImageCreateCmd() *cobra.Command {
	var name, displayName, url string
	var outputJSON bool
	cmd := &cobra.Command{
		Use:   "create",
		Short: "Add an image to the catalog",
		Long: `Add an image to the catalog. Every zone downloads it from --url in the
background; 'dcctl admin image list' shows the progress. --name is a lowercase
DNS label; tenants pass it (or the display name) to --image.

Examples:
  dcctl admin image create --name ubuntu-24-04 --display-name "Ubuntu 24.04 LTS" \
    --url https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img`,
		Args:         cobra.NoArgs,
		SilenceUsage: true,
		RunE: func(cmd *cobra.Command, _ []string) error {
			c, err := adminClient()
			if err != nil {
				return err
			}
			resp, err := c.Typed.CreateCatalogImageWithResponse(cmd.Context(), dcapi.CreateCatalogImageRequest{
				Name: name, DisplayName: displayName, Url: url,
			})
			if err != nil {
				return fmt.Errorf("POST /v1/admin/images: %w", err)
			}
			if resp.StatusCode() != http.StatusAccepted || resp.JSON202 == nil {
				return apiErrorf(resp.StatusCode(), resp.Body)
			}
			if outputJSON {
				return printJSON(resp.JSON202)
			}
			fmt.Printf("Image %s added to the catalog. Every zone is downloading it;\n", resp.JSON202.Name)
			fmt.Println("check progress with 'dcctl admin image list'.")
			return nil
		},
	}
	cmd.Flags().StringVar(&name, "name", "", "Image name, a lowercase DNS label (required)")
	cmd.Flags().StringVar(&displayName, "display-name", "", "Name shown to tenants (required)")
	cmd.Flags().StringVar(&url, "url", "", "HTTP(S) URL the zones download the image from (required)")
	cmd.Flags().BoolVar(&outputJSON, "json", false, "Output as JSON")
	for _, f := range []string{"name", "display-name", "url"} {
		_ = cmd.MarkFlagRequired(f)
	}
	return cmd
}

func newAdminImageUpdateCmd() *cobra.Command {
	var displayName string
	cmd := &cobra.Command{
		Use:   "update <name>",
		Short: "Change an image's display name",
		Long: `Change an image's display name, in the catalog and in every zone. The URL
cannot change: to use a different source, add a new image and delete the old one.`,
		Args:         cobra.ExactArgs(1),
		SilenceUsage: true,
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := adminClient()
			if err != nil {
				return err
			}
			resp, err := c.Typed.UpdateCatalogImageWithResponse(cmd.Context(), args[0], dcapi.UpdateCatalogImageRequest{
				DisplayName: displayName,
			})
			if err != nil {
				return fmt.Errorf("PATCH /v1/admin/images/%s: %w", args[0], err)
			}
			if resp.StatusCode() != http.StatusOK || resp.JSON200 == nil {
				return apiErrorf(resp.StatusCode(), resp.Body)
			}
			fmt.Printf("Image %s is now shown as %q.\n", resp.JSON200.Name, resp.JSON200.DisplayName)
			return nil
		},
	}
	cmd.Flags().StringVar(&displayName, "display-name", "", "New display name (required)")
	_ = cmd.MarkFlagRequired("display-name")
	return cmd
}

func newAdminImageDeleteCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "delete <name>",
		Short: "Remove an image from the catalog",
		Long: `Remove an image from the catalog. No new VM or cluster can use it from then on.
Each zone deletes its copy once no disk there uses it; existing VMs keep running.`,
		Args:         cobra.ExactArgs(1),
		SilenceUsage: true,
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := adminClient()
			if err != nil {
				return err
			}
			resp, err := c.Typed.DeleteCatalogImageWithResponse(cmd.Context(), args[0])
			if err != nil {
				return fmt.Errorf("DELETE /v1/admin/images/%s: %w", args[0], err)
			}
			if resp.StatusCode() != http.StatusAccepted {
				return apiErrorf(resp.StatusCode(), resp.Body)
			}
			fmt.Printf("Image %s removed from the catalog. Zones delete their copies once no disk uses them.\n", args[0])
			return nil
		},
	}
	return cmd
}
