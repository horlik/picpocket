-- Searchable EXIF fields. The complete parsed EXIF payload remains in photos.exif_json.
ALTER TABLE photos ADD COLUMN camera_make TEXT;
ALTER TABLE photos ADD COLUMN camera_model TEXT;
ALTER TABLE photos ADD COLUMN lens_model TEXT;
ALTER TABLE photos ADD COLUMN focal_length REAL;
ALTER TABLE photos ADD COLUMN aperture REAL;
ALTER TABLE photos ADD COLUMN shutter_speed REAL;
ALTER TABLE photos ADD COLUMN iso INTEGER;

CREATE INDEX IF NOT EXISTS idx_photos_camera_model ON photos(user_id, camera_model);
CREATE INDEX IF NOT EXISTS idx_photos_lens_model ON photos(user_id, lens_model);
CREATE INDEX IF NOT EXISTS idx_photos_focal_length ON photos(user_id, focal_length);
CREATE INDEX IF NOT EXISTS idx_photos_iso ON photos(user_id, iso);
CREATE INDEX IF NOT EXISTS idx_photos_aperture ON photos(user_id, aperture);
