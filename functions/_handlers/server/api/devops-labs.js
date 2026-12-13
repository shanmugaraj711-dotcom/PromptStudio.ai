import { createDecipheriv } from "node:crypto";
import { adminDb, json, requireUser } from "./_firebaseAdmin.js";

/* Hands-on Labs content (/labs/) — paid buyers only.
   Cloudflare port of server/api/devops-labs.js: the encrypted bundle
   lives in KV (binding DOWNLOADS_KV) instead of server/downloads/,
   same pattern as devops-download.js. AES-256-GCM with the same
   DEVOPS_KIT_ENC_KEY as the kit zips; blob layout IV|tag|ciphertext.
   Ownership: users/{uid}.devopsPhase1 || .devopsPhase2. */
const ENC_KEY_NAME = "devops-labs-v1.js.enc.b64";

let cached = null;

export const loadLabsBundle = async () => {
  if (cached) return cached;
  const key = Buffer.from(process.env.DEVOPS_KIT_ENC_KEY || "", "base64");
  if (key.length !== 32) {
    const error = new Error("Labs key is not configured.");
    error.code = "labs_key_missing";
    throw error;
  }
  const kv = globalThis.__CF_ENV__?.DOWNLOADS_KV;
  if (!kv) {
    const error = new Error("Labs storage is not configured.");
    error.code = "labs_storage_missing";
    throw error;
  }
  const encB64 = await kv.get(ENC_KEY_NAME);
  if (!encB64) {
    const error = new Error("Labs file is missing from storage.");
    error.code = "labs_file_missing";
    throw error;
  }
  const blob = Buffer.from(encB64.replace(/\s+/g, ""), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  decipher.setAuthTag(blob.subarray(12, 28));
  const text = Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString("utf8");
  if (!text.includes("DA.addTrack")) {
    const error = new Error("Labs file failed its integrity check.");
    error.code = "labs_damaged";
    throw error;
  }
  cached = text;
  return text;
};

export const resetLabsCache = () => { cached = null; };

export default async function handler(req, res) {
  if (req.method !== "GET") return json(res, 405, { message: "Method not allowed." });
  try {
    const decoded = await requireUser(req);
    const userSnap = await adminDb().collection("users").doc(decoded.uid).get();
    const user = userSnap.exists ? (userSnap.data() || {}) : {};
    if (user.devopsPhase1 !== true && user.devopsPhase2 !== true) {
      return json(res, 403, { code: "not_owned", message: "The Hands-on Labs open after you buy Phase 1, Phase 2 or both." });
    }
    let text;
    try {
      text = await loadLabsBundle();
    } catch (e) {
      console.error("DevOps labs file unavailable", { code: e?.code || "unknown" });
      return json(res, 500, { code: "labs_unavailable", message: "The labs are not ready yet. Please try again in a few minutes." });
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store");
    return res.end(text);
  } catch (error) {
    if (!error.status) console.error("DevOps labs failed", { code: error?.code || "unknown" });
    return json(res, error.status || 500, { code: "labs_failed", message: error.status ? error.message : "Could not load the labs." });
  }
}
