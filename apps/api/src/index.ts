import { Hono } from "hono";
import { parse as parseExif } from "exifr";

type Bindings = {
  DB: D1Database;
  BUCKET: R2Bucket;
  AUTH_PASSWORD_HASH: string;
  SESSION_SECRET: string;
};

const app = new Hono<{ Bindings: Bindings }>();

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_COOKIE = "picpocket_session";
const PBKDF2_ITERATIONS = 100_000;

type ParsedExif = {
  json: string | null;
  takenAt: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  focalLength: number | null;
  aperture: number | null;
  shutterSpeed: number | null;
  iso: number | null;
  width: number | null;
  height: number | null;
};

function exifDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 19);
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 19);
}

async function readExif(bytes: Uint8Array): Promise<ParsedExif> {
  try {
    const data = await parseExif(bytes);
    if (!data || typeof data !== "object") {
      return { json: null, takenAt: null, cameraMake: null, cameraModel: null, lensModel: null, focalLength: null, aperture: null, shutterSpeed: null, iso: null, width: null, height: null };
    }
    const numberOrNull = (value: unknown): number | null => {
      const number = typeof value === "number" ? value : Number(value);
      return Number.isFinite(number) ? number : null;
    };
    const isoValue = Array.isArray(data.ISO) ? data.ISO[0] : data.ISO;
    const json = JSON.stringify(data);
    return {
      json: json.length <= 200_000 ? json : null,
      takenAt: exifDate(data.DateTimeOriginal ?? data.CreateDate ?? data.DateTimeDigitized ?? data.ModifyDate),
      cameraMake: typeof data.Make === "string" ? data.Make.trim() || null : null,
      cameraModel: typeof data.Model === "string" ? data.Model.trim() || null : null,
      lensModel: typeof data.LensModel === "string" ? data.LensModel.trim() || null : null,
      focalLength: numberOrNull(data.FocalLength),
      aperture: numberOrNull(data.FNumber ?? data.ApertureValue),
      shutterSpeed: numberOrNull(data.ExposureTime),
      iso: numberOrNull(isoValue),
      width: numberOrNull(data.ExifImageWidth ?? data.ImageWidth ?? data.PixelXDimension),
      height: numberOrNull(data.ExifImageHeight ?? data.ImageHeight ?? data.PixelYDimension)
    };
  } catch {
    return { json: null, takenAt: null, cameraMake: null, cameraModel: null, lensModel: null, focalLength: null, aperture: null, shutterSpeed: null, iso: null, width: null, height: null };
  }
}


function hexToBytes(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [saltHex, hashHex, extra] = storedHash.split(".");
  const salt = saltHex ? hexToBytes(saltHex) : null;
  const expected = hashHex ? hexToBytes(hashHex) : null;
  if (extra !== undefined || !salt || salt.length !== 16 || !expected || expected.length !== 32) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256
  ));

  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= derived[i] ^ expected[i];
  return difference === 0;
}

async function signSession(secret: string, expiresAt: number): Promise<string> {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify({
    sub: "owner",
    exp: expiresAt
  })));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload)
  ));
  return `${payload}.${toBase64Url(signature)}`;
}

async function verifySession(token: string, secret: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const payloadBytes = fromBase64Url(parts[0]);
  const signature = fromBase64Url(parts[1]);
  if (!payloadBytes || !signature) return false;

  let payload: { sub?: string; exp?: number };
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return false;
  }
  if (payload.sub !== "owner" || typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  return crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(parts[0]));
}

function getCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}


async function ensureOwner(db: D1Database): Promise<void> {
  await db.prepare(
    `INSERT OR IGNORE INTO users (id, email, auth_provider, auth_subject)
     VALUES ('owner', 'owner@picpocket.local', 'local', 'owner')`
  ).run();
}

app.get("/", (c) => c.json({
  name: "PicPocket API",
  status: "ok",
  version: "0.1.0"
}));

app.get("/health", (c) => c.json({
  ok: true,
  service: "picpocket-api"
}));

app.get("/health/db", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      "SELECT COUNT(*) AS table_count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).first<{ table_count: number }>();
    return c.json({ ok: true, database: "connected", tableCount: result?.table_count ?? 0 });
  } catch {
    return c.json({ ok: false, database: "unavailable" }, 503);
  }
});

