// Workers-compatible Firestore client over the Firestore REST API.
// Mimics the subset of the firebase-admin Firestore API used by
// PromptStudio handlers: collection/doc get/set/update/add/delete,
// where/orderBy/limit/count queries, collectionGroup, runTransaction,
// FieldValue.serverTimestamp/increment, Timestamp.now/fromMillis.
//
// Auth: Google OAuth2 service-account JWT (RS256 via WebCrypto) exchanged
// for an access token with datastore scope. Credentials come from the same
// env vars the Vercel build used (FIREBASE_SERVICE_ACCOUNT_JSON or the
// FIREBASE_ADMIN_* trio). No secrets are embedded in code.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPES = "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase";

const b64url = (bytes) => {
  let binary = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlText = (text) => b64url(new TextEncoder().encode(text));

export const getServiceAccount = () => {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (raw) {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return {
      projectId: parsed.project_id,
      clientEmail: parsed.client_email,
      privateKey: String(parsed.private_key || "").replace(/\\n/g, "\n"),
    };
  }
  return {
    projectId: process.env.FIREBASE_ADMIN_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT,
    clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
    privateKey: String(process.env.FIREBASE_ADMIN_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
  };
};

let tokenCache = { token: "", expiresAt: 0, key: "" };

export const getAccessToken = async () => {
  const sa = getServiceAccount();
  if (!sa.projectId || !sa.clientEmail || !sa.privateKey) {
    const error = new Error("Firebase service account is not configured.");
    error.code = "firebase_not_configured";
    throw error;
  }
  const cacheKey = `${sa.projectId}:${sa.clientEmail}`;
  if (tokenCache.token && tokenCache.key === cacheKey && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64urlText(JSON.stringify({ iss: sa.clientEmail, sub: sa.clientEmail, aud: TOKEN_URL, scope: SCOPES, iat: now, exp: now + 3600 }));
  const signingInput = `${header}.${claims}`;
  const pemBody = sa.privateKey.replace(/-----BEGIN PRIVATE KEY-----/, "").replace(/-----END PRIVATE KEY-----/, "").replace(/\s+/g, "");
  const keyBytes = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", keyBytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  const assertion = `${signingInput}.${b64url(new Uint8Array(signature))}`;
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    const error = new Error(`Google OAuth2 token exchange failed (${response.status}).`);
    error.code = "firebase_token_failed";
    throw error;
  }
  tokenCache = { token: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000, key: cacheKey };
  return tokenCache.token;
};

// ---------- Timestamp / FieldValue ----------

export class Timestamp {
  constructor(seconds, nanoseconds = 0) {
    this.seconds = Math.floor(seconds);
    this.nanoseconds = Math.floor(nanoseconds);
  }
  static now() { return Timestamp.fromMillis(Date.now()); }
  static fromMillis(ms) {
    const seconds = Math.floor(ms / 1000);
    return new Timestamp(seconds, Math.floor((ms - seconds * 1000) * 1e6));
  }
  static fromDate(date) { return Timestamp.fromMillis(date.getTime()); }
  toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
  toDate() { return new Date(this.toMillis()); }
  toJSON() { return { seconds: this.seconds, nanoseconds: this.nanoseconds }; }
}

const FV = Symbol.for("promptstudio.fieldValue");
const fv = (kind, operand) => ({ [FV]: kind, operand });

export const FieldValue = {
  serverTimestamp: () => fv("serverTimestamp"),
  increment: (n) => fv("increment", n),
  arrayUnion: (...elements) => fv("arrayUnion", elements),
  arrayRemove: (...elements) => fv("arrayRemove", elements),
  delete: () => fv("delete"),
};
const isFieldValue = (v) => Boolean(v && typeof v === "object" && v[FV]);

// ---------- Value codec ----------

export const encodeValue = (value) => {
  if (value === null || value === undefined) return { nullValue: null };
  if (value instanceof Timestamp) return { timestampValue: value.toDate().toISOString() };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(value)) { if (v !== undefined) fields[k] = encodeValue(v); }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
};

export const decodeValue = (value) => {
  if (!value || typeof value !== "object") return null;
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("stringValue" in value) return value.stringValue;
  if ("timestampValue" in value) return Timestamp.fromMillis(Date.parse(value.timestampValue));
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) {
    const out = {};
    for (const [k, v] of Object.entries(value.mapValue.fields || {})) out[k] = decodeValue(v);
    return out;
  }
  if ("referenceValue" in value) return value.referenceValue;
  return null;
};

const decodeFields = (fields) => {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
};

