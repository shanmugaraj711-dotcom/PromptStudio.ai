import { adminDb, json, requireUser } from "./_firebaseAdmin.js";
import {
  SANTA_DOWNLOAD_LIMIT,
  SANTA_FILE_NAME,
  applySantaCors,
  checkAbacusBonus,
  loadSantaPdf,
} from "./_santaPack.js";

/* Santa pack PDF download — gated, in this order:
   1. Sign-in: the request must carry a Firebase ID token.
   2. Ownership, one of:
      a. PromptStudio purchase: users/{uid}.santaPack === true.
      b. Abacus Buddy bonus: the token is an Abacus ID token and
         the Abacus worker confirms a paid lifetime entitlement
         (the ₹249 Christmas product).
   3. Download limit: at most SANTA_DOWNLOAD_LIMIT downloads per
      buyer, counted in Firestore. Support can reset a count on
      request.

   The PDF is decrypted here, after all checks pass, and streamed
   straight to the buyer. There is no public or shareable link.
   Honest limit: once a buyer has the PDF on their own machine,
   no system can stop them forwarding that copy. */
const limitMessage = `You have reached the download limit for the Santa pack (${SANTA_DOWNLOAD_LIMIT} downloads). If you need it again, mail support@promptstudioai.in and we will reset it for you.`;

const countDownload = async (db, ref, field) => db.runTransaction(async (tx) => {
  const snap = await tx.get(ref);
  const data = snap.exists ? (snap.data() || {}) : {};
  const current = Number(data[field] || 0);
  if (current >= SANTA_DOWNLOAD_LIMIT) return false;
  tx.set(ref, { [field]: current + 1, [`${field}LastAt`]: new Date() }, { merge: true });
  return true;
});

export default async function handler(req, res) {
  applySantaCors(req, res);
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (req.method !== "GET") return json(res, 405, { message: "Method not allowed." });
  const header = req.headers?.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return json(res, 401, { code: "auth_required", message: "Authentication required." });
  try {
    const db = adminDb();
    let countRef = null;
    let countField = "";

    let decoded = null;
    try {
      decoded = await requireUser(req);
    } catch (authError) {
      /* A suspended PromptStudio account stays refused; any other
         failure means the token is not a PromptStudio token, so
         try the Abacus bonus path below. */
      if (authError?.status === 403) throw authError;
      decoded = null;
    }

    if (decoded) {
      const userSnap = await db.collection("users").doc(decoded.uid).get();
      const user = userSnap.exists ? (userSnap.data() || {}) : {};
      if (user.santaPack !== true) {
        return json(res, 403, { code: "not_owned", message: "The Santa pack is yours after you buy it on this page — or free with an Abacus Buddy Christmas purchase, downloaded from your Abacus account." });
      }
      countRef = db.collection("users").doc(decoded.uid);
      countField = "santaDownloads";
      if (Number(user[countField] || 0) >= SANTA_DOWNLOAD_LIMIT) {
        return json(res, 429, { code: "download_limit", message: limitMessage });
      }
    } else {
      const bonus = await checkAbacusBonus(token);
      if (!bonus.eligible || !bonus.uid) {
        return json(res, 403, { code: "bonus_not_eligible", message: "This free Santa pack comes with an Abacus Buddy lifetime purchase (₹249 Christmas offer). Buy Abacus Buddy, then download the pack from your Abacus account." });
      }
      countRef = db.collection("santaBonusDownloads").doc(bonus.uid);
      countField = "count";
      const bonusSnap = await countRef.get();
      const bonusData = bonusSnap.exists ? (bonusSnap.data() || {}) : {};
      if (Number(bonusData[countField] || 0) >= SANTA_DOWNLOAD_LIMIT) {
        return json(res, 429, { code: "download_limit", message: limitMessage });
      }
    }

    /* Decrypt before counting, so a server-side failure never
       burns one of the buyer's downloads. */
    let buf;
    try {
      buf = await loadSantaPdf();
    } catch (e) {
      console.error("Santa download file unavailable", { code: e?.code || "unknown" });
      return json(res, 500, { code: "download_unavailable", message: "The Santa pack file is not ready yet. Please try again in a few minutes." });
    }

    const counted = await countDownload(db, countRef, countField);
    if (!counted) {
      return json(res, 429, { code: "download_limit", message: limitMessage });
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${SANTA_FILE_NAME}"`);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "no-store");
    return res.end(buf);
  } catch (error) {
    console.error("Santa download failed", { code: error?.code || "unknown" });
    return json(res, error.status || 500, { code: "download_failed", message: error.message || "Could not download the Santa pack." });
  }
}
