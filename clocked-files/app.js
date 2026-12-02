import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, initializeAuth, indexedDBLocalPersistence, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut, signInWithCredential, OAuthProvider } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, deleteDoc, collection, query, where, orderBy, limit, getDocs, writeBatch, updateDoc, increment, serverTimestamp, onSnapshot, runTransaction, deleteField } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getMessaging, getToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import { firebaseConfig, vapidKey, GAME, API } from "./config.js";
import * as CONFIG from "./config.js";
const ADMINS = CONFIG.ADMINS || [CONFIG.ADMIN];
import { dayInfo, clock, fmt, practiceSet, tierFor, TIERS, setOverrides, setLaunch, launched } from "./game.js";
import { createGlobe, countryNames } from "./globe.js";

const fb = initializeApp(firebaseConfig);
// Inside the iPhone app (Capacitor) the web sign-in pop-ups don't work, so auth starts without them.
const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const auth = NATIVE ? initializeAuth(fb, { persistence: indexedDBLocalPersistence }) : getAuth(fb);
const db = getFirestore(fb);

const $ = s => document.querySelector(s);
const app = $("#app");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeImg = u => typeof u === "string" && u.startsWith("data:image/") ? u : "";
const pair = (a, b) => a < b ? `${a}_${b}` : `${b}_${a}`;
const NQ = GAME.questions;

const S = { uid: null, me: null, friends: [], people: {}, requestsIn: [], requestsOut: [], tab: "today", board: "friends", busy: false, unsub: [], view: [] };
let ticker = null, globe = null;

/* ---------- small helpers ---------- */
function avatar(p, big) {
  const img = safeImg(p?.avatar);
  const ini = esc((p?.name || "?").trim().charAt(0).toUpperCase());
  return `<span class="av${big ? " big" : ""}">${img ? `<img src="${img}" alt="">` : ini}</span>`;
}
const isOG = p => Number.isInteger(p?.num) && p.num >= 1 && p.num <= 100;
const og = p => isOG(p) ? `<span class="og" role="button" tabindex="0" data-num="${p.num}" data-name="${esc(p.name || "")}" aria-label="OG badge, player number ${p.num}">OG</span>` : "";
/* Tapping an OG badge anywhere opens a sheet about it (and doesn't open the row behind it). */
function ogSheet(num, name) {
  document.querySelector(".sheet-wrap")?.remove();
  const mine = num === S.me?.num;
  const w = document.createElement("div"); w.className = "sheet-wrap";
  w.innerHTML = `<div class="sheet-bg"></div><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="ogT">
    <div class="grab"></div><div class="ogbig"><span>OG</span></div>
    <h2 id="ogT">${mine ? "You\u2019re an OG" : "OG"}</h2>
    <p class="lead">${mine ? "You" : name ? esc(name) : "This player"} joined Clocked as player <b>#${num}</b>, one of the first 100 players. The badge is permanent.</p>
    <div class="ogmeter"><span id="ogBar" style="width:0%"></span></div><p class="sub" id="ogLeft">&nbsp;</p>
    <button class="btn primary" id="ogDone">Done</button></div>`;
  document.body.appendChild(w);
  requestAnimationFrame(() => w.classList.add("in"));
  const close = () => { w.classList.remove("in"); setTimeout(() => w.remove(), 380); document.removeEventListener("keydown", esc_); };
  const esc_ = e => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", esc_);
  w.querySelector(".sheet-bg").onclick = close; w.querySelector("#ogDone").onclick = close;
  w.querySelector("#ogDone").focus({ preventScroll: true });
  let y0 = null; const sh = w.querySelector(".sheet");
  sh.addEventListener("touchstart", e => { y0 = e.touches[0].clientY; sh.style.transition = "none"; }, { passive: true });
  sh.addEventListener("touchmove", e => { if (y0 == null) return; const dy = Math.max(0, e.touches[0].clientY - y0); sh.style.transform = `translateY(${dy}px)`; }, { passive: true });
  sh.addEventListener("touchend", e => { if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; y0 = null; sh.style.transition = ""; sh.style.transform = ""; if (dy > 90) close(); });
  getDoc(doc(db, "meta", "stats")).then(st => {
    const taken = Math.min(100, st.exists() ? st.data().users || 0 : 0);
    const bar = w.querySelector("#ogBar"), left = w.querySelector("#ogLeft"); if (!bar) return;
    bar.style.width = taken + "%";
    left.textContent = taken >= 100 ? "All 100 OG spots are taken" : `${taken} of 100 OG spots taken \u00b7 ${100 - taken} left`;
  }).catch(() => {});
}
const ogHit = e => { const b = e.target.closest?.(".og[data-num]"); if (!b) return false; e.preventDefault(); e.stopPropagation(); ogSheet(+b.dataset.num, b.dataset.name); return true; };
document.addEventListener("click", ogHit, true);
document.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".og[data-num]")) ogHit(e); }, true);
let claiming = false;
async function claimNumber() {
  if (claiming) return; claiming = true;
  const stats = doc(db, "meta", "stats"), mine = doc(db, "users", S.uid);
  try {
    await runTransaction(db, async tx => {
      const st = await tx.get(stats), u = await tx.get(mine);
      if (!u.exists() || u.data().num != null) return;
      const n = (st.exists() ? st.data().users : 0) + 1;
      tx.set(stats, { users: n });
      tx.update(mine, { num: n });
    });
  } catch (e) {}
  claiming = false;
}
function shrink(file, size, square, mirror) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (square) { const m = Math.min(sw, sh); sx = (sw - m) / 2; sy = (sh - m) / 2; sw = sh = m; c.width = c.height = size; }
      else { const s = Math.min(1, size / Math.max(sw, sh)); c.width = Math.round(sw * s); c.height = Math.round(sh * s); }
      const x = c.getContext("2d");
      // Front-camera photos come out flipped compared with the preview; mirror them back.
      if (mirror) { x.translate(c.width, 0); x.scale(-1, 1); }
      x.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      res(c.toDataURL("image/jpeg", 0.72));
    };
    img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}
function pickFile(input) {
  return new Promise(res => { input.value = ""; input.onchange = () => res(input.files[0] || null); input.click(); });
}
async function loadPeople(uids) {
  const missing = uids.filter(u => !S.people[u]);
  await Promise.all(missing.map(async u => { const s = await getDoc(doc(db, "users", u)); if (s.exists()) S.people[u] = { uid: u, ...s.data() }; }));
}


/* ---------- push notifications ---------- */
const local = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} } };
let messaging = null;
async function pushState() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (ios && !installed) return "ios-install";
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !(await isSupported().catch(() => false))) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission === "granted" && local.get("clocked-token")) return "on";
  return "off";
}
async function enablePush(silent) {
  if (!silent && (await Notification.requestPermission()) !== "granted") return false;
  const reg = await navigator.serviceWorker.register("firebase-messaging-sw.js?config=" + encodeURIComponent(JSON.stringify(firebaseConfig)));
  messaging = messaging || getMessaging(fb);
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: reg });
  if (!token) return false;
  const old = local.get("clocked-token");
  if (old && old !== token) await deleteDoc(doc(db, "tokens", old)).catch(() => {});
  await setDoc(doc(db, "tokens", token), { uid: S.uid, at: serverTimestamp() });
  local.set("clocked-token", token);
  return true;
}
async function refreshPush() {
  try {
    if ((await pushState()) === "unsupported" || Notification.permission !== "granted") return;
    await enablePush(true);
    onMessage(messaging, () => { if (!S.busy && S.tab === "today") render(); });
  } catch (e) {}
}
async function pushBlock(el, offText) {
  const st = await pushState();
  const text = {
    off: offText || "Get notified when it opens",
    on: "",
    blocked: "Notifications are off in your browser settings",
    "ios-install": "Add Clocked to your Home Screen to get notified",
    unsupported: ""
  }[st];
  if (!el || !text) return;
  el.innerHTML = `<div class="push"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg><p>${text}</p>${st === "off" ? `<button class="btn primary small" id="pushOn">Turn on</button>` : ""}</div><p class="err" id="pushErr"></p>`;
  const b = el.querySelector("#pushOn");
  if (b) b.onclick = async () => {
    b.disabled = true;
    try { if (await enablePush(false)) { el.innerHTML = ""; onMessage(messaging, () => { if (!S.busy && S.tab === "today") render(); }); } else { b.disabled = false; pushBlock(el, offText); } }
    catch (e) { b.disabled = false; el.querySelector("#pushErr").textContent = "Couldn’t turn on notifications. Try again."; }
  };
}

/* ---------- auth and boot ---------- */
if (!NATIVE) getRedirectResult(auth).catch(() => {});
/* Sign-in inside the iPhone app: the native Google / Apple sheet gives a token, which signs in Firebase here. */
let FA_ = null;
const FA = () => {
  if (FA_) return FA_;
  const C = window.Capacitor; if (!C) return null;
  if (C.Plugins?.FirebaseAuthentication) FA_ = C.Plugins.FirebaseAuthentication;
  else if (C.registerPlugin) FA_ = C.registerPlugin("FirebaseAuthentication");
  else if (C.nativePromise) FA_ = new Proxy({}, { get: (_, m) => m === "then" ? undefined : (o = {}) => C.nativePromise("FirebaseAuthentication", m, o) });
  return FA_;
};
const APPLE_SIGNIN = NATIVE && !!CONFIG.APPLE_SIGNIN;
async function nativeSignIn(provider) {
  const fa = FA(); if (!fa) throw new Error("plugin");
  if (provider === "apple") {
    const r = await fa.signInWithApple({ skipNativeAuth: true });
    return signInWithCredential(auth, new OAuthProvider("apple.com").credential({ idToken: r.credential.idToken, rawNonce: r.credential.nonce }));
  }
  const st = m => { const e = document.querySelector("#e"); if (e) e.textContent = m; };
  st("Opening Google…");
  const r = await fa.signInWithGoogle({ skipNativeAuth: true });
  st("Signing in…");
  return signInWithCredential(auth, GoogleAuthProvider.credential(r.credential.idToken, r.credential.accessToken));
}
const doSignOut = () => { if (NATIVE) FA()?.signOut().catch(() => {}); return signOut(auth); };
{ const ref = new URLSearchParams(location.search).get("ref"); if (ref && /^[a-z0-9_]{3,20}$/i.test(ref)) { local.set("clocked-ref", ref.toLowerCase()); history.replaceState(null, "", location.pathname); } }
/* Waitlist: until an admin launches Clocked, everyone except the admins sees the coming-soon page. */
const gated = () => !launched() && !ADMINS.includes(S.uid);
let launchKnown = false;
onSnapshot(doc(db, "meta", "launch"), s => {
  const was = launched();
  setLaunch(s.exists() ? s.data().day1 : null); launchKnown = true;
  if (was === launched()) return;
  if (!S.uid) { if (S.screen === "signin") signIn(); }
  else if (!S.busy && S.me) render();
}, () => { launchKnown = true; });
onAuthStateChanged(auth, async user => {
  S.unsub.forEach(f => f()); S.unsub = [];
  if (!user) { S.uid = null; S.me = null; $("#tabs").classList.add("hidden"); return signIn(); }
  S.uid = user.uid; S.screen = null;
  const snap = await getDoc(doc(db, "users", user.uid));
  if (!snap.exists()) return setup(user);
  start();
});