// Split a write payload into plain fields (for updateMask) and transforms.
// Returns { fields, maskPaths, transforms } where transforms use REST shapes.
const splitWrite = (data, prefix = "") => {
  const fields = {};
  const maskPaths = [];
  const transforms = [];
  for (const [key, value] of Object.entries(data || {})) {
    if (value === undefined) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (isFieldValue(value)) {
      if (value[FV] === "serverTimestamp") transforms.push({ fieldPath: path, setToServerValue: "REQUEST_TIME" });
      else if (value[FV] === "increment") transforms.push({ fieldPath: path, increment: encodeValue(value.operand) });
      else if (value[FV] === "arrayUnion") transforms.push({ fieldPath: path, appendMissingElements: { values: value.operand.map(encodeValue) } });
      else if (value[FV] === "arrayRemove") transforms.push({ fieldPath: path, removeAllFromArray: { values: value.operand.map(encodeValue) } });
      else if (value[FV] === "delete") maskPaths.push(path);
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof Timestamp)) {
      const nested = splitWrite(value, path);
      fields[key] = { mapValue: { fields: nested.fields } };
      maskPaths.push(...nested.maskPaths);
      transforms.push(...nested.transforms);
      continue;
    }
    fields[key] = encodeValue(value);
    maskPaths.push(path);
  }
  return { fields, maskPaths, transforms };
};

// ---------- REST plumbing ----------

