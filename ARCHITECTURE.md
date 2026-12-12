# Safar: how it is built

You talk. The agent asks back once, then a plan appears with real places, drive times and a total. Nothing on the page is a number the model made up.

> **As deployed, this build runs rules-only.** No Sarvam key is set on the live instance, so `lib/brief.js` parses the sentence, `lib/planner.js` plans and `lib/planner.js` checks, and the page says "rules-only · no Sarvam key". The Sarvam calls are written and exercised end to end against a local stub of Sarvam's API (`scripts/test-model-path.mjs`); they have not been run against the live Sarvam API from this deployment.

```
browser ──voice or text──▶ server ──clip──▶ Sarvam saaras:v4        speech to text
   ▲                         │
   │                         ├──brief──▶ Sarvam sarvam-105b         read, ask, propose days
   │                         │                    │
   │                         │      ◀──delta, question, day_plan───┘
   │                         ▼
   │                    brief + validator
   │                         ▼
   │                    planner over the dataset ──▶ checker ──▶ refusals
   │                         │
   └──plan + audio──◀────────┴──▶ Sarvam bulbul:v3                  speak the plan
```

Four layers, each with one job.

## 1. The page (`public/`)

Plain HTML, CSS and JavaScript, no build step, no dependencies. It holds the brief between turns and draws whatever the server sends; it computes nothing.

- **Voice in:** with a key, the mic records a clip and posts it to `/api/turn` for Sarvam to transcribe. Without a key it falls back to the browser's own speech recognition and labels that on screen, rather than pretending the mic is Sarvam's.
- **Share links:** `/?q=...&then=...` runs one or two turns on load, which is how the screenshot above was taken.

## 2. The dataset (`lib/data/places.js`)

The only file allowed to state a price, a drive time or an opening hour. Three hill destinations out of Bengaluru, their places, stays, food costs and the cab operator's terms. Every row carries `basis: "verified"` with the source and the date it was checked, or `basis: "estimate"` and the page says so. It is a December 2026 snapshot, not live inventory.

## 3. The brief (`lib/brief.js`)

Turns a sentence into `{destination, nights, budget, party, startDate, maxLocalDriveHours, stayStyle, savingMode}`. Rules do this first, so the app works with no key at all, and the same function validates the model's version of the brief field by field. A destination the model invents is dropped, not used. `nextQuestion()` decides the one thing still missing, in priority order: where, how long, budget, then the choice that actually changes the plan.

## 4. The planner and the checker (`lib/planner.js`)

Deterministic code over the dataset.

- **Days:** the arrival afternoon gets something within 30 minutes of the stay; full days get two stops inside the daily driving cap; the last day gets a stop that sits on the Bengaluru road. Morning-only places (Dubare shuts at 11:30) get first refusal on the morning slot.
- **Costs:** stay, food, entries and jeeps, and the cab. The cab is the operator's published terms — ₹13/km, a 250 km daily billing minimum, ₹400/day driver bata, tolls at actuals — so a four-day Coorg trip is billed 1,000 km against 610 km actually driven. It is labelled quote-pending everywhere it appears.
- **Checks:** every id exists in the dataset, the daily driving cap holds, every stop is open on the date and in the slot it is placed, the budget holds, and the transfer from Bengaluru is called out when it alone exceeds the cap.
- **Budget behaviour:** if the traveller picked a particular stay, that choice is theirs and the plan shows the overshoot with the options that fix it. If the stay was the default cheapest, the planner tries the lean version before refusing.

## The model's job, and its limits

| Job | Model | Call |
| --- | --- | --- |
| Hear the traveller, Hinglish included | `saaras:v4`, `mode: codemix` | `POST /speech-to-text` |
| Read the sentence into a brief delta, ask the open question, propose a `day_plan` of place ids | `sarvam-105b` | `POST /v2/chat/completions` |
| Read the finished plan back out loud | `bulbul:v3` | `POST /text-to-speech` |

`bulbul:v3` rather than `bulbul:v2`: Sarvam's docs list v2 as deprecated and no longer served. Chat is OpenAI-compatible, JSON mode on, `reasoning_effort: low`, `api-subscription-key` in the header. The key lives in an environment variable and never reaches the browser.

The model is given place and stay **ids and names only**, never prices, so it has nothing to copy. Its `day_plan` is checked id by id for existence, opening day, opening hours against the slot, and the driving cap. Anything that fails is refused and shown on the page under "Refused, and why", and the day is filled from the dataset instead.

If the model reply is unusable, the turn falls back to the rules parser and says so on the page. A demo cannot be a blank screen because a model returned prose.

## What is real and what is not

- **Real and running on every request:** the brief validation, the planning, the costing, the checks, the refusals.
- **Written and tested against a stub, not yet run against Sarvam:** the three Sarvam calls. Endpoint paths, model ids and the header were read from Sarvam's docs on 12 Dec 2026; the stub checks the request shapes and the failure paths.
- **Simulated:** the dataset. No booking, no payment, no live availability.
- **Not built:** live inventory, multi-city trips, a real cab quote, streaming replies, and an eval set of briefs to measure how often a plan is one someone would actually take.

## Files

```
public/            the page: index.html, app.js, style.css
lib/data/places.js the curated dataset, with a source on every verified row
lib/brief.js       sentence -> brief, and validation of the model's brief
lib/planner.js     day-by-day planning, costing, and the checker
lib/agent.js       the three Sarvam calls
lib/turn.js        one conversation turn: hear, understand, ask or plan
server.js          local server and any host that runs npm start
scripts/           the model-path test, against a stub of Sarvam's API
```
