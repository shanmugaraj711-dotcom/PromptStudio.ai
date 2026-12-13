// Minimal @google/genai-compatible client over the Gemini REST API.
// Implements the surface PromptStudio uses:
//   new GoogleGenAI({ apiKey }).models.generateContent({ model, contents, config })
//   client.models.list() -> async-iterable pager of { name, supportedActions }
// Response exposes .text and .usageMetadata like the SDK.

const BASE = "https://generativelanguage.googleapis.com/v1beta";

const toContents = (contents) => {
  if (typeof contents === "string") return [{ role: "user", parts: [{ text: contents }] }];
  if (Array.isArray(contents)) {
    if (contents.length && contents[0] && Array.isArray(contents[0].parts)) return contents;
    return [{ role: "user", parts: contents }];
  }
  if (contents && Array.isArray(contents.parts)) return [contents];
  return [{ role: "user", parts: [{ text: String(contents || "") }] }];
};

const toGenerationConfig = (config = {}) => {
  const out = {};
  if (config.responseMimeType) out.responseMimeType = config.responseMimeType;
  if (config.responseSchema) out.responseSchema = config.responseSchema;
  if (config.maxOutputTokens) out.maxOutputTokens = config.maxOutputTokens;
  if (config.temperature !== undefined) out.temperature = config.temperature;
  if (config.topP !== undefined) out.topP = config.topP;
  if (config.topK !== undefined) out.topK = config.topK;
  return out;
};

export class GoogleGenAI {
  constructor({ apiKey } = {}) {
    this.apiKey = apiKey || "";
    this.models = {
      generateContent: async ({ model, contents, config = {} }) => {
        const body = { contents: toContents(contents), generationConfig: toGenerationConfig(config) };
        if (config.systemInstruction) {
          body.systemInstruction = typeof config.systemInstruction === "string"
            ? { parts: [{ text: config.systemInstruction }] }
            : config.systemInstruction;
        }
        const response = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
          body: JSON.stringify(body),
          signal: config.abortSignal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const error = new Error(data?.error?.message || `Gemini request failed (${response.status}).`);
          error.status = response.status;
          throw error;
        }
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p.text || "").join("");
        return { text, candidates: data.candidates || [], usageMetadata: data.usageMetadata || {}, raw: data };
      },
      list: async () => {
        const response = await fetch(`${BASE}/models?pageSize=100`, { headers: { "x-goog-api-key": this.apiKey } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const error = new Error(data?.error?.message || `Gemini model list failed (${response.status}).`);
          error.status = response.status;
          throw error;
        }
        const models = (data.models || []).map((m) => ({
          name: m.name,
          supportedActions: m.supportedGenerationMethods || [],
        }));
        return {
          [Symbol.asyncIterator]: async function* () { for (const m of models) yield m; },
        };
      },
    };
  }
}
