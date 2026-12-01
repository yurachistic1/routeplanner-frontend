// What the ground is like along a route (2026-11-30, the user: above all,
// how much is unpaved, not even gravel, so may wash out and get muddy;
// ROADMAP "Surface and mud"). The backend says, from the map: loops and
// legs come with it, and a line from elsewhere (a GPX file, a favourite
// saved before) is matched to the ways by POST /surface.
//
// A surface, as the app keeps it: { spans: [[from, to, ground], ...],
// runs of the route's points, end to end; and the metres on each ground:
// unknown, paved, firm, soft, probablySoft }. Grounds: 0 unknown (a path
// in a town or park with no surface given, or off the ways), 1 paved, 2
// firm (gravel, compacted), 3 soft (earth, grass, mud, sand), 4 probably
// soft (a countryside path with no surface given).
//
// Shown (UI.md "Surface"): a bar along the bottom of the elevation chart
// (js/profile.js draws it), the km of each kind under it, two by two on
// phones and listed on laptops, with "?" for what the kinds mean; soft
// ground dashed on the map.

import { LEGS_BASE } from "./api.js";
import { segLength } from "./geometry.js";
import { encodeLine } from "./polyline.js";
import { fitCard } from "./ui.js";

export const KINDS = ["unknown", "paved", "firm", "soft", "probablySoft"];
export const isSoft = (g) => g === 3 || g === 4;
// soft ground, including probably soft: the mud number
export const softMetres = (s) => (s?.soft ?? 0) + (s?.probablySoft ?? 0);

// A surface from the backend's answer, or null where nothing is known
// (no spans: off the map).
export function fromApi(s) {
  if (!s || !Array.isArray(s.spans) || !s.spans.length) return null;
  const out = { spans: s.spans.map(([a, b, g]) => [a, b, g]) };
  for (const k of KINDS) out[k] = Math.max(0, Math.round(s[k] ?? 0));
  return out;
}

// The metres on each ground of spans along points ([lon, lat]), measured
// here: for routes put together in the app (A to B's legs).
export function totalsOf(points, spans) {
  const out = { spans };
  for (const k of KINDS) out[k] = 0;
  for (const [a, b, g] of spans) {
    let m = 0;
    for (let i = a + 1; i <= b && i < points.length; i++) m += segLength(points[i - 1], points[i]);
    out[KINDS[g] ?? "unknown"] += m;
  }
  for (const k of KINDS) out[k] = Math.round(out[k]);
  return out;
}

// The spans as runs along the route in metres, [{ from, to, ground }],
// scaled to total metres (the chart's length for the route, which is the
// backend's measure, a little off ours).
export function runsOf(points, spans, total) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + segLength(points[i - 1], points[i]));
  const k = cum.at(-1) > 0 ? total / cum.at(-1) : 0;
  return spans.map(([a, b, g]) => ({ from: cum[Math.min(a, cum.length - 1)] * k, to: cum[Math.min(b, cum.length - 1)] * k, ground: g }));
}

// The surface of a route run the other way round (last: its last point's index).
export const reversed = (s, last) => s && { ...s, spans: s.spans.map(([a, b, g]) => [last - b, last - a, g]).reverse() };

// As favourites and shared links keep it: Firestore can't store lists of
// lists, so the spans flat, [from, to, ground, from, to, ground, ...].
export const pack = (s) => ({ spans: s.spans.flat(), ...Object.fromEntries(KINDS.map((k) => [k, Math.round(s[k] ?? 0)])) });
export function unpack(f) {
  if (!f || !Array.isArray(f.spans) || f.spans.length < 3) return null;
  const spans = [];
  for (let i = 0; i + 2 < f.spans.length; i += 3) spans.push([f.spans[i], f.spans[i + 1], f.spans[i + 2]]);
  return { spans, ...Object.fromEntries(KINDS.map((k) => [k, f[k] ?? 0])) };
}

// The surface along points ([lon, lat]) from POST /surface, or null:
// nothing known there (off the map), or no answer. The same line isn't
// asked about twice while the page is open (favourites saved before
// surfaces were, opened again).
const asked = new Map(); // encoded line -> promise of a surface
const ASKED_KEEP = 30;
export function surfaceAlong(points) {
  const line = encodeLine(points); // [lon, lat], as it takes them
  if (asked.has(line)) return asked.get(line);
  const p = (async () => {
    try {
      const res = await fetch(`${LEGS_BASE}/surface`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ line }) });
      if (!res.ok) return null;
      return fromApi(await res.json());
    } catch {
      return null;
    }
  })();
  asked.set(line, p);
  p.then((s) => { if (!s) asked.delete(line); }); // no answer: asked again next time
  if (asked.size > ASKED_KEEP) asked.delete(asked.keys().next().value);
  return p;
}

// ----- shown -----
const LABEL = { soft: "Soft", firm: "Firm", paved: "Paved", unknown: "Unknown" };
const SHOWN = ["soft", "firm", "paved", "unknown"];
const km = (m) => (m / 1000).toFixed(1);

// Fills el (a .surface, see index.html) with surface s: the km of each kind
// (soft and paved always; firm and unknown from 50 m), and a bar of its own
// when there's no chart to draw it along (bar: the runs, or null). Hidden
// without a surface; pending shows a line saying it's being looked up.
export function renderSurface(el, s, { bar = null, pending = false } = {}) {
  if (!el) return;
  el.hidden = !s && !pending;
  el.classList.toggle("pending", !s && pending);
  const list = el.querySelector(".surface-kinds");
  const own = el.querySelector(".surface-bar");
  if (!s) {
    list.innerHTML = pending ? `<li class="surface-wait">Looking up the surface…</li>` : "";
    if (own) own.innerHTML = "";
    return;
  }
  const soft = softMetres(s);
  list.innerHTML = SHOWN.filter((k) => k === "soft" || k === "paved" || s[k] >= 50).map((k) => {
    const m = k === "soft" ? soft : s[k];
    const sub = k === "soft" && s.probablySoft >= 50 ? `<span class="sub"><i class="sw sw-probable" aria-hidden="true"></i>${km(s.probablySoft)} km of it probably</span>` : "";
    return `<li><i class="sw sw-${k}" aria-hidden="true"></i><b>${LABEL[k]}<span class="long">${k === "soft" ? " ground" : ""}</span></b>` +
      `<span class="km">${km(m)}<small> km</small></span>${sub}</li>`;
  }).join("");
  if (own) {
    const total = bar?.length ? bar.at(-1).to : 0;
    own.hidden = !total;
    own.innerHTML = total ? bar.map((r) => `<i class="g${r.ground}" style="width:${((100 * (r.to - r.from)) / total).toFixed(3)}%"></i>`).join("") : "";
  }
}

// The "?" beside the kinds opens a few lines on what they mean (UI.md
// "Help note"), over the map like A to B's; another tap, a tap elsewhere or
// Esc closes it. Once per button: A to B and Edit, two copies of one mode,
// share a panel, and each attaching it made a tap open it and shut it
// again at once (2026-11-30).
const attached = new WeakMap(); // button -> its show(on)
export function attachSurfaceHelp(btn, card) {
  if (!btn || !card) return () => {};
  if (attached.has(btn)) return attached.get(btn);
  const show = (on) => {
    card.hidden = !on;
    btn.setAttribute("aria-expanded", on);
    fitCard(card);
  };
  btn.addEventListener("click", () => show(card.hidden));
  document.addEventListener("pointerdown", (e) => {
    if (!card.hidden && !card.contains(e.target) && !btn.contains(e.target)) show(false);
  }, true);
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !card.hidden) show(false); });
  attached.set(btn, show);
  return show;
}
