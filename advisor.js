"use strict";
/* Pure berekeningen, zonder DOM. Ook bruikbaar in Node voor tests. */

const DEFAULTS = {
  lat: 51.0671, lon: 4.4584, // Walem (Mechelen)
  kwp: 5, pr: 85, tilt: 35, azimuth: 90, // azimuth: 0 = zuid, 90 = west
  // Ecopower Dynamische Burgerstroom: afname = 1,02 x EPEX + 1,892 c; injectie = 0,98 x EPEX - 1,4 c
  priceMode: "dynamic", zone: "BE", vat: 6,
  spotFactor: 1.02, markup: 1.892, netCost: 9,
  feedFactor: 0.98, feedOffset: 1.4,
  feedin: 4, // enkel bij vast tarief
  fixedDay: 35, fixedNight: 28, nightFrom: 22, nightTo: 6,
  load: 2,
  batUnits: 3, batKwh: 2, batKw: 0.8, batEff: 90, batMin: 10, batSoc: 50,
  gridCharge: "yes", baseLoad: 0.4,
};

const HOUR = 3600;

/** Gemiddelde van items per uur (unix-uur) -> Map<uurIndex, waarde>. Werkt voor kwartier- en uurdata. */
function toHourly(unixSeconds, values) {
  const sums = new Map();
  for (let i = 0; i < unixSeconds.length; i++) {
    const v = values[i];
    if (v === null || v === undefined || Number.isNaN(v)) continue;
    const h = Math.floor(unixSeconds[i] / HOUR);
    const s = sums.get(h) || { sum: 0, n: 0 };
    s.sum += v; s.n += 1;
    sums.set(h, s);
  }
  const out = new Map();
  for (const [h, s] of sums) out.set(h, s.sum / s.n);
  return out;
}

/** Energy-Charts geeft EUR/MWh; resultaat in c/kWh (spot, excl. alles). */
function parseSpot(json) {
  if (!json || !Array.isArray(json.unix_seconds) || !Array.isArray(json.price)) return new Map();
  const perHour = toHourly(json.unix_seconds, json.price);
  const out = new Map();
  for (const [h, eurMwh] of perHour) out.set(h, eurMwh / 10);
  return out;
}

/** Open-Meteo (timezone=GMT) -> Map<uurIndex, W/m2 op hellend vlak>. */
function parseIrradiance(json) {
  const t = json && json.hourly && json.hourly.time;
  const g = json && json.hourly && json.hourly.global_tilted_irradiance;
  if (!t || !g) return new Map();
  const secs = t.map((s) => Date.parse(s + "Z") / 1000);
  return toHourly(secs, g);
}

function solarKw(wm2, s) {
  return Math.max(0, (s.kwp * (wm2 / 1000) * (s.pr / 100)));
}

function localHour(hourIdx) {
  return new Date(hourIdx * HOUR * 1000).getHours();
}

function fixedPrice(hourIdx, s) {
  const h = localHour(hourIdx);
  const night = s.nightFrom > s.nightTo
    ? (h >= s.nightFrom || h < s.nightTo)
    : (h >= s.nightFrom && h < s.nightTo);
  return night ? s.fixedNight : s.fixedDay;
}

/** Verkoopprijs voor de gebruiker in c/kWh (incl. BTW). */
function gridPrice(spotCents, s) {
  return (s.spotFactor * spotCents + s.markup + s.netCost) * (1 + s.vat / 100);
}

/** Terugleververgoeding in c/kWh; kan negatief zijn bij lage beursprijzen. */
function feedInPrice(spotCents, s) {
  return s.feedFactor * spotCents - s.feedOffset;
}

function batteryParams(s) {
  const cap = Math.max(0, s.batUnits * s.batKwh);
  return {
    cap,
    pMax: Math.max(0, s.batUnits * s.batKw),
    min: cap * Math.min(1, Math.max(0, s.batMin / 100)),
    half: Math.sqrt(Math.min(1, Math.max(0.01, s.batEff / 100))), // rendement per richting
  };
}

