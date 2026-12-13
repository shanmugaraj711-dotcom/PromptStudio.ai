import { createDecipheriv } from "node:crypto";

/* Santa pack PDF storage + Abacus bonus check.
   The pack PDF is stored AES-256-GCM encrypted (base64 text) in
   server/downloads/, bundled into the function with includeFiles
   (same pattern as the DevOps Kit). The key lives only in the
   SANTA_PACK_ENC_KEY environment variable (base64, 32 bytes) —
   never in this repo — so the public repo cannot be used to fetch
   a readable pack. Decryption happens in santa-download.js only
   after an entitlement check passes.

   Bonus entitlement: Abacus Buddy runs on its own Firebase project
   (abacus-buddy) and its Firestore denies all client reads, so the
   only honest check is server-to-server: forward the buyer's
   Abacus ID token to the Abacus worker's /api/user-status, which
   verifies the token and returns the entitlement it holds. A paid
   lifetime entitlement is the ₹249 Christmas product (the
   CHRISTMAS2026 coupon discounts the lifetime tier), so
   paid + lifetime is the bonus gate. */
export const SANTA_PRICE_INR = 199;
export const SANTA_DOWNLOAD_LIMIT = 10;
export const SANTA_FILE_NAME = "santa-pack-2026.pdf";
const ENC_FILE = "santa-pack-2026.pdf.enc.b64";
const ABACUS_USER_STATUS_URL = "https://abacus.promptstudioai.in/api/user-status";

let cachedPdf = null;

export const loadSantaPdf = async () => {
  if (cachedPdf) return cachedPdf;
  const key = Buffer.from(process.env.SANTA_PACK_ENC_KEY || "", "base64");
  if (key.length !== 32) {
    const error = new Error("Download key is not configured.");
    error.code = "download_key_missing";
    throw error;
  }
  // Cloudflare port: encrypted pack lives in KV (binding DOWNLOADS_KV).
  const kv = globalThis.__CF_ENV__?.DOWNLOADS_KV;
  if (!kv) { const e = new Error("Download storage is not configured."); e.code = "download_storage_missing"; throw e; }
  const encB64 = await kv.get(ENC_FILE);
  if (!encB64) { const e = new Error("Santa pack file is missing from storage."); e.code = "download_file_missing"; throw e; }
  const blob = Buffer.from(encB64.replace(/\s+/g, ""), "base64");
  /* Blob layout: 12-byte IV | 16-byte GCM tag | ciphertext. */
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ciphertext = blob.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const buf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (buf.length < 4 || buf.subarray(0, 4).toString() !== "%PDF") {
    const error = new Error("Santa pack file failed its integrity check.");
    error.code = "download_damaged";
    throw error;
  }
  cachedPdf = buf;
  return buf;
};

/* The uid inside an Abacus ID token, used ONLY as the download
   counting key and only after the Abacus worker has verified the
   token itself (see checkAbacusBonus) — never trusted on its own. */
const tokenUid = (token) => {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1] || "", "base64url").toString("utf8"));
    return typeof payload.sub === "string" && payload.sub ? payload.sub : "";
  } catch {
    return "";
  }
};

export const checkAbacusBonus = async (token) => {
  const response = await fetch(ABACUS_USER_STATUS_URL, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return { eligible: false, uid: "" };
  const data = await response.json().catch(() => ({}));
  const eligible = data?.paid === true && (data?.tier || "lifetime") === "lifetime";
  return { eligible, uid: eligible ? tokenUid(token) : "" };
};

/* The bonus download is fetched cross-origin from the Abacus site,
   so santa-download answers CORS preflights for the Abacus origin
   (and our own + Vercel preview origins). The entitlement checks
   still run on every request — CORS only lets the browser read
   the response. */
const ALLOWED_ORIGINS = new Set([
  "https://abacus.promptstudioai.in",
  "https://promptstudioai.in",
  "https://www.promptstudioai.in",
]);
const PREVIEW_ORIGIN = /^https:\/\/promptstudio-[a-z0-9-]+\.vercel\.app$/;

export const applySantaCors = (req, res) => {
  const origin = String(req.headers?.origin || "");
  if (ALLOWED_ORIGINS.has(origin) || PREVIEW_ORIGIN.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
};
