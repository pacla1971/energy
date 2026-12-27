"use strict";

const LS_SETTINGS = "ea.settings";
const LS_CACHE = "ea.cache";
const $ = (id) => document.getElementById(id);

let settings = loadSettings();
let state = { hours: [], windows: [], nowHour: 0 };

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || "{}") }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings(s) {
  try { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); } catch { /* privémodus */ }
}
function readCache() {
  try { return JSON.parse(localStorage.getItem(LS_CACHE) || "null"); } catch { return null; }
}
function writeCache(c) {
  try { localStorage.setItem(LS_CACHE, JSON.stringify(c)); } catch { /* vol of geblokkeerd */ }
}

async function getJson(url, timeoutMs = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function getJsonRetry(url, tries = 2) {
  let err;
  for (let i = 0; i < tries; i++) {
    try { return await getJson(url); } catch (e) { err = e; await new Promise((r) => setTimeout(r, 800)); }
  }
  throw err;
}

function isoDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function loadData() {
  const s = settings;
  const notes = [];
  const today = new Date();
  const end = new Date(today.getTime() + 2 * 86400000);

  const solarUrl = "https://api.open-meteo.com/v1/forecast?latitude=" + s.lat + "&longitude=" + s.lon +
    "&hourly=global_tilted_irradiance&tilt=" + s.tilt + "&azimuth=" + s.azimuth +
    "&timezone=GMT&past_days=1&forecast_days=3";
  const priceQuery = "price?bzn=" + encodeURIComponent(s.zone) +
    "&start=" + isoDate(today) + "&end=" + isoDate(end);
  // 1) lokale server (vers), 2) prijsbestand naast de app (GitHub Pages), 3) rechtstreeks (meestal geblokkeerd).
  const priceUrls = ["api/" + priceQuery, "data/prices-" + encodeURIComponent(s.zone) + ".json",
    "https://api.energy-charts.info/" + priceQuery];
  const fetchPrices = async () => {
    let err;
    for (const u of priceUrls) {
      try {
        const j = await getJson(u, 30000);
        if (j && Array.isArray(j.price) && j.price.length) return j;
        throw new Error("lege prijsdata");
      } catch (e) { err = e; }
    }
    throw err;
  };

  const cache = readCache() || {};
  const solarKey = [s.lat, s.lon, s.tilt, s.azimuth].join("|");

  const [solarRes, priceRes] = await Promise.allSettled([
    getJsonRetry(solarUrl),
    s.priceMode === "dynamic" ? fetchPrices() : Promise.resolve(null),
  ]);

  let irr = new Map();
  if (solarRes.status === "fulfilled") {
    irr = parseIrradiance(solarRes.value);
    cache.solar = { key: solarKey, at: Date.now(), json: solarRes.value };
  } else if (cache.solar && cache.solar.key === solarKey) {
    irr = parseIrradiance(cache.solar.json);
    notes.push("Zonnevoorspelling niet bereikbaar; laatst opgehaalde gegevens worden gebruikt.");
  } else {
    notes.push("Zonnevoorspelling niet bereikbaar; advies enkel op basis van prijs.");
  }

  let spot = new Map();
  if (s.priceMode === "dynamic") {
    if (priceRes.status === "fulfilled") {
      spot = parseSpot(priceRes.value);
      cache.price = { zone: s.zone, at: Date.now(), json: priceRes.value };
    } else if (cache.price && cache.price.zone === s.zone) {
      spot = parseSpot(cache.price.json);
      notes.push("Prijsbron niet bereikbaar; laatst opgehaalde prijzen worden gebruikt (kunnen verouderd zijn).");
    } else {
      notes.push("Marktprijzen konden niet opgehaald worden; advies enkel op basis van zon. Probeer later opnieuw, of kies in Instellingen een vast dag/nacht-tarief.");
    }
    const nowH = Math.floor(Date.now() / 3600000);
    if (spot.size && !spot.has(nowH)) notes.push("De prijsgegevens zijn verouderd; het advies voor nu is enkel op zon gebaseerd. Ze worden elk uur bijgewerkt.");
  }
  writeCache(cache);
  return { spot, irr, notes };
}

function fmtHour(h) {
  const d = new Date(h * 3600000);
  return String(d.getHours()).padStart(2, "0") + ":00";
}
function fmtDay(h) {
  const d = new Date(h * 3600000), n = new Date();
  const dayDiff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
  if (dayDiff === 0) return "vandaag";
  if (dayDiff === 1) return "morgen";
  return d.toLocaleDateString("nl-BE", { weekday: "long" });
}
const c1 = (v) => (v === null || v === undefined ? "–" : v.toFixed(1).replace(".", ","));
const LABEL = { good: "Goed", ok: "Matig", bad: "Slecht" };

async function refresh() {
  $("refresh").disabled = true;
  try {
    const { spot, irr, notes } = await loadData();
    const now = Math.floor(Date.now() / 3600000);
    const hours = buildHours(spot, irr, settings, now, 48);
    rate(hours, settings);
    state = { hours, nowHour: now, windows: bestWindows(hours, 2, 3, now) };
    const nt = $("notice");
    nt.hidden = notes.length === 0;
    nt.textContent = notes.join(" ");
    $("updated").textContent = "Bijgewerkt " + new Date().toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
    render();
  } finally { $("refresh").disabled = false; }
}

function render() {
  renderHero(); renderBest(); renderChart(); renderTable();
}

function renderHero() {
  const cur = state.hours.find((x) => x.h === state.nowHour);
  const hero = $("hero");
  hero.className = "hero state-" + (cur ? cur.rating : "unknown");
  if (!cur) {
    $("hero-verdict").textContent = "Geen gegevens";
    $("hero-reason").textContent = "Er zijn geen data beschikbaar voor dit uur.";
    return;
  }
  const verdicts = { good: "Goed moment", ok: "Matig moment", bad: "Liever wachten" };
  $("hero-verdict").textContent = verdicts[cur.rating];
  let reason = cur.reason;
  if (cur.rating !== "good") {
    const next = state.windows.find((w) => w.start > state.nowHour);
    if (next) reason += " Beter vanaf " + fmtHour(next.start) + " (" + fmtDay(next.start) + ").";
  }
  $("hero-reason").textContent = reason;
  $("st-price").textContent = cur.price === null ? "–" : c1(cur.price) + " c/kWh";
  $("st-solar").textContent = cur.solar === null ? "–" : c1(cur.solar) + " kW";
  $("st-cover").textContent = Math.round(cur.cover * 100) + " %";
  $("st-bat").textContent = Math.round(cur.soc * 100) + " % (" + c1(cur.socKwh) + " kWh)";
}

function renderBest() {
  const el = $("best");
  el.textContent = "";
  if (!state.windows.length) {
    el.textContent = "Geen vergelijkbare gegevens voor de komende uren.";
    return;
  }
  const ranked = [...state.windows].sort((a, b) => a.avg - b.avg);
  for (const w of state.windows) {
    const div = document.createElement("div");
    div.className = "win" + (w === ranked[0] ? " top" : "");
    const t = document.createElement("strong");
    t.textContent = fmtDay(w.start) + " " + fmtHour(w.start) + " – " + fmtHour(w.start + w.len);
    const d = document.createElement("span");
    d.className = "muted";
    d.textContent = "gem. " + c1(w.avg) + " c/kWh effectief · zon " + c1(w.solar) + " kW";
    div.append(t, d);
    el.append(div);
  }
}

const NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs, text) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderChart() {
  const root = $("chart");
  root.textContent = "";
  const hs = state.hours;
  if (!hs.length) return;
  const W = 960, H = 280, L = 40, R = 40, T = 12, B = 30;
  root.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const prices = hs.map((x) => x.price).filter((v) => v !== null);
  const maxP = Math.max(10, ...prices);
  const minP = Math.min(0, ...prices);
  const maxS = Math.max(1, ...hs.map((x) => x.solar || 0));
  const y = (v) => T + (H - T - B) * (1 - (v - minP) / (maxP - minP));
  const ys = (v) => T + (H - T - B) * (1 - v / maxS);
  const slot = (W - L - R) / hs.length;

  for (let i = 0; i <= 4; i++) {
    const v = minP + (maxP - minP) * i / 4;
    root.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }));
    root.append(svg("text", { x: L - 6, y: y(v) + 4, class: "axis", "text-anchor": "end" }, v.toFixed(0)));
    root.append(svg("text", { x: W - R + 6, y: ys(maxS * i / 4) + 4, class: "axis solar-axis" }, (maxS * i / 4).toFixed(1)));
  }
  root.append(svg("text", { x: L - 6, y: 9, class: "axis", "text-anchor": "end" }, "c/kWh"));

  hs.forEach((x, i) => {
    const px = L + i * slot;
    if (x.price !== null) {
      const top = y(Math.max(0, x.price)), bot = y(Math.min(0, x.price));
      const bar = svg("rect", { x: px + 1, y: top, width: Math.max(1, slot - 2), height: Math.max(1, bot - top), class: "bar " + x.rating });
      root.append(bar);
    }
    const hit = svg("rect", { x: px, y: T, width: slot, height: H - T - B, class: "hit", "data-i": i });
    hit.addEventListener("click", () => selectHour(i));
    root.append(hit);
    if (new Date(x.h * 3600000).getHours() % 6 === 0) {
      root.append(svg("text", { x: px + slot / 2, y: H - 10, class: "axis", "text-anchor": "middle" }, fmtHour(x.h)));
    }
    if (new Date(x.h * 3600000).getHours() === 0) {
      root.append(svg("line", { x1: px, x2: px, y1: T, y2: H - B, class: "day" }));
    }
  });

  const pts = hs.map((x, i) => x.solar === null ? null : [L + i * slot + slot / 2, ys(x.solar)]);
  let d = "", pen = false;
  for (const p of pts) {
    if (!p) { pen = false; continue; }
    d += (pen ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
    pen = true;
  }
  root.append(svg("path", { d, class: "solar-line" }));

  const i0 = hs.findIndex((x) => x.h === state.nowHour);
  if (i0 >= 0) root.append(svg("line", { x1: L + i0 * slot + slot / 2, x2: L + i0 * slot + slot / 2, y1: T, y2: H - B, class: "now" }));
}

