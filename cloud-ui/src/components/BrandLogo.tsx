import { ColorSchemeImage } from '@wso2/oxygen-ui';
import navyLogo from '../assets/brand/choreo-labs-horizontal-navy.svg';
import whiteLogo from '../assets/brand/choreo-labs-horizontal-white.svg';
import { COMPANY_NAME } from '../brand';

/**
 * The Choreo Labs horizontal logo: navy on light backgrounds, white on dark.
 * The brand's minimum on-screen width is 120 px, about 22 px high.
 */
export default function BrandLogo({ height = 24 }: { height?: number }) {
  return (
    <ColorSchemeImage
      src={{ light: navyLogo, dark: whiteLogo }}
      alt={COMPANY_NAME}
      height={height}
      width="auto"
    />
  );
}
