import { adminDb, json, requireUser } from "./_firebaseAdmin.js";
import { isConfigured, razorpayRequest } from "./_razorpay.js";
import { SANTA_PRICE_INR } from "./_santaPack.js";

/* Santa pack order creation. The price is fixed here, on the
   server — the client never chooses an amount. */
export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { message: "Method not allowed." });
  if (!isConfigured()) return json(res, 503, { code: "payment_not_configured", message: "Payments are not set up yet." });
  try {
    const decoded = await requireUser(req);
    const db = adminDb();
    const userSnap = await db.collection("users").doc(decoded.uid).get();
    const userData = userSnap.exists ? userSnap.data() : {};
    if (userData?.santaPack === true) {
      return json(res, 409, { code: "already_owned", message: "You already own the Santa pack — use the download button on this page." });
    }
    const receipt = `santa_${Date.now()}_${decoded.uid.slice(0, 8)}`.slice(0, 40);
    const order = await razorpayRequest("/orders", {
      method: "POST",
      body: JSON.stringify({
        amount: SANTA_PRICE_INR * 100,
        currency: "INR",
        receipt,
        notes: { uid: decoded.uid, type: "santa" },
        partial_payment: false,
      }),
    });
    await db.collection("paymentOrders").doc(order.id).set({
      uid: decoded.uid,
      type: "santa",
      amountInr: SANTA_PRICE_INR,
      status: "created",
      razorpayOrderId: order.id,
      createdAt: new Date(),
    });
    return json(res, 200, {
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      amountInr: SANTA_PRICE_INR,
    });
  } catch (error) {
    console.error("Santa order creation failed", { code: error?.code || "unknown", status: error?.status });
    return json(res, error.status || 500, { code: "payment_order_failed", message: error.message || "Could not start checkout." });
  }
}
