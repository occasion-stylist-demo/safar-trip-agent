// Proves the Sarvam path end to end without a Sarvam key: a local stub speaks
// the same HTTP shapes, and the app is pointed at it with SARVAM_API_BASE.
//
//   node scripts/test-model-path.mjs
//
// What it checks:
//   1. a model turn is parsed into a brief and its question is used
//   2. a day plan that names a place the dataset does not have is refused
//   3. an unusable model reply falls back to the rules parser instead of failing
//   4. speech to text feeds the same turn
//   5. text to speech comes back as playable audio

import http from "node:http";
import assert from "node:assert/strict";

const STUB_PORT = 4999;
process.env.SARVAM_API_BASE = `http://127.0.0.1:${STUB_PORT}`;
process.env.SARVAM_API_KEY = "stub-key";

let chatMode = "ask";
const seen = { chat: 0, stt: 0, tts: 0 };

const stub = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString("utf8");
  const json = (status, payload) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };

  if (req.url === "/v2/chat/completions") {
    seen.chat += 1;
    assert.equal(req.headers["api-subscription-key"], "stub-key", "the key must travel in the api-subscription-key header");
    const payload = JSON.parse(body);
    assert.equal(payload.model, "sarvam-105b");
    if (chatMode === "junk") {
      return json(200, { choices: [{ message: { content: "Sure! Coorg is lovely this time of year." } }] });
    }
    if (chatMode === "ask") {
      const asking = JSON.stringify({
        brief_delta: { destination: "coorg", nights: 3, budget: 30000, party: 2, windowId: "end-dec", maxLocalDriveHours: 3 },
        ask: { slot: "stayStyle", question: "Coffee estate or the town hotel?", chips: ["The estate", "The town hotel"] },
        reply: "Coorg at the end of December it is.",
      });
      return json(200, { model: "sarvam-105b", choices: [{ message: { content: asking } }] });
    }
    const content = JSON.stringify({
      brief_delta: { destination: "coorg", nights: 3, budget: 30000, party: 2, windowId: "end-dec", maxLocalDriveHours: 3 },
      ask: null,
      day_plan: [["moon-point"], ["abbey-falls", "rajas-seat"], ["dubare"]],
      reply: "Coorg at the end of December it is.",
    });
    return json(200, { model: "sarvam-105b", choices: [{ message: { content } }] });
  }

  if (req.url === "/speech-to-text") {
    seen.stt += 1;
    assert.equal(req.headers["api-subscription-key"], "stub-key");
    assert.ok(body.includes('name="model"') && body.includes("saaras:v4"), "the clip must be sent to saaras:v4");
    assert.ok(body.includes('name="mode"') && body.includes("codemix"), "code-mixing must be on");
    return json(200, { transcript: "teen raat coorg, tees hazaar, zyada driving nahi", language_code: "hi-IN" });
  }

  if (req.url === "/text-to-speech") {
    seen.tts += 1;
    const payload = JSON.parse(body);
    assert.equal(payload.model, "bulbul:v3");
    assert.ok(payload.text.length > 0);
    return json(200, { audios: ["UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA="] });
  }

  json(404, { error: "no such stub route" });
});

await new Promise((resolve) => stub.listen(STUB_PORT, resolve));

const { handleTurn, speakPlan, health } = await import("../lib/turn.js");

// 1: the model fills the brief and asks the one question that is still open
const first = await handleTurn({ utterance: "four days in coorg end of december, 30k for two, no long drives" });
assert.equal(first.mode, "model", "with a key set the model path must be the one used");
assert.equal(first.action, "ask");
assert.equal(first.question, "Coffee estate or the town hotel?", "the model's own question is used when it asks for the slot the server needs");
assert.equal(first.askedBy, "model");
assert.equal(first.brief.destination, "coorg");
assert.equal(first.brief.nights, 3);
assert.equal(seen.chat, 1);
console.log("ok 1    model filled the brief and asked the open question");

// 2: the model's day plan, including a place the dataset does not have
chatMode = "good";
const planned = await handleTurn({
  utterance: "the estate one",
  brief: { ...first.brief, stayStyle: "estate", stayStyleChosen: true },
});
assert.equal(planned.action, "plan", "the brief is complete, so this turn plans");
assert.equal(planned.plan.destination.id, "coorg");
assert.equal(planned.plan.nights, 3);
const refused = planned.refusals.find((r) => r.message.includes("moon-point"));
assert.ok(refused, "an invented place must be refused and shown");
assert.ok(planned.plan.days[1].blocks.some((b) => b.placeId === "abbey-falls"), "valid model picks are kept");
console.log("ok 2    invented place refused, valid model picks kept");

// 3: junk model reply falls back to the rules
chatMode = "junk";
const fallback = await handleTurn({ utterance: "3 nights in chikmagalur for two, 28k, town hotel" });
assert.equal(fallback.mode, "rules-fallback", "an unusable reply must fall back, not crash");
assert.ok(fallback.plan, "the rules path still produced a plan");
assert.equal(fallback.plan.destination.id, "chikmagalur");
assert.ok(fallback.notes.some((n) => n.includes("rules parser")));
console.log("ok 3    unusable model reply fell back to the rules parser");

// 4: speech to text feeds the same turn
chatMode = "good";

const heard = await handleTurn({ audioBase64: Buffer.from("fake audio").toString("base64"), audioMime: "audio/webm" });
assert.equal(seen.stt, 1, "the clip must go to the stub speech-to-text");
assert.equal(heard.heard, "teen raat coorg, tees hazaar, zyada driving nahi");
assert.ok(heard.heardBy.startsWith("saaras:v4"));
assert.equal(heard.brief.destination, "coorg", "the transcript reached the model turn and came back as a brief");
console.log("ok 4    audio went through saaras:v4 and became a turn");

// 5: text to speech
const spoken = await speakPlan("Coorg, three nights, twenty nine thousand rupees.");
assert.ok(spoken.ok, `speech should come back, got ${spoken.error || ""}`);
assert.equal(spoken.mimeType, "audio/wav");
assert.ok(spoken.audioBase64.length > 10);
assert.equal(seen.tts, 1);
console.log("ok 5    bulbul:v3 returned audio the page can play");

// and the honest no-key path
delete process.env.SARVAM_API_KEY;
const noKey = health();
assert.equal(noKey.mode, "rules");
const voice = await handleTurn({ audioBase64: "AAAA", audioMime: "audio/webm" });
assert.equal(voice.error, "voice_needs_key");
assert.ok(voice.message.includes("no Sarvam key"));
console.log("ok 6    with no key it says so instead of pretending");

stub.close();
console.log("\nall model-path checks passed");
