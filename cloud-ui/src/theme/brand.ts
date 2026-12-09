import type { BrandVariants } from '@fluentui/react-components';

// Interim Fluent brand ramp for the pages not yet moved to Oxygen UI, so they
// sit next to Oxygen pages without clashing. Anchored on Choreo Labs Signal
// (#FF4600) at stop 80, with Burn (#C43300) below it and Midnight Ink
// (#0B1633) at the dark end. Delete with Fluent UI once every page is moved.
export const brandVariants: BrandVariants = {
  10: '#0B1633',
  20: '#2A1206',
  30: '#4A1A05',
  40: '#6B2204',
  50: '#8C2903',
  60: '#AA2E01',
  70: '#C43300',
  80: '#FF4600',
  90: '#FF5E21',
  100: '#FF7642',
  110: '#FF8D63',
  120: '#FFA584',
  130: '#FFBCA5',
  140: '#FFD3C6',
  150: '#FFE6DE',
  160: '#FFF4F0',
};
