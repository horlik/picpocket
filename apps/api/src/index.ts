import { Hono } from "hono";

const app = new Hono();

app.get("/", (c) => c.json({
  name: "PicPocket API",
  status: "ok",
  version: "0.1.0"
}));

app.get("/health", (c) => c.json({
  ok: true,
  service: "picpocket-api"
}));

export default app;
