import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// `pnpm dev` forwards /v1 and /healthz to dc-api. VITE_API_PROXY_TARGET sets
// where (default: a dc-api running locally). Set it in .env.local: Vite's
// loadEnv reads .env files here, which process.env alone does not.
// secure:false lets the proxy accept a self-signed certificate on a dev
// deployment.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_API_PROXY_TARGET ?? 'http://localhost:8080';
  return {
    plugins: [react()],
    server: {
      proxy: {
        '/v1': {
          target: proxyTarget,
          changeOrigin: true,
          secure: false,
        },
        '/healthz': {
          target: proxyTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      css: false,
      // Oxygen UI's packages import their own CSS; let Vite transform them
      // so tests don't load .css files through Node.
      server: { deps: { inline: [/@wso2\/oxygen-ui/] } },
    },
  };
});
