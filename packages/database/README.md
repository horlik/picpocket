# Database package

D1 schema and database access helpers will live here.

The first migration will define users, photos, categories, tags, photo_tags, collections, and collection_photos. Photo records will use stable IDs and object keys; binary image data is stored in R2, never in D1.
