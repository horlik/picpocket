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