app.post("/auth/login", async (c) => {
  if (!c.env.AUTH_PASSWORD_HASH || !c.env.SESSION_SECRET) {
    return c.json({ ok: false, error: "Authentication is not configured" }, 503);
  }

  let body: { password?: unknown };
  try {
    body = await c.req.json<{ password?: unknown }>();
  } catch {
    return c.json({ ok: false, error: "Invalid request" }, 400);
  }

  if (typeof body.password !== "string" || body.password.length < 1 || body.password.length > 1024) {
    return c.json({ ok: false, error: "Invalid credentials" }, 401);
  }

  const valid = await verifyPassword(body.password, c.env.AUTH_PASSWORD_HASH);
  if (!valid) return c.json({ ok: false, error: "Invalid credentials" }, 401);

  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const token = await signSession(c.env.SESSION_SECRET, expiresAt);
  c.header(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`
  );
  return c.json({ ok: true, expiresAt });
});

app.post("/auth/logout", (c) => {
  c.header("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
  return c.json({ ok: true });
});

app.get("/auth/me", async (c) => {
  if (!c.env.SESSION_SECRET) return c.json({ authenticated: false }, 503);
  const token = getCookie(c.req.header("Cookie"), SESSION_COOKIE);
  const authenticated = token ? await verifySession(token, c.env.SESSION_SECRET) : false;
  return c.json({ authenticated });
});

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomSecret(byteLength: number): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

app.use("/api/*", async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path.startsWith("/api/sync/")) {
    const authorization = c.req.header("Authorization") ?? "";
    const match = authorization.match(/^Bearer (ppd_[A-Za-z0-9_-]{40,})$/);
    if (!match) return c.json({ ok: false, error: "Érvénytelen vagy hiányzó eszköztoken." }, 401);
    const tokenHash = await sha256Hex(match[1]);
    const device = await c.env.DB.prepare(
      "SELECT id FROM sync_devices WHERE token_hash = ? AND user_id = 'owner' AND revoked_at IS NULL"
    ).bind(tokenHash).first<{ id: string }>();
    if (!device) return c.json({ ok: false, error: "Az eszköz hozzáférése érvénytelen vagy visszavont." }, 401);
    await c.env.DB.prepare(
      "UPDATE sync_devices SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
    ).bind(device.id).run();
    await next();
    return;
  }
  if (!c.env.SESSION_SECRET) return c.json({ ok: false, error: "Authentication is not configured" }, 503);
  const token = getCookie(c.req.header("Cookie"), SESSION_COOKIE);
  if (!token || !(await verifySession(token, c.env.SESSION_SECRET))) {
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }
  await next();
});


// Create a short-lived one-time pairing code from the authenticated web session.
app.post("/api/sync-admin/pairing-code", async (c) => {
  let body: { deviceName?: unknown } = {};
  try { body = await c.req.json(); } catch { /* optional body */ }
  const deviceName = typeof body.deviceName === "string" ? body.deviceName.trim() : "PicPocket Windows";
  if (!deviceName || deviceName.length > 80) {
    return c.json({ ok: false, error: "Az eszköz neve 1–80 karakter lehet." }, 400);
  }
  try {
    const active = await c.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sync_devices WHERE user_id = 'owner' AND revoked_at IS NULL"
    ).first<{ count: number }>();
    if ((active?.count ?? 0) >= 1) {
      return c.json({ ok: false, error: "Már van aktív eszköz párosítva. Az új gép hozzáadása előtt vond vissza a régi eszköz párosítását." }, 409);
    }
    const code = "ppc_" + randomSecret(12);
    const codeHash = await sha256Hex(code);
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    await c.env.DB.prepare(
      "INSERT INTO sync_pairing_codes (id, user_id, code_hash, expires_at) VALUES (?, 'owner', ?, ?)"
    ).bind(id, codeHash, expiresAt).run();
    return c.json({ ok: true, code, expiresAt, deviceName });
  } catch {
    return c.json({ ok: false, error: "A párosítókód létrehozása nem sikerült." }, 503);
  }
});

app.get("/api/sync-admin/devices", async (c) => {
  try {
    const olderDevices = "(SELECT id FROM sync_devices WHERE user_id = 'owner' ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET 3)";
    await c.env.DB.batch([
      c.env.DB.prepare(`DELETE FROM sync_receipts WHERE device_id IN ${olderDevices}`),
      c.env.DB.prepare(`DELETE FROM sync_devices WHERE id IN ${olderDevices}`)
    ]);
    const result = await c.env.DB.prepare(
      "SELECT id, device_name AS deviceName, created_at AS createdAt, last_seen_at AS lastSeenAt, revoked_at AS revokedAt, last_acknowledged_change_id AS lastAcknowledgedChangeId FROM sync_devices WHERE user_id = 'owner' ORDER BY created_at DESC, id DESC LIMIT 3"
    ).all();
    return c.json({ ok: true, devices: result.results ?? [] });
  } catch {
    return c.json({ ok: false, error: "Az eszközlista nem érhető el." }, 503);
  }
});

app.post("/api/sync-admin/devices/:id/revoke", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      "UPDATE sync_devices SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ? AND user_id = 'owner'"
    ).bind(c.req.param("id")).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "Az eszköz nem található." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "Az eszköz visszavonása nem sikerült." }, 503);
  }
});

// Redeem a pairing code. The raw device token is returned exactly once; only its hash is stored.
app.post("/sync/pair", async (c) => {
  let body: { code?: unknown; deviceName?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const deviceName = typeof body.deviceName === "string" ? body.deviceName.trim() : "";
  if (!/^ppc_[A-Za-z0-9_-]{16}$/.test(code) || !deviceName || deviceName.length > 80) {
    return c.json({ ok: false, error: "Érvénytelen párosítókód vagy eszköznév." }, 400);
  }
  try {
    const codeHash = await sha256Hex(code);
    const pairing = await c.env.DB.prepare(
      "SELECT id FROM sync_pairing_codes WHERE code_hash = ? AND user_id = 'owner' AND used_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
    ).bind(codeHash).first<{ id: string }>();
    if (!pairing) return c.json({ ok: false, error: "A párosítókód lejárt, már felhasználták vagy érvénytelen." }, 401);

    const deviceId = crypto.randomUUID();
    const token = "ppd_" + randomSecret(32);
    const tokenHash = await sha256Hex(token);
    const usedAt = new Date().toISOString();
    const results = await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE sync_pairing_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ? AND (SELECT COUNT(*) FROM sync_devices WHERE user_id = 'owner' AND revoked_at IS NULL) < 1"
      ).bind(usedAt, pairing.id, usedAt),
      c.env.DB.prepare(
        "INSERT INTO sync_devices (id, user_id, device_name, token_hash) SELECT ?, 'owner', ?, ? WHERE EXISTS (SELECT 1 FROM sync_pairing_codes WHERE id = ? AND used_at = ?) AND (SELECT COUNT(*) FROM sync_devices WHERE user_id = 'owner' AND revoked_at IS NULL) < 1"
      ).bind(deviceId, deviceName, tokenHash, pairing.id, usedAt)
    ]);
    if ((results[0].meta.changes ?? 0) !== 1 || (results[1].meta.changes ?? 0) !== 1) {
      return c.json({ ok: false, error: "A párosítókód már nem használható." }, 409);
    }
    return c.json({ ok: true, deviceId, deviceName, deviceToken: token });
  } catch {
    return c.json({ ok: false, error: "A párosítás nem sikerült. Ellenőrizd, hogy van-e már aktív eszköz." }, 409);
  }
});

// Sync change feed. Events are invalidations; the client fetches a complete sidecar snapshot per photo.
app.get("/api/sync/changes", async (c) => {
  const rawAfter = Number(c.req.query("after") ?? "0");
  const rawLimit = Number(c.req.query("limit") ?? "200");
  if (!Number.isSafeInteger(rawAfter) || rawAfter < 0 ||
      !Number.isSafeInteger(rawLimit) || rawLimit < 1) {
    return c.json({ ok: false, error: "Érvénytelen Sync kurzor vagy oldalméret." }, 400);
  }
  const limit = Math.min(rawLimit, 500);
  try {
    const result = await c.env.DB.prepare(
      `SELECT change_id AS changeId, photo_id AS photoId, change_type AS changeType,
              metadata_revision AS metadataRevision, created_at AS createdAt
       FROM sync_changes
       WHERE user_id = 'owner' AND change_id > ?
       ORDER BY change_id ASC
       LIMIT ?`
    ).bind(rawAfter, limit + 1).all<{
      changeId: number; photoId: string; changeType: string;
      metadataRevision: number | null; createdAt: string;
    }>();
    const rows = result.results ?? [];
    const hasMore = rows.length > limit;
    const changes = rows.slice(0, limit);
    return c.json({
      ok: true,
      changes,
      nextCursor: changes.length ? changes[changes.length - 1].changeId : rawAfter,
      hasMore
    });
  } catch {
    return c.json({ ok: false, error: "A Sync változáslista jelenleg nem érhető el." }, 503);
  }
});

// Export the canonical Sidecar v1 snapshot. The D1 tables remain the source of truth.
app.get("/api/sync/photos/:id/sidecar", async (c) => {
  const id = c.req.param("id");
  try {
    const photo = await c.env.DB.prepare(
      `SELECT p.id, p.original_filename, p.mime_type, p.file_size, p.sha256,
              p.width, p.height, p.taken_at, p.uploaded_at, p.title, p.description,
              p.rating, p.flag_status, p.color_label, p.camera_make, p.camera_model,
              p.lens_model, p.focal_length, p.aperture, p.shutter_speed, p.iso,
              p.ai_description, p.ai_indexed_at, p.metadata_revision,
              cat.id AS category_id, cat.name AS category_name
       FROM photos p
       LEFT JOIN categories cat ON cat.id = p.category_id
       WHERE p.id = ? AND p.user_id = 'owner' AND p.deleted_at IS NULL`
    ).bind(id).first<{
      id: string; original_filename: string; mime_type: "image/jpeg"; file_size: number;
      sha256: string; width: number | null; height: number | null; taken_at: string | null;
      uploaded_at: string; title: string; description: string; rating: number;
      flag_status: "none" | "picked" | "rejected";
      color_label: "none" | "red" | "yellow" | "green" | "blue" | "purple";
      camera_make: string | null; camera_model: string | null; lens_model: string | null;
      focal_length: number | null; aperture: number | null; shutter_speed: number | null;
      iso: number | null; ai_description: string | null; ai_indexed_at: string | null;
      metadata_revision: number; category_id: string | null; category_name: string | null;
    }>();
    if (!photo) return c.json({ ok: false, error: "A fotó nem található az aktív archívumban." }, 404);

    const [tags, collections] = await Promise.all([
      c.env.DB.prepare(
        `SELECT t.id, t.name, pt.source
         FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
         WHERE pt.photo_id = ?
         ORDER BY t.id ASC, pt.source ASC`
      ).bind(id).all<{ id: string; name: string; source: "user" | "ai" }>(),
      c.env.DB.prepare(
        `SELECT col.id, col.title, col.folder_id AS folderId, f.title AS folderTitle
         FROM collection_photo_assignments a
         JOIN collections col ON col.id = a.collection_id
         LEFT JOIN collection_folders f ON f.id = col.folder_id
         WHERE a.photo_id = ? AND col.user_id = 'owner' AND col.is_system = 0
         ORDER BY col.id ASC`
      ).bind(id).all<{
        id: string; title: string; folderId: string | null; folderTitle: string | null;
      }>()
    ]);

    const sidecar = {
      schemaVersion: 1,
      photo: {
        id: photo.id,
        originalFilename: photo.original_filename,
        mimeType: photo.mime_type,
        fileSize: photo.file_size,
        sha256: photo.sha256,
        width: photo.width,
        height: photo.height,
        takenAt: photo.taken_at,
        uploadedAt: photo.uploaded_at
      },
      metadata: {
        title: photo.title,
        description: photo.description,
        rating: photo.rating,
        category: photo.category_id
          ? { id: photo.category_id, name: photo.category_name ?? "" }
          : null,
        flagStatus: photo.flag_status,
        colorLabel: photo.color_label,
        tags: (tags.results ?? []).map(tag => ({
          id: tag.id, name: tag.name, source: tag.source
        })),
        collections: (collections.results ?? []).map(collection => ({
          id: collection.id,
          title: collection.title,
          folder: collection.folderId
            ? { id: collection.folderId, title: collection.folderTitle ?? "" }
            : null
        }))
      },
      exif: {
        cameraMake: photo.camera_make,
        cameraModel: photo.camera_model,
        lensModel: photo.lens_model,
        focalLength: photo.focal_length,
        aperture: photo.aperture,
        shutterSpeed: photo.shutter_speed,
        iso: photo.iso
      },
      ai: {
        description: photo.ai_description,
        indexedAt: photo.ai_indexed_at
      },
      sync: {
        metadataRevision: photo.metadata_revision,
        exportedAt: new Date().toISOString()
      }
    };
    return c.json({ ok: true, sidecar });
  } catch {
    return c.json({ ok: false, error: "A sidecar exportálása nem sikerült." }, 503);
  }
});

// Upload an original JPEG to private R2 storage and register its metadata in D1.
app.post("/api/photos", async (c) => {
  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ ok: false, error: "Érvénytelen feltöltési kérés." }, 400);
  }

  const entry = formData.get("file") as unknown;
  const thumbnailEntry = formData.get("thumbnail") as unknown;
  const previewEntry = formData.get("preview") as unknown;
  if (
    !entry ||
    typeof entry !== "object" ||
    !("name" in entry) ||
    !("size" in entry) ||
    !("arrayBuffer" in entry) ||
    typeof entry.name !== "string" ||
    typeof entry.size !== "number" ||
    typeof entry.arrayBuffer !== "function"
  ) {
    return c.json({ ok: false, error: "Nem található feltöltendő fájl." }, 400);
  }
  const file = entry as { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> };
  const thumbnailFile = thumbnailEntry && typeof thumbnailEntry === "object" &&
    "size" in thumbnailEntry && "arrayBuffer" in thumbnailEntry &&
    typeof thumbnailEntry.size === "number" && typeof thumbnailEntry.arrayBuffer === "function"
    ? thumbnailEntry as { size: number; arrayBuffer: () => Promise<ArrayBuffer> }
    : null;
  const previewFile = previewEntry && typeof previewEntry === "object" &&
    "size" in previewEntry && "arrayBuffer" in previewEntry &&
    typeof previewEntry.size === "number" && typeof previewEntry.arrayBuffer === "function"
    ? previewEntry as { size: number; arrayBuffer: () => Promise<ArrayBuffer> }
    : null;
  if (file.size < 1 || file.size > 25 * 1024 * 1024) {
    return c.json({ ok: false, error: "A JPG mérete legfeljebb 25 MB lehet." }, 413);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isJpeg) {
    return c.json({ ok: false, error: "Csak érvényes JPEG-fájl tölthető fel." }, 415);
  }
  let thumbnailBytes: Uint8Array | null = null;
  if (thumbnailFile && thumbnailFile.size > 0 && thumbnailFile.size <= 2 * 1024 * 1024) {
    const candidate = new Uint8Array(await thumbnailFile.arrayBuffer());
    if (candidate.length >= 3 && candidate[0] === 0xff && candidate[1] === 0xd8 && candidate[2] === 0xff) {
      thumbnailBytes = candidate;
    }
  }
  let previewBytes: Uint8Array | null = null;
  if (previewFile && previewFile.size > 0 && previewFile.size <= 8 * 1024 * 1024) {
    const candidate = new Uint8Array(await previewFile.arrayBuffer());
    if (candidate.length >= 3 && candidate[0] === 0xff && candidate[1] === 0xd8 && candidate[2] === 0xff) {
      previewBytes = candidate;
    }
  }

  const exif = await readExif(bytes);

  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");

  try {
    await ensureInboxCollection(c.env.DB);
    const duplicate = await c.env.DB.prepare(
      "SELECT id, deleted_at FROM photos WHERE user_id = 'owner' AND sha256 = ?"
    ).bind(sha256).first<{ id: string; deleted_at: string | null }>();
    if (duplicate) {
      return c.json({
        ok: false,
        error: duplicate.deleted_at
          ? "Ez a fotó már szerepel a lomtárban. Állítsd vissza, vagy töröld véglegesen az újrafeltöltés előtt."
          : "Ez a fotó már szerepel az archívumban.",
        duplicateId: duplicate.id,
        inTrash: Boolean(duplicate.deleted_at)
      }, 409);
    }

    const id = crypto.randomUUID();
    const objectKey = `original/owner/${id}.jpg`;
    const safeFilename = [...file.name].map((char) => { const code = char.charCodeAt(0); return char === "/" || char === "\\" || code <= 31 || code === 127 ? "_" : char; }).join("").slice(0, 240) || "photo.jpg";

    await c.env.BUCKET.put(objectKey, bytes, {
      httpMetadata: { contentType: "image/jpeg", cacheControl: "private, max-age=0, no-store" },
      customMetadata: { photoId: id, originalFilename: safeFilename, sha256 }
    });
    const thumbnailKey = thumbnailBytes ? `thumbnail/owner/${id}.jpg` : null;
    if (thumbnailBytes && thumbnailKey) {
      await c.env.BUCKET.put(thumbnailKey, thumbnailBytes, {
        httpMetadata: { contentType: "image/jpeg", cacheControl: "private, max-age=86400" },
        customMetadata: { photoId: id, variant: "thumbnail" }
      });
    }
    const previewKey = previewBytes ? `preview/owner/${id}.jpg` : null;
    if (previewBytes && previewKey) {
      await c.env.BUCKET.put(previewKey, previewBytes, {
        httpMetadata: { contentType: "image/jpeg", cacheControl: "private, max-age=86400" },
        customMetadata: { photoId: id, variant: "preview" }
      });
    }

    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO photos (id, user_id, object_key, thumbnail_object_key, original_filename, sha256, mime_type, file_size, width, height, taken_at, exif_json, camera_make, camera_model, lens_model, focal_length, aperture, shutter_speed, iso, processing_status)
           VALUES (?, 'owner', ?, ?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready')`
        ).bind(id, objectKey, thumbnailKey, safeFilename, sha256, bytes.byteLength, exif.width, exif.height, exif.takenAt, exif.json, exif.cameraMake, exif.cameraModel, exif.lensModel, exif.focalLength, exif.aperture, exif.shutterSpeed, exif.iso),
        c.env.DB.prepare(
          "INSERT INTO collection_photos (collection_id, photo_id) VALUES ('inbox', ?)"
        ).bind(id)
      ]);
    } catch (error) {
      await c.env.BUCKET.delete(objectKey);
      if (thumbnailKey) await c.env.BUCKET.delete(thumbnailKey);
      if (previewKey) await c.env.BUCKET.delete(previewKey);
      throw error;
    }

    return c.json({
      ok: true,
      photo: { id, filename: safeFilename, file_size: bytes.byteLength, sha256, processing_status: "ready" }
    }, 201);
  } catch {
    return c.json({ ok: false, error: "A fotó mentése nem sikerült." }, 503);
  }
});