/**
 * Bouwt de uurlijst. Per uur: prijs (c/kWh | null), zon (kW), batterijlading en de
 * effectieve kost voor een toestel van `load` kW. Die kost mengt de goedkoopste bronnen:
 * zonne-overschot (kost = misgelopen opbrengst), batterij (kost = waarde van opgeslagen
 * stroom) en het net (kost = stroomprijs).
 *
 * De batterij wordt uur per uur gesimuleerd vanaf de ingestelde lading, zonder het toestel zelf:
 * overschot van de zon laadt op, tekort van het huis ontlaadt, en (optioneel) laadt ze van het
 * net bij de goedkoopste uren als er later duurdere uren volgen.
 */
function buildHours(spot, irr, s, fromHour, count) {
  const raw = [];
  for (let h = fromHour; h < fromHour + count; h++) {
    let price = null, fin = s.feedin;
    if (s.priceMode === "fixed") price = fixedPrice(h, s);
    else if (spot.has(h)) { price = gridPrice(spot.get(h), s); fin = feedInPrice(spot.get(h), s); }
    const w = irr.get(h);
    const solar = w === undefined ? null : solarKw(w, s);
    if (price === null && solar === null) continue;
    raw.push({ h, price, solar, fin });
  }

  const b = batteryParams(s);
  const prices = raw.map((x) => x.price).filter((p) => p !== null);
  const sorted = [...prices].sort((a, c) => a - c);
  const lowPrice = sorted.length ? sorted[Math.floor(0.33 * (sorted.length - 1))] : null;
  const avgPrice = prices.length ? prices.reduce((a, c) => a + c, 0) / prices.length : s.feedin;
  const avgFin = raw.length ? raw.reduce((a, x) => a + x.fin, 0) / raw.length : s.feedin;
  // Opgeslagen stroom bespaart later gemiddeld dit, nooit minder dan terugleveren.
  const batValue = Math.max(avgFin, avgPrice);

  let soc = Math.min(b.cap, Math.max(0, b.cap * (s.batSoc / 100)));
  const hours = [];
  raw.forEach((x, i) => {
    const solar = x.solar === null ? 0 : x.solar;
    const net = solar - s.baseLoad;
    const socStart = soc;
    let charged = 0, discharged = 0;

    if (net > 0) {
      charged = Math.min(net, b.pMax, (b.cap - soc) / b.half);
      soc += charged * b.half;
    } else if (net < 0) {
      discharged = Math.min(-net, b.pMax, Math.max(0, soc - b.min) * b.half);
      soc -= discharged / b.half;
    }
    if (s.gridCharge === "yes" && x.price !== null && lowPrice !== null && x.price <= lowPrice && soc < b.cap) {
      const laterMax = Math.max(0, ...raw.slice(i + 1).map((y) => (y.price === null ? 0 : y.price)));
      if (laterMax * b.half * b.half > x.price) {
        const extra = Math.min(b.pMax - charged, (b.cap - soc) / b.half);
        if (extra > 0) { soc += extra * b.half; charged += extra; }
      }
    }

    // Bronnen voor het toestel, goedkoopste eerst.
    const sources = [];
    const surplus = Math.max(0, net);
    if (surplus > 0) {
      const room = b.cap - soc > 0.3;
      sources.push({ kind: "solar", kw: surplus, cost: Math.max(x.fin, room ? batValue * b.half * b.half : 0) });
    }
    const batKw = Math.min(Math.max(0, b.pMax - discharged), Math.max(0, soc - b.min) * b.half);
    if (batKw > 0) sources.push({ kind: "battery", kw: batKw, cost: batValue });
    sources.sort((a, c) => a.cost - c.cost);

    let left = s.load, ownCost = 0, own = 0, fromSolar = 0, fromBattery = 0;
    for (const src of sources) {
      if (left <= 0) break;
      if (x.price !== null && src.cost >= x.price) continue; // net is goedkoper
      const take = Math.min(left, src.kw);
      left -= take; own += take; ownCost += take * src.cost;
      if (src.kind === "solar") fromSolar += take; else fromBattery += take;
    }
    const gridKw = left;
    const eff = x.price === null
      ? (gridKw > 1e-9 ? null : ownCost / s.load)
      : (ownCost + gridKw * x.price) / s.load;

    hours.push({
      h: x.h, price: x.price, feedin: x.fin, solar: x.solar,
      cover: own / s.load, coverSolar: fromSolar / s.load, coverBattery: fromBattery / s.load,
      soc: b.cap > 0 ? soc / b.cap : 0, socKwh: soc, socStart,
      eff,
    });
  });
  return hours;
}

