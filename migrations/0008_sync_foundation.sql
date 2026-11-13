-- PicPocket Sync v1 foundation.
-- All sidecar-affecting mutations are captured in D1 triggers so the data change,
-- per-photo revision increment, and change event are committed atomically.

ALTER TABLE photos ADD COLUMN original_storage_status TEXT NOT NULL DEFAULT 'cloud_pending'
  CHECK (original_storage_status IN ('cloud_pending', 'local_verified', 'delete_pending', 'cloud_deleted'));
ALTER TABLE photos ADD COLUMN metadata_revision INTEGER NOT NULL DEFAULT 1 CHECK (metadata_revision >= 1);
ALTER TABLE photos ADD COLUMN local_verified_at TEXT;
ALTER TABLE photos ADD COLUMN local_verified_sha256 TEXT;
ALTER TABLE photos ADD COLUMN original_deleted_at TEXT;
ALTER TABLE photos ADD COLUMN original_delete_error TEXT;

CREATE TABLE sync_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT,
  revoked_at TEXT,
  last_acknowledged_change_id INTEGER NOT NULL DEFAULT 0 CHECK (last_acknowledged_change_id >= 0)
);

CREATE UNIQUE INDEX idx_sync_devices_one_active_per_user
  ON sync_devices(user_id) WHERE revoked_at IS NULL;

CREATE TABLE sync_changes (
  change_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN (
    'photo_created',
    'photo_metadata_updated',
    'photo_collections_updated',
    'photo_trashed',
    'photo_restored',
    'photo_permanently_deleted',
    'photo_original_storage_updated'
  )),
  metadata_revision INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_sync_changes_user_cursor ON sync_changes(user_id, change_id);
CREATE INDEX idx_sync_changes_user_photo ON sync_changes(user_id, photo_id, change_id);

CREATE TABLE sync_receipts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  device_id TEXT NOT NULL REFERENCES sync_devices(id),
  photo_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  verified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  result TEXT NOT NULL CHECK (result IN ('accepted', 'rejected')),
  UNIQUE(device_id, photo_id, sha256)
);

-- New photos start at revision 1 and produce an initial invalidation event.
CREATE TRIGGER sync_photos_after_insert
AFTER INSERT ON photos
BEGIN
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  VALUES (NEW.user_id, NEW.id, 'photo_created', NEW.metadata_revision);
END;

-- Scalar fields represented in Sidecar v1. Storage-only and lifecycle fields are
-- intentionally excluded from this trigger.
CREATE TRIGGER sync_photos_after_metadata_update
AFTER UPDATE OF original_filename, mime_type, file_size, sha256, width, height,
  taken_at, uploaded_at, title, description, rating, category_id, flag_status,
  color_label, camera_make, camera_model, lens_model, focal_length, aperture,
  shutter_speed, iso, ai_description, ai_indexed_at ON photos
WHEN NEW.original_filename IS NOT OLD.original_filename
  OR NEW.mime_type IS NOT OLD.mime_type
  OR NEW.file_size IS NOT OLD.file_size
  OR NEW.sha256 IS NOT OLD.sha256
  OR NEW.width IS NOT OLD.width
  OR NEW.height IS NOT OLD.height
  OR NEW.taken_at IS NOT OLD.taken_at
  OR NEW.uploaded_at IS NOT OLD.uploaded_at
  OR NEW.title IS NOT OLD.title
  OR NEW.description IS NOT OLD.description
  OR NEW.rating IS NOT OLD.rating
  OR NEW.category_id IS NOT OLD.category_id
  OR NEW.flag_status IS NOT OLD.flag_status
  OR NEW.color_label IS NOT OLD.color_label
  OR NEW.camera_make IS NOT OLD.camera_make
  OR NEW.camera_model IS NOT OLD.camera_model
  OR NEW.lens_model IS NOT OLD.lens_model
  OR NEW.focal_length IS NOT OLD.focal_length
  OR NEW.aperture IS NOT OLD.aperture
  OR NEW.shutter_speed IS NOT OLD.shutter_speed
  OR NEW.iso IS NOT OLD.iso
  OR NEW.ai_description IS NOT OLD.ai_description
  OR NEW.ai_indexed_at IS NOT OLD.ai_indexed_at
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1 WHERE id = NEW.id;
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT user_id, id, 'photo_metadata_updated', metadata_revision
  FROM photos WHERE id = NEW.id;
END;

-- Lifecycle changes do not change the sidecar revision.
CREATE TRIGGER sync_photos_after_trash
AFTER UPDATE OF deleted_at ON photos
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  VALUES (NEW.user_id, NEW.id, 'photo_trashed', NULL);
END;

CREATE TRIGGER sync_photos_after_restore
AFTER UPDATE OF deleted_at ON photos
WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  VALUES (NEW.user_id, NEW.id, 'photo_restored', NULL);
END;