// Move a photo to the recoverable trash. Its R2 objects and collection links are retained.
app.delete("/api/photos/:id", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      "UPDATE photos SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(c.req.param("id")).run();
    if (!result.meta.changes) {
      return c.json({ ok: false, error: "A fotó nem található az aktív archívumban." }, 404);
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A fotó lomtárba helyezése nem sikerült." }, 503);
  }
});

// List recoverable photos in the trash.
app.get("/api/trash", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      `SELECT id, original_filename AS filename, title, description, rating,
              width, height, taken_at, uploaded_at, deleted_at, processing_status
       FROM photos
       WHERE user_id = 'owner' AND deleted_at IS NOT NULL
       ORDER BY deleted_at DESC
       LIMIT 200`
    ).all();
    return c.json({ ok: true, photos: result.results ?? [], limit: 200 });
  } catch {
    return c.json({ ok: false, error: "A lomtár jelenleg nem érhető el." }, 503);
  }
});

// Restore a photo without changing its original image or collection assignments.
app.post("/api/photos/:id/restore", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      "UPDATE photos SET deleted_at = NULL WHERE id = ? AND user_id = 'owner' AND deleted_at IS NOT NULL"
    ).bind(c.req.param("id")).run();
    if (!result.meta.changes) {
      return c.json({ ok: false, error: "A fotó nem található a lomtárban." }, 404);
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A fotó visszaállítása nem sikerült." }, 503);
  }
});

