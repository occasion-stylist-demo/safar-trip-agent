// One conversation turn: hear, understand, decide whether to ask or plan.
//
// The model, when a key is set, reads the sentence into a brief delta and may
// propose a day-by-day plan. The rules path does the same without the model.
// Either way the planner below owns the numbers and the checker owns the verdict.

import { emptyBrief, nextQuestion, parseUtterance, validateDelta } from "./brief.js";
import { planTrip } from "./planner.js";
import * as sarvam from "./agent.js";

function withQuestion(brief, modelAsk) {
  const needed = nextQuestion(brief);
  if (!needed) return null;
  const modelFits = modelAsk && modelAsk.slot === needed.slot && typeof modelAsk.question === "string" && modelAsk.question.trim();
  return {
    slot: needed.slot,
    question: modelFits ? modelAsk.question.trim() : needed.question,
    chips: modelFits && Array.isArray(modelAsk.chips) && modelAsk.chips.length ? modelAsk.chips.slice(0, 3) : needed.chips,
    source: modelFits ? "model" : "rules",
  };
}

export async function handleTurn(input = {}) {
  const started = Date.now();
  const previous = input.brief && typeof input.brief === "object" ? input.brief : emptyBrief();
  let mode = sarvam.mode();
  const notes = [];
  let heard = typeof input.utterance === "string" ? input.utterance.trim() : "";
  let heardBy = "text";

  if (!heard && input.audioBase64) {
    if (!sarvam.hasKey()) {
      return {
        ok: false,
        mode,
        error: "voice_needs_key",
        message:
          "Voice input goes through Sarvam's speech-to-text, and this deployment has no Sarvam key set. Type instead, or use the browser's own mic if your browser offers one.",
      };
    }
    const stt = await sarvam.transcribe(Buffer.from(input.audioBase64, "base64"), input.audioMime);
    if (!stt.ok) {
      return { ok: false, mode, error: "stt_failed", message: `Speech to text failed: ${stt.error}` };
    }
    heard = (stt.transcript || "").trim();
    heardBy = `saaras:v4 (${stt.language || "language unknown"})`;
  }

  if (!heard) return { ok: false, mode, error: "empty", message: "I did not catch anything. Say it again or type it." };

  if (/^(start over|start again|reset|new trip|clear)\b/i.test(heard)) {
    return {
      ok: true,
      mode,
      heard,
      heardBy,
      action: "reset",
      brief: emptyBrief(),
      message: "Clean slate. Where are we going?",
      chips: ["Chikmagalur", "Coorg", "Ooty"],
      understood: [],
      notes: [],
      ms: Date.now() - started,
    };
  }

  const rules = parseUtterance(heard, previous);
  let brief = rules.brief;
  let understood = [...rules.understood];
  let modelAsk = null;
  let modelReply = "";
  let dayPicks = null;

  if (mode === "model") {
    const needed = nextQuestion(brief);
    const res = await sarvam.modelTurn({
      utterance: heard,
      brief,
      history: input.history,
      neededSlot: needed ? needed.slot : null,
    });
    if (res.ok) {
      const checked = validateDelta(res.delta, brief);
      brief = checked.brief;
      understood = [...new Set([...understood, ...checked.accepted])];
      for (const r of checked.rejected) notes.push(`Model field refused: ${r}.`);
      if (res.ask) modelAsk = res.ask;
      modelReply = res.reply || "";
      if (Array.isArray(res.dayPlan)) dayPicks = res.dayPlan;
    } else {
      mode = "rules-fallback";
      notes.push(`The model call did not come back usable, so the rules parser handled this turn: ${res.error}`);
    }
  }

  const question = withQuestion(brief, modelAsk);
  const base = {
    ok: true,
    mode,
    heard,
    heardBy,
    understood,
    brief,
    modelReply,
    notes,
    ms: Date.now() - started,
  };

  if (question) {
    return { ...base, action: "ask", question: question.question, chips: question.chips, askedBy: question.source };
  }

  const result = planTrip(brief, { dayPicks });
  if (!result.ok) {
    return { ...base, ok: false, action: "error", error: "plan_failed", message: result.error || "Could not build a plan." };
  }

  const refusals = [...result.refusals];
  const nights = result.plan.nights;
  const budget = Number(brief.budget) || 0;

  if (brief.savingMode && result.withinBudget && budget) {
    const levers = [];
    if (nights > 1) {
      const shorter = planTrip({ ...brief, nights: nights - 1 }, { quiet: true });
      if (shorter.ok) levers.push(`one night fewer (₹${shorter.plan.costs.total.toLocaleString("en-IN")})`);
    }
    for (const other of ["chikmagalur", "coorg", "ooty"]) {
      if (other === brief.destination) continue;
      const alt = planTrip({ ...brief, destination: other }, { quiet: true });
      if (alt.ok && alt.plan.costs.total < result.plan.costs.total) {
        levers.push(`${alt.plan.destination.name} (₹${alt.plan.costs.total.toLocaleString("en-IN")})`);
      }
    }
    refusals.push({
      kind: "levers",
      message: `This is already the cheapest version of ${result.plan.destination.name} for these dates. The only real levers left are ${levers.join(", ")}.`,
    });
  }

  return {
    ...base,
    action: "plan",
    plan: result.plan,
    checks: result.checks,
    refusals,
    withinBudget: result.withinBudget,
    trimmed: Boolean(result.trimmed),
    spoken: result.plan.spoken,
    ms: Date.now() - started,
  };
}

export async function speakPlan(text) {
  const res = await sarvam.speak(text);
  return { ...res, mode: sarvam.mode() };
}

export function health() {
  return {
    ok: true,
    mode: sarvam.mode(),
    keySet: sarvam.hasKey(),
    apiBase: sarvam.apiBase(),
    models: { chat: "sarvam-105b", stt: "saaras:v4", tts: "bulbul:v3" },
  };
}
