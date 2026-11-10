export type PhotoRating = 0 | 1 | 2 | 3 | 4 | 5;

export interface PhotoSidecar {
  schema_version: 1;
  id: string;
  filename: string;
  sha256: string;
  mime_type: "image/jpeg";
  file_size: number;
  width: number;
  height: number;
  taken_at: string | null;
  uploaded_at: string;
  title: string;
  description: string;
  rating: PhotoRating;
  category_id: string | null;
  tags: string[];
  ai?: {
    description?: string;
    detected_objects?: string[];
    indexed_at?: string;
  };
}
