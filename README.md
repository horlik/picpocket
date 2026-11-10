# PicPocket

Private, personal photo archive for finished JPG photographs.

## Project principles

- The cloud archive is the primary library.
- Original uploaded JPG files are preserved unchanged.
- Photos can be uploaded from mobile devices and desktop browsers.
- Local PC/NAS copies are created on demand as backups; local deletion never deletes cloud originals.
- Each photo has a portable JSON sidecar containing its metadata.
- Database exports are included in full archive backups.
- AI indexing, sharing, editing tools, and the Windows uploader are later milestones.

## Repository layout

- `apps/web` — Astro web application
- `apps/api` — Cloudflare Workers API (Hono)
- `packages/shared` — shared TypeScript types
- `packages/database` — database schema and helpers
- `migrations` — D1 migrations
- `docs` — product and technical documentation

## Development

Requirements: Node.js LTS and pnpm.

```bash
pnpm install
pnpm dev:web
pnpm dev:api
```

See the application folders for their local development commands. Cloudflare resources and secrets are configured separately and must not be committed.
