-- Track direct photo-to-collection assignments separately from inherited ancestor membership.
-- Existing memberships are conservatively backfilled as direct assignments because their
-- original source cannot be reconstructed reliably.
CREATE TABLE IF NOT EXISTS collection_photo_assignments (
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY(collection_id, photo_id)
);

INSERT OR IGNORE INTO collection_photo_assignments (collection_id, photo_id)
SELECT collection_id, photo_id
FROM collection_photos
WHERE collection_id <> 'inbox';

CREATE INDEX IF NOT EXISTS idx_collection_photo_assignments_photo
  ON collection_photo_assignments(photo_id);
