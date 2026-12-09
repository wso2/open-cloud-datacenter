# cloud-ui

Web UI for the Infrastructure Platform control plane (`dc-api`).

## Stack

- React 19 + TypeScript + Vite
- [Oxygen UI](https://www.npmjs.com/package/@wso2/oxygen-ui) (`@wso2/oxygen-ui`, built on MUI) for components, layout and themes; icons from `@wso2/oxygen-ui-icons-react`
- TanStack Query for server state, React Router 7 for routing
- Sign-in through dc-api: `/v1/auth/login` runs the OIDC flow and the browser keeps only a session cookie
- `openapi-typescript` + `openapi-fetch` for the typed API client, generated from `../dc-api/openapi.yaml`
- Vitest + React Testing Library for tests
- pnpm for package management

## Setup

```bash
pnpm install
pnpm dev      # http://localhost:5173
```

## Build & verify

```bash
pnpm build       # tsc -b && vite build
pnpm lint        # eslint
pnpm format      # prettier --write
pnpm test        # vitest run
```

## Layout

```
src/
  api/          Typed API client, permission checks (useCan)
  auth/         Session state and route guards
  layout/       App shell: header, breadcrumbs, side navigation
  pages/        One component per route
  components/   Create panels, tabs, dialogs and shared pieces
                (form/, list/, detail/, wizard/, toast/)
  brand.ts      Product and company names, environment label
  main.tsx      Oxygen UI theme provider and the selectable themes
  ThemedApp.tsx Provider tree: auth, API client, dialogs, toasts, router
```

`src/api/generated/` is gitignored and produced by `pnpm gen:api` (run automatically before `dev` and `build`).
