import { Link } from '@wso2/oxygen-ui';

/**
 * The "Create new" link under a picker, which opens a panel to create the
 * thing being picked. The theme styles links only as text, so a disabled one
 * is greyed out here; otherwise it would still look clickable.
 */
export function CreateNewLink({ onClick, disabled = false }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Link
      component="button"
      type="button"
      variant="body2"
      onClick={onClick}
      disabled={disabled}
      sx={{
        mt: 0.5,
        '&:disabled': { color: 'text.disabled', cursor: 'default', textDecoration: 'none' },
      }}
    >
      Create new
    </Link>
  );
}
