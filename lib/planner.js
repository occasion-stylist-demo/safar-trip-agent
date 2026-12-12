// The planner and the checker. Everything the page shows as a number comes from
// here, computed from the dataset. The model never reaches this file with a price.

import { DESTINATIONS, TRANSPORT, destinationById, placeById } from "./data/places.js";

const DEFAULT_LOCAL_CAP_MINUTES = 240; // a soft ceiling when the traveller set none
const HILL_KM_PER_MINUTE = 0.5; // ~30 km/h on hill roads, used only to estimate local km

function isoDate(startDate, offsetDays) {
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function prettyDate(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function weekday(iso) {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

function minutesToLabel(mins) {
  if (!mins) return "no driving";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m} min`;
  if (!m) return `${h} hr${h > 1 ? "s" : ""}`;
  return `${h} hr ${m} min`;
}

function rupees(n) {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

function pickStay(dest, brief) {
  const style = brief.stayStyle || "cheapest";
  const byPrice = (a, b) => a.pricePerNight - b.pricePerNight;
  if (style === "estate") {
    const estates = dest.stays.filter((s) => s.style === "estate").sort(byPrice);
    if (estates.length) return estates[0];
  }
  if (style === "town") {
    const town = dest.stays.filter((s) => s.style === "town").sort(byPrice);
    if (town.length) return town[0];
  }
  return [...dest.stays].sort(byPrice)[0];
}

function isOpenOn(place, iso) {
  if (place.closedUntil && iso <= place.closedUntil) return { ok: false, why: `closed until ${place.closedUntil}` };
  if (Array.isArray(place.closedDays) && place.closedDays.includes(weekday(iso))) {
    return { ok: false, why: "closed on this weekday" };
  }
  return { ok: true };
}

function buildPlan(brief, opts = {}) {
  const dest = destinationById(brief.destination);
  if (!dest) return { ok: false, error: "no destination in the brief" };

  const nights = Math.max(1, Math.min(10, Number(brief.nights) || 2));
  const party = Math.max(1, Number(brief.party) || 2);
  const startDate = brief.startDate || "2026-12-28";
  const capMinutes = brief.maxLocalDriveHours ? brief.maxLocalDriveHours * 60 : DEFAULT_LOCAL_CAP_MINUTES;
  const stay = pickStay(dest, brief);

  const excluded = [];
  const usable = dest.places.filter((p) => {
    const open = isOpenOn(p, startDate);
    if (!open.ok) {
      excluded.push({ id: p.id, name: p.name, why: open.why });
      return false;
    }
    return true;
  });

  // Local driving is inside the cab operator's billed kilometre minimum on these
  // trips, so the money levers are the stay, the paid entries and the nights.
  const money = (p) => (p.entryPerPerson || 0) * party + (p.perVehicle || 0);
  const score = (p) => (brief.savingMode ? money(p) * 3 + p.driveMinutes * 0.1 : p.driveMinutes * 2 + money(p) * 0.5);
  const onTheWay = usable.filter((p) => /on the Bengaluru road/i.test(p.note || ""));
  const pool = usable.filter((p) => !onTheWay.includes(p)).sort((a, b) => score(a) - score(b));
  const used = new Set();

  // The model may propose which places go on which day. Its ids are checked here
  // against the dataset and the constraints before anything is used.
  const dayPicks = Array.isArray(opts.dayPicks) ? opts.dayPicks : [];
  const rejected = [];
  const rejectOnce = (id, reason) => {
    if (!rejected.some((r) => r.id === id && r.reason === reason)) rejected.push({ id, reason });
  };
  const fromWanted = (wanted, date, localDrive, morning, extra) => {
    for (const id of wanted || []) {
      const p = placeById(dest.id, String(id));
      if (!p) {
        rejectOnce(id, "not in the dataset");
        continue;
      }
      if (used.has(p.id)) continue;
      const open = isOpenOn(p, date);
      if (!open.ok) {
        rejectOnce(id, open.why);
        continue;
      }
      if (localDrive + p.driveMinutes * 2 > capMinutes) {
        rejectOnce(id, "would break the daily driving cap");
        continue;
      }
      if (morning ? p.openTo < "10:30" : p.openTo < "15:00") {
        rejectOnce(id, "not open in that slot");
        continue;
      }
      if (extra && !extra(p)) {
        rejectOnce(id, "too far from the stay for the day it was put on");
        continue;
      }
      return p;
    }
    return null;
  };

  const stayNights = [];
  for (let i = 0; i < nights; i += 1) stayNights.push(isoDate(startDate, i));
  const returnDate = isoDate(startDate, nights);

  const days = [];

  // Day 1: the drive in, then something close to the stay.
  const day1Date = stayNights[0];
  const arrivalWanted = fromWanted(dayPicks[0], day1Date, 0, false, (p) => p.driveMinutes <= 30 && p.openTo >= "16:00");
  const arrivalPick =
    arrivalWanted ||
    pool.find((p) => !used.has(p.id) && p.driveMinutes <= 30 && p.openTo >= "16:00" && isOpenOn(p, day1Date).ok) ||
    null;
  if (arrivalPick) used.add(arrivalPick.id);
  days.push({
    label: "Day 1",
    date: day1Date,
    title: `Drive in from Bengaluru, ${minutesToLabel(dest.drive.hours * 60)}`,
    transferMinutes: Math.round(dest.drive.hours * 60),
    blocks: arrivalPick
      ? [{ slot: "late afternoon", placeId: arrivalPick.id, name: arrivalPick.name, driveMinutes: arrivalPick.driveMinutes, note: [arrivalPick.booking, arrivalPick.note].filter(Boolean).join(". ") || null }]
      : [{ slot: "evening", placeId: null, name: "Check in and rest", driveMinutes: 0 }],
    localDriveMinutes: arrivalPick ? arrivalPick.driveMinutes * 2 : 0,
  });

  // Full days in the middle: two stops each, inside the driving cap. Places that
  // only work in the morning (Dubare shuts at 11:30) get first refusal on the
  // morning slot, so they are not squeezed out by places that work all day.
  const morningOnly = pool.filter((p) => p.openTo < "13:00");
  const allDay = pool.filter((p) => p.openTo >= "13:00");

  const takePlace = (candidates, localDriveSoFar, date, morning) => {
    for (const place of candidates) {
      if (used.has(place.id)) continue;
      if (!isOpenOn(place, date).ok) continue;
      if (localDriveSoFar + place.driveMinutes * 2 > capMinutes) continue;
      if (morning ? place.openTo < "10:30" : place.openTo < "15:00") continue;
      return place;
    }
    return null;
  };

  for (let i = 1; i < nights; i += 1) {
    const date = stayNights[i];
    const blocks = [];
    let localDrive = 0;
    const wanted = dayPicks[i] || [];
    const morning = fromWanted(wanted, date, localDrive, true) || takePlace([...morningOnly, ...allDay], localDrive, date, true);
    if (morning) {
      blocks.push({
        slot: "morning",
        placeId: morning.id,
        name: morning.name,
        driveMinutes: morning.driveMinutes,
        note: [morning.booking, morning.note].filter(Boolean).join(". ") || null,
      });
      localDrive += morning.driveMinutes * 2;
      used.add(morning.id);
    }
    const afternoon = fromWanted(wanted, date, localDrive, false) || takePlace(allDay, localDrive, date, false);
    if (afternoon) {
      blocks.push({
        slot: "afternoon",
        placeId: afternoon.id,
        name: afternoon.name,
        driveMinutes: afternoon.driveMinutes,
        note: [afternoon.booking, afternoon.note].filter(Boolean).join(". ") || null,
      });
      localDrive += afternoon.driveMinutes * 2;
      used.add(afternoon.id);
    }
    if (!blocks.length) blocks.push({ slot: "the day", placeId: null, name: "Slow day at the stay", driveMinutes: 0 });
    days.push({
      label: `Day ${i + 1}`,
      date,
      title: blocks.length === 2 ? "Two stops, short hops" : "One stop, easy day",
      transferMinutes: 0,
      blocks,
      localDriveMinutes: localDrive,
    });
  }

  // Last day: the drive home, with a stop on the way if one sits on the road.
  const returnWanted = fromWanted(dayPicks[nights], returnDate, 0, false);
  const enRoute = returnWanted || onTheWay.find((p) => !used.has(p.id) && isOpenOn(p, returnDate).ok) || null;
  if (enRoute) used.add(enRoute.id);
  days.push({
    label: `Day ${nights + 1}`,
    date: returnDate,
    title: `Drive home, ${minutesToLabel(dest.drive.hours * 60)}`,
    transferMinutes: Math.round(dest.drive.hours * 60),
    blocks: enRoute
      ? [{ slot: "on the way", placeId: enRoute.id, name: enRoute.name, driveMinutes: enRoute.driveMinutes, note: [enRoute.booking, enRoute.note].filter(Boolean).join(". ") || null }]
      : [{ slot: "morning", placeId: null, name: "Breakfast and the road", driveMinutes: 0 }],
    localDriveMinutes: enRoute ? enRoute.driveMinutes * 2 : 0,
  });

  // Costs, all recomputed here.
  const visited = days.flatMap((d) => d.blocks.filter((b) => b.placeId).map((b) => placeById(dest.id, b.placeId)));
  const stayCost = stay.pricePerNight * nights;
  const foodCost = dest.foodPerPersonPerDay * party * (nights + 1);
  const entryCost = visited.reduce((sum, p) => sum + (p.entryPerPerson || 0) * party + (p.perVehicle || 0), 0);
  const localKm = Math.round(visited.reduce((sum, p) => sum + p.driveMinutes * 2 * HILL_KM_PER_MINUTE, 0));
  const actualKm = Math.round(dest.drive.km * 2 + localKm);
  const billedKm = Math.max(actualKm, TRANSPORT.minKmPerDay * (nights + 1));
  const transportCost = billedKm * TRANSPORT.ratePerKm + TRANSPORT.driverBataPerDay * (nights + 1);
  const total = stayCost + foodCost + entryCost + transportCost;

  const plan = {
    destination: { id: dest.id, name: dest.name, drive: dest.drive },
    stay: {
      id: stay.id,
      name: stay.name,
      pricePerNight: stay.pricePerNight,
      basis: stay.basis,
      source: stay.source || null,
      nights,
    },
    startDate,
    returnDate,
    nights,
    party,
    maxLocalDriveHours: brief.maxLocalDriveHours || null,
    days: days.map((d) => ({
      ...d,
      dateLabel: prettyDate(d.date),
      localDriveLabel: minutesToLabel(d.localDriveMinutes),
    })),
    costs: {
      stay: stayCost,
      food: foodCost,
      entries: entryCost,
      transport: transportCost,
      transportDetail: {
        actualKm,
        billedKm,
        days: nights + 1,
        ratePerKm: TRANSPORT.ratePerKm,
        driverBataPerDay: TRANSPORT.driverBataPerDay,
        quotePending: true,
        terms: TRANSPORT.terms,
        caveat: TRANSPORT.caveat,
        source: TRANSPORT.source,
      },
      total,
      perPerson: Math.round(total / party),
      currency: "INR",
    },
    visited: visited.map((p) => ({
      id: p.id,
      name: p.name,
      entryPerPerson: p.entryPerPerson,
      perVehicle: p.perVehicle || 0,
      basis: p.basis,
      source: p.source || null,
    })),
    excluded,
    notes: [
      "Prices are a curated December 2026 snapshot, not live availability.",
      "The cab line is computed from the operator's published terms and is quote-pending until they quote the trip.",
      "Tolls, parking and GST on the cab are extra and not in the total.",
    ],
  };

  // The checker.
  const checks = [];
  checks.push({
    id: "dataset",
    status: "pass",
    label: "Every place, price and drive time comes from the dataset",
    detail: `${visited.length} stops placed, ${excluded.length} excluded before planning.`,
  });

  const overCap = days.filter((d) => d.localDriveMinutes > capMinutes);
  checks.push({
    id: "local-drive",
    status: overCap.length ? "fail" : "pass",
    label: `Local driving stays under ${minutesToLabel(capMinutes)} a day`,
    detail: overCap.length
      ? `${overCap.map((d) => d.label).join(", ")} go over the cap.`
      : `Longest local driving day: ${minutesToLabel(Math.max(...days.map((d) => d.localDriveMinutes)))}.`,
  });

  const badSlots = [];
  for (const d of days) {
    for (const b of d.blocks) {
      if (!b.placeId) continue;
      const p = placeById(dest.id, b.placeId);
      if (!p) continue;
      if (b.slot === "morning" && p.openTo < "10:30") badSlots.push(`${p.name} is not open in the morning`);
      if (b.slot === "afternoon" && p.openTo < "15:00") badSlots.push(`${p.name} closes before the afternoon`);
      if (!isOpenOn(p, d.date).ok) badSlots.push(`${p.name} is closed on ${d.date}`);
    }
  }
  checks.push({
    id: "hours",
    status: badSlots.length ? "fail" : "pass",
    label: "Every stop is open when the plan puts you there",
    detail: badSlots.length
      ? badSlots.join("; ")
      : "Morning-only stops sit in the morning, and nothing lands on a closed day.",
  });

  const transferMinutes = Math.round(dest.drive.hours * 60);
  const transferOver = transferMinutes > capMinutes;
  checks.push({
    id: "transfer",
    status: transferOver ? "warn" : "pass",
    label: "The drive from Bengaluru, which no plan can shorten",
    detail: transferOver
      ? `${dest.name} is ${minutesToLabel(transferMinutes)} from Bengaluru, longer than the ${minutesToLabel(capMinutes)} a day you asked for. It falls on the first and last day only, and the days in between stay short. Closer: ${DESTINATIONS.filter((d) => d.id !== dest.id && d.drive.hours * 60 < transferMinutes).map((d) => `${d.name} (${minutesToLabel(Math.round(d.drive.hours * 60))})`).join(", ") || "nothing in this dataset"}.`
      : `${minutesToLabel(transferMinutes)} each way.`,
  });

  const budget = Number(brief.budget) || 0;
  const withinBudget = !budget || total <= budget;
  checks.push({
    id: "budget",
    status: withinBudget ? "pass" : "fail",
    label: budget ? `Inside the ${rupees(budget)} budget` : "No budget set",
    detail: budget
      ? withinBudget
        ? `${rupees(total)} total, ${rupees(budget - total)} to spare.`
        : `${rupees(total)} total, ${rupees(total - budget)} over.`
      : `${rupees(total)} total.`,
  });

  const refusals = [];
  if (excluded.length) {
    refusals.push({
      kind: "closure",
      message: `Left out because of your dates: ${excluded.map((e) => `${e.name} (${e.why})`).join("; ")}.`,
    });
  }
  for (const r of rejected) {
    refusals.push({
      kind: "model",
      message: `The model put "${r.id}" in the plan. Refused: ${r.reason}. That day was filled from the dataset instead.`,
    });
  }

  const spoken = [
    `${dest.name}, ${nights} night${nights > 1 ? "s" : ""} from ${prettyDate(startDate)}.`,
    `Stay: ${stay.name}, ${rupees(stay.pricePerNight)} a night.`,
    `Total ${rupees(total)} for ${party}, including ${rupees(transportCost)} of cab, which is quote-pending.`,
    withinBudget ? "That is inside your budget." : `That is ${rupees(total - budget)} over your budget.`,
  ].join(" ");

  return { ok: true, plan: { ...plan, spoken }, checks, refusals, withinBudget, rejected };
}

// Public entry point: plan, and if the traveller's budget does not stretch to
// their choices, try the lean version before refusing.
export function planTrip(brief, opts = {}) {
  const first = buildPlan(brief, opts);
  if (!first.ok || opts.quiet) return first;
  if (first.withinBudget) return first;

  // If the traveller picked a particular kind of stay, that choice is theirs:
  // show them the cost rather than quietly swapping it.
  const explicitStay = brief.stayStyleChosen && brief.stayStyle && brief.stayStyle !== "cheapest";
  const leanBrief = { ...brief, stayStyle: "cheapest", savingMode: true };
  const lean = buildPlan(leanBrief, opts);
  if (!explicitStay && lean.ok && lean.withinBudget) {
    const saved = first.plan.costs.total - lean.plan.costs.total;
    const swappedStay = first.plan.stay.id !== lean.plan.stay.id;
    lean.plan.notes = [
      `Trimmed to fit your budget: ${swappedStay ? `moved to ${lean.plan.stay.name} ` : ""}and dropped the paid extras, saving ${rupees(saved)}.`,
      ...lean.plan.notes,
    ];
    lean.trimmed = true;
    lean.trimmedFrom = { stay: first.plan.stay.name, total: first.plan.costs.total };
    return lean;
  }

  // Even the lean version does not fit: say so, and put the real options on the table.
  const budget = Number(brief.budget) || 0;
  const refusals = [...first.refusals];
  if (explicitStay && lean.ok && lean.withinBudget) {
    refusals.push({
      kind: "budget",
      message: `${first.plan.stay.name} puts the trip at ${rupees(first.plan.costs.total)}, ${rupees(first.plan.costs.total - budget)} over your ${rupees(budget)}. ${lean.plan.stay.name} at ${rupees(lean.plan.stay.pricePerNight)} a night would bring it to ${rupees(lean.plan.costs.total)}, inside budget. Say "make it cheaper" and I will switch.`,
    });
  } else {
    const cheapestStay = [...destinationById(brief.destination).stays].sort((a, b) => a.pricePerNight - b.pricePerNight)[0];
    refusals.push({
      kind: "budget",
      message: `Even the cheapest version of ${first.plan.destination.name} comes to ${rupees(lean.ok ? lean.plan.costs.total : first.plan.costs.total)}, over your ${rupees(budget)}. The cheapest stay there is ${cheapestStay.name} at ${rupees(cheapestStay.pricePerNight)} a night.`,
    });
  }
  if (first.plan.nights > 1) {
    const shorter = buildPlan({ ...leanBrief, nights: first.plan.nights - 1 });
    if (shorter.ok) {
      refusals.push({ kind: "budget", message: `One night fewer comes to ${rupees(shorter.plan.costs.total)}.` });
    }
  }
  for (const other of DESTINATIONS) {
    if (other.id === first.plan.destination.id) continue;
    const alt = buildPlan({ ...leanBrief, destination: other.id });
    if (alt.ok && alt.plan.costs.total <= budget) {
      refusals.push({
        kind: "alternative",
        message: `${other.name} fits: ${rupees(alt.plan.costs.total)} for the same ${first.plan.nights} nights.`,
      });
    }
  }
  return { ...first, refusals };
}

export { rupees, minutesToLabel, prettyDate };
