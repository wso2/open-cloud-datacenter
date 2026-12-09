import { Box, PageContent, PageTitle, Typography } from '@wso2/oxygen-ui';

interface PlaceholderPageProps {
  title: string;
  subtitle?: string;
  description?: string;
}

export default function PlaceholderPage({ title, subtitle, description }: PlaceholderPageProps) {
  return (
    <PageContent>
      <PageTitle>
        <PageTitle.Header>{title}</PageTitle.Header>
        {subtitle && <PageTitle.SubHeader>{subtitle}</PageTitle.SubHeader>}
      </PageTitle>
      <Box
        sx={{
          mt: 3,
          p: 3,
          border: 1,
          borderStyle: 'dashed',
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'action.hover',
          color: 'text.secondary',
        }}
      >
        <Typography variant="body2">{description ?? 'Not available yet.'}</Typography>
      </Box>
    </PageContent>
  );
}
