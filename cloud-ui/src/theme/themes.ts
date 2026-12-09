import { createDarkTheme, createLightTheme, type Theme } from '@fluentui/react-components';
import { brandVariants } from './brand';

// Oxygen UI's body font, so Fluent pages match the migrated ones.
const fontFamilyBase = "'Inter Variable', system-ui, -apple-system, 'Segoe UI', sans-serif";

export const brandLightTheme: Theme = { ...createLightTheme(brandVariants), fontFamilyBase };
export const brandDarkTheme: Theme = { ...createDarkTheme(brandVariants), fontFamilyBase };
