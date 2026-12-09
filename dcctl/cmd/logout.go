package cmd

import (
	"context"
	"fmt"
	"time"

	"github.com/spf13/cobra"

	dcconfig "github.com/wso2/dcctl/internal/config"
)

func newLogoutCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "logout",
		Short: "Clear stored credentials",
		Long:  `Remove the saved access and refresh tokens from ~/.dcctl/credentials.json.`,
		RunE: func(cmd *cobra.Command, args []string) error {
			// Waits for a token renewal another dcctl command may be running.
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			removed, err := dcconfig.RemoveCredentials(ctx)
			if err != nil {
				return err
			}
			if !removed {
				fmt.Println("Not logged in.")
				return nil
			}
			fmt.Println("Logged out. Run `dcctl login` to authenticate again.")
			return nil
		},
	}
}
