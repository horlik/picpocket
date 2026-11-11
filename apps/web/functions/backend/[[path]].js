const API_ORIGIN = "https://picpocket-api.zoltan-666.workers.dev";

export async function onRequest({ request, params }) {
  const segments = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  const path = segments.map(encodeURIComponent).join("/");
  const incoming = new URL(request.url);
  const target = new URL(path + incoming.search, API_ORIGIN);

  const headers = new Headers(request.headers);
  headers.delete("host");

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
    redirect: "manual"
  });

  // Pass Set-Cookie through so the browser stores the session on the Pages origin.
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers
  });
}
