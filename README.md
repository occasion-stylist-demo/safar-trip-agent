# Safar

Talk to a trip planner. It asks one thing back, then hands you a day-by-day plan with real places, drive times and a total — and refuses to state a number it cannot point at a source for.

Live at https://safar-trip-agent.onrender.com. Built as a second demo for the Sarvam take-home, next to [occasion-stylist](https://github.com/occasion-stylist-demo/occasion-stylist). Sarvam does the hearing, the thinking and the speaking; the dataset and the checker do the numbers.

![The page after two turns on the live deployment: the question, then a plan with its checks and refusals](docs/screenshot.png)

## Status of this build

**The deployed demo runs rules-only.** No Sarvam key is set on the live instance, so the rules parser, the planner and the checker are doing the work, and the page says "rules-only · no Sarvam key" in the corner. The voice button falls back to the browser's own speech recognition where the browser has it, and says so.

The Sarvam calls are written and exercised end to end against a local stub of Sarvam's API (`node scripts/test-model-path.mjs`), which checks the request shapes, the refusal of an invented place and the fallback when a model reply is unusable. They have **not** been run against the live Sarvam API from this deployment, because there is no key here. Set `SARVAM_API_KEY` and the same code path goes live; that step is unverified until a real key is used and checked.

## Run it

```bash
npm start                        # http://localhost:3000, rules-only, no key needed
SARVAM_API_KEY=sk_... npm start  # same app, with Sarvam doing the hearing, thinking and speaking
node scripts/test-model-path.mjs # the model path, against a stub of Sarvam's API
```

No dependencies and no build step. Node 18 or newer.

## Deploy it

**Render.** Push the repo, then New → Web Service → Public Git repository, paste the repo URL, build `npm install`, start `npm start`. `render.yaml` is here if you prefer a Blueprint. Set `SARVAM_API_KEY` as an environment variable when you have one.

**Anything that runs Node.** `PORT` and `SARVAM_API_KEY` are the only environment variables.

## What Sarvam does here

| Job | Model | Call |
| --- | --- | --- |
| Hear the traveller, Hinglish included | `saaras:v4`, `mode: codemix` | `POST /speech-to-text` |
| Read the sentence into a brief, ask the open question, propose a day plan | `sarvam-105b` | `POST /v2/chat/completions` |
| Read the finished plan back out loud | `bulbul:v3` | `POST /text-to-speech` |

Chat is OpenAI-compatible: a `messages` array, `api-subscription-key` in the header, JSON mode on. `bulbul:v3` rather than `bulbul:v2` because Sarvam's docs list v2 as deprecated and no longer served. The key lives in an environment variable on the server and is never sent to the browser.

## The demo, in three beats

1. **It asks back.** Say *"four days in Coorg end of December, 30k for two, no long drives"*. It fills the brief, then asks the one thing that actually changes the plan: estate homestay or town hotel.
2. **A constraint changed mid-conversation re-plans on the spot.** Say *"nothing over two hours of driving a day"* and the days are rebuilt around a shorter cap; say *"make it cheaper"* and it moves to the cheapest stay and drops the paid extras, or tells you what the real levers are if you are already on the cheapest.
3. **It refuses.** Pick the estate stay on a ₹30,000 budget and the plan comes in ₹4,180 over. The page shows the failure, what it would take to fix it, and a destination that does fit — instead of quietly shaving the total.

## Why the model does not touch the numbers

The model is good at reading a sentence and bad at arithmetic, and it will invent a place. So:

- The dataset (`lib/data/places.js`) is the only thing that may state a price, a drive time or an opening hour. Every row says whether it was verified against a source or set as an estimate.
- The model gets place and stay **ids and names only**, never prices, so it has nothing to copy.
- The model's brief is validated field by field; a destination it invents is dropped.
- The model may propose a `day_plan` of place ids. Each id is checked for existence, opening day, opening hours against its slot, and the daily driving cap. Anything that fails is refused and shown on the page under "Refused, and why".
- The planner recomputes every cost from the dataset after that, including the cab, which is computed from the operator's published terms (₹13/km, a 250 km daily billing minimum, ₹400/day driver bata, tolls extra) and labelled quote-pending.

## What is simulated

- The dataset: three hill destinations, their places, stays and food costs. It is a December 2026 snapshot, not live inventory. Rows marked "estimate" are hand-set.
- Nothing is booked, charged or reserved.

## How it is built

[ARCHITECTURE.md](ARCHITECTURE.md) has the full picture: the four layers, what the model is allowed to do, and what is verified versus estimated.

## Layout

```
public/            the page: index.html, app.js, style.css
lib/data/places.js the curated dataset, with a source on every verified row
lib/brief.js       sentence -> brief (rules), plus validation of the model's brief
lib/planner.js     day-by-day planning, costing, and the checker
lib/agent.js       the three Sarvam calls
lib/turn.js        one conversation turn: hear, understand, ask or plan
server.js          local server and any host that runs npm start
scripts/           the model-path test, against a stub of Sarvam's API
```

Share a whole conversation by link: `/?q=four days in coorg end of december, 30k for two&then=the estate stay` runs both turns on load.
