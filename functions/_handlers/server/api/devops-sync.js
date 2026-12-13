import { adminDb, json, requireUser } from "./_firebaseAdmin.js";

/* DevOps Kit cloud progress sync (2026-12-10).
   Lives in the gateway because the quality gate's mapping table
   has no server/ target yet; move to server/api/devops-sync.js
   when the mapping lands. GET -> { sync } ; POST { sync } merges
   (union/max — a merge only ever adds earned progress) and
   returns the merged copy. Stored on devopsProgress/<uid>.sync,
   beside the visit progress devops-state already owns. */
const SYNC_LESSON_SLUGS = new Set([
  "lesson-0", "error-decoder",
  "p1-start", "p1-kafka", "p1-postgresql", "p1-redis", "p1-object-store",
  "p1-load-balancer", "p1-end-to-end",
  "p2-start", "p2-zero-cost", "p2-kubernetes", "p2-break-fix",
  "p2-cheat-sheets", "p2-interview", "p2-portfolio", "p2-resume", "p2-best-sites",
  "py-0", "py-1", "py-2", "py-3", "py-4", "py-5", "py-6", "py-7",
]);
const sNum = (v, max) => {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  return Math.max(0, Math.min(max, n));
};
const sBool = (v) => v === true;
const sStr = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const sMap = (v, cap) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out = {};
  for (const k of Object.keys(v).slice(0, cap)) out[k.slice(0, 80)] = v[k];
  return out;
};

function sanitizeSync(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const quiz = raw.quiz && typeof raw.quiz === "object" ? raw.quiz : {};
  const q = {};
  for (const [qid, r] of Object.entries(sMap(quiz.q, 400))) {
    if (!r || typeof r !== "object") continue;
    q[qid] = {
      lesson: SYNC_LESSON_SLUGS.has(r.lesson) ? r.lesson : "",
      phase: sStr(r.phase, 12), skill: sStr(r.skill, 40),
      stage: Math.round(sNum(r.stage, 3)),
      due: r.due == null ? null : sNum(r.due, 4102444800000),
      seen: Math.round(sNum(r.seen, 100000)),
      attempts: Math.round(sNum(r.attempts, 100000)),
      correct: Math.round(sNum(r.correct, 100000)),
      firstCorrect: sBool(r.firstCorrect),
      lastResult: sBool(r.lastResult), mastered: sBool(r.mastered),
    };
  }
  const lessons = {};
  for (const [slug, l] of Object.entries(sMap(quiz.lessons, 60))) {
    if (!SYNC_LESSON_SLUGS.has(slug) || !l || typeof l !== "object") continue;
    lessons[slug] = {
      attempts: Math.round(sNum(l.attempts, 100000)),
      best: sNum(l.best, 1), last: sNum(l.last, 1),
      solid: sBool(l.solid), mastered: sBool(l.mastered),
    };
  }
  const checkpoints = {};
  for (const [cid, c] of Object.entries(sMap(quiz.checkpoints, 20))) {
    if (!c || typeof c !== "object") continue;
    checkpoints[cid] = {
      attempts: Math.round(sNum(c.attempts, 100000)),
      best: sNum(c.best, 1), passed: sBool(c.passed),
    };
  }
  const dates = {};
  const rawDates = raw.activity && typeof raw.activity === "object"
    ? sMap(raw.activity.dates, 400) : {};
  for (const [k, v] of Object.entries(rawDates)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(k)) dates[k] = Math.round(sNum(v, 10000));
  }
  const labs = {};
  for (const [slug, v] of Object.entries(sMap(raw.labs, 30))) {
    if (SYNC_LESSON_SLUGS.has(slug)) labs[slug] = Math.round(sNum(v, 20));
  }
  const examples = {};
  for (const slug of Object.keys(sMap(raw.examples, 30))) {
    if (SYNC_LESSON_SLUGS.has(slug)) examples[slug] = true;
  }
  const freezeWeeks = [];
  const rawFreeze = raw.habit && Array.isArray(raw.habit.freezeWeeks)
    ? raw.habit.freezeWeeks.slice(0, 120) : [];
  for (const w of rawFreeze) {
    if (typeof w === "string" && /^\d{4}-W\d{2}$/.test(w)) freezeWeeks.push(w);
  }
  return {
    v: 1,
    quiz: { q, lessons, checkpoints },
    activity: { dates }, labs, examples,
    lastLesson: SYNC_LESSON_SLUGS.has(raw.lastLesson) ? raw.lastLesson : null,
    lastAt: sNum(raw.lastAt, 4102444800000),
    habit: { freezeWeeks: [...new Set(freezeWeeks)].sort() },
  };
}

