# PicPocket — MVP product specification

## Purpose

PicPocket is a private archive for finished JPG photographs. It is not intended to replace a RAW workflow or act as a general phone backup service.

## Core principles

1. Cloudflare R2 is the primary online image store.
2. Uploaded original JPGs are immutable; edits and crops must not overwrite them.
3. The user can upload gradually, one image or a small selection at a time.
4. The user can create an occasional local backup to a PC or NAS.
5. A local backup is one-way from cloud to local storage. Local deletion must never propagate to the cloud.
6. Every image has a portable JSON sidecar. A complete backup also includes a database export/manifest.
7. Private by default. Public sharing is a later, opt-in feature.

## MVP scope

- Private sign-in (authentication design to be finalized before production).
- JPG upload from mobile and desktop browser.
- Upload validation and duplicate detection using SHA-256.
- EXIF extraction and preservation of relevant metadata.
- Responsive gallery with image detail view.
- Title, description, category, tags, and star rating.\n- Every uploaded photo belongs to at least one collection. New photos enter the protected system collection “Beérkezett”.\n- Collections support nesting; deleting a collection moves its photos to “Beérkezett” first.
- Original JPG download.
- JSON sidecar export.
- Basic archive metadata/database export.

## Later milestones

- Smart collections and advanced collection rules.
- Non-destructive crop presets and generated derivatives.
- Password-protected, revocable share links with optional expiry.
- Semantic AI search and image descriptions.
- Windows uploader and on-demand backup client.
- NAS backup workflow.

## Backup format

A backup contains the original JPG, a same-basename JSON sidecar, and an archive manifest. Database metadata must be exportable independently so the archive can be reconstructed without the hosted application.

Example:

```text
PicPocket-Backup/
  photos/
    2026/
      2026-11/
        photo-123.jpg
        photo-123.json
  archive-manifest.json
  database/
    picpocket-export.json
```

The sidecar includes a stable photo ID, original filename, SHA-256 checksum, dimensions, file size, capture/upload timestamps, user metadata, and processing/crop metadata where applicable. AI-generated metadata must be kept separate from user-authored metadata.

## Privacy and safety

- R2 objects remain private; never expose bucket credentials in browser code.
- Use short-lived upload/download authorization.
- Do not expose GPS coordinates or sensitive EXIF fields in public views by default.
- Deletion should use a recoverable trash state before permanent removal.
- Backup operations must not delete cloud objects.