function mountGlobe(el, setup) {
  if (globe) globe.destroy();
  globe = el ? createGlobe(el) : null;
  if (globe && setup) setup(globe);
}
const guessCountry = () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  const map = { "Africa/Cairo": "Egypt", "Europe/Berlin": "Germany", "Europe/London": "United Kingdom", "Asia/Dubai": "United Arab Emirates", "Asia/Riyadh": "Saudi Arabia", "America/New_York": "United States of America", "America/Chicago": "United States of America", "America/Los_Angeles": "United States of America", "Europe/Paris": "France", "Asia/Amman": "Jordan", "Asia/Beirut": "Lebanon", "Asia/Kuwait": "Kuwait", "Asia/Qatar": "Qatar" };
  return map[tz] || "";
};
async function countryPicker(el, current) {
  el.innerHTML = `<select id="ct" disabled><option>Loading countries…</option></select>`;
  try {
    const names = await countryNames(), pick = current || guessCountry();
    el.innerHTML = `<select id="ct"><option value="">Choose your country</option>${names.map(n => `<option${n === pick ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`;
  } catch (e) {
    el.innerHTML = `<input type="text" id="ct" maxlength="60" placeholder="Your country" value="${esc(current || guessCountry())}">`;
  }
}

const HOW = `<ul class="how">
    <li><b>Once a day</b><span>The quiz drops at a random time between 15:00 and 22:00. Everyone gets it at the same moment.</span></li>
    <li><b>20 questions, 60 seconds</b><span>Answer fast, then take a selfie with your score.</span></li>
    <li><b>Climb the rankings</b><span>Against your friends, your country, the world and your university.</span></li></ul>`;
const ogRow = `<div class="ogrow"><span class="ogbig small"><span>OG</span></span><div><b>The first 100 are OG</b><span>A gold badge on your profile with your player number, #1 to #100. It’s yours for good.</span></div></div>`;
function fillCount(root) {
  getDoc(doc(db, "meta", "stats")).then(st => {
    const n = st.exists() ? st.data().users || 0 : 0, el = root.querySelector("#wlN"); if (!el) return;
    el.textContent = Math.min(n, 999);
    root.querySelector("#wlBar").style.width = Math.min(100, n) + "%";
    root.querySelector("#wlLeft").textContent = n >= 100 ? "The waitlist is full. Launch is coming." : `${100 - n} more to go. Clocked opens when 100 people have joined.`;
  }).catch(() => {});
}
function signIn() {
  S.screen = "signin";
  $("#dayTag").textContent = launched() ? "" : "Coming soon";
  const soon = !launched();
  app.innerHTML = `<section class="hero space"><canvas class="globe" id="gl" aria-label="A rotating globe"></canvas></section>
  <div class="intro"><div class="wordmark">Clocked.</div><p>One quiz a day. Same moment for everyone.</p></div>
  ${soon ? `<section class="wl"><span class="pill">Coming soon</span><div class="wlnum"><b id="wlN">&nbsp;</b><span>of 100 joined</span></div><div class="ogmeter"><span id="wlBar" style="width:0%"></span></div><p class="sub" id="wlLeft">Clocked opens when 100 people have joined.</p></section>
  ${ogRow}${HOW}` : ""}
  <button class="btn primary" id="g">${soon ? "Join the waitlist" : "Continue with Google"}</button>${APPLE_SIGNIN ? `<button class="btn line" id="ap">Continue with Apple</button>` : ""}<p class="err" id="e"></p>`;
  if ($("#ap")) $("#ap").onclick = async () => {
    $("#e").textContent = "";
    try { await nativeSignIn("apple"); }
    catch (err) { console.error("sign-in", err?.code, err?.message || err); if (!/cancel/i.test(String(err?.message || err))) $("#e").textContent = "Sign-in failed. Please try again." + (err?.code ? ` (${err.code})` : ""); }
  };
  mountGlobe($("#gl"), g => g.showWorld());
  if (soon) fillCount(app);
  $("#g").onclick = async () => {
    if (NATIVE) {
      $("#e").textContent = "";
      try { await nativeSignIn("google"); }
      catch (err) { console.error("sign-in", err?.code, err?.message || err); if (!/cancel/i.test(String(err?.message || err))) $("#e").textContent = "Sign-in failed. Please try again." + (err?.code ? ` (${err.code})` : ""); }
      return;
    }
    const p = new GoogleAuthProvider();
    try { await signInWithPopup(auth, p); }
    catch (err) { if (/popup/.test(err.code || "")) signInWithRedirect(auth, p); else $("#e").textContent = "Sign-in failed. Please try again."; }
  };
}

function setup(user) {
  let photo = "";
  mountGlobe(null);
  app.innerHTML = `<h1>Create your profile</h1>
  <div style="margin-top:24px" class="row"><span id="pv">${avatar({ name: user.displayName }, true)}</span><button class="btn line small" id="ph">Add photo</button></div>
  <label for="nm">Name</label><input type="text" id="nm" maxlength="30" value="${esc(user.displayName || "")}">
  <label for="un">Username</label><input type="text" id="un" maxlength="20" autocapitalize="none" autocomplete="off" placeholder="username">
  <label for="ct">Country</label><div id="ctSlot"></div>
  <p class="err" id="e"></p><button class="btn primary" id="go">${launched() ? "Create profile" : "Join the waitlist"}</button>${local.get("clocked-ref") ? `<p class="sub center-t">Invited by @${esc(local.get("clocked-ref"))}</p>` : ""}`;
  countryPicker($("#ctSlot"), "");
  $("#ph").onclick = async () => { const f = await pickFile($("#pic")); if (!f) return; photo = await shrink(f, 256, true); $("#pv").innerHTML = avatar({ name: $("#nm").value, avatar: photo }, true); };
  $("#go").onclick = async () => {
    const name = $("#nm").value.trim(), un = $("#un").value.trim().toLowerCase(), country = ($("#ct")?.value || "").trim();
    if (!name) return $("#e").textContent = "Please add your name.";
    if (!/^[a-z0-9_]{3,20}$/.test(un)) return $("#e").textContent = "Usernames use 3–20 lowercase letters, numbers or _.";
    if (!country || country.startsWith("Loading")) return $("#e").textContent = "Please choose your country.";
    $("#go").disabled = true;
    if ((await getDoc(doc(db, "usernames", un))).exists()) { $("#go").disabled = false; return $("#e").textContent = "That username is taken."; }
    let refUid = null;
    const refName = local.get("clocked-ref");
    if (refName) { try { const r = await getDoc(doc(db, "usernames", refName)); if (r.exists() && r.data().uid !== user.uid) refUid = r.data().uid; } catch (e) {} }
    const b = writeBatch(db);
    b.set(doc(db, "usernames", un), { uid: user.uid });
    b.set(doc(db, "users", user.uid), { name, username: un, avatar: photo, country, points: 0, played: 0, createdAt: serverTimestamp() });
    if (refUid) b.set(doc(db, "referrals", user.uid), { by: refUid, claimed: false, at: serverTimestamp() });
    try {
      await b.commit(); local.set("clocked-ref", null);
      api("/hello").catch(() => {});
      if (refUid) setDoc(doc(db, "requests", `${user.uid}_${refUid}`), { from: user.uid, to: refUid, at: serverTimestamp() }).catch(() => {});
      start();
    }
    catch (err) { $("#go").disabled = false; $("#e").textContent = "Couldn’t save. That username may have just been taken."; }
  };
}

/* Invite rewards: +10 points for each friend who created an account with your link. Claimed one at a time. */
let claimingRefs = false;
async function claimRefs(pending) {
  if (claimingRefs || !pending.length) return; claimingRefs = true;
  for (const r of pending) {
    if ((S.me?.refs || 0) >= 50) break;
    const b = writeBatch(db);
    b.update(doc(db, "users", S.uid), { points: increment(10), refs: increment(1), lastRef: r.id });
    b.update(doc(db, "referrals", r.id), { claimed: true });
    try {
      await b.commit();
      S.me = { ...S.me, refs: (S.me?.refs || 0) + 1 };
      const who = (await getDoc(doc(db, "users", r.id)).catch(() => null))?.data();
      toast(`+10 points \u00b7 ${who?.name ? esc(who.name) + " joined with your invite" : "a friend joined with your invite"}`);
    } catch (e) { break; }
  }
  claimingRefs = false;
}
function toast(html, ms = 3200) {
  const t = document.createElement("div"); t.className = "toast"; t.innerHTML = html;
  document.body.appendChild(t); requestAnimationFrame(() => t.classList.add("in"));
  setTimeout(() => { t.classList.remove("in"); setTimeout(() => t.remove(), 400); }, ms);
}
function start() {
  $("#tabs").classList.remove("hidden");
  S.unsub.push(onSnapshot(doc(db, "meta", "schedule"), s => { setOverrides(s.exists() ? s.data() : {}); if (S.tab === "today" && !S.busy && !S.view.length) render(); }, () => {}));
  S.unsub.push(onSnapshot(query(collection(db, "referrals"), where("by", "==", S.uid), where("claimed", "==", false)), s => claimRefs(s.docs.map(d => ({ id: d.id })))));
  refreshPush();
  S.unsub.push(onSnapshot(doc(db, "users", S.uid), s => { S.me = { uid: S.uid, ...s.data() }; if (s.exists() && s.data().num == null) claimNumber(); S.people[S.uid] = S.me; if (!S.busy && (gated() || S.tab === "profile")) render(); }));
  S.unsub.push(onSnapshot(query(collection(db, "friendships"), where("members", "array-contains", S.uid)), async s => {
    S.friends = s.docs.map(d => d.data().members.find(m => m !== S.uid));
    await loadPeople(S.friends);
    if ((S.tab === "friends" || S.tab === "profile") && !S.busy && !S.view.length) render();
  }));
  S.unsub.push(onSnapshot(query(collection(db, "requests"), where("to", "==", S.uid)), async s => {
    S.requestsIn = s.docs.map(d => d.data().from);
    await loadPeople(S.requestsIn);
    $("#reqDot").classList.toggle("hidden", !S.requestsIn.length);
    if (S.tab === "friends" && !S.busy) render();
  }));
  S.unsub.push(onSnapshot(query(collection(db, "requests"), where("from", "==", S.uid)), async s => {
    S.requestsOut = s.docs.map(d => d.data().to);
    await loadPeople(S.requestsOut);
    if (S.tab === "friends" && !S.busy) render();
  }));
  render();
}

const TABS = ["today", "board", "friends", "profile"];
/* ---------- iOS-style page transitions ----------
   tab:  both pages move a full screen width (like swiping between pages)
   push: the new page slides in over the old one, which drifts left and dims
   pop:  the reverse; can be dragged from anywhere with a finger            */
const EASE = "cubic-bezier(.32,.72,0,1)";
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
let nav = null;
function pos(kind, dir, p, w) {
  if (kind === "tab") return [-dir * p * w, dir * (1 - p) * w, 0];
  if (kind === "push") return [-0.3 * w * p, w * (1 - p), p];
  return [w * p, -0.3 * w * (1 - p), 1 - p];
}
function navStart(kind, dir, apply) {
  if (nav) navDone(nav, true);
  const r = app.getBoundingClientRect(), w = window.innerWidth;
  const g = document.createElement("div");
  g.className = "ghost";
  while (app.firstChild) g.appendChild(app.firstChild);
  Object.assign(g.style, { top: r.top + "px", left: r.left + "px", width: r.width + "px", zIndex: kind === "pop" ? 4 : 2 });
  const dim = document.createElement("div"); dim.className = "dim";
  document.body.append(g, dim);
  g.classList.toggle("over", kind === "pop"); app.classList.toggle("over", kind === "push");
  dim.style.zIndex = kind === "pop" ? 3 : 2;
  const prev = { tab: S.tab, view: S.view.slice(), dir: app.dataset.dir };
  app.dataset.dir = "none";
  app.classList.add("moving"); app.style.zIndex = kind === "push" ? 4 : 1;
  apply();
  window.scrollTo(0, 0);
  nav = { g, dim, kind, dir, w, p: 0, prev };
  navSet(0);
  return nav;
}
function navSet(p) {
  const n = nav; if (!n) return;
  n.p = Math.max(0, Math.min(1, p));
  const [gx, ax, d] = pos(n.kind, n.dir, n.p, n.w);
  n.g.style.transform = `translate3d(${gx}px,0,0)`;
  app.style.transform = `translate3d(${ax}px,0,0)`;
  n.dim.style.opacity = n.kind === "tab" ? 0 : (0.35 * d).toFixed(3);
}
function navFinish(commit, velocity) {
  const n = nav; if (!n) return;
  const target = commit ? 1 : 0, dist = Math.abs(target - n.p) * n.w;
  const ms = reduced() ? 0 : Math.round(Math.min(520, Math.max(220, velocity ? dist / Math.max(Math.abs(velocity), 0.6) * 2.2 : 440)));
  const [gx, ax, d] = pos(n.kind, n.dir, target, n.w);
  for (const el of [n.g, app, n.dim]) el.style.transition = `transform ${ms}ms ${EASE}, opacity ${ms}ms ${EASE}`;
  n.g.style.transform = `translate3d(${gx}px,0,0)`;
  app.style.transform = `translate3d(${ax}px,0,0)`;
  n.dim.style.opacity = n.kind === "tab" ? 0 : (0.35 * d).toFixed(3);
  n.timer = setTimeout(() => navDone(n, commit), ms + 30);
}
function navDone(n, commit) {
  clearTimeout(n.timer);
  if (!commit) {
    S.tab = n.prev.tab; S.view = n.prev.view;
    app.innerHTML = ""; while (n.g.firstChild) app.appendChild(n.g.firstChild);
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === S.tab));
    if (S.tab === "board" || S.tab === "today") render();
  }
  n.g.remove(); n.dim.remove();
  app.classList.remove("moving", "over");
  app.style.transition = app.style.transform = app.style.zIndex = "";
  if (nav === n) nav = null;
}
function animateTo(kind, dir, apply) {
  if (reduced()) { apply(); window.scrollTo(0, 0); return; }
  navStart(kind, dir, apply);
  requestAnimationFrame(() => requestAnimationFrame(() => navFinish(true)));
}
/* Tabs fade through: the old page fades out, the new one fades in and settles, its parts appearing one after another. */
let fadeT = 0;
function fadeTo(apply) {
  if (nav) navDone(nav, true);
  if (reduced()) { apply(); window.scrollTo(0, 0); return; }
  const id = ++fadeT;
  app.style.transition = "opacity 110ms ease-out, transform 110ms ease-out";
  app.style.opacity = "0"; app.style.transform = "scale(.985)";
  setTimeout(() => {
    if (id !== fadeT) return;
    app.style.transition = "none";
    app.dataset.dir = "fade";
    apply(); window.scrollTo(0, 0);
    app.style.opacity = "1"; app.style.transform = "";
    setTimeout(() => { if (id === fadeT) app.dataset.dir = "none"; }, 700);
  }, 120);
}
function goTab(tab) {
  if (S.busy || !TABS.includes(tab)) return;
  if (tab === S.tab && !S.view.length) return window.scrollTo({ top: 0, behavior: "smooth" });
  S.tab = tab;
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === tab));
  fadeTo(() => { S.view = []; render(); });
}
document.querySelectorAll(".tab").forEach(t => t.onclick = () => goTab(t.dataset.tab));

