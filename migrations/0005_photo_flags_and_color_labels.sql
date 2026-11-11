ALTER TABLE photos ADD COLUMN flag_status TEXT NOT NULL DEFAULT 'none'
  CHECK (flag_status IN ('none', 'picked', 'rejected'));
ALTER TABLE photos ADD COLUMN color_label TEXT NOT NULL DEFAULT 'none'
  CHECK (color_label IN ('none', 'red', 'yellow', 'green', 'blue', 'purple'));

CREATE INDEX IF NOT EXISTS idx_photos_user_flag
  ON photos(user_id, flag_status);
CREATE INDEX IF NOT EXISTS idx_photos_user_color_label
  ON photos(user_id, color_label);
