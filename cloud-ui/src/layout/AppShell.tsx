import { AppShell as OxygenAppShell, Box, Chip, ColorSchemeToggle, Header, ThemeSwitcher } from '@wso2/oxygen-ui';
import { Outlet } from 'react-router-dom';
import BrandLogo from '../components/BrandLogo';
import UserMenu from '../components/UserMenu';
import { ENV_LABEL, PRODUCT_NAME } from '../brand';
import ContextBreadcrumbs from './ContextBreadcrumbs';
import SideNav from './SideNav';

/** The signed-in layout: header, side navigation and the page. */
export default function AppShell() {
  return (
    <OxygenAppShell initialCollapsed={false} collapseOnSelectOnMobile>
      <OxygenAppShell.Navbar>
        <Header>
          <Header.Toggle />
          <Header.Brand>
            <Header.BrandLogo>
              <BrandLogo />
            </Header.BrandLogo>
            <Header.BrandTitle>{PRODUCT_NAME}</Header.BrandTitle>
          </Header.Brand>
          {ENV_LABEL && <Chip label={ENV_LABEL} size="small" variant="outlined" sx={{ ml: 1 }} />}
          <Header.Switchers showDivider={false}>
            <ContextBreadcrumbs />
          </Header.Switchers>
          <Header.Spacer />
          <Header.Actions>
            <ThemeSwitcher size="small" />
            <ColorSchemeToggle />
            <UserMenu />
          </Header.Actions>
        </Header>
      </OxygenAppShell.Navbar>
      <OxygenAppShell.Sidebar>
        <SideNav />
      </OxygenAppShell.Sidebar>
      <OxygenAppShell.Main>
        {/* Full width for every page: AppShell.Main doesn't stretch its
            children, so a page that doesn't size itself would shrink to its
            content. */}
        <Box sx={{ width: '100%', minWidth: 0 }}>
          {/* The header hides its switcher area below md, so on small screens
              the tenant and project switcher sits above the page instead. */}
          <Box sx={{ display: { xs: 'flex', md: 'none' }, px: 2, pt: 2 }}>
            <ContextBreadcrumbs />
          </Box>
          <Outlet />
        </Box>
      </OxygenAppShell.Main>
    </OxygenAppShell>
  );
}