/* Drag horizontally anywhere: the page follows the finger. */
let drag = null;
document.addEventListener("touchstart", e => {
  if (e.touches.length !== 1 || nav || S.busy || !S.uid || location.hash === "#host") return (drag = null);
  const t = e.touches[0], el = e.target;
  if (el.closest?.("input,select,textarea,.opts,.nosw")) return (drag = null);
  drag = { x: t.clientX, y: t.clientY, globe: !!el.closest?.(".hero.board"), lock: null, hist: [[t.clientX, performance.now()]] };
}, { passive: true });
document.addEventListener("touchmove", e => {
  if (!drag) return;
  const t = e.touches[0], dx = t.clientX - drag.x, dy = t.clientY - drag.y;
  drag.hist.push([t.clientX, performance.now()]); if (drag.hist.length > 6) drag.hist.shift();
  if (!drag.lock) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
    if (Math.abs(dy) >= Math.abs(dx)) { drag = null; return; }
    drag.lock = true;
    const dir = dx < 0 ? 1 : -1;
    if (drag.globe && S.tab === "board" && !S.view.length) { drag.seg = dir; return; }
    if (!S.view.length) { drag.flick = dir; return; }
    if (S.view.length) {
      if (dir > 0) { drag = null; return; }
      drag.dir = -1;
      navStart("pop", -1, () => { S.view.pop(); render(); });
    } else {
      drag.flick = dir; return;
    }
  }
  if (drag.seg || drag.flick) return;
  e.preventDefault();
  if (drag.edge) { app.style.transform = `translate3d(${dx / 4}px,0,0)`; return; }
  navSet(-dx * drag.dir / nav.w);
}, { passive: false });
const endDrag = () => {
  const d = drag; drag = null;
  if (!d || !d.lock) return;
  if (d.flick) {
    const [a, b] = [d.hist[0], d.hist[d.hist.length - 1]], dx = b[0] - d.x;
    if (Math.abs(dx) > 50) { const next = TABS[TABS.indexOf(S.tab) + d.flick]; if (next) goTab(next); }
    return;
  }
  if (d.seg) {
    const modes = ["friends", "country", "unis", "world"], next = modes[modes.indexOf(S.board) + d.seg];
    if (next) app.querySelector(`.seg-b[data-m="${next}"]`)?.click();
    return;
  }
  if (d.edge) { app.style.transition = `transform 380ms ${EASE}`; app.style.transform = ""; setTimeout(() => { app.style.transition = ""; }, 400); return; }
  if (!nav) return;
  const [a, b] = [d.hist[0], d.hist[d.hist.length - 1]];
  const v = (b[0] - a[0]) / Math.max(1, b[1] - a[1]) * -d.dir;
  navFinish(nav.p > 0.4 || (v > 0.35 && nav.p > 0.05), v);
};
document.addEventListener("touchend", endDrag, { passive: true });
document.addEventListener("touchcancel", endDrag, { passive: true });
addEventListener("hashchange", () => render());

function render() {
  clearInterval(ticker);
  if (S.uid && gated()) { $("#tabs").classList.add("hidden"); return waitlistPage(); }
  if (S.uid && !S.busy) $("#tabs").classList.remove("hidden");
  if (S.tab !== "board" || S.view.length) mountGlobe(null);
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === S.tab));
  const D = dayInfo();
  $("#dayTag").textContent = D.num >= 1 ? `Day ${D.num}` : "Starts tomorrow";
  if (location.hash === "#host") return host();
  if (S.view.length) return userPage(S.view[S.view.length - 1]);
  if (S.tab === "board") return boardTab();
  if (S.tab === "friends") return friendsTab();
  if (S.tab === "profile") return profileTab();
  return todayTab();
}

