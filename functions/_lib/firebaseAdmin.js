// Drop-in replacement for server/api/_firebaseAdmin.js on Cloudflare
// Workers. Same exported interface: getAdminApp, adminAuth, adminDb,
// requireUser, json. Backed by Firestore REST + JWKS verification.

import { FirestoreRest } from "./firestore.js";
import { verifyIdToken, getUser, setCustomUserClaims } from "./auth.js";

let dbInstance = null;

export const getAdminApp = () => ({ name: "[DEFAULT]" });
export const adminAuth = () => ({ verifyIdToken, getUser, setCustomUserClaims });
export const adminDb = () => {
  if (!dbInstance) dbInstance = new FirestoreRest();
  return dbInstance;
};

export const requireUser = async (req) => {
  const header = req.headers?.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) { const error = new Error("Authentication required."); error.status = 401; throw error; }
  const decoded = await verifyIdToken(token);
  if (decoded.admin === true) return decoded;
  const profile = await adminDb().collection("users").doc(decoded.uid).get();
  if (profile.exists && profile.data()?.suspended === true) { const error = new Error("This account is suspended. Please contact PromptStudio support."); error.status = 403; throw error; }
  return decoded;
};

export const json = (res, status, payload) => { res.status(status).setHeader("Content-Type", "application/json").end(JSON.stringify(payload)); };
