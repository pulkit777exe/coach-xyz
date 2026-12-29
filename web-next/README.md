# CoachXYZ web

Next.js 16 App Router, React 19, TypeScript and Tailwind CSS 4.

## Development

From `web-next/`:

```bash
npm ci
cp .env.example .env.local # fill in local values
npm run dev                # http://localhost:3000
npm run type-check
npm run lint
npm test
npm run build
```

The frontend uses npm and `package-lock.json`. CI runs Node 22 and `npm ci`. See [setup](../setup.md) for API and Managed Better Auth configuration.

## Structure

- `app/` contains public pages, the upload flow, dashboard, account, player hub and route handlers.
- `proxy.ts` is Managed Better Auth middleware. `app/api/service/[[...path]]/route.ts` forwards allowlisted service requests with verified identity headers. `app/api/download/[jobId]/route.ts` streams authorized media downloads.
- `lib/serverData.ts` and `lib/session.ts` provide React-cached request-scoped server data and sessions. `lib/usePipeline.ts` drives client upload, scan, analysis and progress states.
- `lib/analysisSummary.ts` normalizes analysis data. `lib/permissions.ts` mirrors server capabilities for UI decisions. The server enforces access.
- `components/9ui/ui/` contains structural primitives. `components/interior/` contains interaction components. Import directly and style with the semantic tokens in `app/globals.css`.

See the [codebase map](../docs/CODEBASE_MAP.md), [design foundations](../docs/DESIGN_FOUNDATIONS.md) and [manual QA](../docs/runbooks/manual-qa.md).