/* ---------- Waitlist (before launch) ---------- */
function waitlistPage() {
  mountGlobe(null);
  $("#dayTag").textContent = "Coming soon";
  const me = S.me; if (!me) { app.innerHTML = `<div class="skeleton" style="height:240px;margin-top:24px"></div>`; return; }
  const og = isOG(me);
  app.innerHTML = `<section class="phead">${avatar(me, true)}<h1>You’re on the list</h1><p class="handle">@${esc(me.username)}</p></section>
  <section class="card tiercard wlcard">${og ? `<span class="ogbig small"><span>OG</span></span><h2>Player #${me.num}</h2><p>You’re one of the first 100. Your OG badge is waiting on your profile, and it’s yours for good.</p>`
    : me.num ? `<h2>Player #${me.num}</h2><p>You’re in. All 100 OG spots were taken before you joined.</p>` : `<h2>Saving your spot…</h2><p>&nbsp;</p>`}</section>
  <section class="wl"><div class="wlnum"><b id="wlN">&nbsp;</b><span>of 100 joined</span></div><div class="ogmeter"><span id="wlBar" style="width:0%"></span></div><p class="sub" id="wlLeft">&nbsp;</p></section>
  <button class="btn primary" id="inv">Invite friends</button><p class="sub center-t">Every friend who joins brings launch closer, and you get 10 points for each one.</p>
  <div id="pushSlot"></div>
  <h2>How it works</h2>${HOW}
  <button class="btn line" id="out">Sign out</button>`;
  fillCount(app);
  $("#inv").onclick = invite;
  pushState().then(st => { const el = $("#pushSlot"); if (el && st !== "on") pushBlock(el, "Get notified the moment Clocked opens"); });
  $("#out").onclick = async () => {
    const t = local.get("clocked-token");
    if (t) { await deleteDoc(doc(db, "tokens", t)).catch(() => {}); local.set("clocked-token", null); }
    S.view = []; doSignOut();
  };
}

/* ---------- Today ---------- */
function clockFace() {
  const d = new Date(), h = d.getHours() % 12, m = d.getMinutes(), sec = d.getSeconds();
  const ticks = Array.from({ length: 12 }, (_, k) => `<line x1="50" y1="8" x2="50" y2="${k % 3 ? 12 : 15}" transform="rotate(${k * 30} 50 50)"/>`).join("");
  return `<svg class="face" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46"/>${ticks}
  <line class="hh" x1="50" y1="50" x2="50" y2="28" style="--r:${h * 30 + m / 2}deg"/><line class="mh" x1="50" y1="50" x2="50" y2="17" style="--r:${m * 6 + sec / 10}deg"/><line class="sh" x1="50" y1="56" x2="50" y2="14" style="--r:${sec * 6}deg"/><circle cx="50" cy="50" r="2.6" class="hub"/></svg>`;
}
async function todayTab() {
  const D = dayInfo(), now = Date.now();
  if (D.num >= 1 && now >= D.drop) {
    const mine = await getDoc(doc(db, "days", D.key, "plays", S.uid));
    if (S.tab !== "today" || S.busy) return;
    if (mine.exists()) return results(D, mine.data());
  }
  if (D.num < 1 || now < D.drop) {
    app.innerHTML = `<section class="idle">${clockFace()}<h1>${D.num < 1 ? "Starts tomorrow" : "Not open yet"}</h1><p class="sub">${D.num < 1 ? "Tomorrow" : "Today"} · 15:00–22:00</p></section>
    <div id="pushSlot"></div>
    <button class="btn line" id="prac">Practice round</button>`;
    $("#prac").onclick = () => play(practiceSet(), null);
    pushBlock($("#pushSlot"));
    if (D.num >= 1) ticker = setInterval(() => { if (Date.now() >= D.drop && !S.busy && S.tab === "today") render(); }, 5000);
    return;
  }
  const late = now > D.close;
  app.innerHTML = (late
    ? `<section class="card status"><span class="pill muted">Opened at ${clock(D.drop)}</span><h1>Play late</h1></section>`
    : `<section class="card status live"><span class="pill">Open now</span><div class="count" id="cd">${fmt(D.close - now)}</div></section>`)
    + `<button class="btn primary" id="go">Start</button><p class="note center-t">${NQ} questions · ${GAME.seconds}s</p>`;
  $("#go").onclick = () => startDaily(D);
  if (!late) ticker = setInterval(() => { const l = D.close - Date.now(); if (l <= 0) return render(); const c = $("#cd"); if (c) c.textContent = fmt(l); }, 500);
}

/* The daily quiz comes from the Worker: it sends the questions without answers, keeps the clock and grades the result. */
async function api(path, body) {
  const tok = await auth.currentUser.getIdToken();
  const res = await fetch(API + path, { method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || "http " + res.status); e.code = data.error; throw e; }
  return data;
}
async function startDaily(D) {
  const b = $("#go"); if (b) { b.disabled = true; b.textContent = "Loading\u2026"; }
  try { const srv = await api("/start"); play(srv.qs, D, srv); }
  catch (e) {
    if (e.code === "played" || e.code === "closed") return render();
    if (b) { b.disabled = false; b.textContent = "Start"; }
    toast("Couldn\u2019t load the quiz. Check your connection.");
  }
}
function play(qs, D, srv) {
  clearInterval(ticker); S.busy = true;
  $("#tabs").classList.add("hidden"); window.scrollTo(0, 0);
  app.dataset.dir = "none"; app.classList.remove("sheet-in"); void app.offsetWidth; app.classList.add("sheet-in");
  setTimeout(() => app.classList.remove("sheet-in"), 700);
  const startedAt = Date.now() - (srv ? Math.max(0, srv.now - srv.startedAt) : 0), answers = Array(NQ).fill(null);
  let i = 0, lock = false, over = false;
  app.innerHTML = `<div class="qhead"><span id="qn"></span><span id="tl"></span></div><div class="bar"><span id="tb"></span></div><div class="q" id="qt"></div><div class="opts" id="op"></div>`;
  const show = () => {
    const q = qs[i]; $("#qn").textContent = `Question ${i + 1} of ${NQ}`; $("#qt").textContent = q.q;
    $("#op").innerHTML = q.opts.map((o, k) => `<button class="opt" data-k="${k}" style="animation-delay:${k * 40}ms"><i>${"ABCD"[k]}</i><span>${esc(o)}</span></button>`).join(""); lock = false;
  };
  $("#op").onclick = e => {
    const b = e.target.closest(".opt"); if (!b || lock || over) return; lock = true;
    if (D) { answers[i] = +b.dataset.k; b.classList.add("picked"); setTimeout(() => { if (over) return; i++; i < NQ ? show() : finish(); }, 200); return; }
    const q = qs[i], ok = q.opts[+b.dataset.k] === q.a; answers[i] = ok;
    b.classList.add(ok ? "right" : "wrong");
    if (!ok) $("#op").children[q.opts.indexOf(q.a)].classList.add("right");
    setTimeout(() => { if (over) return; i++; i < NQ ? show() : finish(); }, ok ? 260 : 650);
  };
  const tick = () => { const left = GAME.seconds - (Date.now() - startedAt) / 1000; $("#tb").style.width = Math.max(0, left / GAME.seconds * 100) + "%"; $("#tl").textContent = Math.max(0, Math.ceil(left)) + "s"; if (left <= 0) finish(); };
  const finish = async () => {
    if (over) return; over = true; clearInterval(ticker);
    if (!D) {
      const score = answers.filter(Boolean).length;
      return selfie({ score, practice: true, secs: +Math.min(GAME.seconds, (Date.now() - startedAt) / 1000).toFixed(1), grid: answers.map(a => a === null ? 0 : a ? 1 : 2) }, null);
    }
    app.innerHTML = `<div class="center">Checking your answers\u2026</div>`;
    const send = async () => {
      try {
        const r = await api("/submit", { day: srv.day, answers });
        if (r.already) { S.busy = false; return render(); }
        selfie(r, D);
      } catch (err) {
        app.innerHTML = `<h1>Couldn\u2019t send your answers</h1><p class="lead">Check your connection and try again right away.</p><button class="btn primary" id="retry">Try again</button>`;
        $("#retry").onclick = () => { app.innerHTML = `<div class="center">Checking your answers\u2026</div>`; send(); };
      }
    };
    send();
  };
  show(); tick(); ticker = setInterval(tick, 200);
}

function scoreCard(r, label) {
  return `<section class="card score"><span class="pill">${label}</span><div class="big"><span data-count="${r.score}">0</span><small>/${NQ}</small></div><p>${r.secs} seconds${r.points != null ? ` · +${r.points} points` : ""}</p></section>`;
}
function countUp() {
  app.querySelectorAll("[data-count]").forEach(el => {
    const to = +el.dataset.count, t0 = performance.now();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return el.textContent = to;
    const step = now => { const p = Math.min(1, (now - t0) / 700); el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}

function selfie(r, D) {
  app.innerHTML = scoreCard(r, r.practice ? "Practice result" : "Your result") + `
  <div class="shot"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg></div><button class="btn primary" id="snap">Take photo</button><button class="btn line" id="skip">${r.practice ? "Done" : "Skip"}</button><p class="err" id="e"></p>`;
  countUp();
  $("#skip").onclick = async () => {
    if (!D) { S.busy = false; return render(); }
    try { await updateDoc(doc(db, "days", D.key, "plays", S.uid), { selfie: "none" }); S.busy = false; render(); }
    catch (err) { $("#e").textContent = "Couldn’t save. Please try again."; }
  };
  $("#snap").onclick = async () => {
    const f = await pickFile($("#cam")); if (!f) return;
    const shot = await shrink(f, 720, false, true);
    if (!D) { S.busy = false; return showCard(r, shot, null); }
    try { await updateDoc(doc(db, "days", D.key, "plays", S.uid), { selfie: shot }); S.busy = false; render(); }
    catch (err) { $("#e").textContent = "Couldn’t upload the photo. Please try again."; }
  };
}

async function results(D, mine) {
  if (!mine.selfie) { S.busy = true; return selfie(mine, D); }
  const open = Date.now() < D.close;
  await loadPeople(S.friends);
  let posts = [];
  if (!open) {
    const snaps = await Promise.all(S.friends.map(u => getDoc(doc(db, "days", D.key, "plays", u)).catch(() => null)));
    posts = snaps.filter(s => s && s.exists()).map(s => ({ uid: s.id, ...s.data() }));
  }
  if (S.tab !== "today" || S.busy) return;
  const all = [{ uid: S.uid, ...mine }, ...posts].sort((a, b) => b.score - a.score || a.secs - b.secs);
  const waiting = S.friends.filter(u => !posts.some(p => p.uid === u));
  const post = (p, k) => { const who = S.people[p.uid] || {}; return `<article class="post" style="animation-delay:${k * 60}ms"><div class="row"><span class="rank">${k + 1}</span>${avatar(who)}<div class="who"><b>${esc(who.name)}${p.uid === S.uid ? " (you)" : ""}${og(who)}</b><span>${p.late ? `${p.lateMin} min late` : "On time"} · ${p.secs}s</span></div><div class="val">${p.score}/${NQ}</div></div>
    ${safeImg(p.selfie) ? `<div class="shot"><img src="${safeImg(p.selfie)}" alt="${esc(who.name)}’s photo"></div>` : ""}</article>`; };
  app.innerHTML = scoreCard(mine, `Day ${D.num} · ${mine.late ? `${mine.lateMin} min late` : "On time"}`) + `
  <button class="btn line" id="card">Share</button>
  <h2>Friends</h2>${open ? `<p class="sub">Unlocks at ${clock(D.close)}</p>` : !S.friends.length ? `<p class="sub">No friends yet</p>` : all.map(post).join("")}
  ${!open && waiting.length ? `<p class="sub">Waiting on ${waiting.map(u => esc(S.people[u]?.name || "someone")).join(", ")}</p>` : ""}`;
  countUp();
  $("#card").onclick = () => showCard(mine, mine.selfie, D);
  if (open) ticker = setInterval(() => { if (Date.now() >= D.close && !S.busy && S.tab === "today") render(); }, 5000);
}

function showCard(r, shot, D) {
  const W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  const F = '-apple-system, "SF Pro Display", "Inter Tight", system-ui, sans-serif', me = S.me || {};
  const draw = img => {
    const bg = x.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, "#0a1f44"); bg.addColorStop(1, "#06132b");
    x.fillStyle = bg; x.fillRect(0, 0, W, H);
    const px = 64, py = 150, pw = W - 128, ph = 800;
    x.save(); x.beginPath(); x.roundRect(px, py, pw, ph, 28); x.clip();
    if (img) { const s = Math.max(pw / img.width, ph / img.height), w = img.width * s, h = img.height * s; x.drawImage(img, px + (pw - w) / 2, py + (ph - h) / 2, w, h); }
    else { x.fillStyle = "#132e5e"; x.fillRect(px, py, pw, ph); }
    x.restore();
    x.fillStyle = "#ffffff"; x.font = `600 46px ${F}`; x.textAlign = "left"; x.fillText(r.practice ? "Clocked · Practice" : `Clocked · Day ${D.num}`, px, 96);
    const tag = r.practice ? "Practice" : r.late ? `${r.lateMin} min late` : "On time";
    x.textAlign = "right"; x.fillStyle = "#9db8e8"; x.font = `500 40px ${F}`; x.fillText(tag, W - px, 96); x.textAlign = "left";
    x.fillStyle = "#ffffff"; x.font = `700 170px ${F}`; x.fillText(`${r.score}/${NQ}`, px - 6, py + ph + 180);
    x.fillStyle = "#9db8e8"; x.font = `500 44px ${F}`; x.fillText(`${r.secs}s · ${me.name ? me.name + " · " : ""}${tierFor(me.points).name}`, px, py + ph + 250);
    const sq = 30, gap = 9, gx = W - px - (10 * sq + 9 * gap);
    r.grid.forEach((g, k) => { x.fillStyle = g === 1 ? "#7dd3fc" : g === 2 ? "#3a4d73" : "#1c2f55"; x.beginPath(); x.roundRect(gx + (k % 10) * (sq + gap), py + ph + 92 + Math.floor(k / 10) * (sq + gap), sq, sq, 6); x.fill(); });
    app.innerHTML = `<img class="card-img" src="${c.toDataURL("image/jpeg", .9)}" alt="Result image">${navigator.canShare ? `<button class="btn primary" id="sh">Share</button>` : ""}<button class="btn line" id="bk">Done</button>`;
    if ($("#sh")) $("#sh").onclick = () => c.toBlob(b => { const f = new File([b], "clocked.jpg", { type: "image/jpeg" }); const d = { files: [f] }; if (navigator.canShare(d)) navigator.share(d).catch(() => {}); }, "image/jpeg", .9);
    $("#bk").onclick = () => { S.busy = false; render(); };
  };
  S.busy = true;
  if (safeImg(shot)) { const img = new Image(); img.onload = () => draw(img); img.onerror = () => draw(null); img.src = shot; } else draw(null);
}

/* ---------- Leaderboard ---------- */
function personRow(p, k, right) {
  return `<li data-u="${esc(p.uid)}" style="animation-delay:${Math.min(k, 12) * 40}ms"><span class="rank">${k + 1}</span>${avatar(p)}<div class="who"><b>${esc(p.name)}${p.uid === S.uid ? " (you)" : ""}${og(p)}</b><span>${tierBadge(tierFor(p.points).index, 15)}${esc(tierFor(p.points).name)}${p.country ? " · " + esc(p.country) : ""}</span></div>${right}</li>`;
}
function boardTab() {
  const me = S.me || {};
  const seg = ["friends", "country", "unis", "world"].map(m => `<button class="seg-b${m === S.board ? " on" : ""}" data-m="${m}" role="tab">${m === "friends" ? "Friends" : m === "country" ? (me.country ? esc(me.country) : "Country") : m === "unis" ? "Unis" : "World"}</button>`).join("");
  app.innerHTML = `<h1>Leaderboard</h1>
  <section class="hero space board"><canvas class="globe" id="gl" aria-label="Globe showing the selected region"></canvas></section>
  <div class="seg" role="tablist">${seg}</div>
  <p class="note" id="sub"></p><ul class="list" id="lb"></ul><div id="extra"></div>`;
  mountGlobe($("#gl"));
  app.querySelectorAll(".seg-b").forEach(b => b.onclick = () => {
    S.board = b.dataset.m; if (S.board === "unis") S.uniMode = "mine";
    app.querySelectorAll(".seg-b").forEach(x => x.classList.toggle("on", x === b));
    loadBoard();
  });
  loadBoard();
}
async function loadBoard() {
  const me = S.me || {}, mode = S.board;
  const pts = p => `<div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div>`;
  $("#lb").innerHTML = `<li class="skeleton"></li><li class="skeleton"></li><li class="skeleton"></li>`;
  $("#extra").innerHTML = ""; $("#sub").textContent = "";
  let rows = [], sub = "";
  try {
    if (mode === "friends") {
      await loadPeople(S.friends);
      rows = [S.uid, ...S.friends].map(u => S.people[u]).filter(Boolean).sort((a, b) => (b.points || 0) - (a.points || 0));
      sub = "";
      globe?.showWorld([...new Set(rows.map(p => p.country).filter(Boolean))]);
    } else if (mode === "country") {
      if (!me.country) {
        globe?.showWorld();
        $("#sub").textContent = "";
        $("#lb").innerHTML = "";
        $("#extra").innerHTML = `<div id="ctSlot"></div><button class="btn primary" id="saveCt">Save country</button><p class="err" id="e"></p>`;
        countryPicker($("#ctSlot"), "");
        $("#saveCt").onclick = async () => { const c = ($("#ct")?.value || "").trim(); if (!c) return $("#e").textContent = "Please choose a country."; try { await updateDoc(doc(db, "users", S.uid), { country: c }); S.me.country = c; boardTab(); } catch (e) { $("#e").textContent = "Couldn’t save. Please try again."; } };
        return;
      }
      globe?.focusCountry(me.country);
      const snap = await getDocs(query(collection(db, "users"), where("country", "==", me.country), limit(300)));
      rows = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => (b.points || 0) - (a.points || 0));
      sub = "";
    } else if (mode === "unis") {
      const mineMode = me.uni && S.uniMode !== "all";
      $("#sub").hidden = false;
      $("#sub").innerHTML = me.uni ? `<span class="subseg"><button data-u="mine" class="${mineMode ? "on" : ""}">${esc(shortUni(me.uniName))}</button><button data-u="all" class="${mineMode ? "" : "on"}">All universities</button></span>` : "";
      $("#sub").querySelectorAll("[data-u]").forEach(b => b.onclick = () => { S.uniMode = b.dataset.u; loadBoard(); });
      if (mineMode) {
        globe?.focusCountry(atlasName(me.uniCountry));
        const snap = await getDocs(query(collection(db, "users"), where("uni", "==", me.uni), limit(500)));
        if (S.tab !== "board" || S.board !== mode || !$("#lb")) return;
        const rows = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => (b.points || 0) - (a.points || 0));
        rows.forEach(p => { if (!S.people[p.uid]) S.people[p.uid] = p; });
        const myIdx = rows.findIndex(p => p.uid === S.uid);
        $("#lb").innerHTML = `<li class="unihead"><div class="who"><b>${myIdx >= 0 ? `You’re #${myIdx + 1} of ${rows.length}` : `${rows.length} students`}</b><span>${esc(me.uniName)}</span></div></li>`
          + rows.slice(0, 100).map((p, k) => personRow(p, k, `<div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div>`).replace("<li ", `<li class="${p.uid === S.uid ? "me" : ""}" `)).join("")
          + (myIdx >= 100 ? personRow(rows[myIdx], myIdx, `<div class="val">${(rows[myIdx].points || 0).toLocaleString("en")}<small>points</small></div>`).replace("<li ", '<li class="me" ') : "");
        linkRows($("#lb"));
        $("#extra").innerHTML = rows.length < 5 ? `<button class="btn line" id="invU">Invite classmates</button>` : "";
        if ($("#invU")) $("#invU").onclick = invite;
        return;
      }
      const unis = await uniRanking();
      if (S.tab !== "board" || S.board !== mode || !$("#lb")) return;
      globe?.showWorld([...new Set(unis.map(u => atlasName(u.country)).filter(Boolean))]);
      const mine = me.uni;
      $("#lb").innerHTML = unis.length ? unis.slice(0, 100).map((u, k) => `<li data-uni="${esc(u.id)}" class="${u.id === mine ? "me" : ""}" style="animation-delay:${Math.min(k, 12) * 40}ms"><span class="rank">${k + 1}</span><span class="av sq">${esc(monogram(u.name))}</span><div class="who"><b>${esc(u.name)}</b><span>${esc(u.country)} \u00b7 ${u.players} ${u.players === 1 ? "player" : "players"}</span></div><div class="val">${Math.round(u.score).toLocaleString("en")}<small>score</small></div></li>`).join("") : `<p class="sub">No universities yet</p>`;
      $("#extra").innerHTML = mine ? "" : `<button class="btn primary" id="addUni">Add your university</button>`;
      if ($("#addUni")) $("#addUni").onclick = () => push({ pick: "uni" });
      $("#lb").querySelectorAll("li[data-uni]").forEach(li => { li.classList.add("tap"); li.onclick = () => push({ uni: li.dataset.uni }); });
      return;
    } else {
      globe?.showWorld();
      const snap = await getDocs(query(collection(db, "users"), orderBy("points", "desc"), limit(50)));
      rows = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
      sub = "";
      if (S.board === "world") globe?.showWorld([...new Set(rows.map(p => p.country).filter(Boolean))]);
    }
  } catch (e) { sub = "Couldn’t load. Pull down to retry."; }
  if (S.tab !== "board" || S.board !== mode || !$("#lb")) return;
  const top = rows.slice(0, 50), myIdx = rows.findIndex(p => p.uid === S.uid);
  $("#sub").textContent = sub; $("#sub").hidden = !sub;
  $("#lb").innerHTML = top.map((p, k) => personRow(p, k, pts(p)).replace("<li ", `<li class="${p.uid === S.uid ? "me" : ""}" `)).join("")
    + (myIdx >= 50 ? personRow(rows[myIdx], myIdx, pts(rows[myIdx])).replace("<li ", '<li class="me" ') : "");
  rows.forEach(p => { if (!S.people[p.uid]) S.people[p.uid] = p; });
  linkRows($("#lb"));
}

/* ---------- Friends ---------- */
function friendsTab() {
  const list = S.friends.map(u => S.people[u]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const person = (p, right, short) => `<li data-u="${esc(p.uid)}">${avatar(p)}<div class="who"><b>${esc(p.name)}${og(p)}</b><span>@${esc(p.username)}${p.country && !short ? " · " + esc(p.country) : ""}</span></div>${right}</li>`;
  app.innerHTML = `<h1>Friends</h1>
  <div class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg><input type="text" id="find" autocapitalize="none" autocomplete="off" spellcheck="false" enterkeyhint="send" placeholder="Add a username" aria-label="Add a friend by username"><button id="add" class="addbtn" aria-label="Send request">Add</button></div><p class="err" id="e"></p>
  ${S.requestsIn.length ? `<h2>Requests</h2><ul class="list">${S.requestsIn.filter(u => S.people[u]).map(u => person(S.people[u], `<div class="row reqbtns"><button class="btn primary small" data-acc="${esc(u)}">Accept</button><button class="btn line small" data-dec="${esc(u)}">Decline</button></div>`, true)).join("")}</ul>` : ""}
  <button class="invite-row" id="inviteTop"><span><b>Invite friends</b><small>+10 points for each friend who joins</small></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 14v5h14v-5"/></svg></button>
  <h2>Friends${list.length ? ` <span class="cnt">${list.length}</span>` : ""}</h2>
  ${list.length ? `<ul class="list">${list.map(p => person(p, `<div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div>`)).join("")}</ul>` : `<div class="empty"><p>No friends yet</p></div>`}
  ${S.requestsOut.length ? `<h2>Sent</h2><ul class="list">${S.requestsOut.filter(u => S.people[u]).map(u => person(S.people[u], `<button class="btn line small" data-can="${esc(u)}">Cancel</button>`)).join("")}</ul>` : ""}`;
  $("#add").onclick = addFriend;
  if ($("#invite")) $("#invite").onclick = invite;
  $("#inviteTop").onclick = invite;
  $("#find").onkeydown = e => { if (e.key === "Enter") addFriend(); };
  linkRows(app);
  app.querySelectorAll("[data-acc]").forEach(b => b.onclick = e => { e.stopPropagation(); accept(b.dataset.acc); });
  app.querySelectorAll("[data-dec]").forEach(b => b.onclick = e => { e.stopPropagation(); removeReq(b.dataset.dec, S.uid); });
  app.querySelectorAll("[data-can]").forEach(b => b.onclick = e => { e.stopPropagation(); removeReq(S.uid, b.dataset.can); });
  mutualsInto(app);
}

/* Invite: a share sheet with the places people actually send links. */
function openSheet(html) {
  document.querySelector(".sheet-wrap")?.remove();
  const w = document.createElement("div"); w.className = "sheet-wrap";
  w.innerHTML = `<div class="sheet-bg"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  document.body.appendChild(w);
  requestAnimationFrame(() => w.classList.add("in"));
  const close = () => { w.classList.remove("in"); setTimeout(() => w.remove(), 380); document.removeEventListener("keydown", k); };
  const k = e => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", k);
  w.querySelector(".sheet-bg").onclick = close;
  let y0 = null; const sh = w.querySelector(".sheet");
  sh.addEventListener("touchstart", e => { y0 = e.touches[0].clientY; sh.style.transition = "none"; }, { passive: true });
  sh.addEventListener("touchmove", e => { if (y0 == null) return; sh.style.transform = `translateY(${Math.max(0, e.touches[0].clientY - y0)}px)`; }, { passive: true });
  sh.addEventListener("touchend", e => { if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; y0 = null; sh.style.transition = ""; sh.style.transform = ""; if (dy > 90) close(); });
  return { w, close };
}
const ICON = {
  chat: '<path d="M4 12a8 8 0 1 1 3.3 6.5L4 20l1.2-3.6A8 8 0 0 1 4 12z"/><path d="M9 10.5c.5 2 2 3.5 4.5 4.5l1.3-1.2 1.7.8"/>',
  camera: '<rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.6"/><circle cx="16.6" cy="7.4" r=".6" fill="currentColor"/>',
  bubble: '<path d="M12 4c4.4 0 8 2.9 8 6.5S16.4 17 12 17c-.9 0-1.8-.1-2.6-.3L5 19l1.2-3.4C4.8 14.4 4 12.5 4 10.5 4 6.9 7.6 4 12 4z"/>',
  plane: '<path d="M21 4 3 11l6.5 2.2L12 20l3.2-5.3L21 4z"/><path d="m9.5 13.2 5.7-4.1"/>',
  ghost: '<path d="M12 3.5c3.3 0 5.5 2.4 5.5 5.6v3.1l2 1.3-2.2.8c-.6 1.6-1.6 2.4-3 2.5l-.8 1.7H10.5l-.8-1.7c-1.4-.1-2.4-.9-3-2.5L4.5 13.5l2-1.3V9.1c0-3.2 2.2-5.6 5.5-5.6z"/>',
  post: '<path d="M5 19 19 5M8 5h11v11"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4.5 7 7.5 6 7.5-6"/>',
  more: '<circle cx="6" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18" cy="12" r="1.4" fill="currentColor"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>'
};
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; }
  catch (e) { const a = document.createElement("textarea"); a.value = t; a.style.position = "fixed"; a.style.opacity = "0"; document.body.appendChild(a); a.select(); let ok = false; try { ok = document.execCommand("copy"); } catch (x) {} a.remove(); return ok; }
}
function invite() {
  const url = location.origin + location.pathname + (S.me?.username ? `?ref=${encodeURIComponent(S.me.username)}` : "");
  const msg = launched() ? `Play Clocked with me: one quiz a day, 20 questions in 60 seconds, and it opens at a random time. Add me @${S.me?.username || ""}`
    : `Join the Clocked waitlist with me: one quiz a day, 20 questions in 60 seconds. It opens when 100 people join, and the first 100 get the OG badge. Add me @${S.me?.username || ""}`;
  const full = `${msg} ${url}`, E = encodeURIComponent, ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  // On phones, open the system share sheet (AirDrop, Messages, WhatsApp, Instagram...). The custom sheet below is for computers without one.
  if (navigator.share && (navigator.maxTouchPoints > 0 || ios)) { navigator.share({ title: "Clocked", text: msg, url }).catch(() => {}); return; }
  const targets = [
    { id: "wa", name: "WhatsApp", icon: "chat", href: `https://wa.me/?text=${E(full)}` },
    { id: "ig", name: "Instagram", icon: "camera", copy: true, href: "https://www.instagram.com/direct/inbox/" },
    { id: "sms", name: "Messages", icon: "bubble", href: `sms:${ios ? "&" : "?"}body=${E(full)}` },
    { id: "tg", name: "Telegram", icon: "plane", href: `https://t.me/share/url?url=${E(url)}&text=${E(msg)}` },
    { id: "sc", name: "Snapchat", icon: "ghost", href: `https://www.snapchat.com/scan?attachmentUrl=${E(url)}` },
    { id: "x", name: "X", icon: "post", href: `https://twitter.com/intent/tweet?text=${E(msg)}&url=${E(url)}` },
    { id: "mail", name: "Email", icon: "mail", href: `mailto:?subject=${E("Play Clocked with me")}&body=${E(full)}` },
    ...(navigator.share ? [{ id: "more", name: "More", icon: "more", native: true }] : [])
  ];
  const svg = n => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;
  const { w, close } = openSheet(`<h2 class="sh-t">Invite friends</h2><p class="sub">You get 10 points for each friend who joins.</p>
    <div class="share-grid">${targets.map(t => `<button class="share-t" data-t="${t.id}"><span class="ic ic-${t.id}">${svg(t.icon)}</span><span>${t.name}</span></button>`).join("")}</div>
    <div class="linkbox"><span>${esc(url.replace(/^https?:\/\//, ""))}</span><button class="btn small primary" id="cp">${svg("copy")}Copy</button></div>
    <button class="btn line" id="shClose">Close</button>`);
  w.querySelector("#shClose").onclick = close;
  w.querySelector("#cp").onclick = async () => { const ok = await copyText(url); const b = w.querySelector("#cp"); b.lastChild.textContent = ok ? "Copied" : "Copy failed"; setTimeout(() => { if (b.isConnected) b.lastChild.textContent = "Copy"; }, 1600); };
  w.querySelectorAll(".share-t").forEach(b => b.onclick = async () => {
    const t = targets.find(x => x.id === b.dataset.t);
    if (t.native) { navigator.share({ title: "Clocked", text: msg, url }).catch(() => {}); return; }
    if (t.copy) { await copyText(full); toast("Invite copied. Paste it in your Instagram chat"); }
    window.open(t.href, t.href.startsWith("http") ? "_blank" : "_self");
  });
}
async function addFriend() {
  const e = $("#e"), un = $("#find").value.trim().toLowerCase().replace(/^@/, "");
  e.textContent = "";
  if (!/^[a-z0-9_]{3,20}$/.test(un)) return e.textContent = un ? "Usernames are 3–20 letters, numbers or _" : "";
  const s = await getDoc(doc(db, "usernames", un));
  if (!s.exists()) return e.textContent = "No one has that username.";
  const them = s.data().uid;
  if (them === S.uid) return e.textContent = "That’s your own username.";
  if (S.friends.includes(them)) return e.textContent = "You’re already friends.";
  if (S.requestsIn.includes(them)) return accept(them);
  if (S.requestsOut.includes(them)) return e.textContent = "Request already sent.";
  const b = writeBatch(db);
  b.set(doc(db, "requests", `${S.uid}_${them}`), { from: S.uid, to: them, at: serverTimestamp() });
  try { await b.commit(); $("#find").value = ""; e.textContent = "Request sent"; } catch (err) { e.textContent = "Couldn’t send the request."; }
}
async function accept(them) {
  const b = writeBatch(db);
  b.set(doc(db, "friendships", pair(S.uid, them)), { members: [S.uid, them].sort(), from: them, to: S.uid, at: serverTimestamp() });
  b.delete(doc(db, "requests", `${them}_${S.uid}`));
  try { await b.commit(); } catch (err) { const e = $("#e"); if (e) e.textContent = "Couldn’t accept. Please try again."; }
}
async function removeReq(from, to) {
  const b = writeBatch(db); b.delete(doc(db, "requests", `${from}_${to}`));
  try { await b.commit(); } catch (err) {}
}

