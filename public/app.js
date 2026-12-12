// The page. It draws what the server sends and holds the brief between turns.
// It never computes a price or a drive time.

const state = {
  health: null,
  brief: null,
  history: [],
  busy: false,
  lastTotal: null,
  mediaRecorder: null,
  chunks: [],
  recognition: null,
  listening: false,
};

const el = (id) => document.getElementById(id);
const money = (n) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function addMsg(kind, text) {
  const div = document.createElement("div");
  div.className = `msg msg--${kind}`;
  div.textContent = text;
  el("chat").appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  return div;
}

function setChips(items) {
  const box = el("chips");
  box.innerHTML = "";
  if (!items || !items.length) {
    box.hidden = true;
    return;
  }
  for (const item of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = item;
    b.addEventListener("click", () => {
      if (state.busy) return;
      box.hidden = true;
      addMsg("user", item);
      sendTurn({ utterance: item });
    });
    box.appendChild(b);
  }
  box.hidden = false;
}

async function boot() {
  try {
    const res = await fetch("/api/health");
    state.health = await res.json();
  } catch {
    state.health = { mode: "unknown", keySet: false };
  }
  paintMode();
  wireComposer();
  wireMic();

  const params = new URLSearchParams(location.search);
  const q = params.get("q");
  const then = params.get("then");
  if (q) {
    addMsg("user", q);
    await sendTurn({ utterance: q });
    if (then) {
      addMsg("user", then);
      await sendTurn({ utterance: then });
    }
  } else {
    addMsg(
      "agent",
      "Tell me the trip in your own words: where, how long, what you want to spend, and how much driving you can take. I will ask one thing back before I plan.",
    );
    setChips([
      "Four days in Coorg end of December, 30k for two, no long drives",
      "3 nights in Chikmagalur, 25k for two",
      "Long weekend in Ooty under 40k for two",
    ]);
  }
}

function paintMode() {
  const badge = el("mode-badge");
  const banner = el("mode-banner");
  const live = state.health && state.health.keySet;
  if (live) {
    badge.className = "badge badge--live";
    badge.textContent = "Sarvam live";
    banner.hidden = true;
  } else {
    badge.className = "badge badge--rules";
    badge.textContent = "rules-only · no Sarvam key";
    banner.hidden = false;
    banner.textContent =
      "Demo mode. No Sarvam API key is set on this deployment, so the model, speech-to-text and speech-back calls are switched off. What you are using is the rules parser and the checker, which are the parts that do the actual work. Set SARVAM_API_KEY on the server to turn the Sarvam path on; the page badge changes with it.";
  }
}

function wireComposer() {
  el("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = el("text");
    const value = input.value.trim();
    if (!value || state.busy) return;
    input.value = "";
    el("chips").hidden = true;
    addMsg("user", value);
    sendTurn({ utterance: value });
  });
}

function wireMic() {
  const mic = el("mic");
  const note = el("composer-note");
  const live = state.health && state.health.keySet;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (live && navigator.mediaDevices && window.MediaRecorder) {
    el("mic-label").textContent = "Talk";
    note.textContent = "The mic records a clip and sends it to Sarvam's saaras:v4 for transcription, code-mixed so Hinglish works.";
    mic.addEventListener("click", toggleRecording);
    return;
  }

  if (!live && SpeechRecognition) {
    el("mic-label").textContent = "Talk";
    note.textContent =
      "Voice here uses your browser's own speech recognition, not Sarvam, because no Sarvam key is set. With a key it would record a clip and send it to saaras:v4 instead.";
    mic.addEventListener("click", toggleBrowserListening);
    return;
  }

  mic.disabled = true;
  el("mic-label").textContent = "Talk";
  note.textContent = "Voice needs a Sarvam API key on the server, or a browser that supports speech recognition. Typing works either way.";
}

async function toggleRecording() {
  const mic = el("mic");
  if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
    state.mediaRecorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "" });
    state.chunks = [];
    recorder.ondataavailable = (e) => e.data.size && state.chunks.push(e.data);
    recorder.onstop = async () => {
      mic.classList.remove("is-recording");
      el("mic-label").textContent = "Talk";
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(state.chunks, { type: recorder.mimeType || "audio/webm" });
      if (!blob.size) return;
      addMsg("user", "🎙️ (voice note)");
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
      sendTurn({ audioBase64: btoa(binary), audioMime: blob.type || "audio/webm" });
    };
    state.mediaRecorder = recorder;
    recorder.start();
    mic.classList.add("is-recording");
    el("mic-label").textContent = "Stop";
  } catch (err) {
    addMsg("error", `The mic did not open: ${err.message}`);
  }
}