// Permanently remove both R2 objects before deleting the D1 record.
// R2 delete is idempotent, so a retry is safe if only one object was removed.
app.delete("/api/photos/:id/permanent", async (c) => {
  try {
    const photo = await c.env.DB.prepare(
      "SELECT object_key, thumbnail_object_key FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NOT NULL"
    ).bind(c.req.param("id")).first<{ object_key: string; thumbnail_object_key: string | null }>();
    if (!photo) return c.json({ ok: false, error: "A fotó nem található a lomtárban." }, 404);

    const keys = [photo.object_key, photo.thumbnail_object_key, `preview/owner/${c.req.param("id")}.jpg`].filter((key): key is string => Boolean(key));
    await Promise.all(keys.map((key) => c.env.BUCKET.delete(key)));

    const result = await c.env.DB.prepare(
      "DELETE FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NOT NULL"
    ).bind(c.req.param("id")).run();
    if (!result.meta.changes) {
      return c.json({ ok: false, error: "A fotó adatbázisrekordja nem törölhető." }, 409);
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A végleges törlés nem sikerült. Próbáld újra; a művelet biztonságosan ismételhető." }, 503);
  }
});

// Permanently empty the trash, including all stored image variants.
app.delete("/api/trash", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      "SELECT id, object_key, thumbnail_object_key FROM photos WHERE user_id = 'owner' AND deleted_at IS NOT NULL"
    ).all<{ id: string; object_key: string; thumbnail_object_key: string | null }>();
    const photos = result.results ?? [];
    if (photos.length === 0) return c.json({ ok: true, deleted: 0 });

    const keys = photos.flatMap((photo) => [
      photo.object_key,
      photo.thumbnail_object_key,
      `preview/owner/${photo.id}.jpg`
    ].filter((key): key is string => Boolean(key)));
    await Promise.all(keys.map((key) => c.env.BUCKET.delete(key)));

    const deletion = await c.env.DB.prepare(
      "DELETE FROM photos WHERE user_id = 'owner' AND deleted_at IS NOT NULL"
    ).run();
    return c.json({ ok: true, deleted: deletion.meta.changes ?? photos.length });
  } catch {
    return c.json({ ok: false, error: "A lomtár ürítése nem sikerült. Próbáld újra." }, 503);
  }
});