/* ---------- Other people's profiles, friend lists and mutual friends ---------- */
const friendCache = {};
async function friendsOf(uid) {
  if (uid === S.uid) return S.friends.slice();
  if (friendCache[uid] && Date.now() - friendCache[uid].at < 60000) return friendCache[uid].list;
  const snap = await getDocs(query(collection(db, "friendships"), where("members", "array-contains", uid)));
  const list = snap.docs.map(d => d.data().members.find(m => m !== uid)).filter(Boolean);
  friendCache[uid] = { at: Date.now(), list };
  return list;
}
const mutualOf = list => list.filter(u => u !== S.uid && S.friends.includes(u));
function linkRows(root) {
  root?.querySelectorAll("li[data-u]").forEach(li => {
    li.classList.add("tap"); li.tabIndex = 0; li.setAttribute("role", "button");
    li.onclick = () => openUser(li.dataset.u);
    li.onkeydown = e => { if (e.key === "Enter") openUser(li.dataset.u); };
  });
}
async function mutualsInto(root) {
  for (const li of root.querySelectorAll("li[data-u]")) {
    const u = li.dataset.u, span = li.querySelector(".who span");
    if (u === S.uid || !span) continue;
    try {
      const m = mutualOf(await friendsOf(u)).length;
      if (m && li.isConnected) span.textContent += ` · ${m} mutual`;
    } catch (e) {}
  }
}
function push(v) { animateTo("push", 1, () => { S.view.push(v); render(); }); }
function openUser(uid) { if (!uid) return; if (uid === S.uid && !S.view.length) return goTab("profile"); push({ uid }); }
function openList(uid, kind) { push({ uid, list: kind }); }
function back() { if (S.view.length) animateTo("pop", -1, () => { S.view.pop(); render(); }); }

