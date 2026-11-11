import { Hono } from "hono";

type Bindings = {
  DB: D1Database;
  AUTH_PASSWORD_HASH: string;
  SESSION_SECRET: string;
};

const app = new Hono<{ Bindings: Bindings }>();

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_COOKIE = "picpocket_session";
const PBKDF2_ITERATIONS = 100_000;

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

app.use("/api/*", async (c, next) => {
  if (!c.env.SESSION_SECRET) return c.json({ ok: false, error: "Authentication is not configured" }, 503);
  const token = getCookie(c.req.header("Cookie"), SESSION_COOKIE);
  if (!token || !(await verifySession(token, c.env.SESSION_SECRET))) {
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }
  await next();
});

// Private gallery metadata endpoint. Image delivery is not enabled until object storage is configured.
app.get("/api/gallery", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      `SELECT id, original_filename AS filename, title, description, rating,
              width, height, taken_at, uploaded_at, processing_status
       FROM photos
       WHERE deleted_at IS NULL
       ORDER BY COALESCE(taken_at, uploaded_at) DESC
       LIMIT 100`
    ).all();

    return c.json({
      ok: true,
      photos: result.results ?? [],
      limit: 100,
      storageReady: false
    });
  } catch {
    return c.json({ ok: false, error: "Gallery is temporarily unavailable" }, 503);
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

export default app;