// Private image delivery. The route is protected by the /api/* session middleware.
app.get("/api/photos/:id/thumbnail", async (c) => {
  try {
    const photo = await c.env.DB.prepare(
      "SELECT COALESCE(thumbnail_object_key, CASE WHEN original_storage_status = 'cloud_deleted' THEN NULL ELSE object_key END) AS object_key FROM photos WHERE id = ? AND user_id = 'owner'"
    ).bind(c.req.param("id")).first<{ object_key: string | null }>();
    if (!photo) return c.json({ ok: false, error: "A fotó nem található." }, 404);
    if (!photo.object_key) return c.json({ ok: false, error: "Az előnézeti kép nem található." }, 404);
    const object = await c.env.BUCKET.get(photo.object_key);
    if (!object) return c.json({ ok: false, error: "Az előnézeti kép nem található." }, 404);
    return new Response(object.body, {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(object.size),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return c.json({ ok: false, error: "Az előnézeti kép nem tölthető be." }, 503);
  }
});

// Medium-sized image for the detail viewer; keep the original for explicit downloads.
app.get("/api/photos/:id/preview", async (c) => {
  try {
    const photo = await c.env.DB.prepare(
      "SELECT id FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(c.req.param("id")).first<{ id: string }>();
    if (!photo) return c.json({ ok: false, error: "A fotó nem található." }, 404);
    const object = await c.env.BUCKET.get(`preview/owner/${photo.id}.jpg`);
    if (!object) return c.json({ ok: false, error: "A nagyított előnézet nem található." }, 404);
    return new Response(object.body, {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(object.size),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return c.json({ ok: false, error: "A nagyított előnézet nem tölthető be." }, 503);
  }
});

// Original image delivery.
app.get("/api/photos/:id/content", async (c) => {
  try {
    const photo = await c.env.DB.prepare(
      "SELECT object_key, original_filename, original_storage_status FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(c.req.param("id")).first<{ object_key: string; original_filename: string; original_storage_status: string }>();
    if (!photo) return c.json({ ok: false, error: "A fotó nem található." }, 404);
    if (photo.original_storage_status === "cloud_deleted") {
      return c.json({ ok: false, code: "ORIGINAL_STORED_LOCALLY", error: "Az eredeti JPG már a helyi archívumban található, a felhőből töröltük." }, 410);
    }

    const object = await c.env.BUCKET.get(photo.object_key);
    if (!object) return c.json({ ok: false, error: "A képfájl nem található a tárhelyen." }, 404);

    const download = c.req.query("download") === "1";
    const encodedFilename = encodeURIComponent(photo.original_filename || "picpocket-foto.jpg");
    const disposition = download ? "attachment" : "inline";
    const contentDisposition = disposition + "; filename=\"photo.jpg\"; filename*=UTF-8" + String.fromCharCode(39, 39) + encodedFilename;
    return new Response(object.body, {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(object.size),
        "Content-Disposition": contentDisposition,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return c.json({ ok: false, error: "A fotó jelenleg nem tölthető be." }, 503);
  }
});

// Private gallery metadata endpoint.
app.get("/api/gallery", async (c) => {
  try {
    const rawSearch = (c.req.query("q") ?? "").trim().slice(0, 160);
    const allTerms = rawSearch.split(/\s+/).filter(Boolean).slice(0, 8);
    const ratingTerms = allTerms.filter((term) => /^star[0-5]$/i.test(term));
    const flagTerms = allTerms.filter((term) => /^(picked|rejected|unflagged)$/i.test(term));
    const colorTerms = allTerms.filter((term) => /^color(red|yellow|green|blue|purple|none)$/i.test(term));
    const dateTerms = allTerms.filter((term) => /^(?:date:)?\d{4}-\d{2}-\d{2}$/i.test(term));
    const monthTerms = allTerms.filter((term) => /^month:\d{4}-\d{2}$/i.test(term));
    const yearTerms = allTerms.filter((term) => /^year:\d{4}$/i.test(term));
    const specialTerms = new Set([...ratingTerms, ...flagTerms, ...colorTerms, ...dateTerms, ...monthTerms, ...yearTerms]);
    const terms = allTerms.filter((term) => !specialTerms.has(term));
    const conditions = ["p.user_id = 'owner'", "p.deleted_at IS NULL"];
    const bindings: (string | number)[] = [];
    const collectionId = c.req.query("collectionId");
    const categoryId = c.req.query("categoryId");
    const requestedSort = c.req.query("sort") ?? "taken_desc";
    const sortOrders: Record<string, string> = {
      taken_desc: "COALESCE(p.taken_at, p.uploaded_at) DESC",
      taken_asc: "COALESCE(p.taken_at, p.uploaded_at) ASC",
      uploaded_desc: "p.uploaded_at DESC",
      uploaded_asc: "p.uploaded_at ASC",
      rating_desc: "COALESCE(p.rating, 0) DESC, COALESCE(p.taken_at, p.uploaded_at) DESC"
    };
    const orderBy = sortOrders[requestedSort] ?? sortOrders.taken_desc;
    const requestedOffset = Number.parseInt(c.req.query("offset") ?? "0", 10);
    const offset = Number.isSafeInteger(requestedOffset) && requestedOffset > 0 ? Math.min(requestedOffset, 1000000) : 0;
    const pageSize = 60;
    if (collectionId) {
      conditions.push("EXISTS (SELECT 1 FROM collection_photos cp_filter WHERE cp_filter.photo_id = p.id AND cp_filter.collection_id = ?)");
      bindings.push(collectionId);
    }
    if (categoryId === "uncategorized") {
      conditions.push("p.category_id IS NULL");
    } else if (categoryId) {
      conditions.push("p.category_id = ?");
      bindings.push(categoryId);
    }
    for (const term of ratingTerms) {
      conditions.push("COALESCE(p.rating, 0) = ?");
      bindings.push(Number(term.slice(4)));
    }
    for (const term of flagTerms) {
      conditions.push("p.flag_status = ?");
      bindings.push(term.toLowerCase() === "unflagged" ? "none" : term.toLowerCase());
    }
    for (const term of colorTerms) {
      conditions.push("p.color_label = ?");
      bindings.push(term.slice(5).toLowerCase());
    }
    for (const term of dateTerms) {
      const date = term.replace(/^date:/i, "");
      conditions.push("substr(p.taken_at, 1, 10) = ?");
      bindings.push(date);
    }
    for (const term of monthTerms) {
      conditions.push("substr(p.taken_at, 1, 7) = ?");
      bindings.push(term.slice(6));
    }
    for (const term of yearTerms) {
      conditions.push("substr(p.taken_at, 1, 4) = ?");
      bindings.push(term.slice(5));
    }
    for (const term of terms) {
      const pattern = "%" + term + "%";
      conditions.push(`(
        p.original_filename LIKE ? OR p.title LIKE ? OR p.description LIKE ?
        OR p.camera_make LIKE ? OR p.camera_model LIKE ? OR p.lens_model LIKE ?
        OR CAST(p.focal_length AS TEXT) LIKE ? OR CAST(p.aperture AS TEXT) LIKE ?
        OR CAST(p.shutter_speed AS TEXT) LIKE ? OR CAST(p.iso AS TEXT) LIKE ?
        OR EXISTS (SELECT 1 FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = p.id AND t.name LIKE ?)
        OR EXISTS (SELECT 1 FROM collection_photos cp JOIN collections col ON col.id = cp.collection_id WHERE cp.photo_id = p.id AND col.title LIKE ?)
        OR EXISTS (SELECT 1 FROM categories cat WHERE cat.id = p.category_id AND cat.name LIKE ?)
      )`);
      bindings.push(...Array(13).fill(pattern));
    }
    const countSql = `SELECT COUNT(*) AS total FROM photos p WHERE ${conditions.join(" AND ")}`;
    const countResult = await c.env.DB.prepare(countSql).bind(...bindings).first<{ total: number }>();
    const total = Number(countResult?.total ?? 0);
    const idsOnly = c.req.query("idsOnly") === "1";
    const selectFields = idsOnly
      ? "p.id"
      : `p.id, p.original_filename AS filename, p.title, p.description, p.rating,
         p.width, p.height, p.taken_at, p.uploaded_at, p.processing_status,
         p.camera_make, p.camera_model, p.lens_model, p.focal_length,
         p.aperture, p.shutter_speed, p.iso, p.flag_status, p.color_label`;
    const sql = `SELECT ${selectFields}
                 FROM photos p WHERE ${conditions.join(" AND ")}
                 ORDER BY ${orderBy}, p.id ASC${idsOnly ? "" : ` LIMIT ${pageSize} OFFSET ${offset}`}`;
    const result = await c.env.DB.prepare(sql).bind(...bindings).all();
    const photos = result.results ?? [];
    if (idsOnly) return c.json({ ok: true, photoIds: photos.map(photo => photo.id), total });
    return c.json({ ok: true, photos, limit: pageSize, offset, total, hasMore: offset + photos.length < total, query: rawSearch, sort: requestedSort in sortOrders ? requestedSort : "taken_desc", storageReady: true });
  } catch {
    return c.json({ ok: false, error: "A galéria keresése nem sikerült." }, 503);
  }
});


// Read and update private photo metadata, including user-managed tags.
app.get("/api/photos/:id", async (c) => {
  try {
    const photo = await c.env.DB.prepare(
      `SELECT id, object_key, original_filename AS filename, title, description, rating,
              width, height, taken_at, uploaded_at, exif_json, original_storage_status,
              camera_make, camera_model, lens_model, focal_length, aperture, shutter_speed, iso,
              flag_status, color_label, category_id
       FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL`
    ).bind(c.req.param("id")).first<{
      id: string; object_key: string; exif_json: string | null; original_storage_status: string;
      camera_make: string | null; camera_model: string | null; lens_model: string | null;
      focal_length: number | null; aperture: number | null; shutter_speed: number | null; iso: number | null;
      [key: string]: unknown;
    }>();
    if (!photo) return c.json({ ok: false, error: "A fotó nem található." }, 404);

    // Backfill EXIF for photos uploaded before EXIF extraction was introduced.
    if (!photo.exif_json && photo.original_storage_status !== "cloud_deleted") {
      const object = await c.env.BUCKET.get(photo.object_key);
      if (object) {
        const exif = await readExif(new Uint8Array(await object.arrayBuffer()));
        await c.env.DB.prepare(
          `UPDATE photos SET exif_json = ?, taken_at = COALESCE(taken_at, ?),
             width = COALESCE(width, ?), height = COALESCE(height, ?),
             camera_make = ?, camera_model = ?, lens_model = ?, focal_length = ?,
             aperture = ?, shutter_speed = ?, iso = ? WHERE id = ? AND user_id = 'owner'`
        ).bind(exif.json, exif.takenAt, exif.width, exif.height, exif.cameraMake,
          exif.cameraModel, exif.lensModel, exif.focalLength, exif.aperture,
          exif.shutterSpeed, exif.iso, photo.id).run();
        Object.assign(photo, {
          taken_at: photo.taken_at ?? exif.takenAt,
          width: photo.width ?? exif.width,
          height: photo.height ?? exif.height,
          camera_make: exif.cameraMake, camera_model: exif.cameraModel,
          lens_model: exif.lensModel, focal_length: exif.focalLength,
          aperture: exif.aperture, shutter_speed: exif.shutterSpeed, iso: exif.iso
        });
      }
    }

    const tags = await c.env.DB.prepare(
      `SELECT t.id, t.name FROM photo_tags pt
       JOIN tags t ON t.id = pt.tag_id
       WHERE pt.photo_id = ? ORDER BY t.name COLLATE NOCASE ASC`
    ).bind(c.req.param("id")).all();
    const collections = await c.env.DB.prepare(
      `SELECT c.id, c.title FROM collection_photos cp
       JOIN collections c ON c.id = cp.collection_id
       WHERE cp.photo_id = ? AND c.user_id = 'owner'
       ORDER BY c.title COLLATE NOCASE ASC`
    ).bind(c.req.param("id")).all();
    return c.json({ ok: true, photo, tags: tags.results ?? [], collections: collections.results ?? [] });
  } catch {
    return c.json({ ok: false, error: "A fotó adatai nem tölthetők be." }, 503);
  }
});

app.patch("/api/photos/:id", async (c) => {
  let body: { title?: unknown; description?: unknown; rating?: unknown; tags?: unknown; flagStatus?: unknown; colorLabel?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const rating = body.rating;
  if (title.length > 200 || description.length > 5000 ||
      typeof rating !== "number" || !Number.isInteger(rating) || rating < 0 || rating > 5 ||
      !Array.isArray(body.tags) || body.tags.length > 30 ||
      body.tags.some((tag) => typeof tag !== "string" || !tag.trim() || tag.trim().length > 40) ||
      !["none", "picked", "rejected"].includes(String(body.flagStatus)) ||
      !["none", "red", "yellow", "green", "blue", "purple"].includes(String(body.colorLabel))) {
    return c.json({ ok: false, error: "Ellenőrizd a címet, leírást, értékelést és címkéket." }, 400);
  }

  const photoId = c.req.param("id");
  try {
    const exists = await c.env.DB.prepare(
      "SELECT id FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(photoId).first();
    if (!exists) return c.json({ ok: false, error: "A fotó nem található." }, 404);

    await c.env.DB.prepare(
      "UPDATE photos SET title = ?, description = ?, rating = ?, flag_status = ?, color_label = ? WHERE id = ? AND user_id = 'owner'"
    ).bind(title, description, rating, body.flagStatus, body.colorLabel, photoId).run();

    await c.env.DB.prepare("DELETE FROM photo_tags WHERE photo_id = ? AND source = 'user'").bind(photoId).run();
    const uniqueTags = [...new Set((body.tags as string[]).map((tag) => tag.trim()).filter(Boolean))];
    for (const name of uniqueTags) {
      const tagId = crypto.randomUUID();
      await c.env.DB.prepare(
        "INSERT OR IGNORE INTO tags (id, user_id, name) VALUES (?, 'owner', ?)"
      ).bind(tagId, name).run();
      const tag = await c.env.DB.prepare(
        "SELECT id FROM tags WHERE user_id = 'owner' AND name = ?"
      ).bind(name).first<{ id: string }>();
      if (tag) {
        await c.env.DB.prepare(
          "INSERT OR IGNORE INTO photo_tags (photo_id, tag_id, source) VALUES (?, ?, 'user')"
        ).bind(photoId, tag.id).run();
      }
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A fotó adatainak mentése nem sikerült." }, 503);
  }
});

// Update only the star rating; this is saved immediately from the gallery detail view.
app.patch("/api/photos/:id/category", async (c) => {
  let body: { categoryId?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  const categoryId = body.categoryId;
  if (categoryId !== null && typeof categoryId !== "string") {
    return c.json({ ok: false, error: "Érvénytelen kategória." }, 400);
  }
  try {
    if (categoryId) {
      const category = await c.env.DB.prepare(
        "SELECT id FROM categories WHERE id = ? AND user_id = 'owner'"
      ).bind(categoryId).first();
      if (!category) return c.json({ ok: false, error: "A kategória nem található." }, 404);
    }
    const result = await c.env.DB.prepare(
      "UPDATE photos SET category_id = ? WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(categoryId, c.req.param("id")).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "A fotó nem található." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A kategória mentése nem sikerült." }, 503);
  }
});

app.patch("/api/bulk/photos/category", async (c) => {
  let body: { photoIds?: unknown; categoryId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  if (!Array.isArray(body.photoIds) || body.photoIds.length === 0 || body.photoIds.length > 1000 ||
      body.photoIds.some((id) => typeof id !== "string" || !id) ||
      (body.categoryId !== null && typeof body.categoryId !== "string")) {
    return c.json({ ok: false, error: "Érvénytelen fotólista vagy kategória." }, 400);
  }
  const photoIds = [...new Set(body.photoIds as string[])];
  const categoryId = body.categoryId as string | null;
  try {
    if (categoryId) {
      const category = await c.env.DB.prepare("SELECT id FROM categories WHERE id = ? AND user_id = 'owner'").bind(categoryId).first();
      if (!category) return c.json({ ok: false, error: "A kategória nem található." }, 404);
    }
    let processed = 0;
    for (let i = 0; i < photoIds.length; i += 100) {
      const statements = photoIds.slice(i, i + 100).map((id) =>
        c.env.DB.prepare("UPDATE photos SET category_id = ? WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL").bind(categoryId, id)
      );
      const results = await c.env.DB.batch(statements);
      processed += results.filter((result) => (result.meta.changes ?? 0) > 0).length;
    }
    return c.json({ ok: true, requested: photoIds.length, processed });
  } catch {
    return c.json({ ok: false, error: "A fotók kategóriájának módosítása nem sikerült." }, 503);
  }
});

app.post("/api/bulk/photos/trash", async (c) => {
  let body: { photoIds?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  if (!Array.isArray(body.photoIds) || body.photoIds.length === 0 || body.photoIds.length > 1000 ||
      body.photoIds.some((id) => typeof id !== "string" || !id)) {
    return c.json({ ok: false, error: "Érvénytelen fotólista (1–1000 azonosító szükséges)." }, 400);
  }
  const photoIds = [...new Set(body.photoIds as string[])];
  try {
    let processed = 0;
    for (let i = 0; i < photoIds.length; i += 100) {
      const statements = photoIds.slice(i, i + 100).map((id) =>
        c.env.DB.prepare("UPDATE photos SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL").bind(id)
      );
      const results = await c.env.DB.batch(statements);
      processed += results.filter((result) => (result.meta.changes ?? 0) > 0).length;
    }
    return c.json({ ok: true, requested: photoIds.length, processed });
  } catch {
    return c.json({ ok: false, error: "A fotók lomtárba helyezése nem sikerült." }, 503);
  }
});

app.patch("/api/photos/:id/rating", async (c) => {
  let body: { rating?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  const rating = body.rating;
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 0 || rating > 5) {
    return c.json({ ok: false, error: "Az értékelés 0 és 5 közötti egész szám lehet." }, 400);
  }
  try {
    const result = await c.env.DB.prepare(
      "UPDATE photos SET rating = ? WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(rating, c.req.param("id")).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "A fotó nem található." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "Az értékelés mentése nem sikerült." }, 503);
  }
});

// Update Lightroom-compatible pick/reject flag and color label independently.
app.patch("/api/photos/:id/labels", async (c) => {
  let body: { flagStatus?: unknown; colorLabel?: unknown };
  try { body = await c.req.json(); }
  catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  const flagStatus = body.flagStatus;
  const colorLabel = body.colorLabel;
  const validFlags = ["none", "picked", "rejected"];
  const validColors = ["none", "red", "yellow", "green", "blue", "purple"];
  if (typeof flagStatus !== "string" || !validFlags.includes(flagStatus) ||
      typeof colorLabel !== "string" || !validColors.includes(colorLabel)) {
    return c.json({ ok: false, error: "Érvénytelen jelölés vagy színcímke." }, 400);
  }
  try {
    const result = await c.env.DB.prepare(
      "UPDATE photos SET flag_status = ?, color_label = ? WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL"
    ).bind(flagStatus, colorLabel, c.req.param("id")).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "A fotó nem található." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A jelölések mentése nem sikerült." }, 503);
  }
});

// Category management. The current authentication model has one fixed owner account.
app.get("/api/categories", async (c) => {
  try {
    await ensureOwner(c.env.DB);
    const result = await c.env.DB.prepare(
      `SELECT id, name, parent_id, created_at
       FROM categories
       WHERE user_id = 'owner'
       ORDER BY name COLLATE NOCASE ASC`
    ).all();
    return c.json({ ok: true, categories: result.results ?? [] });
  } catch {
    return c.json({ ok: false, error: "Categories are temporarily unavailable" }, 503);
  }
});

app.post("/api/categories", async (c) => {
  let body: { name?: unknown };
  try {
    body = await c.req.json<{ name?: unknown }>();
  } catch {
    return c.json({ ok: false, error: "Invalid request" }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) {
    return c.json({ ok: false, error: "Category name must be between 1 and 80 characters" }, 400);
  }

  try {
    await ensureOwner(c.env.DB);
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      "INSERT INTO categories (id, user_id, name) VALUES (?, 'owner', ?)"
    ).bind(id, name).run();
    const category = await c.env.DB.prepare(
      "SELECT id, name, parent_id, created_at FROM categories WHERE id = ? AND user_id = 'owner'"
    ).bind(id).first();
    return c.json({ ok: true, category }, 201);
  } catch {
    return c.json({ ok: false, error: "A category with this name may already exist" }, 409);
  }
});

app.patch("/api/categories/:id", async (c) => {
  let body: { name?: unknown };
  try {
    body = await c.req.json<{ name?: unknown }>();
  } catch {
    return c.json({ ok: false, error: "Invalid request" }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) {
    return c.json({ ok: false, error: "Category name must be between 1 and 80 characters" }, 400);
  }

  try {
    await ensureOwner(c.env.DB);
    const result = await c.env.DB.prepare(
      "UPDATE categories SET name = ? WHERE id = ? AND user_id = 'owner'"
    ).bind(name, c.req.param("id")).run();

    if (!result.meta.changes) {
      return c.json({ ok: false, error: "Category not found" }, 404);
    }

    const category = await c.env.DB.prepare(
      "SELECT id, name, parent_id, created_at FROM categories WHERE id = ? AND user_id = 'owner'"
    ).bind(c.req.param("id")).first();
    return c.json({ ok: true, category });
  } catch {
    return c.json({ ok: false, error: "A category with this name may already exist" }, 409);
  }
});

app.delete("/api/categories/:id", async (c) => {
  try {
    await ensureOwner(c.env.DB);
    const result = await c.env.DB.prepare(
      "DELETE FROM categories WHERE id = ? AND user_id = 'owner'"
    ).bind(c.req.param("id")).run();

    if (!result.meta.changes) {
      return c.json({ ok: false, error: "Category not found" }, 404);
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "Category could not be deleted" }, 503);
  }
});


// Collection management. Every uploaded photo will be assigned to at least one collection.
async function ensureInboxCollection(db: D1Database): Promise<void> {
  await ensureOwner(db);
  await db.prepare(
    `INSERT OR IGNORE INTO collections (id, user_id, title, description, is_system)
     VALUES ('inbox', 'owner', 'Beérkezett', 'Automatikus gyűjtőhely az új fotóknak.', 1)`
  ).run();
}

app.get("/api/collection-folders", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      `SELECT f.id, f.title, f.created_at, COUNT(DISTINCT col.id) AS collection_count
       FROM collection_folders f
       LEFT JOIN collections col ON col.folder_id = f.id
       WHERE f.user_id = 'owner'
       GROUP BY f.id ORDER BY f.title COLLATE NOCASE ASC`
    ).all();
    return c.json({ ok: true, folders: result.results ?? [] });
  } catch {
    return c.json({ ok: false, error: "A mappák jelenleg nem érhetők el." }, 503);
  }
});

app.post("/api/collection-folders", async (c) => {
  let body: { title?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Invalid request" }, 400); }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 80) return c.json({ ok: false, error: "A mappanév 1–80 karakter lehet." }, 400);
  try {
    const id = crypto.randomUUID();
    await c.env.DB.prepare("INSERT INTO collection_folders (id, user_id, title) VALUES (?, 'owner', ?)").bind(id, title).run();
    return c.json({ ok: true, folder: { id, title } }, 201);
  } catch {
    return c.json({ ok: false, error: "Ilyen nevű mappa már létezik, vagy a létrehozás nem sikerült." }, 409);
  }
});

app.patch("/api/collection-folders/:id", async (c) => {
  let body: { title?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Invalid request" }, 400); }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 80) return c.json({ ok: false, error: "A mappanév 1–80 karakter lehet." }, 400);
  try {
    const result = await c.env.DB.prepare("UPDATE collection_folders SET title = ? WHERE id = ? AND user_id = 'owner'").bind(title, c.req.param("id")).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "A mappa nem található." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "Ilyen nevű mappa már létezik." }, 409);
  }
});

app.delete("/api/collection-folders/:id", async (c) => {
  try {
    const result = await c.env.DB.prepare("DELETE FROM collection_folders WHERE id = ? AND user_id = 'owner'").bind(c.req.param("id")).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "A mappa nem található." }, 404);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A mappa törlése nem sikerült." }, 503);
  }
});

app.get("/api/collections", async (c) => {
  try {
    await ensureInboxCollection(c.env.DB);
    const result = await c.env.DB.prepare(
      `SELECT col.id, col.title, col.description, col.folder_id, col.is_system,
              col.created_at, col.updated_at, f.title AS folder_title,
              COUNT(p.id) AS photo_count
       FROM collections col
       LEFT JOIN collection_folders f ON f.id = col.folder_id
       LEFT JOIN collection_photos cp ON cp.collection_id = col.id
       LEFT JOIN photos p ON p.id = cp.photo_id AND p.deleted_at IS NULL
       WHERE col.user_id = 'owner'
       GROUP BY col.id
       ORDER BY col.is_system DESC, f.title COLLATE NOCASE ASC, col.title COLLATE NOCASE ASC`
    ).all();
    return c.json({ ok: true, collections: result.results ?? [] });
  } catch {
    return c.json({ ok: false, error: "Collections are temporarily unavailable" }, 503);
  }
});

app.post("/api/collections", async (c) => {
  let body: { title?: unknown; description?: unknown; folderId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Invalid request" }, 400); }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const folderId = typeof body.folderId === "string" && body.folderId ? body.folderId : null;
  if (!title || title.length > 100 || description.length > 500) return c.json({ ok: false, error: "A kollekció neve 1–100 karakter lehet." }, 400);
  try {
    await ensureInboxCollection(c.env.DB);
    if (folderId) {
      const folder = await c.env.DB.prepare("SELECT id FROM collection_folders WHERE id = ? AND user_id = 'owner'").bind(folderId).first();
      if (!folder) return c.json({ ok: false, error: "A mappa nem található." }, 404);
    }
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      "INSERT INTO collections (id, user_id, title, description, folder_id) VALUES (?, 'owner', ?, ?, ?)"
    ).bind(id, title, description, folderId).run();
    const collection = await c.env.DB.prepare(
      "SELECT id, title, description, folder_id, is_system, created_at, updated_at FROM collections WHERE id = ?"
    ).bind(id).first();
    return c.json({ ok: true, collection }, 201);
  } catch {
    return c.json({ ok: false, error: "A kollekció létrehozása nem sikerült." }, 409);
  }
});

app.patch("/api/collections/:id", async (c) => {
  let body: { title?: unknown; description?: unknown; folderId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Invalid request" }, 400); }
  const id = c.req.param("id");
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const folderId = typeof body.folderId === "string" && body.folderId ? body.folderId : null;
  if (!title || title.length > 100 || description.length > 500) return c.json({ ok: false, error: "A kollekció neve 1–100 karakter lehet." }, 400);
  try {
    const current = await c.env.DB.prepare("SELECT id, is_system FROM collections WHERE id = ? AND user_id = 'owner'").bind(id).first<{id:string;is_system:number}>();
    if (!current) return c.json({ ok: false, error: "A kollekció nem található." }, 404);
    if (current.is_system) return c.json({ ok: false, error: "A rendszerkollekció nem módosítható." }, 403);
    if (folderId) {
      const folder = await c.env.DB.prepare("SELECT id FROM collection_folders WHERE id = ? AND user_id = 'owner'").bind(folderId).first();
      if (!folder) return c.json({ ok: false, error: "A mappa nem található." }, 404);
    }
    await c.env.DB.prepare(
      "UPDATE collections SET title = ?, description = ?, folder_id = ?, parent_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND user_id = 'owner'"
    ).bind(title, description, folderId, id).run();
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A kollekció módosítása nem sikerült." }, 409);
  }
});

app.delete("/api/collections/:id", async (c) => {
  const id = c.req.param("id");
  try {
    await ensureInboxCollection(c.env.DB);
    const collection = await c.env.DB.prepare("SELECT id, is_system FROM collections WHERE id = ? AND user_id = 'owner'").bind(id).first<{id:string;is_system:number}>();
    if (!collection) return c.json({ ok: false, error: "A kollekció nem található." }, 404);
    if (collection.is_system) return c.json({ ok: false, error: "A Beérkezett kollekció nem törölhető." }, 403);
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT OR IGNORE INTO collection_photos (collection_id, photo_id)
        SELECT 'inbox', photo_id FROM collection_photos WHERE collection_id = ?
        AND NOT EXISTS (SELECT 1 FROM collection_photo_assignments WHERE photo_id = collection_photos.photo_id AND collection_id <> ?)`).bind(id,id),
      c.env.DB.prepare("DELETE FROM collection_photo_assignments WHERE collection_id = ?").bind(id),
      c.env.DB.prepare("DELETE FROM collections WHERE id = ? AND user_id = 'owner'").bind(id)
    ]);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A kollekció törlése nem sikerült." }, 503);
  }
});

app.post("/api/collections/:id/photos", async (c) => {
  let body: { photoId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Invalid request" }, 400); }
  const photoId = typeof body.photoId === "string" ? body.photoId : "";
  const collectionId = c.req.param("id");
  if (!photoId) return c.json({ ok: false, error: "Hiányzó fotóazonosító." }, 400);
  try {
    await ensureInboxCollection(c.env.DB);
    const [collection, photo] = await Promise.all([
      c.env.DB.prepare("SELECT id, is_system FROM collections WHERE id = ? AND user_id = 'owner'").bind(collectionId).first<{id:string;is_system:number}>(),
      c.env.DB.prepare("SELECT id FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL").bind(photoId).first()
    ]);
    if (!collection || !photo) return c.json({ ok: false, error: "A kollekció vagy a fotó nem található." }, 404);
    if (collection.is_system) return c.json({ ok: false, error: "A Beérkezett kollekcióba nem lehet kézzel fotót rendelni." }, 400);
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT OR IGNORE INTO collection_photo_assignments (collection_id, photo_id) VALUES (?, ?)").bind(collectionId, photoId),
      c.env.DB.prepare("DELETE FROM collection_photos WHERE collection_id = 'inbox' AND photo_id = ?").bind(photoId),
      c.env.DB.prepare("INSERT OR IGNORE INTO collection_photos (collection_id, photo_id) VALUES (?, ?)").bind(collectionId, photoId)
    ]);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A fotó hozzárendelése nem sikerült." }, 503);
  }
});

app.post("/api/bulk/collections/:id/photos", async (c) => {
  let body: { photoIds?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: "Érvénytelen kérés." }, 400); }
  if (!Array.isArray(body.photoIds) || body.photoIds.length === 0 || body.photoIds.length > 1000 ||
      body.photoIds.some((id) => typeof id !== "string" || !id)) {
    return c.json({ ok: false, error: "Érvénytelen fotólista (1–1000 azonosító szükséges)." }, 400);
  }
  const photoIds = [...new Set(body.photoIds as string[])];
  const collectionId = c.req.param("id");
  try {
    await ensureInboxCollection(c.env.DB);
    const collection = await c.env.DB.prepare("SELECT id, is_system FROM collections WHERE id = ? AND user_id = 'owner'").bind(collectionId).first<{id:string;is_system:number}>();
    if (!collection) return c.json({ ok: false, error: "A kollekció nem található." }, 404);
    if (collection.is_system) return c.json({ ok: false, error: "A Beérkezett kollekcióba nem lehet kézzel fotót rendelni." }, 400);
    let changed = 0;
    for (let i = 0; i < photoIds.length; i += 100) {
      const chunk = photoIds.slice(i, i + 100);
      const statements = chunk.flatMap((photoId) => [
        c.env.DB.prepare(`INSERT OR IGNORE INTO collection_photo_assignments (collection_id, photo_id)
          SELECT ?, id FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL`).bind(collectionId, photoId),
        c.env.DB.prepare(`DELETE FROM collection_photos WHERE collection_id = 'inbox' AND photo_id = ?
          AND EXISTS (SELECT 1 FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL)`).bind(photoId, photoId),
        c.env.DB.prepare(`INSERT OR IGNORE INTO collection_photos (collection_id, photo_id)
          SELECT ?, id FROM photos WHERE id = ? AND user_id = 'owner' AND deleted_at IS NULL`).bind(collectionId, photoId)
      ]);
      const results = await c.env.DB.batch(statements);
      changed += results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
    }
    return c.json({ ok: true, requested: photoIds.length, processed: photoIds.length });
  } catch {
    return c.json({ ok: false, error: "A fotók kollekcióhoz rendelése nem sikerült." }, 503);
  }
});

app.delete("/api/collections/:id/photos/:photoId", async (c) => {
  const collectionId = c.req.param("id");
  const photoId = c.req.param("photoId");
  try {
    await ensureInboxCollection(c.env.DB);
    const collection = await c.env.DB.prepare("SELECT id, is_system FROM collections WHERE id = ? AND user_id = 'owner'").bind(collectionId).first<{id:string;is_system:number}>();
    if (!collection) return c.json({ ok: false, error: "A kollekció nem található." }, 404);
    if (collection.is_system) return c.json({ ok: false, error: "A Beérkezett kollekcióból nem távolítható el fotó." }, 403);
    const assignment = await c.env.DB.prepare("SELECT 1 AS found FROM collection_photo_assignments WHERE collection_id = ? AND photo_id = ?").bind(collectionId, photoId).first();
    if (!assignment) return c.json({ ok: false, error: "A fotó nincs ebben a kollekcióban." }, 404);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM collection_photo_assignments WHERE collection_id = ? AND photo_id = ?").bind(collectionId, photoId),
      c.env.DB.prepare("DELETE FROM collection_photos WHERE collection_id = ? AND photo_id = ?").bind(collectionId, photoId),
      c.env.DB.prepare(`INSERT OR IGNORE INTO collection_photos (collection_id, photo_id)
        SELECT 'inbox', ? WHERE NOT EXISTS (SELECT 1 FROM collection_photo_assignments WHERE photo_id = ?)`).bind(photoId, photoId)
    ]);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "A fotó eltávolítása nem sikerült." }, 503);
  }
});

export default app;
