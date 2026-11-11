-- Add hierarchy and system protection to collections.
ALTER TABLE collections ADD COLUMN parent_id TEXT REFERENCES collections(id) ON DELETE SET NULL;
ALTER TABLE collections ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1));

INSERT OR IGNORE INTO collections (id, user_id, title, description, is_system)
VALUES ('inbox', 'owner', 'Beérkezett', 'Automatikus gyűjtőhely az új fotóknak.', 1);
