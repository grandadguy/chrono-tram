/* Chrono Tram — Polyclinique → Neufchâtel (Reims), version autonome GitHub Pages.
   Charge l'instantané d'horaires (tram_polyclinique.json) et interroge
   directement le flux GTFS-RT temps réel depuis le navigateur. */
"use strict";

const RT_URL = "https://proxy.transport.data.gouv.fr/resource/fluo-citura-reims-gtfs-rt";
const DIRECTION = "Neufchâtel";   // seul sens affiché
const HORIZON_MIN = 90;
const PASSED_TOLERANCE = 60;
const UPCOMING_COUNT = 4;
const URGENT_SEC = 60;
const BAR_SPAN = 20 * 60;         // la barre progresse sur les 20 dernières minutes

let sched = null;     // tram_polyclinique.json
let rt = {};          // trip_id -> {stop_sequence: epoch estimé}
let feedOk = null;    // dernier poll temps réel réussi
let current = null;   // passages courants

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtClock = (e) => new Date(e * 1000).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const fmtCountdown = (sec) => {
  sec = Math.max(0, Math.round(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};
const label = (h) => ({
  "HOPITAL DEBRE": "Hôpital Debré",
  "GARE CHAMP. TGV": "Gare Champagne TGV",
  "NEUFCHATEL": "Neufchâtel",
  "LEON BLUM": "Léon Blum",
}[h.trim().toUpperCase()] || (h.charAt(0) + h.slice(1).toLowerCase()));

/* ---- décodage protobuf minimal (GTFS-RT) ---- */
function* pbFields(buf) {
  let i = 0;
  while (i < buf.length) {
    let key = 0, shift = 0;
    for (;;) {
      const b = buf[i++];
      key |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    const field = key >>> 3, wt = key & 7;
    if (wt === 0) {
      let v = 0n, s = 0n;
      for (;;) {
        const b = buf[i++];
        v |= BigInt(b & 0x7f) << s;
        if (!(b & 0x80)) break;
        s += 7n;
      }
      yield [field, Number(v)];
    } else if (wt === 2) {
      let ln = 0, sh = 0;
      for (;;) {
        const b = buf[i++];
        ln |= (b & 0x7f) << sh;
        if (!(b & 0x80)) break;
        sh += 7;
      }
      yield [field, buf.subarray(i, i + ln)];
      i += ln;
    } else if (wt === 5) { yield [field, buf.subarray(i, i + 4)]; i += 4; }
    else if (wt === 1) { yield [field, buf.subarray(i, i + 8)]; i += 8; }
    else throw new Error("wire type " + wt);
  }
}

const dec = new TextDecoder();
function eventTime(buf) {
  for (const [f, v] of pbFields(buf)) if (f === 2) return v;
  return null;
}

async function pollRt() {
  try {
    const r = await fetch(RT_URL, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const buf = new Uint8Array(await r.arrayBuffer());
    const trips = {};
    for (const [f, entity] of pbFields(buf)) {
      if (f !== 2) continue;
      let tripId = null;
      const times = {};
      for (const [f2, x] of pbFields(entity)) {
        if (f2 !== 3) continue;                    // trip_update
        for (const [f3, y] of pbFields(x)) {
          if (f3 === 1) {                          // trip
            for (const [f4, z] of pbFields(y)) if (f4 === 1) tripId = dec.decode(z);
          } else if (f3 === 2) {                   // stop_time_update
            let seq = null, est = null;
            for (const [f4, z] of pbFields(y)) {
              if (f4 === 1) seq = z;
              else if (f4 === 3) { const t = eventTime(z); if (t) est = t; }
              else if (f4 === 2 && est === null) { const t = eventTime(z); if (t) est = t; }
            }
            if (seq !== null && est) times[seq] = est;
          }
        }
      }
      if (tripId && Object.keys(times).length) trips[tripId] = times;
    }
    if (Object.keys(trips).length) { rt = trips; feedOk = Date.now() / 1000; }
  } catch (e) {
    console.error("temps réel :", e);
  }
  setStatus();
  render();
}

/* ---- services actifs aujourd'hui ---- */
function servicesFor(date) {
  const d = String(date.getFullYear()) + String(date.getMonth() + 1).padStart(2, "0") + String(date.getDate()).padStart(2, "0");
  const wd = date.getDay();
  const active = new Set();
  for (const [sid, s] of Object.entries(sched.services)) {
    if (s.start <= d && d <= s.end && s.days.includes(wd)) active.add(sid);
  }
  for (const [sid, exDate, type] of sched.exceptions) {
    if (exDate === d) {
      if (type === 1) active.add(sid);
      else if (type === 2) active.delete(sid);
    }
  }
  return active;
}

function passagesFor(stopId, now, services) {
  const today = new Date();
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() / 1000;
  const byDep = new Map();
  for (const [depSec, tripId] of sched.stops[stopId]) {
    const t = sched.trips[tripId];
    if (!t || !services.has(t.s)) continue;
    const depEpoch = midnight + depSec;
    if (now - PASSED_TOLERANCE <= depEpoch && depEpoch <= now + HORIZON_MIN * 60) {
      if (!byDep.has(depEpoch)) byDep.set(depEpoch, []);
      byDep.get(depEpoch).push(tripId);
    }
  }
  const out = [];
  for (const [depEpoch, tripIds] of [...byDep.entries()].sort((a, b) => a[0] - b[0])) {
    const tripId = tripIds.find((t) => rt[t]) || tripIds[0];
    const seq = (sched.stops[stopId].find(([, t]) => t === tripId) || [])[2];
    const est = seq != null && rt[tripId] ? (rt[tripId][seq] ?? null) : null;
    out.push({
      scheduled: depEpoch,
      estimated: est,
      delay_sec: est ? est - depEpoch : null,
      headsign: label(sched.trips[tripId].h),
      realtime: est != null,
    });
  }
  return out;
}

/* ---- rendu ---- */
function punct(p) {
  if (!p.realtime) return `<span class="punct sched"></span>`;
  return `<span class="punct ${p.delay_sec >= 60 ? "late" : "ok"}"></span>`;
}

function render() {
  if (!sched || !current) return;
  const ps = current.passages;
  const cd = $("#cd");
  const bar = $("#barfill");
  const line = $("#nextline");
  const list = $("#upcoming");

  if (!ps.length) {
    cd.textContent = "—";
    cd.classList.remove("urgent");
    bar.style.width = "0";
    line.innerHTML = "aucun tram dans la prochaine heure";
    list.innerHTML = "";
    return;
  }

  const next = ps[0];
  const target = next.estimated ?? next.scheduled;
  const remain = target - Date.now() / 1000;

  cd.textContent = fmtCountdown(remain);
  cd.classList.toggle("urgent", remain <= URGENT_SEC);
  bar.style.width = `${Math.min(100, Math.max(0, (1 - remain / BAR_SPAN)) * 100)}%`;

  const when = fmtClock(target);
  let state;
  if (!next.realtime) state = "horaire théorique";
  else if (Math.abs(next.delay_sec) < 60) state = "à l'heure";
  else state = `${next.delay_sec > 0 ? "+" : "−"}${Math.round(Math.abs(next.delay_sec) / 60)} min`;
  line.innerHTML = `${punct(next)}départ <b>${when}</b> · ${state}`;

  list.innerHTML = ps.slice(1, 1 + UPCOMING_COUNT).map((p) =>
    `<li><span class="h">${fmtClock(p.estimated ?? p.scheduled)}</span><span class="d">${punct(p)}${esc(p.headsign)}</span></li>`
  ).join("");
}

function setStatus() {
  const el = $("#status");
  if (feedOk) el.textContent = `temps réel · ${new Date(feedOk * 1000).toLocaleTimeString("fr-FR")}`;
  else el.textContent = "temps réel indisponible · horaires théoriques";
  $("#feedinfo").textContent = sched && sched.validity
    ? `horaires ${sched.validity.start.slice(6, 8)}/${sched.validity.start.slice(4, 6)} → ${sched.validity.end.slice(6, 8)}/${sched.validity.end.slice(4, 6)}`
    : "";
}

function compute() {
  if (!sched) return;
  const now = Date.now() / 1000;
  const services = servicesFor(new Date());
  const entry = Object.entries(sched.quays).find(([, q]) => q.label === DIRECTION)
    || Object.entries(sched.quays)[0];
  current = entry
    ? { stop_id: entry[0], label: entry[1].label, passages: passagesFor(entry[0], now, services) }
    : { passages: [] };
  render();
}

async function init() {
  try {
    sched = await (await fetch("tram_polyclinique.json", { cache: "no-store" })).json();
  } catch (e) {
    $("#nextline").textContent = "instantané d'horaires introuvable";
    return;
  }
  compute();
  pollRt();
  setInterval(pollRt, 15000);
  setInterval(compute, 20000);
  setInterval(render, 250);
}

init();
