import { Hono } from "hono";

type Bindings = {
  DB: D1Database;
};

const app = new Hono<{ Bindings: Bindings }>();

app.get("/", (c) => c.json({
  name: "PicPocket API",
  status: "ok",
  version: "0.1.0"
}));

app.get("/health", (c) => c.json({
  ok: true,
  service: "picpocket-api"
}));

// Confirms that the Worker can reach the configured D1 database.
app.get("/health/db", async (c) => {
  try {
    const result = await c.env.DB.prepare(
      "SELECT COUNT(*) AS table_count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).first<{ table_count: number }>();

    return c.json({
      ok: true,
      database: "connected",
      tableCount: result?.table_count ?? 0
    });
  } catch {
    return c.json({
      ok: false,
      database: "unavailable"
    }, 503);
  }
});

export default app;
