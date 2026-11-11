-- Flat collections with optional one-level folders.
CREATE TABLE IF NOT EXISTS collection_folders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(user_id, title)
);

ALTER TABLE collections ADD COLUMN folder_id TEXT REFERENCES collection_folders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_collections_user_folder
  ON collections(user_id, folder_id);

-- Remove the old collection tree; all collections now live at the same level.
UPDATE collections SET parent_id = NULL WHERE parent_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_collection_folders_user_title_nocase
  ON collection_folders(user_id, title COLLATE NOCASE);
