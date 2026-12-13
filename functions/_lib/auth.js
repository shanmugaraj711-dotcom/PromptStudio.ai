// Workers-compatible Firebase Auth admin operations:
// - verifyIdToken: RS256 verification against Google's securetoken JWKS
// - getUser / setCustomUserClaims: Identity Toolkit REST with the
//   service-account OAuth2 access token (see firestore.js getAccessToken).

import { getAccessToken, getServiceAccount } from "./firestore.js";

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let jwksCache = { keys: new Map(), expiresAt: 0 };

const b64urlToBytes = (value) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};
const decodeJsonPart = (part) => JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));

const getJwk = async (kid) => {
  if (!jwksCache.keys.has(kid) || jwksCache.expiresAt < Date.now()) {
    const response = await fetch(JWKS_URL);
    if (!response.ok) throw new Error(`JWKS fetch failed (${response.status}).`);
    const cacheControl = response.headers.get("cache-control") || "";
    const maxAge = Number(/max-age=(\d+)/.exec(cacheControl)?.[1] || 3600);
    const data = await response.json();
    jwksCache = { keys: new Map((data.keys || []).map((k) => [k.kid, k])), expiresAt: Date.now() + maxAge * 1000 };
  }
  return jwksCache.keys.get(kid);
};

const authError = (message) => {
  const error = new Error(message);
  error.code = "auth/invalid-id-token";
  error.status = 401;
  return error;
};

export const verifyIdToken = async (token) => {
  const projectId = getServiceAccount().projectId;
  if (!projectId) throw authError("Firebase project is not configured.");
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw authError("Invalid ID token.");
  let header; let payload;
  try {
    header = decodeJsonPart(parts[0]);
    payload = decodeJsonPart(parts[1]);
  } catch { throw authError("Invalid ID token."); }
  if (header.alg !== "RS256" || !header.kid) throw authError("Invalid ID token.");
  const jwk = await getJwk(header.kid);
  if (!jwk) throw authError("Unknown ID token signing key.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw authError("ID token signature verification failed.");
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw authError("Invalid ID token issuer.");
  if (payload.aud !== projectId) throw authError("Invalid ID token audience.");
  if (!payload.sub) throw authError("ID token has no subject.");
  if (Number(payload.exp || 0) <= now) throw authError("ID token expired.");
  if (Number(payload.iat || 0) > now + 300) throw authError("ID token issued in the future.");
  return { ...payload, uid: payload.sub };
};

const identityToolkit = async (method, body) => {
  const token = await getAccessToken();
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || `Identity Toolkit request failed (${response.status}).`);
    error.status = response.status;
    error.code = data?.error?.status || "identity_toolkit_failed";
    throw error;
  }
  return data;
};

export const getUser = async (uid) => {
  const data = await identityToolkit("accounts:lookup", { localId: [uid] });
  const user = data.users?.[0];
  if (!user) {
    const error = new Error("There is no user record corresponding to the provided identifier.");
    error.code = "auth/user-not-found";
    error.status = 404;
    throw error;
  }
  let customClaims = {};
  try { customClaims = JSON.parse(user.customAttributes || "{}"); } catch { customClaims = {}; }
  return {
    uid: user.localId,
    email: user.email || null,
    emailVerified: Boolean(user.emailVerified),
    displayName: user.displayName || null,
    customClaims,
    metadata: {
      creationTime: user.createdAt ? new Date(Number(user.createdAt)).toISOString() : null,
      lastSignInTime: user.lastLoginAt ? new Date(Number(user.lastLoginAt)).toISOString() : null,
    },
  };
};

export const setCustomUserClaims = async (uid, claims) => {
  await identityToolkit("accounts:update", { localId: uid, customAttributes: JSON.stringify(claims || {}) });
};