function mergeSyncBlobs(a, b) {
  a = a || {}; b = b || {};
  const aq = a.quiz || {}; const bq = b.quiz || {};
  const q = { ...(aq.q || {}) };
  for (const [qid, r] of Object.entries(bq.q || {})) {
    const cur = q[qid];
    if (!cur) { q[qid] = r; continue; }
    const win = (r.stage > cur.stage ||
      (r.stage === cur.stage && (r.due || 0) > (cur.due || 0))) ? r : cur;
    q[qid] = {
      ...win,
      attempts: Math.max(cur.attempts || 0, r.attempts || 0),
      correct: Math.max(cur.correct || 0, r.correct || 0),
      seen: Math.max(cur.seen || 0, r.seen || 0),
      firstCorrect: !!(cur.firstCorrect || r.firstCorrect),
      mastered: !!(cur.mastered || r.mastered),
    };
  }
  const lessons = { ...(aq.lessons || {}) };
  for (const [slug, l] of Object.entries(bq.lessons || {})) {
    const cur = lessons[slug];
    if (!cur) { lessons[slug] = l; continue; }
    const best = Math.max(cur.best || 0, l.best || 0);
    lessons[slug] = {
      attempts: Math.max(cur.attempts || 0, l.attempts || 0),
      best, last: Math.max(cur.last || 0, l.last || 0),
      solid: !!(cur.solid || l.solid) || best >= 0.8,
      mastered: !!(cur.mastered || l.mastered),
    };
  }
  const checkpoints = { ...(aq.checkpoints || {}) };
  for (const [cid, c] of Object.entries(bq.checkpoints || {})) {
    const cur = checkpoints[cid];
    if (!cur) { checkpoints[cid] = c; continue; }
    const best = Math.max(cur.best || 0, c.best || 0);
    checkpoints[cid] = {
      attempts: Math.max(cur.attempts || 0, c.attempts || 0),
      best, passed: !!(cur.passed || c.passed) || best >= 0.8,
    };
  }
  const dates = { ...((a.activity && a.activity.dates) || {}) };
  for (const [k, v] of Object.entries((b.activity && b.activity.dates) || {})) {
    dates[k] = Math.max(dates[k] || 0, v || 0);
  }
  const labs = { ...(a.labs || {}) };
  for (const [slug, v] of Object.entries(b.labs || {})) {
    labs[slug] = Math.max(labs[slug] || 0, v || 0);
  }
  const freeze = new Set([
    ...((a.habit && a.habit.freezeWeeks) || []),
    ...((b.habit && b.habit.freezeWeeks) || []),
  ]);
  const useB = b.lastLesson && (b.lastAt || 0) >= (a.lastAt || 0);
  return {
    v: 1,
    quiz: { q, lessons, checkpoints },
    activity: { dates }, labs,
    examples: { ...(a.examples || {}), ...(b.examples || {}) },
    lastLesson: useB ? b.lastLesson : (a.lastLesson || null),
    lastAt: useB ? (b.lastAt || 0) : (a.lastAt || 0),
    habit: { freezeWeeks: [...freeze].sort() },
  };
}

export default async function handler(req, res) {
  try {
    const decoded = await requireUser(req);
    const db = adminDb();
    const progressRef = db.collection("devopsProgress").doc(decoded.uid);
    if (req.method === "GET") {
      const snap = await progressRef.get();
      const sync = snap.exists ? sanitizeSync(snap.data().sync) : null;
      return json(res, 200, { sync: sync || sanitizeSync({}) });
    }
    if (req.method === "POST") {
      const incoming = sanitizeSync(req.body && req.body.sync);
      if (!incoming) return json(res, 400, { message: "Nothing to sync." });
      const merged = await db.runTransaction(async (tx) => {
        const snap = await tx.get(progressRef);
        const progress = snap.exists ? snap.data() : {};
        const out = mergeSyncBlobs(sanitizeSync(progress.sync) || {}, incoming);
        tx.set(progressRef, { ...progress, sync: out, updatedAt: new Date() });
        return out;
      });
      return json(res, 200, { ok: true, sync: merged });
    }
    return json(res, 405, { message: "Method not allowed." });
  } catch (error) {
    console.error("DevOps sync failed", { code: error?.code || "unknown" });
    return json(res, error.status || 500, {
      code: "devops_sync_failed",
      message: error.message || "Could not sync your progress.",
    });
  }
}

