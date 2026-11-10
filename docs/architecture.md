# PicPocket — initial architecture

## Components

- Web: Astro + TypeScript, responsive static-first frontend.
- API: Cloudflare Workers + Hono.
- Image storage: private Cloudflare R2 bucket.
- Metadata database: Cloudflare D1.
- Shared contracts: TypeScript package under `packages/shared`.

## Upload flow (planned)

1. Browser requests an upload authorization from the API.
2. API authenticates the user, validates the request, and returns a short-lived upload target.
3. Browser uploads the JPG directly to R2.
4. API records the object and metadata in D1.
5. Background processing extracts EXIF and creates the JSON sidecar metadata.
6. Gallery reads metadata from the API and displays private image derivatives or authorized originals.

The browser must never receive R2 access keys. Upload completion must be idempotent so retries do not create duplicate records.

## Backup flow (planned)

- A user explicitly starts a backup from the web app or future desktop client.
- The client downloads new/changed originals and their sidecars.
- A manifest records the backup checkpoint and checksums.
- Cloud data is never deleted because a local file was removed.
- A full backup includes a D1 metadata export.

## Cloudflare resources

Planned resources, to be created only when needed:

- R2 bucket: `picpocket-images`
- D1 database: `picpocket-db`
- Worker: `picpocket-api`
- Static site / Pages project: `picpocket-web`

No production secrets, database IDs, or account-specific identifiers belong in this repository.