function toggleBrowserListening() {
  const mic = el("mic");
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (state.listening) {
    state.recognition && state.recognition.stop();
    return;
  }
  const rec = new SpeechRecognition();
  rec.lang = "en-IN";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.onresult = (event) => {
    const said = event.results[0][0].transcript;
    addMsg("user", said);
    sendTurn({ utterance: said, heardByBrowser: true });
  };
  rec.onerror = (event) => addMsg("meta", `Browser speech recognition: ${event.error}. Typing works.`);
  rec.onend = () => {
    state.listening = false;
    mic.classList.remove("is-recording");
    el("mic-label").textContent = "Talk";
  };
  state.recognition = rec;
  state.listening = true;
  mic.classList.add("is-recording");
  el("mic-label").textContent = "Stop";
  rec.start();
}

async function sendTurn(payload) {
  if (state.busy) return;
  state.busy = true;
  el("send").disabled = true;
  const thinking = addMsg("meta", "thinking…");
  try {
    const res = await fetch("/api/turn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, brief: state.brief, history: state.history.slice(-6), lastTotal: state.lastTotal }),
    });
    const data = await res.json();
    thinking.remove();
    if (!data.ok) {
      addMsg("error", data.message || data.error || "That did not work.");
      return;
    }
    if (data.heard && (payload.audioBase64 || payload.heardByBrowser)) {
      addMsg("meta", `Heard: "${data.heard}"`);
    }
    if (data.understood && data.understood.length) {
      addMsg("meta", `Understood: ${data.understood.join(" · ")}`);
    }
    if (data.notes && data.notes.length) {
      for (const note of data.notes) addMsg("meta", note);
    }
    state.brief = data.brief;
    state.history.push({ role: "user", text: data.heard });
    if (data.action === "reset") {
      addMsg("agent", data.message);
      state.brief = data.brief;
      state.lastTotal = null;
      setChips(data.chips);
      el("plan").hidden = true;
    } else if (data.action === "ask") {
      addMsg("agent", data.question);
      state.history.push({ role: "agent", text: data.question });
      setChips(data.chips);
    } else if (data.action === "plan") {
      addMsg("agent", data.plan.spoken);
      state.history.push({ role: "agent", text: data.plan.spoken });
      state.lastTotal = data.plan.costs.total;
      setChips(["Make it cheaper", "Nothing over two hours of driving a day", "The estate stay instead", "Start over"]);
      renderPlan(data);
    }
  } catch (err) {
    thinking.remove();
    addMsg("error", `Request failed: ${err.message}`);
  } finally {
    state.busy = false;
    el("send").disabled = false;
  }
}

