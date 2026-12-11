/* Chrono Tram — Polyclinique (Reims), version autonome GitHub Pages.
   Charge l'instantané d'horaires (tram_polyclinique.json) et interroge
   directement le flux GTFS-RT temps réel depuis le navigateur. */
"use strict";

const RT_URL = "https://proxy.transport.data.gouv.fr/resource/fluo-citura-reims-gtfs-rt";
const HORIZON_MIN = 90;
const PASSED_TOLERANCE = 60;
const HORIZON_DISPLAY = 4;
const URGENT_SEC = 60;
const RING_RADIUS = 46;
const RING_CIRC = 2 * Math.PI * RING_RADIUS;

let sched = null;     // tram_polyclinique.json
let rt = {};          // trip_id -> {stop_sequence: epoch estimé}
let feedOk = null;    // dernier poll temps réel réussi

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
      let v = 0n; shift = 0n;
      for (;;) {
        const b = buf[i++];
        v |= BigInt(b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7n;
      }
      yield [field, Number(v)];
    } else if (wt === 2) {
      let ln = 0, shift = 0;
      for (;;) {
        const b = buf[i++];
        ln |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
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
    setStatus();
  } catch (e) {
    console.error("temps réel :", e);
    setStatus();
  }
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
function delayTag(p) {
  if (!p.realtime) return `<span class="tag sched">horaire théorique</span>`;
  const d = p.delay_sec;
  if (Math.abs(d) < 60) return `<span class="tag rt">temps réel · à l'heure</span>`;
  return `<span class="tag ${d > 0 ? "late" : "rt"}">temps réel · ${d > 0 ? "+" : "−"}${Math.round(Math.abs(d) / 60)} min</span>`;
}

function cardHTML(dir) {
  const ps = dir.passages;
  const head = `<div class="dir-head"><div class="dir-name"><span class="toward">vers</span>${esc(dir.label)}</div></div>`;
  if (!ps.length) {
    return `<section class="dir-card">${head}
      <div class="none"><b>Aucun passage dans la prochaine heure.</b><br>Service terminé ou reprise prochaine.</div>
    </section>`;
  }
  const next = ps[0];
  const follow = ps.slice(1, 1 + HORIZON_DISPLAY).map((p) =>
    `<li><span class="h">${fmtClock(p.estimated ?? p.scheduled)}</span><span>${esc(p.headsign)} ${delayTag(p)}</span></li>`
  ).join("");
  return `<section class="dir-card">
    ${head}
    <div class="next">
      <div class="ring" id="ring-${dir.stop_id}">
        <svg width="110" height="110">
          <circle class="track" cx="55" cy="55" r="${RING_RADIUS}" fill="none" stroke-width="7"></circle>
          <circle class="bar" cx="55" cy="55" r="${RING_RADIUS}" fill="none" stroke-width="7"
                  stroke-dasharray="${RING_CIRC}" stroke-dashoffset="0"></circle>
        </svg>
        <div class="time"><span id="cd-${dir.stop_id}">--:--</span><small>MIN:S</small></div>
      </div>
      <div class="next-meta">
        <div class="next-dest">${esc(next.headsign)} ${delayTag(next)}</div>
        <div class="next-at">départ prévu à ${fmtClock(next.estimated ?? next.scheduled)}</div>
      </div>
    </div>
    <ul class="follow">${follow}</ul>
  </section>`;
}

let lastData = null;
function render() {
  if (!sched) return;
  const now = Date.now() / 1000;
  const services = servicesFor(new Date());
  lastData = Object.entries(sched.quays)
    .map(([stopId, q]) => ({ stop_id: stopId, label: q.label, passages: passagesFor(stopId, now, services) }));
  $("#board").innerHTML = lastData.map(cardHTML).join("");
  $("#feedinfo").textContent = sched.validity
    ? `horaires valables du ${sched.validity.start.slice(6, 8)}/${sched.validity.start.slice(4, 6)}/${sched.validity.start.slice(0, 4)} au ${sched.validity.end.slice(6, 8)}/${sched.validity.end.slice(4, 6)}/${sched.validity.end.slice(0, 4)}`
    : "";
  tick();
}

function setStatus() {
  const el = $("#status");
  if (feedOk) {
    el.className = "status ok";
    el.innerHTML = `<span class="dot"></span>temps réel · maj ${new Date(feedOk * 1000).toLocaleTimeString("fr-FR")}`;
  } else {
    el.className = "status err";
    el.innerHTML = `<span class="dot"></span>temps réel indisponible — horaires théoriques`;
  }
}

function tick() {
  $("#clock").textContent = new Date().toLocaleTimeString("fr-FR");
  if (!lastData) return;
  const now = Date.now() / 1000;
  for (const dir of lastData) {
    if (!dir.passages.length) continue;
    const target = dir.passages[0].estimated ?? dir.passages[0].scheduled;
    const remain = target - now;
    const cd = $(`#cd-${dir.stop_id}`);
    const ring = $(`#ring-${dir.stop_id}`);
    if (!cd || !ring) continue;
    cd.textContent = fmtCountdown(remain);
    ring.classList.toggle("urgent", remain <= URGENT_SEC);
    const frac = Math.min(1, Math.max(0, 1 - remain / (20 * 60)));
    ring.querySelector(".bar").style.strokeDashoffset = String(RING_CIRC * (1 - frac));
  }
}

async function init() {
  try {
    sched = await (await fetch("tram_polyclinique.json", { cache: "no-store" })).json();
  } catch (e) {
    $("#board").innerHTML = `<div class="none"><b>Instantané d'horaires introuvable.</b></div>`;
    return;
  }
  render();
  pollRt();
  setInterval(pollRt, 15000);
  setInterval(render, 30000);
  setInterval(tick, 250);
}

init();