const backBtn = () => `<button class="backbtn" id="bk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>Back</button>`;
async function userPage(v) {
  if (v.settings) return settingsPage();
  if (v.admin && ADMINS.includes(S.uid)) return adminPage(v);
  if (v.pick === "uni") return uniPicker();
  if (v.pick === "school") return schoolPicker();
  if (v.uni) return uniPage(v);
  const uid = v.uid;
  app.innerHTML = `${backBtn()}<div id="up"><div class="skeleton" style="height:120px;margin-top:16px"></div></div>`;
  $("#bk").onclick = back;
  try {
    if (!S.people[uid] || uid !== S.uid) { const s = await getDoc(doc(db, "users", uid)); if (s.exists()) S.people[uid] = { uid, ...s.data() }; }
    const p = S.people[uid];
    if (!p) { $("#up").innerHTML = `<p class="note">This profile isn’t available.</p>`; return; }
    const theirs = await friendsOf(uid), mutual = mutualOf(theirs);
    if (S.view[S.view.length - 1] !== v || !$("#up")) return;
    const show = v.list === "mutual" ? mutual : theirs;
    await loadPeople(show);
    if (S.view[S.view.length - 1] !== v || !$("#up")) return;
    const rows = show.map(u => S.people[u]).filter(Boolean).sort((a, b) => (b.points || 0) - (a.points || 0));
    const row = q => `<li data-u="${esc(q.uid)}">${avatar(q)}<div class="who"><b>${esc(q.name)}${q.uid === S.uid ? " (you)" : ""}${og(q)}</b><span>@${esc(q.username)}${q.country ? " · " + esc(q.country) : ""}</span></div><div class="val">${(q.points || 0).toLocaleString("en")}<small>points</small></div></li>`;
    if (v.list) {
      const title = v.list === "mutual" ? "Mutual friends" : uid === S.uid ? "Your friends" : `${esc(p.name)}’s friends`;
      $("#up").innerHTML = `<h1>${title} <span class="cnt">${rows.length}</span></h1>
      ${rows.length ? `<ul class="list">${rows.map(row).join("")}</ul>` : `<p class="sub">${v.list === "mutual" ? "No mutual friends" : "No friends yet"}</p>`}`;
      linkRows($("#up")); if (v.list !== "mutual") mutualsInto($("#up"));
      return;
    }
    const t = tierFor(p.points || 0), isFriend = S.friends.includes(uid), me = uid === S.uid;
    const pending = S.requestsOut.includes(uid), incoming = S.requestsIn.includes(uid);
    $("#up").innerHTML = `${profileHead(p, theirs.length, false)}
    ${!me && mutual.length ? `<button class="mutline" id="mut"><span class="avs">${mutual.slice(0, 3).map(u => avatar(S.people[u])).join("")}</span><span>Friends with ${mutual.slice(0, 2).map(u => `<b>${esc(S.people[u]?.name || "")}</b>`).join(mutual.length === 2 ? " and " : ", ")}${mutual.length > 2 ? ` and ${mutual.length - 2} more` : ""}</span></button>` : ""}
    ${me ? "" : isFriend ? `<button class="btn line" disabled>Friends</button>` : incoming ? `<button class="btn primary" id="acc">Accept request</button>` : pending ? `<button class="btn line" disabled>Requested</button>` : `<button class="btn primary" id="addu">Add friend</button>`}<p class="err" id="e"></p>
    <section class="card tiercard"><div class="tierhead">${tierBadge(t.index, 56)}<b>${esc(t.name)}</b></div><p>${(p.points || 0).toLocaleString("en")} points</p></section>`;
    $("#fr").onclick = () => openList(uid, "friends");
    if ($("#mut")) $("#mut").onclick = () => openList(uid, "mutual");
    if ($("#acc")) $("#acc").onclick = async () => { await accept(uid); render(); };
    if ($("#addu")) $("#addu").onclick = async () => {
      $("#addu").disabled = true;
      try { await setDoc(doc(db, "requests", `${S.uid}_${uid}`), { from: S.uid, to: uid, at: serverTimestamp() }); $("#addu").textContent = "Requested"; }
      catch (e) { $("#addu").disabled = false; $("#e").textContent = "Couldn’t send the request."; }
    };
  } catch (e) { if ($("#up")) $("#up").innerHTML = `<p class="note">Couldn’t load this profile. Please try again.</p>`; }
}

