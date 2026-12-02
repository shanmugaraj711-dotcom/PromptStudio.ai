import { describe, expect, it, vi, beforeEach } from "vitest";

/* In-memory Firestore fake shared by the webhook tests. */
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

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: { increment: (n) => ({ __increment: n }) },
}));

vi.mock("./_firebaseAdmin.js", () => ({
  adminDb: () => fakeDb,
  json: (res, status, payload) => {
    res.statusCode = status;
    res.json = payload;
    res.body = JSON.stringify(payload);
  },
}));

vi.mock("./_razorpay.js", () => ({
  verifyWebhookSignature: () => true,
}));

import handler from "./razorpay-webhook.js";

let eventSeq = 0;
const callWebhook = async (event, orderId, paymentId = "pay_1") => {
  eventSeq += 1;
  const payload = {
    event,
    payload: { payment: { entity: { id: paymentId, order_id: orderId } } },
  };
  const req = {
    method: "POST",
    headers: {
      "x-razorpay-signature": "sig",
      "x-razorpay-event-id": `evt_${eventSeq}`,
    },
    body: JSON.stringify(payload),
  };
  const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, end(b) { this.body = b; } };
  await handler(req, res);
  return res;
};

beforeEach(() => {
  store.clear();
  eventSeq = 0;
});

describe("razorpay webhook credit scoping", () => {
  it("skips a captured DevOps payment with 200 and grants no credits", async () => {
    store.set("paymentOrders/order_devops", {
      uid: "user1", type: "devops", phase: "bundle", amountInr: 999, status: "created",
    });
    store.set("users/user1", { credits: 5 });
    const res = await callWebhook("payment.captured", "order_devops");
    expect(res.statusCode).toBe(200);
    expect(store.get("users/user1").credits).toBe(5);
    expect(store.get("paymentOrders/order_devops").fulfilled).toBeUndefined();
  });

  it("skips a captured payment whose order doc does not exist", async () => {
    const res = await callWebhook("payment.captured", "order_missing");
    expect(res.statusCode).toBe(200);
  });

  it("still fulfills a real credit top-up order", async () => {
    store.set("paymentOrders/order_credit", {
      uid: "user2", type: "credits", credits: 50, status: "created",
    });
    store.set("users/user2", { credits: 10 });
    const res = await callWebhook("payment.captured", "order_credit");
    expect(res.statusCode).toBe(200);
    expect(store.get("users/user2").credits).toBe(60);
    expect(store.get("paymentOrders/order_credit").fulfilled).toBe(true);
  });

  it("never marks a DevOps order failed on payment.failed", async () => {
    store.set("paymentOrders/order_devops2", {
      uid: "user1", type: "devops", phase: "phase1", amountInr: 399, status: "created",
    });
    const res = await callWebhook("payment.failed", "order_devops2");
    expect(res.statusCode).toBe(200);
    expect(store.get("paymentOrders/order_devops2").status).toBe("created");
  });

  it("still marks a credit order failed on payment.failed", async () => {
    store.set("paymentOrders/order_credit2", {
      uid: "user2", type: "credits", credits: 50, status: "created",
    });
    const res = await callWebhook("payment.failed", "order_credit2");
    expect(res.statusCode).toBe(200);
    expect(store.get("paymentOrders/order_credit2").status).toBe("failed");
  });
});
