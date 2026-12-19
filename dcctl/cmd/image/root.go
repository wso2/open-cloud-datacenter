// Package image provides the `dcctl image` command group.
package image

import "github.com/spf13/cobra"

// NewImageCmd returns the `dcctl image` parent command. Tenants can only list
// the image catalog; platform admins manage it with `dcctl admin image`.
func NewImageCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "image",
		Short: "List the VM image catalog",
	}
	cmd.AddCommand(newListCmd())
	return cmd
}
