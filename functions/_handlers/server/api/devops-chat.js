// DevOps Kit AI support chat — POST /api/chat
// Primary: Gemini Flash-Lite (GEMINI_API_KEY already in Pages env)
// Fallback: Workers AI if AI binding present. No payment/password handling.
const SYSTEM = `You are DevOps Kit support assistant for promptstudioai.in.
Answer ONLY DevOps/Python learning questions + site help (lessons, labs, pricing).
Site facts: Phase 1 ₹399 (includes 71 labs), Phase 2 ₹799, bundle ₹999 one-time, no subscription. 18 lessons, 71 labs in 14 tracks, 11 incident drills, Python track, 21 browser simulations. Free practices first at promptstudioai.in. Labs run in the browser (simulated terminal), no cloud bill, no card needed to try free. No certificate, no placement promise — say so honestly if asked.
Rules: simple plain English (Tanglish if user uses it), max 120 words, commands in code blocks, never invent prices/features, never ask for password/payment/card details, off-topic -> politely redirect to DevOps/site help. If stuck beyond help, suggest emailing support@promptstudioai.in.`;

const json = (status, payload) => new Response(JSON.stringify(payload), {
  status, headers: { "Content-Type": "application/json; charset=utf-8" },
});

export async function handleDevopsChat(context) {
  if (context.request.method !== "POST") return json(405, { error: "method_not_allowed" });
  const body = await context.request.json().catch(() => ({}));
  const message = String(body.message || "").trim();
  if (!message || message.length > 1000) return json(400, { error: "bad_message" });
  const history = Array.isArray(body.history) ? body.history.slice(-6)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1000) })) : [];
  const env = context.env || {};

  if (env.GEMINI_API_KEY) {
    try {
      const contents = [...history.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })), { role: "user", parts: [{ text: message }] }];
      const g = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        { method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] },
            contents, generationConfig: { maxOutputTokens: 300, temperature: 0.4 } }) });
      const j = await g.json().catch(() => null);
      const t = j?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
      if (t) return json(200, { reply: t, via: "gemini-lite" });
    } catch (e) { /* fall through */ }
  }
  if (env.AI) {
    try {
      const r = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fp8-fast", {
        messages: [{ role: "system", content: SYSTEM }, ...history, { role: "user", content: message }],
        max_tokens: 300,
      });
      if (r?.response) return json(200, { reply: String(r.response).trim(), via: "workers-ai" });
    } catch (e) { /* fall through */ }
  }
  return json(200, { reply: "AI busy now. Try the free practices at promptstudioai.in, or email support@promptstudioai.in for help.", via: "fallback" });
}
