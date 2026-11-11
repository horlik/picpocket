-- Store a separate, smaller JPEG preview for gallery use.
ALTER TABLE photos ADD COLUMN thumbnail_object_key TEXT;
