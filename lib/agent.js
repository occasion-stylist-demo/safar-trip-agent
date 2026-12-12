// The Sarvam client. Three calls, all server-side, all optional: with no key the
// app runs on rules and says so.
//
//   speech to text  POST /speech-to-text   saaras:v4, mode codemix
//   reasoning       POST /v2/chat/completions  sarvam-105b, OpenAI-compatible
//   speech back     POST /text-to-speech   bulbul:v3
//
// Model ids and endpoint shapes were read from Sarvam's docs on 12 Dec 2026.
// bulbul:v2 is no longer served (Sarvam's docs list bulbul:v3 as the current
// model and v2 as deprecated), so this build uses bulbul:v3.

import { datasetOutline } from "./data/places.js";

const DEFAULT_BASE = "https://api.sarvam.ai";

export function apiBase() {
  return process.env.SARVAM_API_BASE || DEFAULT_BASE;
}

export function hasKey() {
  return Boolean(process.env.SARVAM_API_KEY);
}

export function mode() {
  return hasKey() ? "model" : "rules";
}

function key() {
  return process.env.SARVAM_API_KEY;
}

async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const SYSTEM_PROMPT = `You are the planner inside a voice travel agent for trips out of Bengaluru, India.

You receive the traveller's latest utterance, the brief collected so far, and the dataset outline (destination, place and stay ids and names only).

Return one JSON object and nothing else:
{
  "brief_delta": {"destination": "<id>", "nights": <int>, "budget": <int rupees>, "party": <int>, "windowId": "christmas|end-dec|new-year", "maxLocalDriveHours": <number>, "stayStyle": "cheapest|estate|town", "savingMode": <bool>},
  "ask": {"slot": "destination|nights|budget|stayStyle", "question": "<one short question>", "chips": ["<tap answer>", "<tap answer>"]} | null,
  "day_plan": [["<place id>", "<place id>"], ["<place id>"]],
  "reply": "<one short sentence in the traveller's tone>"
}

Hard rules:
- Never state a price, a drive time, an opening hour or a distance. The server owns every number. Do not repeat numbers you were not given.
- Only use ids from the dataset outline. If the traveller names a place that is not there, leave that field out.
- Include only fields the traveller actually said something about in this utterance.
- Ask at most one question, and only when the brief is still missing something the planner needs. When nothing is missing, set "ask" to null.
- "day_plan" is optional. Fill it only when "ask" is null and you are handing over a plan: one array per day, in order, starting with the arrival day, using place ids from the dataset outline for the chosen destination. The server checks every id and refuses the ones that do not fit.
- Understand Hinglish and code-mixed input ("teen raat", "30k", "ghoomna").
- Keep it warm and brief. No lists, no markdown.`;

function extractJson(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function modelTurn({ utterance, brief, history, neededSlot }) {
  if (!hasKey()) return { ok: false, error: "no key" };
  const userPayload = {
    utterance,
    brief_so_far: brief,
    still_missing: neededSlot || null,
    recent_turns: (history || []).slice(-6),
    dataset: datasetOutline(),
  };
  const body = {
    model: "sarvam-105b",
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(userPayload) },
    ],
    temperature: 0.2,
    max_tokens: 700,
    reasoning_effort: "low",
    response_format: { type: "json_object" },
  };
  try {
    const res = await withTimeout(
      fetch(`${apiBase()}/v2/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-subscription-key": key() },
        body: JSON.stringify(body),
      }),
      25000,
    );
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `chat ${res.status}: ${text.slice(0, 300)}` };
    const json = JSON.parse(text);
    const content = json?.choices?.[0]?.message?.content;
    const parsed = extractJson(content);
    if (!parsed) return { ok: false, error: "model reply was not JSON", raw: String(content || "").slice(0, 300) };
    return {
      ok: true,
      delta: parsed.brief_delta || {},
      ask: parsed.ask || null,
      dayPlan: Array.isArray(parsed.day_plan) ? parsed.day_plan : null,
      reply: parsed.reply || "",
      model: json.model,
    };
  } catch (err) {
    return { ok: false, error: `chat failed: ${err.message}` };
  }
}

export async function transcribe(buffer, mimeType) {
  if (!hasKey()) return { ok: false, error: "no key" };
  try {
    const form = new FormData();
    form.append("file", new Blob([buffer], { type: mimeType || "audio/webm" }), "clip.webm");
    form.append("model", "saaras:v4");
    form.append("mode", "codemix");
    form.append("language_code", "unknown");
    const res = await withTimeout(
      fetch(`${apiBase()}/speech-to-text`, {
        method: "POST",
        headers: { "api-subscription-key": key() },
        body: form,
      }),
      30000,
    );
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `speech-to-text ${res.status}: ${text.slice(0, 300)}` };
    const json = JSON.parse(text);
    return { ok: true, transcript: json.transcript || "", language: json.language_code || null };
  } catch (err) {
    return { ok: false, error: `speech-to-text failed: ${err.message}` };
  }
}

export async function speak(text, { languageCode = "en-IN", speaker = "priya" } = {}) {
  if (!hasKey()) return { ok: false, error: "no key" };
  try {
    const res = await withTimeout(
      fetch(`${apiBase()}/text-to-speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-subscription-key": key() },
        body: JSON.stringify({
          text: String(text).slice(0, 2400),
          language_code: languageCode,
          speaker,
          model: "bulbul:v3",
          speech_sample_rate: 22050,
        }),
      }),
      25000,
    );
    const raw = await res.text();
    if (!res.ok) return { ok: false, error: `text-to-speech ${res.status}: ${raw.slice(0, 300)}` };
    const json = JSON.parse(raw);
    const audio = Array.isArray(json.audios) ? json.audios[0] : null;
    if (!audio) return { ok: false, error: "text-to-speech returned no audio" };
    return { ok: true, audioBase64: audio, mimeType: "audio/wav", model: "bulbul:v3", speaker };
  } catch (err) {
    return { ok: false, error: `text-to-speech failed: ${err.message}` };
  }
}
