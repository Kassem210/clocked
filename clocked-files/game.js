// Pure game logic: no Firebase, no DOM. Safe to test in Node.
import { PRACTICE } from "./practice.js";
import { GAME } from "./config.js";

export const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
export const shuffle = (a, r) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const hash = s => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

function cairo(t) {
  const p = {};
  for (const x of new Intl.DateTimeFormat("en-GB", { timeZone: GAME.timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(t)) p[x.type] = +x.value;
  const off = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t) / 60000) * 60000;
  return { y: p.year, m: p.month, d: p.day, off };
}

// Quiz times the admin set for specific days ({ "2026-12-01": "20:30" }), loaded from the database.
let OVR = {};
export const setOverrides = o => { OVR = o || {}; };
// Launch day ("2026-12-10"), set by an admin when the waitlist is full. Until then the game counts days from GAME.launch, for admin testing.
let LAUNCH = null;
export const setLaunch = d => { LAUNCH = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null; };
export const launched = () => !!LAUNCH;

// Everything about one day's drop, computed the same way on every phone.
export function dayInfo(t = Date.now()) {
  const c = cairo(t);
  const key = `${c.y}-${String(c.m).padStart(2, "0")}-${String(c.d).padStart(2, "0")}`;
  const [ly, lm, ld] = LAUNCH ? LAUNCH.split("-").map(Number) : GAME.launch;
  const num = Math.round((Date.UTC(c.y, c.m - 1, c.d) - Date.UTC(ly, lm - 1, ld)) / 864e5) + 1;
  const fixed = OVR[key];
  const mins = typeof fixed === "string" && /^\d{2}:\d{2}$/.test(fixed) ? +fixed.slice(0, 2) * 60 + +fixed.slice(3)
    : GAME.earliest + hash("drop" + key) % (GAME.latest - GAME.earliest + 1);
  const drop = Date.UTC(c.y, c.m - 1, c.d) + mins * 60000 - c.off;
  return { key, num, drop, close: drop + GAME.windowMinutes * 60000 };
}

export const clock = ts => new Intl.DateTimeFormat("en-GB", { timeZone: GAME.timezone, hour: "2-digit", minute: "2-digit" }).format(ts);
export const fmt = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

export function practiceSet() {
  const r = rng(Date.now() % 1e9);
  return shuffle(PRACTICE, r).slice(0, GAME.questions).map(q => ({ q: q[0], a: q[1], opts: shuffle(q.slice(1), r) }));
}

// Points for one play: 10 per correct answer, +20 for playing on time, +50 for a perfect round. Max 270.
export const pointsFor = (score, late) => score * 10 + (late ? 0 : 20) + (score === GAME.questions ? 50 : 0);

// Tiers are units of time. Total points only ever go up.
export const TIERS = [
  { name: "Second", min: 0 },
  { name: "Minute", min: 250 },
  { name: "Hour", min: 750 },
  { name: "Day", min: 1500 },
  { name: "Week", min: 3000 },
  { name: "Month", min: 6000 },
  { name: "Year", min: 12000 },
  { name: "Century", min: 25000 }
];
export function tierFor(points = 0) {
  let i = 0;
  while (i + 1 < TIERS.length && points >= TIERS[i + 1].min) i++;
  const next = TIERS[i + 1] || null;
  const progress = next ? (points - TIERS[i].min) / (next.min - TIERS[i].min) : 1;
  return { ...TIERS[i], index: i, next, progress };
}
