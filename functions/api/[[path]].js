// Cloudflare Pages Functions entry for all /api/* routes.
// Replicates api/index.js routing + vercel.json aliases on Vercel.

import { assignEnv, toNodeReq, createNodeRes } from "../_lib/adapter.js";
import adminBootstrap from "../_handlers/server/api/admin-bootstrap.js";
import admin from "../_handlers/server/api/admin.js";
import adminPublicMetrics from "../_handlers/server/api/admin-public-metrics.js";
import adminOperations from "../_handlers/server/api/admin-operations.js";
import publicVisit from "../_handlers/server/api/public-visit.js";
import apkForge from "../_handlers/server/api/apk-forge.js";
import apkForgeAccept from "../_handlers/server/api/apk-forge-accept.js";
import apkForgeOrder from "../_handlers/server/api/apk-forge-order.js";
import apkForgeVerify from "../_handlers/server/api/apk-forge-verify.js";
import apkForgeBuildStatus from "../_handlers/server/api/apk-forge-build-status.js";
import apkForgeHistory from "../_handlers/server/api/apk-forge-history.js";
import apkForgeDownload from "../_handlers/server/api/apk-forge-download.js";
import feedback from "../_handlers/server/api/feedback.js";
import generatePromptCredits from "../_handlers/server/api/generate-prompt-credits.js";
import generatePrompt from "../_handlers/server/api/generate-prompt.js";
import productConfig from "../_handlers/server/api/product-config.js";
import razorpayOrder from "../_handlers/server/api/razorpay-order.js";
import razorpaySubscription from "../_handlers/server/api/razorpay-subscription.js";
import razorpayVerify from "../_handlers/server/api/razorpay-verify.js";
import razorpayWebhook from "../_handlers/server/api/razorpay-webhook.js";
import referenceCoding from "../_handlers/server/api/reference-coding.js";
import sharePrompt from "../_handlers/server/api/share-prompt.js";
import studioDelivery from "../_handlers/server/api/studio-delivery.js";
import studio from "../_handlers/server/api/studio.js";
import studioJobs from "../_handlers/server/api/studio-jobs.js";
import studioBuildOrder from "../_handlers/server/api/studio-build-order.js";
import studioBuildVerify from "../_handlers/server/api/studio-build-verify.js";
import supportMessage from "../_handlers/server/api/support-message.js";
import v1Prompt from "../_handlers/server/api/v1/prompt.js";
import v1Optimize from "../_handlers/server/api/v1/optimize.js";
import v1Support from "../_handlers/server/api/v1/support.js";
import v1Transactions from "../_handlers/server/api/v1/transactions.js";
import v1ImageToPrompt from "../_handlers/server/api/v1/plugin/image-to-prompt.js";
import whatsappWebhook from "../_handlers/server/api/webhooks/whatsapp.js";
import devopsOrder from "../_handlers/server/api/devops-order.js";
import devopsVerify from "../_handlers/server/api/devops-verify.js";
import devopsState from "../_handlers/server/api/devops-state.js";
import devopsSync from "../_handlers/server/api/devops-sync.js";
import devopsDownload from "../_handlers/server/api/devops-download.js";
import devopsLabs from "../_handlers/server/api/devops-labs.js";
import santaOrder from "../_handlers/server/api/santa-order.js";
import santaVerify from "../_handlers/server/api/santa-verify.js";
import santaDownload from "../_handlers/server/api/santa-download.js";
import { handleDevopsChat } from "../_handlers/server/api/devops-chat.js";

const HANDLERS = {
  "/api/admin-bootstrap": adminBootstrap,
  "/api/admin": admin,
  "/api/admin-public-metrics": adminPublicMetrics,
  "/api/admin-operations": adminOperations,
  "/api/public-visit": publicVisit,
  "/api/apk-forge": apkForge,
  "/api/apk-forge-accept": apkForgeAccept,
  "/api/apk-forge-order": apkForgeOrder,
  "/api/apk-forge-verify": apkForgeVerify,
  "/api/apk-forge-build-status": apkForgeBuildStatus,
  "/api/apk-forge-history": apkForgeHistory,
  "/api/apk-forge-download": apkForgeDownload,
  "/api/feedback": feedback,
  "/api/generate-prompt-credits": generatePromptCredits,
  "/api/generate-prompt": generatePrompt,
  "/api/product-config": productConfig,
  "/api/razorpay-order": razorpayOrder,
  "/api/razorpay-subscription": razorpaySubscription,
  "/api/razorpay-verify": razorpayVerify,
  "/api/razorpay-webhook": razorpayWebhook,
  "/api/reference-coding": referenceCoding,
  "/api/share-prompt": sharePrompt,
  "/api/studio-delivery": studioDelivery,
  "/api/studio": studio,
  "/api/studio-jobs": studioJobs,
  "/api/studio-build-order": studioBuildOrder,
  "/api/studio-build-verify": studioBuildVerify,
  "/api/support-message": supportMessage,
  "/api/v1/prompt": v1Prompt,
  "/api/v1/optimize": v1Optimize,
  "/api/v1/support": v1Support,
  "/api/v1/transactions": v1Transactions,
  "/api/v1/plugin/image-to-prompt": v1ImageToPrompt,
  "/api/webhooks/whatsapp": whatsappWebhook,
  "/api/devops-order": devopsOrder,
  "/api/devops-verify": devopsVerify,
  "/api/devops-state": devopsState,
  "/api/devops-sync": devopsSync,
  "/api/devops-download": devopsDownload,
  "/api/devops-labs": devopsLabs,
  "/api/santa-order": santaOrder,
  "/api/santa-verify": santaVerify,
  "/api/santa-download": santaDownload,
};

// vercel.json route aliases: path -> { handler route, fixed query params }
const ALIASES = {
  "/api/admin-health": { route: "/api/admin", query: { action: "health" } },
  "/api/admin-analytics": { route: "/api/admin", query: { action: "analytics" } },
  "/api/admin-config": { route: "/api/admin", query: { action: "config" } },
  "/api/admin-inbox": { route: "/api/admin", query: { action: "inbox" } },
  "/api/admin-user-management": { route: "/api/admin", query: { action: "users" } },
  "/api/admin-support": { route: "/api/admin", query: { action: "support" } },
  "/api/admin-coupons": { route: "/api/admin", query: { action: "coupons" } },
};

const normalizePath = (value) => {
  const path = String(value || "").split("?")[0].replace(/\/+$/, "");
  return path || "/";
};

const jsonResponse = (status, payload) => new Response(JSON.stringify(payload), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8" },
});

export async function onRequest(context) {
  assignEnv(context.env);
  const url = new URL(context.request.url);
  const requestedPath = normalizePath(url.pathname);
  if (requestedPath === "/api/chat") return handleDevopsChat(context);
  const alias = ALIASES[requestedPath];
  const route = alias ? alias.route : requestedPath;
  const target = HANDLERS[route];
  if (!target) return jsonResponse(404, { error: "api_route_not_found" });

  const req = await toNodeReq(context.request);
  if (alias) Object.assign(req.query, alias.query);
  const res = createNodeRes();
  try {
    await target(req, res);
  } catch (error) {
    console.error("PromptStudio API gateway failed", { route, code: error?.code || "unknown", message: error?.message });
    if (!res.headersSent) return jsonResponse(Number(error?.status) || 500, { error: "api_request_failed" });
  }
  if (!res.headersSent) res.end();
  return res.toResponse();
}