/* ---------- Universities (world list) and schools (added by players) ---------- */
const UNI_URL = "https://cdn.jsdelivr.net/gh/Hipo/university-domains-list@master/world_universities_and_domains.json";
let uniList = null;
const fold = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const monogram = n => String(n || "?").replace(/\b(of|the|and|for|de|du|la|le|des|der|di)\b/gi, "").split(/[\s-]+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
const shortUni = n => { const w = String(n || "").split(/\s+/); return w.length <= 3 ? n : monogram(n).length > 1 ? String(n).replace(/\b(of|the|and|for|in|at|de|du|la|le|des|der|di)\b/gi, "").split(/\s+/).filter(Boolean).map(x => x[0]).join("").toUpperCase() : n; };
const ATLAS = { "United States": "United States of America", "Russian Federation": "Russia", "Korea, Republic of": "South Korea", "Iran, Islamic Republic of": "Iran", "Viet Nam": "Vietnam", "Czech Republic": "Czechia", "Syrian Arab Republic": "Syria", "Turkiye": "Turkey", "T\u00fcrkiye": "Turkey", "Tanzania, United Republic of": "Tanzania", "Moldova, Republic of": "Moldova", "Bolivia, Plurinational State of": "Bolivia", "Venezuela, Bolivarian Republic of": "Venezuela", "Lao People's Democratic Republic": "Laos", "Taiwan, Province of China": "Taiwan", "Bosnia and Herzegovina": "Bosnia and Herz.", "Dominican Republic": "Dominican Rep.", "Macedonia": "North Macedonia" };
const atlasName = c => ATLAS[c] || c || "";
async function loadUnis() {
  if (uniList) return uniList;
  const raw = await fetch(UNI_URL).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const seen = new Set();
  uniList = raw.map(u => {
    const dom = String((u.domains || [])[0] || "").toLowerCase().replace(/[^a-z0-9.-]/g, "");
    const id = "u_" + (dom || fold(u.name).replace(/[^a-z0-9]+/g, "-")).slice(0, 90);
    return { id, name: u.name, country: u.country || "", key: fold(u.name) + " " + dom };
  }).filter(u => u.id.length > 3 && !seen.has(u.id) && seen.add(u.id));
  return uniList;
}
async function uniRanking() {
  const snap = await getDocs(query(collection(db, "users"), where("uni", ">", ""), limit(2000)));
  const by = {};
  snap.docs.forEach(d => { const u = d.data(); if (!u.uni) return; (by[u.uni] = by[u.uni] || { id: u.uni, name: u.uniName, country: u.uniCountry || "", pts: [] }).pts.push(u.points || 0); });
  // Score: the average of a university's 10 best players. Empty places count as zero, so a university climbs by bringing in more good players.
  return Object.values(by).map(u => ({ ...u, players: u.pts.length, score: u.pts.sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0) / 10 }))
    .sort((a, b) => b.score - a.score || b.players - a.players);
}
async function uniPage(v) {
  app.innerHTML = `${backBtn()}<div id="up"><div class="skeleton" style="height:120px;margin-top:16px"></div></div>`;
  $("#bk").onclick = back;
  try {
    const snap = await getDocs(query(collection(db, "users"), where("uni", "==", v.uni), limit(300)));
    if (S.view[S.view.length - 1] !== v || !$("#up")) return;
    const rows = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => (b.points || 0) - (a.points || 0));
    rows.forEach(p => { if (!S.people[p.uid]) S.people[p.uid] = p; });
    const name = rows[0]?.uniName || "University", country = rows[0]?.uniCountry || "";
    const score = rows.slice(0, 10).reduce((a, p) => a + (p.points || 0), 0) / 10;
    $("#up").innerHTML = `<section class="phead"><span class="av big sq">${esc(monogram(name))}</span><h1>${esc(name)}</h1><p class="handle">${esc(country)}</p>
      <div class="nums"><div><b>${rows.length}</b><span>Players</span></div><div><b>${Math.round(score).toLocaleString("en")}</b><span>Score</span></div><div><b>${rows.reduce((a, p) => a + (p.points || 0), 0).toLocaleString("en")}</b><span>Points</span></div></div></section>
      ${S.me?.uni === v.uni ? "" : S.me?.uni ? "" : `<button class="btn primary" id="joinU">This is my university</button>`}
      <ul class="list">${rows.map((p, k) => personRow(p, k, `<div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div>`).replace("<li ", `<li class="${p.uid === S.uid ? "me" : ""}" `)).join("")}</ul>`;
    linkRows($("#up"));
    if ($("#joinU")) $("#joinU").onclick = async () => { try { await updateDoc(doc(db, "users", S.uid), { uni: v.uni, uniName: name, uniCountry: country }); S.me.uni = v.uni; render(); } catch (e) {} };
  } catch (e) { if ($("#up")) $("#up").innerHTML = `<p class="sub">Couldn’t load this university.</p>`; }
}
function uniPicker() {
  const me = S.me || {};
  app.innerHTML = `${backBtn()}<h1>University</h1>
  ${me.uni ? `<div class="current"><span class="av sq">${esc(monogram(me.uniName))}</span><div class="who"><b>${esc(me.uniName)}</b><span>${esc(me.uniCountry || "")}</span></div><button class="btn line small" id="rm">Remove</button></div>` : ""}
  <div class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg><input type="text" id="q" autocomplete="off" spellcheck="false" placeholder="Search universities" aria-label="Search universities"></div>
  <ul class="list" id="res"><li class="skeleton"></li><li class="skeleton"></li></ul><p class="err" id="e"></p>`;
  $("#bk").onclick = back;
  if ($("#rm")) $("#rm").onclick = async () => { try { await updateDoc(doc(db, "users", S.uid), { uni: null, uniName: null, uniCountry: null }); back(); } catch (e) { $("#e").textContent = "Couldn’t remove it."; } };
  let list = [];
  const show = () => {
    const q = fold($("#q")?.value.trim()), home = fold(me.country);
    let hits = q.length < 2 ? list.filter(u => fold(u.country) === home || (home === "united states of america" && u.country === "United States")).slice(0, 30)
      : list.filter(u => u.key.includes(q)).sort((a, b) => (fold(b.country) === home) - (fold(a.country) === home) || a.key.indexOf(q) - b.key.indexOf(q)).slice(0, 40);
    const el = $("#res"); if (!el) return;
    el.innerHTML = hits.length ? hits.map(u => `<li data-id="${esc(u.id)}" class="tap"><span class="av sq">${esc(monogram(u.name))}</span><div class="who"><b>${esc(u.name)}</b><span>${esc(u.country)}</span></div></li>`).join("") : `<p class="sub">${q.length < 2 ? "Type to search" : "No matches"}</p>`;
    el.querySelectorAll("li[data-id]").forEach(li => li.onclick = async () => {
      const u = list.find(x => x.id === li.dataset.id); if (!u) return;
      try { await updateDoc(doc(db, "users", S.uid), { uni: u.id, uniName: u.name.slice(0, 150), uniCountry: u.country.slice(0, 60) }); back(); }
      catch (e) { $("#e").textContent = "Couldn’t save. Please try again."; }
    });
  };
  let t = 0; $("#q").oninput = () => { clearTimeout(t); t = setTimeout(show, 120); };
  loadUnis().then(l => { list = l; show(); }).catch(() => { const el = $("#res"); if (el) el.innerHTML = `<p class="sub">Couldn’t load the list. Check your connection.</p>`; });
}
// Private schools in Egypt are built into the app (public schools are left out on purpose).
// Everywhere else, schools come from OpenStreetMap as you type. Players can still add a missing school.
let egSchools = null, regionCodes = null;
const schoolId = key => { let h = 2166136261; for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(36); };
const COUNTRY_ALIAS = { "United States of America": "US", "Dem. Rep. Congo": "CD", "Central African Rep.": "CF", "Bosnia and Herz.": "BA", "Dominican Rep.": "DO", "Eq. Guinea": "GQ", "S. Sudan": "SS", "W. Sahara": "EH", "Solomon Is.": "SB", "Falkland Is.": "FK", "N. Cyprus": "CY", "Somaliland": "SO", "eSwatini": "SZ", "Fr. S. Antarctic Lands": "TF", "Macedonia": "MK", "Kosovo": "XK", "Côte d'Ivoire": "CI", "Palestine": "PS", "Timor-Leste": "TL", "Czechia": "CZ", "Turkey": "TR", "Russia": "RU", "Myanmar": "MM", "Congo": "CG", "Trinidad and Tobago": "TT" };
const OLD_CODES = new Set(["AN", "BU", "CS", "DD", "DY", "FX", "HV", "NH", "RH", "SU", "TP", "UK", "VD", "YD", "YU", "ZR"]);
function regionCode(name) {
  if (COUNTRY_ALIAS[name]) return COUNTRY_ALIAS[name];
  if (!regionCodes) {
    regionCodes = {};
    try { const dn = new Intl.DisplayNames(["en"], { type: "region" }); for (let i = 65; i < 91; i++) for (let j = 65; j < 91; j++) { const c = String.fromCharCode(i, j); if (OLD_CODES.has(c)) continue; try { const n = dn.of(c); if (n && n !== c) regionCodes[fold(n)] = c; } catch (e) {} } } catch (e) {}
  }
  return regionCodes[fold(name)] || "";
}
async function osmSchools(q, country) {
  const cc = regionCode(country), seen = new Set(), out = [];
  const ask = async text => {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(text)}&osm_tag=amenity:school&limit=50&lang=en`);
    for (const f of (await r.json()).features || []) {
      const p = f.properties || {}, name = String(p.name || "").trim().slice(0, 80), id = "osm-" + String(p.osm_type || "").toLowerCase() + p.osm_id;
      if (name.length < 3 || seen.has(id) || (cc && p.countrycode !== cc)) continue;
      seen.add(id); out.push({ id, name, key: fold(name), city: String(p.city || p.county || p.state || "").slice(0, 60), country, listed: true });
    }
  };
  await ask(`${q} ${country}`);
  if (out.length < 5) await ask(q);
  return out;
}
function schoolPicker() {
  const me = S.me || {};
  app.innerHTML = `${backBtn()}<h1>School</h1>
  ${me.school ? `<div class="current"><span class="av sq">${esc(monogram(me.schoolName))}</span><div class="who"><b>${esc(me.schoolName)}</b><span>Only you can see this</span></div><button class="btn line small" id="rm">Remove</button></div>` : ""}
  <label for="ct">Country</label><div id="ctSlot"></div>
  <div class="search" style="margin-top:12px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg><input type="text" id="q" autocomplete="off" spellcheck="false" placeholder="Search schools" aria-label="Search schools"></div>
  <ul class="list" id="res"></ul><p class="sub osmnote" id="osm" hidden>Schools from OpenStreetMap</p><div id="addBox"></div><p class="err" id="e"></p>`;
  $("#bk").onclick = back;
  if ($("#rm")) $("#rm").onclick = async () => { try { await updateDoc(doc(db, "users", S.uid), { school: null, schoolName: null }); back(); } catch (e) { $("#e").textContent = "Couldn’t remove it."; } };
  let schools = [], loadedFor = null, found = [], foundFor = "", searching = false, seq = 0;
  const join = async s => {
    try {
      // A listed school gets its database entry the first time someone picks it.
      if (s.listed && !(await getDoc(doc(db, "schools", s.id))).exists()) await setDoc(doc(db, "schools", s.id), { name: s.name, key: s.key, city: s.city, country: s.country, by: S.uid, at: serverTimestamp() });
      await updateDoc(doc(db, "users", S.uid), { school: s.id, schoolName: s.name }); back();
    } catch (e) { $("#e").textContent = "Couldn’t save. Please try again."; }
  };
  const show = () => {
    const q = fold($("#q")?.value.trim()), el = $("#res"), box = $("#addBox"); if (!el) return;
    const country = ($("#ct")?.value || "").trim(), egypt = country === "Egypt";
    const local = q ? schools.filter(s => s.key.includes(q)) : schools;
    const keys = new Set(local.map(s => s.key));
    const extra = !egypt && q && foundFor === q ? found.filter(s => !keys.has(s.key)) : [];
    const all = [...local, ...extra], hits = all.slice(0, 40);
    el.innerHTML = hits.map(s => `<li data-id="${esc(s.id)}" class="tap"><span class="av sq">${esc(monogram(s.name))}</span><div class="who"><b>${esc(s.name)}</b><span>${esc(s.city)}${s.city ? " · " : ""}${esc(s.country)}</span></div></li>`).join("")
      || (searching ? `<li class="skeleton"></li>` : q ? "" : `<p class="sub">${egypt ? "Search for your school" : "Type your school’s name to search"}</p>`);
    el.querySelectorAll("li[data-id]").forEach(li => li.onclick = () => join(all.find(s => s.id === li.dataset.id)));
    $("#osm").hidden = !extra.length;
    const raw = $("#q").value.trim().replace(/\s+/g, " ");
    const exact = all.some(s => s.key === fold(raw));
    box.innerHTML = raw.length >= 3 && !exact && !searching ? `<div class="addschool"><p>Can’t find it? Add “${esc(raw)}”</p><input type="text" id="city" maxlength="60" placeholder="City" aria-label="City"><button class="btn primary" id="addS">Add school</button></div>` : "";
    if ($("#addS")) $("#addS").onclick = async () => {
      const city = $("#city").value.trim();
      if (!country) return $("#e").textContent = "Choose a country first.";
      if (!city) return $("#e").textContent = "Add the city.";
      $("#addS").disabled = true;
      try {
        const ref = doc(collection(db, "schools"));
        const s = { name: raw.slice(0, 80), key: fold(raw).slice(0, 80), city: city.slice(0, 60), country, by: S.uid, at: serverTimestamp() };
        await setDoc(ref, s);
        await join({ id: ref.id, name: s.name });
      } catch (e) { $("#addS").disabled = false; $("#e").textContent = "Couldn’t add the school."; }
    };
  };
  const search = async () => {
    const raw = $("#q")?.value.trim() || "", q = fold(raw), country = ($("#ct")?.value || "").trim();
    if (!country || country === "Egypt" || q.length < 3) { searching = false; return show(); }
    const n = ++seq; searching = true; show();
    let res = [];
    try { res = await osmSchools(raw, country); } catch (e) {}
    if (n !== seq) return;
    found = res; foundFor = q; searching = false; show();
  };
  const load = async () => {
    const country = ($("#ct")?.value || "").trim();
    if (!country || country === loadedFor) return show();
    loadedFor = country; found = []; foundFor = ""; $("#res").innerHTML = `<li class="skeleton"></li>`;
    try {
      const snap = await getDocs(query(collection(db, "schools"), where("country", "==", country), limit(1000)));
      if (loadedFor !== country) return;
      schools = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      if (country === "Egypt") {
        if (!egSchools) egSchools = await fetch("schools-eg.json").then(r => r.json()).catch(() => []);
        const have = new Set(schools.map(x => x.key));
        for (const [name, city] of egSchools) { const key = fold(name); if (!have.has(key)) { have.add(key); schools.push({ id: "eg-" + schoolId(key), name, key, city, country, listed: true }); } }
      }
      schools.sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) { schools = []; }
    show(); search();
  };
  let t = 0, t2 = 0;
  $("#q").oninput = () => { clearTimeout(t); clearTimeout(t2); t = setTimeout(show, 120); t2 = setTimeout(search, 400); };
  countryPicker($("#ctSlot"), me.country || "").then(() => { const c = $("#ct"); if (c) c.onchange = load; load(); });
}

/* ---------- Admin (Aly only) ---------- */
const ago = ms => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const DAYNAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
async function adminPage(v) {
  app.innerHTML = `${backBtn()}<h1>Admin</h1><div id="adm"><div class="skeleton" style="height:120px;margin-top:16px"></div></div>`;
  $("#bk").onclick = back;
  let stats = null, users = [], sched = {}, launch = null;
  try {
    const [st, us, sc, la] = await Promise.all([getDoc(doc(db, "meta", "stats")), getDocs(query(collection(db, "users"), orderBy("createdAt", "desc"), limit(50))), getDoc(doc(db, "meta", "schedule")), getDoc(doc(db, "meta", "launch"))]);
    stats = st.exists() ? st.data() : null; users = us.docs.map(d => ({ uid: d.id, ...d.data() })); sched = sc.exists() ? sc.data() : {}; launch = la.exists() ? la.data() : null;
  } catch (e) { if ($("#adm")) $("#adm").innerHTML = `<p class="sub">Couldn\u2019t load the dashboard.</p>`; return; }
  if (S.view[S.view.length - 1] !== v || !$("#adm")) return;
  users.forEach(p => { if (!S.people[p.uid]) S.people[p.uid] = p; });
  const ms = p => p.createdAt?.toMillis ? p.createdAt.toMillis() : 0;
  const today = users.filter(p => Date.now() - ms(p) < 864e5).length;
  const days = Array.from({ length: 7 }, (_, k) => dayInfo(Date.now() + k * 864e5));
  const dayName = (D, k) => k === 0 ? "Today" : k === 1 ? "Tomorrow" : DAYNAMES[new Date(D.drop).getUTCDay()] + " " + D.key.slice(8) + "/" + D.key.slice(5, 7);
  $("#adm").innerHTML = `<div class="nums"><div><b>${stats?.users ?? users.length}</b><span>Players</span></div><div><b>${today}</b><span>Last 24 h</span></div><div><b>${days[0].num >= 1 ? days[0].num : 0}</b><span>Day</span></div></div>
    <h2>Launch</h2>${launch ? `<p class="sub">Launched. Day 1 is ${esc(launch.day1)}. Everyone can play.</p>` : `<p class="sub">Waitlist: ${Math.min(stats?.users ?? users.length, 9999)} of 100. Until you launch, only admins can play and everyone else sees the coming-soon page.</p><button class="btn primary" id="launchBtn">Launch Clocked</button>`}
    <h2>Quiz times</h2><p class="sub">Tap a day to set its time (Cairo, 15:00\u201321:55). Unset days are random.</p>
    <ul class="list" id="times">${days.map((D, k) => `<li class="tap" data-k="${k}"><div class="who"><b>${dayName(D, k)}</b><span>${sched[D.key] ? "Set by an admin" : "Random"}${k === 0 && Date.now() >= D.drop ? " \u00b7 already opened" : ""}</span></div><div class="val">${clock(D.drop)}</div></li>`).join("")}</ul>
    <h2>New players</h2>
    <ul class="list">${users.map(p => `<li data-u="${esc(p.uid)}">${avatar(p)}<div class="who"><b>${esc(p.name)}${og(p)}</b><span>@${esc(p.username)}${p.country ? " \u00b7 " + esc(p.country) : ""}${ms(p) ? " \u00b7 " + ago(ms(p)) : ""}</span></div><div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div></li>`).join("") || `<p class="sub">No players yet</p>`}</ul>`;
  linkRows($("#adm"));
  if ($("#launchBtn")) $("#launchBtn").onclick = () => {
    const t0 = dayInfo(), t1 = dayInfo(Date.now() + 864e5), todayOk = Date.now() < t0.drop - 10 * 60000;
    const { w, close } = openSheet(`<h2 class="sh-t">Launch Clocked?</h2><p class="sub">Everyone on the waitlist gets the app and a notification that it’s live. This can’t be undone from the app.</p>
      ${todayOk ? `<button class="btn primary" data-d="${t0.key}">Day 1 today (drop at ${clock(t0.drop)})</button>` : ""}
      <button class="btn ${todayOk ? "line" : "primary"}" data-d="${t1.key}">Day 1 tomorrow</button>
      <button class="btn line" id="lcCancel">Cancel</button><p class="err" id="lcErr"></p>`);
    w.querySelector("#lcCancel").onclick = close;
    w.querySelectorAll("[data-d]").forEach(b => b.onclick = async () => {
      w.querySelectorAll("button").forEach(x => x.disabled = true);
      try { await setDoc(doc(db, "meta", "launch"), { day1: b.dataset.d, by: S.uid, at: serverTimestamp() }); close(); toast("Clocked is launched"); adminPage(v); }
      catch (e) { w.querySelectorAll("button").forEach(x => x.disabled = false); w.querySelector("#lcErr").textContent = "Couldn’t launch. Try again."; }
    });
  };
  $("#times").querySelectorAll("li[data-k]").forEach(li => li.onclick = e => {
    if (e.target.closest(".timeedit")) return;
    const k = +li.dataset.k, D = days[k];
    if (k === 0 && Date.now() >= D.drop) return toast("Today\u2019s quiz already opened");
    if (li.querySelector(".timeedit")) return;
    li.insertAdjacentHTML("beforeend", `<div class="timeedit"><input type="time" min="15:00" max="21:55" step="300" value="${clock(D.drop)}" aria-label="Quiz time"><button class="btn small primary" data-a="save">Save</button>${sched[D.key] ? `<button class="btn small line" data-a="rand">Random</button>` : ""}</div>`);
    const box = li.querySelector(".timeedit");
    box.onclick = async ev => {
      const a = ev.target.closest("button")?.dataset.a; if (!a) return;
      try {
        if (a === "rand") await updateDoc(doc(db, "meta", "schedule"), { [D.key]: deleteField() });
        else {
          const t = box.querySelector("input").value;
          if (!/^\d{2}:\d{2}$/.test(t) || t < "15:00" || t > "21:55") return toast("Pick a time between 15:00 and 21:55");
          if (k === 0) { const cur = clock(D.drop), at = D.drop + ((+t.slice(0, 2) * 60 + +t.slice(3)) - (+cur.slice(0, 2) * 60 + +cur.slice(3))) * 60000; if (at <= Date.now() + 120000) return toast("Pick a time later today"); }
          await setDoc(doc(db, "meta", "schedule"), { [D.key]: t }, { merge: true });
        }
        toast(a === "rand" ? "Back to a random time" : `Quiz time saved: ${dayName(D, k)}`);
        adminPage(v);
      } catch (err) { toast("Couldn\u2019t save the time"); }
    };
  });
}

/* ---------- Tier badges ---------- */
const TIER_LOOK = [
  ["#9aa6b8", "#5d6a80", "#ffffff"],
  ["#7cc4ff", "#2f7fe6", "#ffffff"],
  ["#5b93ff", "#1d4ed8", "#ffffff"],
  ["#3f6ff0", "#1e3a8a", "#ffffff"],
  ["#2f56d6", "#152b70", "#ffffff"],
  ["#6366f1", "#2e2a91", "#ffffff"],
  ["#26355f", "#0b1633", "#dfe7f5"],
  ["#14284f", "#050d22", "#f3c76a"]
];
const leaf = (x, y, r) => `<ellipse cx="${x}" cy="${y}" rx="2.6" ry="4.6" transform="rotate(${r} ${x} ${y})" fill="currentColor" stroke="none"/>`;
const TIER_MARK = [
  // Second: a stopwatch
  `<circle cx="32" cy="35" r="13"/><line x1="29" y1="17" x2="35" y2="17"/><line x1="32" y1="17" x2="32" y2="22"/><line x1="42" y1="23.5" x2="44.5" y2="21"/><line x1="32" y1="35" x2="32" y2="28"/>`,
  // Minute: a clock face
  `<circle cx="32" cy="32" r="14"/><line x1="32" y1="32" x2="32" y2="23"/><line x1="32" y1="32" x2="38" y2="35"/>`,
  // Hour: an hourglass
  `<line x1="22" y1="17" x2="42" y2="17"/><line x1="22" y1="47" x2="42" y2="47"/><path d="M25 17c0 8 7 10 7 15s-7 7-7 15M39 17c0 8-7 10-7 15s7 7 7 15"/><path d="M27.5 45c1-3.5 3-5 4.5-5s3.5 1.5 4.5 5z" fill="currentColor" stroke-width="1.5"/>`,
  // Day: the sun
  `<circle cx="32" cy="32" r="6.5"/>` + [0, 45, 90, 135, 180, 225, 270, 315].map(a => { const r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return `<line x1="${(32 + c * 11).toFixed(1)}" y1="${(32 + s * 11).toFixed(1)}" x2="${(32 + c * 15.5).toFixed(1)}" y2="${(32 + s * 15.5).toFixed(1)}"/>`; }).join(""),
  // Week: seven days in a ring
  Array.from({ length: 7 }, (_, k) => { const r = (k / 7) * 2 * Math.PI - Math.PI / 2; return `<circle cx="${(32 + Math.cos(r) * 13).toFixed(1)}" cy="${(32 + Math.sin(r) * 13).toFixed(1)}" r="${k ? 2.2 : 3.4}" fill="currentColor" stroke="none"/>`; }).join(""),
  // Month: the moon
  `<path d="M37.5 18.5a14 14 0 1 0 8 23.5a11 11 0 1 1-8-23.5z" fill="currentColor" stroke="none"/>`,
  // Year: Earth around the Sun
  `<ellipse cx="32" cy="32" rx="16" ry="8.5" transform="rotate(-24 32 32)"/><circle cx="32" cy="32" r="4.2" fill="currentColor" stroke="none"/><circle cx="45.6" cy="25.2" r="2.6" fill="currentColor" stroke="none"/>`,
  // Century: a laurel wreath around a star
  `<path d="M29 48c-9-2-14-10-12-21M35 48c9-2 14-10 12-21"/>` + [[22, 45.5, -62], [18.2, 39.5, -35], [16.6, 32.5, -12], [17.6, 25.5, 10]].map(([x, y, r]) => leaf(x, y, r) + leaf(64 - x, y, -r)).join("") + `<path d="M32 22.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="currentColor" stroke="none"/>`
];
function tierBadge(k, size = 28) {
  const [a, b, ink] = TIER_LOOK[k] || TIER_LOOK[0], id = "tg" + k;
  return `<svg class="tierbadge" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><circle cx="32" cy="32" r="31" fill="url(#${id})"/><circle cx="32" cy="32" r="28.5" fill="none" stroke="${ink}" stroke-opacity=".28" stroke-width="1.2"/><g fill="none" stroke="${ink}" color="${ink}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${TIER_MARK[k] || ""}</g></svg>`;
}

