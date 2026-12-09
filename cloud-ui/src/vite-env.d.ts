/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** dc-api base URL; defaults to the same origin. */
  readonly VITE_API_BASE?: string;
  /** Short environment name shown next to the product name, such as "staging". Hidden when unset. */
  readonly VITE_ENV_LABEL?: string;
}