/** Voegt `rating` (good|ok|bad) en `reason` toe, relatief t.o.v. de zichtbare periode. */
function rate(hours, s) {
  const effs = hours.map((x) => x.eff).filter((v) => v !== null).sort((a, b) => a - b);
  const q = (p) => effs.length ? effs[Math.min(effs.length - 1, Math.floor(p * (effs.length - 1)))] : null;
  const lo = q(0.33), hi = q(0.67);

  for (const x of hours) {
    if (x.eff === null) {
      // Geen prijs: enkel zon beoordelen
      x.rating = x.cover >= 0.8 ? "good" : x.cover >= 0.4 ? "ok" : "bad";
      x.reason = x.cover >= 0.8 ? "Je zonnepanelen dekken het verbruik." : "Geen prijsdata; beoordeeld op zon.";
      continue;
    }
    if (x.price !== null && x.price <= 0) {
      x.rating = "good"; x.reason = "Negatieve of nulprijs: stroom verbruiken levert geld op."; continue;
    }
    if (x.coverSolar >= 0.8) {
      x.rating = "good"; x.reason = "Je zonnepanelen leveren (bijna) alle stroom."; continue;
    }
    const spread = hi - lo;
    if (effs.length < 3 || spread < 0.5) {
      x.rating = "ok"; x.reason = "Weinig verschil in de komende uren."; continue;
    }
    if (x.eff <= lo) {
      x.rating = "good";
      x.reason = x.coverSolar >= 0.3 ? "Lage prijs, deels eigen zonnestroom."
        : x.coverBattery >= 0.3 ? "Lage prijs, deels uit je batterij." : "Lage stroomprijs.";
    } else if (x.eff >= hi) {
      x.rating = "bad";
      x.reason = x.cover < 0.1 ? "Dure stroom en weinig eigen zon of batterij." : "Relatief dure stroom.";
    } else {
      x.rating = "ok"; x.reason = "Gemiddelde prijs.";
    }
  }
  return { lo, hi };
}

/** Beste aaneengesloten blokken van `len` uur (laagste gemiddelde eff. kost), beste eerst, niet-overlappend. */
function bestWindows(hours, len, max, nowHour) {
  const cands = [];
  for (let i = 0; i + len <= hours.length; i++) {
    const w = hours.slice(i, i + len);
    if (w[0].h < nowHour) continue;
    if (w.some((x, k) => x.eff === null || x.h !== w[0].h + k)) continue;
    const avg = w.reduce((a, x) => a + x.eff, 0) / len;
    cands.push({ start: w[0].h, len, avg, solar: w.reduce((a, x) => a + (x.solar || 0), 0) / len });
  }
  cands.sort((a, b) => a.avg - b.avg);
  const picked = [];
  for (const c of cands) {
    if (picked.every((p) => c.start >= p.start + p.len || c.start + c.len <= p.start)) picked.push(c);
    if (picked.length >= max) break;
  }
  return picked.sort((a, b) => a.start - b.start);
}

if (typeof module !== "undefined") {
  module.exports = { DEFAULTS, toHourly, parseSpot, parseIrradiance, solarKw, gridPrice, feedInPrice, fixedPrice, buildHours, rate, bestWindows };
}
