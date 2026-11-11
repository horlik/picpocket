-- Add hierarchy and system protection to collections.
-- The protected Beérkezett collection is seeded by the API after the owner row exists.
ALTER TABLE collections ADD COLUMN parent_id TEXT REFERENCES collections(id) ON DELETE SET NULL;
ALTER TABLE collections ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1));
