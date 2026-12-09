// Product identity shown in the header, the login page and the browser title.
// The company name comes from the logo files, which must not be retyped.

export const PRODUCT_NAME = 'Infrastructure Platform';
export const COMPANY_NAME = 'Choreo Labs';

/** Short environment name shown next to the product name; empty when not configured. */
export const ENV_LABEL = import.meta.env.VITE_ENV_LABEL?.trim() ?? '';