const docName = (projectId, path) => `projects/${projectId}/databases/(default)/documents/${path}`;
const documentsBase = (projectId) => `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

const restFetch = async (url, options = {}) => {
  const token = await getAccessToken();
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || `Firestore REST request failed (${response.status}).`);
    error.status = response.status;
    error.code = data?.error?.status || "firestore_rest_failed";
    throw error;
  }
  return data;
};

const buildWrite = (projectId, path, data, { merge = false, mustExist = false } = {}) => {
  const { fields, maskPaths, transforms } = splitWrite(data);
  const write = { update: { name: docName(projectId, path), fields } };
  if (merge || mustExist) write.updateMask = { fieldPaths: maskPaths };
  if (transforms.length) write.updateTransforms = transforms;
  if (mustExist) write.currentDocument = { exists: true };
  return write;
};

const commitWrites = async (projectId, writes, transaction) => {
  if (!writes.length) return {};
  const body = { writes };
  if (transaction) body.transaction = transaction;
  return restFetch(`${documentsBase(projectId)}:commit`, { method: "POST", body: JSON.stringify(body) });
};

// ---------- Snapshots ----------

class DocSnapshot {
  constructor(ref, fields) {
    this.ref = ref;
    this.id = ref.id;
    this._fields = fields;
    this.exists = fields !== null && fields !== undefined;
  }
  data() { return this.exists ? decodeFields(this._fields) : undefined; }
}

class QuerySnapshot {
  constructor(docs) { this.docs = docs; }
  get size() { return this.docs.length; }
  get empty() { return this.docs.length === 0; }
  forEach(fn) { this.docs.forEach(fn); }
}

// ---------- References & queries ----------

const randomId = () => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
};

class DocRef {
  constructor(db, path) {
    this._db = db;
    this.path = path;
    this.id = path.split("/").pop();
  }
  collection(name) { return new CollectionRef(this._db, `${this.path}/${name}`); }
  async get(transaction) {
    const url = `${documentsBase(this._db.projectId)}/${this.path}${transaction ? `?transaction=${encodeURIComponent(transaction)}` : ""}`;
    try {
      const data = await restFetch(url);
      return new DocSnapshot(this, data.fields || {});
    } catch (error) {
      if (error.status === 404) return new DocSnapshot(this, null);
      throw error;
    }
  }
  async set(data, options = {}) {
    await commitWrites(this._db.projectId, [buildWrite(this._db.projectId, this.path, data, { merge: options.merge === true })]);
  }
  async update(data) {
    await commitWrites(this._db.projectId, [buildWrite(this._db.projectId, this.path, data, { merge: true, mustExist: true })]);
  }
  async delete() {
    await commitWrites(this._db.projectId, [{ delete: docName(this._db.projectId, this.path) }]);
  }
}

const OPS = { "==": "EQUAL", "!=": "NOT_EQUAL", "<": "LESS_THAN", "<=": "LESS_THAN_OR_EQUAL", ">": "GREATER_THAN", ">=": "GREATER_THAN_OR_EQUAL", in: "IN", "not-in": "NOT_IN", "array-contains": "ARRAY_CONTAINS", "array-contains-any": "ARRAY_CONTAINS_ANY" };

class Query {
  constructor(db, collectionPath, { allDescendants = false } = {}) {
    this._db = db;
    this._collectionPath = collectionPath;
    this._allDescendants = allDescendants;
    this._filters = [];
    this._orders = [];
    this._limit = null;
  }
  where(field, op, value) {
    const next = this._clone();
    next._filters.push({ fieldFilter: { field: { fieldPath: field }, op: OPS[op] || "EQUAL", value: encodeValue(value) } });
    return next;
  }
  orderBy(field, direction = "asc") {
    const next = this._clone();
    next._orders.push({ field: { fieldPath: field }, direction: direction === "desc" ? "DESCENDING" : "ASCENDING" });
    return next;
  }
  limit(n) { const next = this._clone(); next._limit = n; return next; }
  _clone() {
    const q = new Query(this._db, this._collectionPath, { allDescendants: this._allDescendants });
    q._filters = [...this._filters]; q._orders = [...this._orders]; q._limit = this._limit;
    return q;
  }
  _structuredQuery() {
    const collectionId = this._collectionPath.split("/").pop();
    const query = { from: [{ collectionId, allDescendants: this._allDescendants }] };
    if (this._filters.length === 1) query.where = this._filters[0];
    else if (this._filters.length > 1) query.where = { compositeFilter: { op: "AND", filters: this._filters } };
    if (this._orders.length) query.orderBy = this._orders;
    if (this._limit !== null) query.limit = this._limit;
    return query;
  }
  _parentPath() {
    if (this._allDescendants) return "";
    const parts = this._collectionPath.split("/");
    return parts.length > 1 ? `/${parts.slice(0, -1).join("/")}` : "";
  }
  async get(transaction) {
    const body = { structuredQuery: this._structuredQuery() };
    if (transaction) body.transaction = transaction;
    const rows = await restFetch(`${documentsBase(this._db.projectId)}${this._parentPath()}:runQuery`, { method: "POST", body: JSON.stringify(body) });
    const docs = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row.document) continue;
      const path = row.document.name.split("/documents/")[1];
      docs.push(new DocSnapshot(new DocRef(this._db, path), row.document.fields || {}));
    }
    return new QuerySnapshot(docs);
  }
  count() {
    const query = this;
    return {
      async get() {
        const body = { structuredAggregationQuery: { structuredQuery: query._structuredQuery(), aggregations: [{ alias: "count", count: {} }] } };
        const rows = await restFetch(`${documentsBase(query._db.projectId)}${query._parentPath()}:runAggregationQuery`, { method: "POST", body: JSON.stringify(body) });
        const value = rows?.[0]?.result?.aggregateFields?.count;
        return { data: () => ({ count: Number(value?.integerValue || 0) }) };
      },
    };
  }
}

class CollectionRef extends Query {
  doc(id) { return new DocRef(this._db, `${this._collectionPath}/${id || randomId()}`); }
  async add(data) {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
}

// ---------- Database ----------

export class FirestoreRest {
  constructor() {
    this.projectId = getServiceAccount().projectId;
    if (!this.projectId) {
      const error = new Error("Firebase project is not configured.");
      error.code = "firebase_not_configured";
      throw error;
    }
  }
  collection(name) { return new CollectionRef(this, name); }
  collectionGroup(name) { return new Query(this, name, { allDescendants: true }); }
  doc(path) { return new DocRef(this, path); }
  async runTransaction(fn, { maxAttempts = 5 } = {}) {
    let lastError;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const { transaction } = await restFetch(`${documentsBase(this.projectId)}:beginTransaction`, { method: "POST", body: JSON.stringify({ options: { readWrite: {} } }) });
      const writes = [];
      const tx = {
        get: async (target) => target.get(transaction),
        set: (ref, data, options = {}) => { writes.push(buildWrite(this.projectId, ref.path, data, { merge: options.merge === true })); },
        update: (ref, data) => { writes.push(buildWrite(this.projectId, ref.path, data, { merge: true, mustExist: true })); },
        delete: (ref) => { writes.push({ delete: docName(this.projectId, ref.path) }); },
      };
      try {
        const result = await fn(tx);
        await commitWrites(this.projectId, writes, transaction);
        return result;
      } catch (error) {
        lastError = error;
        const aborted = error?.status === 409 || error?.code === "ABORTED";
        await restFetch(`${documentsBase(this.projectId)}:rollback`, { method: "POST", body: JSON.stringify({ transaction }) }).catch(() => {});
        if (!aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
    throw lastError;
  }
}
