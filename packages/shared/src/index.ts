export type PhotoRating = 0 | 1 | 2 | 3 | 4 | 5;

export type ProcessingStatus = "uploaded" | "processing" | "ready" | "failed";

export interface PhotoCategory {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
}

export interface PhotoMetadata {
  id: string;
  filename: string;
  title: string;
  description: string;
  rating: PhotoRating;
  category_id: string | null;
  tags: string[];
  width: number | null;
  height: number | null;
  taken_at: string | null;
  uploaded_at: string;
  processing_status: ProcessingStatus;
}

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

export interface PhotoCollection {
  id: string;
  title: string;
  description: string;
  parent_id: string | null;
  is_system: boolean | number;
  created_at: string;
  updated_at: string;
  photo_count?: number;
}
