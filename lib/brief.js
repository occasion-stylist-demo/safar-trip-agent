// Turns what the traveller said into a structured brief.
//
// Two callers use this: the rules path (no Sarvam key, or the model's reply was
// unusable) and the model path, where the model proposes a delta and this module
// validates it. Either way the brief ends up in the same shape, so the planner
// downstream does not care where it came from.

import { DESTINATIONS, WINDOWS, destinationById } from "./data/places.js";

const WORD_NUMBERS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

export function emptyBrief() {
  return {
    destination: null,
    nights: null,
    budget: null,
    party: 2,
    windowId: null,
    startDate: null,
    maxLocalDriveHours: null,
    stayStyle: "cheapest",
    stayStyleChosen: false,
    savingMode: false,
    interests: [],
  };
}

function num(token) {
  if (!token) return null;
  const t = String(token).toLowerCase().trim();
  if (WORD_NUMBERS[t] != null) return WORD_NUMBERS[t];
  const n = Number(t.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function normalise(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[₹]/g, " rs ")
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseUtterance(text, previous) {
  const brief = { ...emptyBrief(), ...(previous || {}) };
  const understood = [];
  const t = normalise(text);
  if (!t) return { brief, understood };

  // Destination
  for (const dest of DESTINATIONS) {
    if (dest.aliases.some((a) => t.includes(a))) {
      brief.destination = dest.id;
      understood.push(`destination: ${dest.name}`);
      break;
    }
  }

  // Nights
  let nights = null;
  const nightMatch = t.match(/\b(\d+|one|two|three|four|five|six|seven)\s*(?:nights?|raat)\b/);
  if (nightMatch) nights = num(nightMatch[1]);
  if (nights == null) {
    const dayMatch = t.match(/\b(\d+|one|two|three|four|five|six|seven)\s*(?:days?|din)\b/);
    if (dayMatch) {
      const days = num(dayMatch[1]);
      if (days) nights = Math.max(1, days - 1);
    }
  }
  if (nights == null && /\blong weekend\b/.test(t)) nights = 3;
  if (nights == null && /\bweekend\b/.test(t)) nights = 2;
  if (nights != null && nights > 0 && nights <= 10) {
    brief.nights = nights;
    understood.push(`nights: ${nights}`);
  }

  // Budget
  let budget = null;
  const kMatch = t.match(/(?:rs\s*)?(\d+(?:\.\d+)?)\s*(?:k|thousand)\b/);
  if (kMatch) budget = Math.round(Number(kMatch[1]) * 1000);
  if (budget == null) {
    const plain = t.match(/(?:rs\s*|budget(?: of)?\s*|under\s*|around\s*)(\d{4,6})\b/);
    if (plain) budget = Number(plain[1]);
  }
  if (budget == null) {
    const bare = t.match(/\b(\d{5,6})\b/);
    if (bare) budget = Number(bare[1]);
  }
  if (budget != null && budget >= 5000 && budget <= 500000) {
    brief.budget = budget;
    understood.push(`budget: ₹${budget.toLocaleString("en-IN")}`);
  }

  // Party size
  const partyMatch =
    t.match(/\b(?:for|we are|we're|group of|us)\s+(two|three|four|five|six|\d+)\b/) ||
    t.match(/\b(two|three|four|five|six|\d+)\s+(?:adults?|people|of us|friends)\b/);
  if (partyMatch) {
    const p = num(partyMatch[1]);
    if (p && p >= 1 && p <= 12) {
      brief.party = p;
      understood.push(`party: ${p}`);
    }
  } else if (/\bcouple\b|\bjust us two\b|\bthe two of us\b/.test(t)) {
    brief.party = 2;
    understood.push("party: 2");
  }

  // When
  for (const w of WINDOWS) {
    if (w.aliases.some((a) => t.includes(a))) {
      brief.windowId = w.id;
      brief.startDate = w.start;
      understood.push(`window: ${w.label}`);
      break;
    }
  }
  if (!brief.startDate) {
    const dateMatch = t.match(/\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*dec(?:ember)?\b/) || t.match(/\bdec(?:ember)?\s*(\d{1,2})\b/);
    if (dateMatch) {
      const day = Number(dateMatch[1]);
      if (day >= 1 && day <= 31) {
        brief.startDate = `2026-12-${String(day).padStart(2, "0")}`;
        understood.push(`start: ${brief.startDate}`);
      }
    }
  }

  // How much driving a day
  let cap = null;
  const capMatch =
    t.match(/(?:no|nothing|not)\s+(?:more than|over|longer than|above)?\s*(one|two|three|four|\d+)\s*(?:hours?|hrs?)/) ||
    t.match(/(?:under|less than|within|max(?:imum)?)\s*(one|two|three|four|\d+)\s*(?:hours?|hrs?)/);
  if (capMatch) cap = num(capMatch[1]);
  if (cap == null && /\bno long drives?\b|\bnot much driving\b|\bshort drives?\b/.test(t)) cap = 3;
  if (cap != null && cap >= 1 && cap <= 8) {
    brief.maxLocalDriveHours = cap;
    understood.push(`driving cap: ${cap}h a day`);
  }

  // Stay preference and money mood
  if (/\bcheaper\b|\bcut (?:the )?cost\b|\bsave money\b|\btoo expensive\b|\bless money\b/.test(t)) {
    brief.savingMode = true;
    brief.stayStyle = "cheapest";
    brief.stayStyleChosen = true;
    understood.push("cheaper: cheapest stay, free sights first");
  } else if (/\bestate\b|\bhomestay\b|\bplantation\b|\bcoffee stay\b/.test(t)) {
    brief.stayStyle = "estate";
    brief.stayStyleChosen = true;
    understood.push("stay: coffee estate");
  } else if (/\btown hotel\b|\bhotel in town\b|\bcentral\b/.test(t)) {
    brief.stayStyle = "town";
    brief.stayStyleChosen = true;
    understood.push("stay: town hotel");
  } else if (/\bbest\b|\bnicer\b|\bpremium\b|\bsplurge\b/.test(t)) {
    brief.stayStyle = "estate";
    brief.stayStyleChosen = true;
    understood.push("stay: nicer");
  }

  return { brief, understood };
}

// What the agent still needs before it can plan, in priority order. One
// question per turn, never a form.
export function nextQuestion(brief) {
  if (!brief.destination) {
    return {
      slot: "destination",
      question: "Where are we going? From Bengaluru I can plan Chikmagalur, Coorg or Ooty.",
      chips: ["Chikmagalur", "Coorg", "Ooty"],
    };
  }
  if (!brief.nights) {
    return {
      slot: "nights",
      question: "How many nights?",
      chips: ["2 nights", "3 nights", "4 nights"],
    };
  }
  if (!brief.budget) {
    return {
      slot: "budget",
      question: "What's the total budget for the whole trip, travel included?",
      chips: ["₹25,000", "₹30,000", "₹40,000"],
    };
  }
  if (!brief.stayStyleChosen) {
    const dest = destinationById(brief.destination);
    const estate = dest.stays.find((s) => s.style === "estate");
    const town = dest.stays.find((s) => s.style === "town") || dest.stays.find((s) => s.style === "budget");
    return {
      slot: "stayStyle",
      question: `Two rooms to choose from in ${dest.name}: ${estate.name} at ₹${estate.pricePerNight.toLocaleString("en-IN")} a night, or ${town.name} at ₹${town.pricePerNight.toLocaleString("en-IN")}. Which suits you?`,
      chips: ["The estate stay", "The cheaper one"],
    };
  }
  return null;
}

// The brief the model proposed, checked against the same rules. Anything the
// model invents (an unknown destination, a silly number) is dropped, not used.
export function validateDelta(delta, previous) {
  const brief = { ...emptyBrief(), ...(previous || {}) };
  const accepted = [];
  const rejected = [];
  if (!delta || typeof delta !== "object") return { brief, accepted, rejected };

  if (delta.destination != null) {
    const dest = destinationById(String(delta.destination).toLowerCase());
    if (dest) {
      brief.destination = dest.id;
      accepted.push(`destination: ${dest.name}`);
    } else {
      rejected.push(`destination "${delta.destination}" is not in the dataset`);
    }
  }
  if (delta.nights != null) {
    const n = Number(delta.nights);
    if (Number.isFinite(n) && n >= 1 && n <= 10) {
      brief.nights = Math.round(n);
      accepted.push(`nights: ${brief.nights}`);
    } else {
      rejected.push(`nights "${delta.nights}" is out of range`);
    }
  }
  if (delta.budget != null) {
    const b = Number(delta.budget);
    if (Number.isFinite(b) && b >= 5000 && b <= 500000) {
      brief.budget = Math.round(b);
      accepted.push(`budget: ₹${brief.budget.toLocaleString("en-IN")}`);
    } else {
      rejected.push(`budget "${delta.budget}" is out of range`);
    }
  }
  if (delta.party != null) {
    const p = Number(delta.party);
    if (Number.isFinite(p) && p >= 1 && p <= 12) {
      brief.party = Math.round(p);
      accepted.push(`party: ${brief.party}`);
    } else {
      rejected.push(`party "${delta.party}" is out of range`);
    }
  }
  if (delta.windowId != null) {
    const w = WINDOWS.find((x) => x.id === delta.windowId);
    if (w) {
      brief.windowId = w.id;
      brief.startDate = w.start;
      accepted.push(`window: ${w.label}`);
    } else {
      rejected.push(`window "${delta.windowId}" is not one of the known windows`);
    }
  }
  if (delta.maxLocalDriveHours != null) {
    const h = Number(delta.maxLocalDriveHours);
    if (Number.isFinite(h) && h >= 1 && h <= 8) {
      brief.maxLocalDriveHours = h;
      accepted.push(`driving cap: ${h}h a day`);
    } else {
      rejected.push(`driving cap "${delta.maxLocalDriveHours}" is out of range`);
    }
  }
  if (delta.stayStyle != null) {
    if (["cheapest", "estate", "town"].includes(delta.stayStyle)) {
      brief.stayStyle = delta.stayStyle;
      brief.stayStyleChosen = true;
      accepted.push(`stay: ${delta.stayStyle}`);
    } else {
      rejected.push(`stay style "${delta.stayStyle}" is not one of cheapest/estate/town`);
    }
  }
  if (delta.savingMode === true) {
    brief.savingMode = true;
    brief.stayStyle = "cheapest";
    brief.stayStyleChosen = true;
    accepted.push("cheaper: cheapest stay, free sights first");
  }
  return { brief, accepted, rejected };
}
