import { createDecipheriv } from "node:crypto";
import { adminDb, json, requireUser } from "./_firebaseAdmin.js";

/* DevOps Kit zip download — gated three ways, in this order:
   1. Sign-in: the request must carry a valid Firebase ID token.
   2. Ownership: the buyer's user doc must own the phase
      (users/{uid}.devopsPhase1 / .devopsPhase2).
   3. Download limit: at most DOWNLOAD_LIMIT downloads per phase per
      buyer, counted in users/{uid}.devopsDownloads.phase1/phase2.
      Support can reset a buyer's count in Firestore on request.

   The kit files are stored AES-256-GCM encrypted (base64 text) in
   server/downloads/, bundled into the function with includeFiles.
   The key lives only in the DEVOPS_KIT_ENC_KEY environment variable
   (base64, 32 bytes) — never in this repo — so the public repo
   cannot be used to fetch a readable kit. Decryption happens here,
   after all three checks pass, and the zip is streamed straight to
   the buyer. There is no public or shareable download link.

   Honest limit: once a buyer has the zip on their own machine, no
   system can stop them forwarding that copy. This gate stops free
   public downloads and casual link sharing, and caps repeat abuse. */
const DOWNLOAD_LIMIT = 10;

const FILES = {
  1: { enc: "devops-kit-phase1-v5.zip.enc.b64", name: "devops-kit-phase1-v5.zip", field: "devopsPhase1", countField: "phase1" },
  2: { enc: "devops-kit-phase2-v5.zip.enc.b64", name: "devops-kit-phase2-v5.zip", field: "devopsPhase2", countField: "phase2" },
};

const decryptedCache = new Map();

const loadKitZip = async (file) => {
  if (decryptedCache.has(file.enc)) return decryptedCache.get(file.enc);
  const keyB64 = process.env.DEVOPS_KIT_ENC_KEY || "";
  const key = Buffer.from(keyB64, "base64");
  if (key.length !== 32) {
    const error = new Error("Download key is not configured.");
    error.code = "download_key_missing";
    throw error;
  }
  // Cloudflare port: encrypted kit files live in KV (binding DOWNLOADS_KV),
  // replacing the Vercel server/downloads/ filesystem read.
  const kv = globalThis.__CF_ENV__?.DOWNLOADS_KV;
  if (!kv) {
    const error = new Error("Download storage is not configured.");
    error.code = "download_storage_missing";
    throw error;
  }
  const encB64 = await kv.get(file.enc);
  if (!encB64) {
    const error = new Error("Kit file is missing from storage.");
    error.code = "download_file_missing";
    throw error;
  }
  const blob = Buffer.from(encB64.replace(/\s+/g, ""), "base64");
  /* Blob layout: 12-byte IV | 16-byte GCM tag | ciphertext. */
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ciphertext = blob.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const buf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    const error = new Error("Kit file failed its integrity check.");
    error.code = "download_damaged";
    throw error;
  }
  decryptedCache.set(file.enc, buf);
  return buf;
};

export default async function handler(req, res) {
  if (req.method !== "GET") return json(res, 405, { message: "Method not allowed." });
  try {
    const decoded = await requireUser(req);
    const phase = String(req.query?.phase || "");
    const file = FILES[phase];
    if (!file) return json(res, 400, { message: "Choose Phase 1 or Phase 2." });

    const db = adminDb();
    const userRef = db.collection("users").doc(decoded.uid);
    const userSnap = await userRef.get();
    const user = userSnap.exists ? (userSnap.data() || {}) : {};
    if (user[file.field] !== true) {
      return json(res, 403, { code: "not_owned", message: "This kit is yours after you buy the phase." });
    }
    const used = Number(user.devopsDownloads?.[file.countField] || 0);
    if (used >= DOWNLOAD_LIMIT) {
      return json(res, 429, {
        code: "download_limit",
        message: `You have reached the download limit for this phase (${DOWNLOAD_LIMIT} downloads). If you need the kit again, mail support@promptstudioai.in and we will reset it for you.`,
      });
    }

    /* Decrypt before counting, so a server-side failure never burns
       one of the buyer's downloads. */
    let buf;
    try {
      buf = await loadKitZip(file);
    } catch (e) {
      console.error("DevOps download file unavailable", { code: e?.code || "unknown" });
      return json(res, 500, { code: "download_unavailable", message: "The kit file is not ready yet. Please try again in a few minutes." });
    }

    /* Count this download in a transaction, re-checking the limit
       inside it so parallel requests cannot slip past the cap. */
    const counted = await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);
      const data = snap.exists ? (snap.data() || {}) : {};
      const current = Number(data.devopsDownloads?.[file.countField] || 0);
      if (current >= DOWNLOAD_LIMIT) return false;
      tx.set(userRef, {
        devopsDownloads: {
          ...(data.devopsDownloads || {}),
          [file.countField]: current + 1,
          [`${file.countField}LastAt`]: new Date(),
        },
      }, { merge: true });
      return true;
    });
    if (!counted) {
      return json(res, 429, {
        code: "download_limit",
        message: `You have reached the download limit for this phase (${DOWNLOAD_LIMIT} downloads). If you need the kit again, mail support@promptstudioai.in and we will reset it for you.`,
      });
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "no-store");
    return res.end(buf);
  } catch (error) {
    console.error("DevOps download failed", { code: error?.code || "unknown" });
    return json(res, error.status || 500, { code: "download_failed", message: error.message || "Could not download the kit." });
  }
}