function renderPlan(data) {
  const plan = data.plan;
  const card = el("plan");
  card.hidden = false;
  card.innerHTML = "";

  const h2 = document.createElement("h2");
  h2.textContent = `${plan.destination.name}, ${plan.nights} night${plan.nights > 1 ? "s" : ""}`;
  const sub = document.createElement("div");
  sub.className = "sub";
  sub.textContent = `${plan.days[0].dateLabel} to ${plan.days[plan.days.length - 1].dateLabel} · ${plan.party} traveller${plan.party > 1 ? "s" : ""} · from Bengaluru · ${plan.destination.drive.km} km, ${plan.destination.drive.route}`;
  card.append(h2, sub);

  const dayHead = document.createElement("h3");
  dayHead.textContent = "The days";
  const days = document.createElement("div");
  days.className = "days";
  for (const day of plan.days) {
    const wrap = document.createElement("div");
    wrap.className = "day";
    const head = document.createElement("div");
    head.className = "day-head";
    head.innerHTML = `<strong>${day.label} · ${day.dateLabel}</strong><span>${day.localDriveLabel} of local driving</span>`;
    const title = document.createElement("div");
    title.className = "day-title";
    title.textContent = day.title;
    wrap.append(head, title);
    for (const block of day.blocks) {
      const row = document.createElement("div");
      row.className = "block";
      const slot = document.createElement("span");
      slot.className = "slot";
      slot.textContent = block.slot;
      const body = document.createElement("div");
      const name = document.createElement("div");
      name.textContent = block.name + (block.driveMinutes ? ` · ${block.driveMinutes} min from the stay` : "");
      body.appendChild(name);
      if (block.note) {
        const note = document.createElement("div");
        note.className = "note";
        note.textContent = block.note;
        body.appendChild(note);
      }
      row.append(slot, body);
      wrap.appendChild(row);
    }
    days.appendChild(wrap);
  }
  card.append(dayHead, days);

  const costHead = document.createElement("h3");
  costHead.textContent = "What it costs";
  const table = document.createElement("table");
  table.className = "costs";
  const rows = [
    [`Stay · ${plan.stay.name} · ${plan.nights} night${plan.nights > 1 ? "s" : ""}`, money(plan.costs.stay)],
    [`Food · ${plan.party} × ${plan.nights + 1} days`, money(plan.costs.food)],
    ["Entries and jeeps", money(plan.costs.entries)],
  ];
  for (const [label, value] of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${label}</td><td>${value}</td>`;
    table.appendChild(tr);
  }
  const cabRow = document.createElement("tr");
  const d = plan.costs.transportDetail;
  cabRow.innerHTML = `<td>Cab · ${d.billedKm} km billed over ${d.days} days<span class="pill">quote-pending</span></td><td>${money(plan.costs.transport)}</td>`;
  table.appendChild(cabRow);
  const totalRow = document.createElement("tr");
  totalRow.className = "total";
  totalRow.innerHTML = `<td>Total for ${plan.party}</td><td>${money(plan.costs.total)}</td>`;
  table.appendChild(totalRow);
  const perRow = document.createElement("tr");
  perRow.innerHTML = `<td>Per person</td><td>${money(plan.costs.perPerson)}</td>`;
  table.appendChild(perRow);
  card.append(costHead, table);

  const checkHead = document.createElement("h3");
  checkHead.textContent = "What the checker says";
  const checks = document.createElement("ul");
  checks.className = "checks";
  for (const c of data.checks) {
    const li = document.createElement("li");
    li.className = `check check--${c.status}`;
    const icon = c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✕";
    li.innerHTML = `<span class="icon">${icon}</span><span><strong>${c.label}</strong><div class="detail">${c.detail}</div></span>`;
    checks.appendChild(li);
  }
  card.append(checkHead, checks);

  if (data.refusals && data.refusals.length) {
    const refHead = document.createElement("h3");
    refHead.textContent = "Refused, and why";
    const list = document.createElement("ul");
    list.className = "refusals";
    for (const r of data.refusals) {
      const li = document.createElement("li");
      li.className = `refusal${r.kind === "levers" ? " refusal--levers" : ""}`;
      li.textContent = r.message;
      list.appendChild(li);
    }
    card.append(refHead, list);
  }

  const actions = document.createElement("div");
  actions.className = "plan-actions";
  const speakBtn = document.createElement("button");
  speakBtn.className = "btn btn--ghost";
  speakBtn.textContent = state.health && state.health.keySet ? "Read the plan out loud" : "Read aloud (needs a Sarvam key)";
  speakBtn.disabled = !(state.health && state.health.keySet);
  speakBtn.addEventListener("click", () => speak(plan.spoken, speakBtn));
  const howBtn = document.createElement("a");
  howBtn.className = "btn btn--ghost";
  howBtn.href = "#how";
  howBtn.textContent = "How this was decided";
  actions.append(speakBtn, howBtn);
  card.appendChild(actions);

  const how = document.createElement("details");
  how.className = "how";
  how.id = "how";
  const sourceList = plan.visited
    .filter((v) => v.source)
    .map((v) => `<li>${v.name}: ${v.source}</li>`)
    .join("");
  how.innerHTML = `<summary>How this was decided</summary>
    <p>Every place, price, drive time and opening hour on this page is read from the dataset in <code>lib/data/places.js</code>. The model, when a key is set, only chooses among those ids and asks the question; the planner and the checker above do the rest. Anything it names that is not in the dataset is refused and shown above.</p>
    <ul>
      <li>Cab: ${plan.costs.transportDetail.terms} Source: <a href="${plan.costs.transportDetail.source}" rel="noreferrer noopener" target="_blank">operator page</a>, checked 12 Dec 2026.</li>
      <li>Billed ${plan.costs.transportDetail.billedKm} km against ${plan.costs.transportDetail.actualKm} km actually driven, because of the operator's daily minimum.</li>
      ${sourceList}
      <li>Stays marked as estimates in the dataset are a snapshot, not a quote. ${plan.stay.basis === "verified" ? `${plan.stay.name} was checked on ${plan.stay.source}.` : `${plan.stay.name} is an estimate for these dates.`}</li>
    </ul>
    <p>${plan.notes.join(" ")}</p>`;
  card.appendChild(how);
}

async function speak(text, button) {
  button.disabled = true;
  const original = button.textContent;
  button.textContent = "Speaking…";
  try {
    const res = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const data = await res.json();
    if (!data.ok) {
      addMsg("error", `Speech failed: ${data.error}`);
      return;
    }
    const audio = new Audio(`data:${data.mimeType};base64,${data.audioBase64}`);
    await audio.play();
  } catch (err) {
    addMsg("error", `Speech failed: ${err.message}`);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

boot();