CREATE TRIGGER sync_photos_before_permanent_delete
BEFORE DELETE ON photos
BEGIN
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  VALUES (OLD.user_id, OLD.id, 'photo_permanently_deleted', NULL);
END;

CREATE TRIGGER sync_photos_after_storage_update
AFTER UPDATE OF original_storage_status ON photos
WHEN NEW.original_storage_status IS NOT OLD.original_storage_status
BEGIN
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  VALUES (NEW.user_id, NEW.id, 'photo_original_storage_updated', NULL);
END;

-- Direct tag links and tag-name changes affect the exported tag list.
CREATE TRIGGER sync_photo_tags_after_insert
AFTER INSERT ON photo_tags
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1 WHERE id = NEW.photo_id;
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT user_id, id, 'photo_metadata_updated', metadata_revision
  FROM photos WHERE id = NEW.photo_id;
END;

CREATE TRIGGER sync_photo_tags_after_delete
AFTER DELETE ON photo_tags
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1 WHERE id = OLD.photo_id;
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT user_id, id, 'photo_metadata_updated', metadata_revision
  FROM photos WHERE id = OLD.photo_id;
END;

CREATE TRIGGER sync_tags_after_name_update
AFTER UPDATE OF name ON tags
WHEN NEW.name IS NOT OLD.name
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1
  WHERE id IN (SELECT photo_id FROM photo_tags WHERE tag_id = NEW.id);
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT p.user_id, p.id, 'photo_metadata_updated', p.metadata_revision
  FROM photos p JOIN photo_tags pt ON pt.photo_id = p.id
  WHERE pt.tag_id = NEW.id;
END;

-- Category names are embedded in the sidecar snapshot.
CREATE TRIGGER sync_categories_after_name_update
AFTER UPDATE OF name ON categories
WHEN NEW.name IS NOT OLD.name
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1
  WHERE category_id = NEW.id;
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT user_id, id, 'photo_metadata_updated', metadata_revision
  FROM photos WHERE category_id = NEW.id;
END;

-- Assignment rows define the direct collections exported to the sidecar.
CREATE TRIGGER sync_collection_assignments_after_insert
AFTER INSERT ON collection_photo_assignments
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1 WHERE id = NEW.photo_id;
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT user_id, id, 'photo_collections_updated', metadata_revision
  FROM photos WHERE id = NEW.photo_id;
END;

CREATE TRIGGER sync_collection_assignments_after_delete
AFTER DELETE ON collection_photo_assignments
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1 WHERE id = OLD.photo_id;
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT user_id, id, 'photo_collections_updated', metadata_revision
  FROM photos WHERE id = OLD.photo_id;
END;

-- Collection title/folder changes affect every photo directly assigned to it.
CREATE TRIGGER sync_collections_after_sidecar_update
AFTER UPDATE OF title, folder_id ON collections
WHEN NEW.title IS NOT OLD.title OR NEW.folder_id IS NOT OLD.folder_id
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1
  WHERE id IN (SELECT photo_id FROM collection_photo_assignments WHERE collection_id = NEW.id);
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT p.user_id, p.id, 'photo_collections_updated', p.metadata_revision
  FROM photos p JOIN collection_photo_assignments a ON a.photo_id = p.id
  WHERE a.collection_id = NEW.id;
END;

-- Folder rename/delete changes the folder title or nulls folder_id on its collections.
CREATE TRIGGER sync_folders_after_title_update
AFTER UPDATE OF title ON collection_folders
WHEN NEW.title IS NOT OLD.title
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1
  WHERE id IN (
    SELECT a.photo_id FROM collection_photo_assignments a
    JOIN collections c ON c.id = a.collection_id WHERE c.folder_id = NEW.id
  );
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT DISTINCT p.user_id, p.id, 'photo_collections_updated', p.metadata_revision
  FROM photos p
  JOIN collection_photo_assignments a ON a.photo_id = p.id
  JOIN collections c ON c.id = a.collection_id
  WHERE c.folder_id = NEW.id;
END;

CREATE TRIGGER sync_folders_before_delete
BEFORE DELETE ON collection_folders
BEGIN
  UPDATE photos SET metadata_revision = metadata_revision + 1
  WHERE id IN (
    SELECT a.photo_id FROM collection_photo_assignments a
    JOIN collections c ON c.id = a.collection_id WHERE c.folder_id = OLD.id
  );
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  SELECT DISTINCT p.user_id, p.id, 'photo_collections_updated', p.metadata_revision
  FROM photos p
  JOIN collection_photo_assignments a ON a.photo_id = p.id
  JOIN collections c ON c.id = a.collection_id
  WHERE c.folder_id = OLD.id;
END;

-- Category deletion uses ON DELETE SET NULL; the photos trigger records the
-- resulting category_id change. Collection deletion cascades assignment deletes,
-- which are recorded by the assignment trigger above.
