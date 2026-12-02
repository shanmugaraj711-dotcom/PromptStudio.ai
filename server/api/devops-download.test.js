import { describe, expect, it, vi, beforeEach, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCipheriv, randomBytes } from "node:crypto";

/* In-memory Firestore fake. */
const store = new Map();
const keyOf = (ref) => `${ref._collection}/${ref._id}`;
const makeRef = (collection, id) => ({
  _collection: collection,
  _id: id,
  async get() {
    const data = store.get(keyOf(this));
    return { exists: data !== undefined, data: () => data };
  },
  async set(value, options = {}) {
    const current = store.get(keyOf(this)) || {};
    store.set(keyOf(this), options.merge ? { ...current, ...value } : value);
  },
});
const fakeDb = {
  collection: (name) => ({ doc: (id) => makeRef(name, id) }),
  async runTransaction(callback) {
    const tx = {
      async get(ref) {
        const data = store.get(keyOf(ref));
        return { exists: data !== undefined, data: () => data };
      },
      set(ref, value, options = {}) {
        const current = store.get(keyOf(ref)) || {};
        store.set(keyOf(ref), options.merge ? { ...current, ...value } : value);
      },
    };
    return callback(tx);
  },
};

const authState = { uid: null };
vi.mock("./_firebaseAdmin.js", () => ({
  adminDb: () => fakeDb,
  json: (res, status, payload) => {
    res.statusCode = status;
    res.json = payload;
    res.body = JSON.stringify(payload);
  },
  requireUser: async () => {
    if (!authState.uid) {
      const error = new Error("Authentication required.");
      error.status = 401;
      throw error;
    }
    return { uid: authState.uid };
  },
}));

import handler from "./devops-download.js";

const ZIP_BYTES = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("test-kit-content")]);
let tmpDir;

const encryptTo = (fileName) => {
  const key = Buffer.from(process.env.DEVOPS_KIT_ENC_KEY, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(ZIP_BYTES), cipher.final()]);
  const blob = Buffer.concat([iv, cipher.getAuthTag(), ct]);
  fs.writeFileSync(path.join(tmpDir, fileName), blob.toString("base64"));
};

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "devops-dl-test-"));
  process.env.DEVOPS_KIT_ENC_KEY = randomBytes(32).toString("base64");
  process.env.DEVOPS_DOWNLOAD_DIR = tmpDir;
  encryptTo("devops-kit-phase1-v5.zip.enc.b64");
  encryptTo("devops-kit-phase2-v5.zip.enc.b64");
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DEVOPS_KIT_ENC_KEY;
  delete process.env.DEVOPS_DOWNLOAD_DIR;
});

beforeEach(() => {
  store.clear();
  authState.uid = null;
});

const callDownload = async (phase) => {
  const req = { method: "GET", query: { phase }, headers: {} };
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    end(b) { this.body = b; },
  };
  await handler(req, res);
  return res;
};

describe("devops download gate", () => {
  it("rejects a signed-out request with 401", async () => {
    const res = await callDownload("1");
    expect(res.statusCode).toBe(401);
  });

  it("rejects a signed-in non-owner with 403", async () => {
    authState.uid = "buyer1";
    store.set("users/buyer1", { devopsPhase2: true });
    const res = await callDownload("1");
    expect(res.statusCode).toBe(403);
    expect(res.json.code).toBe("not_owned");
  });

  it("serves the zip to an entitled buyer and counts the download", async () => {
    authState.uid = "buyer2";
    store.set("users/buyer2", { devopsPhase1: true });
    const res = await callDownload("1");
    expect(res.statusCode).toBe(200);
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(ZIP_BYTES)).toBe(true);
    expect(res.headers["Content-Disposition"]).toContain("devops-kit-phase1-v5.zip");
    expect(store.get("users/buyer2").devopsDownloads.phase1).toBe(1);
  });

  it("rejects a buyer at the download limit with 429 and a support message", async () => {
    authState.uid = "buyer3";
    store.set("users/buyer3", { devopsPhase1: true, devopsDownloads: { phase1: 10 } });
    const res = await callDownload("1");
    expect(res.statusCode).toBe(429);
    expect(res.json.code).toBe("download_limit");
    expect(res.json.message).toContain("support@promptstudioai.in");
    expect(store.get("users/buyer3").devopsDownloads.phase1).toBe(10);
  });

  it("keeps phase limits separate", async () => {
    authState.uid = "buyer4";
    store.set("users/buyer4", {
      devopsPhase1: true,
      devopsPhase2: true,
      devopsDownloads: { phase1: 10, phase2: 3 },
    });
    const res = await callDownload("2");
    expect(res.statusCode).toBe(200);
    expect(store.get("users/buyer4").devopsDownloads.phase2).toBe(4);
    expect(store.get("users/buyer4").devopsDownloads.phase1).toBe(10);
  });

  it("rejects an unknown phase with 400", async () => {
    authState.uid = "buyer5";
    store.set("users/buyer5", { devopsPhase1: true });
    const res = await callDownload("9");
    expect(res.statusCode).toBe(400);
  });
});