function selectHour(i) {
  const x = state.hours[i];
  $("tip").textContent = fmtDay(x.h) + " " + fmtHour(x.h) + ": " + LABEL[x.rating] +
    " · prijs " + (x.price === null ? "onbekend" : c1(x.price) + " c/kWh") +
    " · zon " + (x.solar === null ? "onbekend" : c1(x.solar) + " kW") +
    " · batterij " + Math.round(x.soc * 100) + " %" +
    " (eigen stroom dekt " + Math.round(x.cover * 100) + " %) · " + x.reason;
}

function renderTable() {
  const tb = $("table").querySelector("tbody");
  tb.textContent = "";
  for (const x of state.hours) {
    const tr = document.createElement("tr");
    if (x.h === state.nowHour) tr.className = "current";
    const cells = [
      fmtDay(x.h).slice(0, 3) + " " + fmtHour(x.h),
      null,
      x.price === null ? "–" : c1(x.price),
      x.solar === null ? "–" : c1(x.solar),
      Math.round(x.soc * 100) + " %",
      x.eff === null ? "–" : c1(x.eff),
    ];
    cells.forEach((c, k) => {
      const td = document.createElement("td");
      if (k === 1) {
        const b = document.createElement("span");
        b.className = "badge " + x.rating;
        b.textContent = LABEL[x.rating];
        td.append(b);
      } else td.textContent = c;
      if (k >= 2) td.className = "num";
      tr.append(td);
    });
    tb.append(tr);
  }
}

