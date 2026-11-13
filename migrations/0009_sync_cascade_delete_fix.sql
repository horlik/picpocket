-- Fix cascading user deletion: photo delete events must not be inserted
-- after the owning user row has been removed by the FK cascade.
DROP TRIGGER IF EXISTS sync_photos_before_permanent_delete;

CREATE TRIGGER sync_photos_before_permanent_delete
BEFORE DELETE ON photos
WHEN EXISTS (
  SELECT 1 FROM users WHERE id = OLD.user_id
)
BEGIN
  INSERT INTO sync_changes(user_id, photo_id, change_type, metadata_revision)
  VALUES (OLD.user_id, OLD.id, 'photo_permanently_deleted', NULL);
END;
