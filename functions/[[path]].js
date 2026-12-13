// SPA fallback replicating Vercel's filesystem-then-fallback routing:
// static assets first (marketing index.html at /, lessons, sims...),
// unknown paths fall back to the SPA shell at /app.html.
export async function onRequest(context) {
  const res = await context.env.ASSETS.fetch(context.request);
  if (res.status !== 404) return res;
  const url = new URL(context.request.url);
  url.pathname = "/app.html";
  return context.env.ASSETS.fetch(url.toString());
}