/* ---------- Profile ---------- */
function profileHead(p, friendsN, mineSelf) {
  return `<section class="phead">${avatar(p, true)}<h1>${esc(p.name)}</h1><p class="handle">@${esc(p.username)}${p.country ? " · " + esc(p.country) : ""}</p>${p.uniName ? `<p class="edu">${esc(p.uniName)}</p>` : ""}${mineSelf && p.schoolName ? `<p class="edu">${esc(p.schoolName)}</p>` : ""}${isOG(p) ? `<span class="ogchip">${og(p)}Player #${p.num}</span>` : ""}
  <div class="nums"><div><b>${(p.points || 0).toLocaleString("en")}</b><span>Points</span></div><button id="${mineSelf ? "myFriends" : "fr"}"><b>${friendsN}</b><span>Friends</span></button><div><b>${p.played || 0}</b><span>Days</span></div></div></section>`;
}
function profileTab() {
  const me = S.me; if (!me) return;
  const t = tierFor(me.points || 0);
  app.innerHTML = `<div class="bar-r"><button class="iconbtn" id="gear" aria-label="Settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button></div>
  ${profileHead(me, S.friends.length, true)}
  <section class="card tiercard"><div class="tierhead">${tierBadge(t.index, 56)}<b>${esc(t.name)}</b></div>
  ${t.next ? `<div class="meter"><span style="width:${Math.round(t.progress * 100)}%"></span></div><p>${(t.next.min - (me.points || 0)).toLocaleString("en")} to ${esc(t.next.name)}</p>` : `<p>Top tier</p>`}</section>
  <h2>Tiers</h2><ul class="list ladder">${TIERS.map((x, k) => `<li class="${k === t.index ? "on" : ""}">${tierBadge(k, 36)}<div class="who"><b>${esc(x.name)}</b></div><div class="val">${x.min.toLocaleString("en")}</div></li>`).join("")}</ul>`;
  $("#myFriends").onclick = () => openList(S.uid, "friends");
  if (me.uni) getDocs(query(collection(db, "users"), where("uni", "==", me.uni), limit(500))).then(snap => {
    const pts = me.points || 0, ahead = snap.docs.filter(d => d.id !== S.uid && (d.data().points || 0) > pts).length;
    const el = app.querySelector(".phead .edu"); if (el && S.tab === "profile" && !S.view.length) el.innerHTML = `${esc(me.uniName)} \u00b7 <b>#${ahead + 1}</b> of ${snap.docs.length}`;
  }).catch(() => {});
  $("#gear").onclick = () => push({ settings: true });
}
function settingsPage() {
  const me = S.me || {};
  app.innerHTML = `${backBtn()}<h1>Settings</h1>
  <h2>Profile</h2><button class="row-btn" id="ph">${avatar(me)}<span>Change photo</span></button>
  <label for="ct">Country</label><div id="ctSlot"></div><button class="btn line" id="saveCt">Save country</button>
  <h2>Education</h2>
  <button class="row-btn edu-row" id="eUni"><span class="lbl">University</span><span class="v">${esc(me.uniName || "Add")}</span></button>
  <button class="row-btn edu-row" id="eSch"><span class="lbl">School</span><span class="v">${esc(me.schoolName || "Add")}</span></button>
  <p class="sub">Your school is only shown to you.</p>
  <h2>Notifications</h2><div id="pushSlot"></div>
  <h2>Scoring</h2><ul class="list plain"><li><div class="who"><b>Correct answer</b></div><div class="val">10</div></li><li><div class="who"><b>On time</b></div><div class="val">20</div></li><li><div class="who"><b>Perfect ${NQ}/${NQ}</b></div><div class="val">50</div></li></ul>
  ${ADMINS.includes(S.uid) ? `<h2>Admin</h2><button class="row-btn edu-row" id="adm"><span class="lbl">Admin dashboard</span><span class="v">Open</span></button>` : ""}
  <button class="btn line danger" id="out">Sign out</button><p class="err" id="e"></p>`;
  $("#bk").onclick = back;
  if ($("#adm")) $("#adm").onclick = () => push({ admin: true });
  $("#eUni").onclick = () => push({ pick: "uni" });
  $("#eSch").onclick = () => push({ pick: "school" });
  countryPicker($("#ctSlot"), me.country || "");
  pushState().then(st => { const el = $("#pushSlot"); if (!el) return; if (st === "on") el.innerHTML = `<p class="sub">On</p>`; else if (st === "unsupported") el.innerHTML = `<p class="sub">Not available in this browser</p>`; else pushBlock(el); });
  $("#saveCt").onclick = async () => { const c = ($("#ct")?.value || "").trim(); if (!c) return; try { await updateDoc(doc(db, "users", S.uid), { country: c }); $("#e").textContent = "Saved"; } catch (err) { $("#e").textContent = "Couldn’t save the country."; } };
  $("#ph").onclick = async () => {
    const f = await pickFile($("#pic")); if (!f) return;
    try { await updateDoc(doc(db, "users", S.uid), { avatar: await shrink(f, 256, true) }); $("#e").textContent = "Photo updated"; } catch (err) { $("#e").textContent = "Couldn’t save the photo."; }
  };
  $("#out").onclick = async () => {
    const t = local.get("clocked-token");
    if (t) { await deleteDoc(doc(db, "tokens", t)).catch(() => {}); local.set("clocked-token", null); }
    S.view = []; doSignOut();
  };
}

/* ---------- Host view (#host): drop times so you can alert the group until push notifications exist ---------- */
function host() {
  const rows = [0, 1, 2, 3, 4, 5, 6].map(k => { const D = dayInfo(Date.now() + k * 864e5); return `<li><div class="who"><b>${k === 0 ? "Today" : k === 1 ? "Tomorrow" : D.key}</b><span>${D.num >= 1 ? "Day " + D.num : "Before launch"}</span></div><div class="val">${clock(D.drop)}</div></li>`; }).join("");
  app.innerHTML = `<h1>Host view</h1><p class="lead">Quiz opening times, Cairo time.</p><ul class="list" style="margin-top:20px">${rows}</ul><button class="btn line" id="bk">Back</button>`;
  $("#bk").onclick = () => { location.hash = ""; render(); };
}