/* Instellingen */
const dlg = $("settings"), form = $("settings-form");
function fillForm(s) {
  for (const el of form.elements) if (el.name && el.name in s) el.value = s[el.name];
}
function readForm() {
  const out = { ...settings };
  for (const el of form.elements) {
    if (!el.name) continue;
    out[el.name] = el.type === "number" ? parseFloat(el.value) : el.value;
    if (el.type === "number" && Number.isNaN(out[el.name])) out[el.name] = DEFAULTS[el.name];
  }
  return out;
}
$("open-settings").addEventListener("click", () => { fillForm(settings); dlg.showModal(); });
$("cancel").addEventListener("click", () => dlg.close());
$("reset").addEventListener("click", () => fillForm(DEFAULTS));
$("geo").addEventListener("click", () => {
  if (!navigator.geolocation) return alert("Locatie wordt niet ondersteund door deze browser.");
  navigator.geolocation.getCurrentPosition(
    (p) => { form.elements.lat.value = p.coords.latitude.toFixed(4); form.elements.lon.value = p.coords.longitude.toFixed(4); },
    () => alert("Locatie kon niet bepaald worden. Vul ze handmatig in."),
    { timeout: 10000 });
});
form.addEventListener("submit", () => {
  settings = readForm();
  saveSettings(settings);
  syncSoc();
  refresh();
});
$("refresh").addEventListener("click", refresh);

const socInput = $("soc");
function syncSoc() { socInput.value = settings.batSoc; $("soc-val").textContent = Math.round(settings.batSoc) + " %"; }
socInput.addEventListener("input", () => { $("soc-val").textContent = socInput.value + " %"; });
socInput.addEventListener("change", () => {
  settings.batSoc = parseFloat(socInput.value);
  saveSettings(settings);
  refresh();
});
syncSoc();

/* Start */
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 15 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
