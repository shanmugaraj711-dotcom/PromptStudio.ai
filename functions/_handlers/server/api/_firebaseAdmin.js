// Cloudflare port: re-export the Workers-compatible shim (same interface).
export { getAdminApp, adminAuth, adminDb, requireUser, json } from "../../../_lib/firebaseAdmin.js";
