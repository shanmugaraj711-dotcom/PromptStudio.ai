// Adapts Cloudflare Workers Request/Response to the Vercel-style
// (req, res) handler interface the PromptStudio handlers were written for.
// Handlers keep using: req.method, req.url, req.headers (lowercase object),
// req.query, req.body, req.rawBody, req.socket.remoteAddress, async
// iteration over req (raw body chunks), res.status().json(), res.setHeader,
// res.statusCode, res.end(chunk), res.headersSent.

export const assignEnv = (env) => {
  if (typeof process === "undefined") globalThis.process = { env: {} };
  if (!process.env) process.env = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value === "string") process.env[key] = value;
  }
  // Non-string bindings (e.g. R2 buckets) are exposed for handlers that
  // need them; see devops-download / _santaPack ports.
  globalThis.__CF_ENV__ = env || {};
};

export const toNodeReq = async (request) => {
  const url = new URL(request.url);
  const headers = {};
  for (const [key, value] of request.headers.entries()) headers[key.toLowerCase()] = value;
  const clientIp = headers["cf-connecting-ip"] || "";
  if (clientIp && !headers["x-forwarded-for"]) headers["x-forwarded-for"] = clientIp;
  const query = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (key in query) query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    else query[key] = value;
  }
  const raw = Buffer.from(await request.arrayBuffer());
  const contentType = headers["content-type"] || "";
  let body;
  if (raw.length === 0) body = contentType.includes("application/json") ? {} : undefined;
  else if (contentType.includes("application/json")) {
    try { body = JSON.parse(raw.toString("utf8")); } catch { body = raw.toString("utf8"); }
  } else body = raw.toString("utf8");

  const req = {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers,
    query,
    body,
    rawBody: raw,
    socket: { remoteAddress: clientIp || String(headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown" },
    [Symbol.asyncIterator]: async function* () { if (raw.length) yield raw; },
  };
  return req;
};

export const createNodeRes = () => {
  const res = {
    statusCode: 200,
    headersSent: false,
    _headers: new Headers(),
    _chunks: [],
    setHeader(key, value) { this._headers.set(key, String(value)); return this; },
    getHeader(key) { return this._headers.get(key); },
    status(code) { this.statusCode = code; return this; },
    json(payload) {
      this.setHeader("Content-Type", "application/json; charset=utf-8");
      return this.end(JSON.stringify(payload));
    },
    send(payload) {
      if (payload !== undefined && payload !== null && typeof payload === "object" && !Buffer.isBuffer(payload)) return this.json(payload);
      return this.end(payload);
    },
    write(chunk) {
      if (chunk !== undefined && chunk !== null) this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      this.headersSent = true;
      return true;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      this.headersSent = true;
      return this;
    },
    toResponse() {
      const body = this._chunks.length ? Buffer.concat(this._chunks) : null;
      return new Response(body, { status: this.statusCode, headers: this._headers });
    },
  };
  return res;
};
