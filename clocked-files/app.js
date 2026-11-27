import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, deleteDoc, collection, query, where, orderBy, limit, getDocs, writeBatch, updateDoc, increment, serverTimestamp, onSnapshot, runTransaction } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getMessaging, getToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import { firebaseConfig, vapidKey, GAME } from "./config.js";
import { dayInfo, clock, fmt, questionsFor, practiceSet, pointsFor, tierFor, TIERS } from "./game.js";
import { createGlobe, countryNames } from "./globe.js";

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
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
const og = p => isOG(p) ? `<span class="og" title="One of the first 100 players">OG</span>` : "";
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
function shrink(file, size, square) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (square) { const m = Math.min(sw, sh); sx = (sw - m) / 2; sy = (sh - m) / 2; sw = sh = m; c.width = c.height = size; }
      else { const s = Math.min(1, size / Math.max(sw, sh)); c.width = Math.round(sw * s); c.height = Math.round(sh * s); }
      c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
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
async function pushBlock(el) {
  const st = await pushState();
  const text = {
    off: "Turn on notifications to be told as soon as today’s quiz opens.",
    on: "",
    blocked: "Notifications are blocked for this site. Allow them in your browser’s site settings, then come back.",
    "ios-install": "On iPhone, notifications only work from the Home Screen app. Tap Share, then Add to Home Screen, then open Clocked from there.",
    unsupported: "This browser can’t show notifications. On Android, use Chrome."
  }[st];
  if (!el || !text) return;
  el.innerHTML = `<div class="push"><p>${text}</p>${st === "off" ? `<button class="btn" id="pushOn">Turn on notifications</button><p class="err" id="pushErr"></p>` : ""}</div>`;
  const b = el.querySelector("#pushOn");
  if (b) b.onclick = async () => {
    b.disabled = true;
    try { if (await enablePush(false)) { el.innerHTML = `<div class="push"><p>Notifications are on.</p></div>`; onMessage(messaging, () => { if (!S.busy && S.tab === "today") render(); }); } else { b.disabled = false; pushBlock(el); } }
    catch (e) { b.disabled = false; el.querySelector("#pushErr").textContent = "Couldn’t turn on notifications. Try again."; }
  };
}

/* ---------- auth and boot ---------- */
getRedirectResult(auth).catch(() => {});
onAuthStateChanged(auth, async user => {
  S.unsub.forEach(f => f()); S.unsub = [];
  if (!user) { S.uid = null; S.me = null; $("#tabs").classList.add("hidden"); return signIn(); }
  S.uid = user.uid;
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

function signIn() {
  $("#dayTag").textContent = "";
  app.innerHTML = `<section class="hero space"><canvas class="globe" id="gl" aria-label="A rotating globe"></canvas></section>
  <h1>Clocked</h1>
  <p class="lead">A short daily quiz. It opens at a different time each day, and everyone answers the same 20 questions.</p>
  <button class="btn primary" id="g">Continue with Google</button><p class="err" id="e"></p>
  <ul class="facts"><li><strong>Get notified</strong><span>The quiz opens once a day between 15:00 and 22:00. You have 5 minutes to play on time.</span></li><li><strong>Answer 20 questions in 60 seconds</strong><span>One attempt per day. Correct answers earn points.</span></li><li><strong>See how you rank</strong><span>Compare results with your friends, your country and the world.</span></li></ul>`;
  mountGlobe($("#gl"), g => g.showWorld());
  $("#g").onclick = async () => {
    const p = new GoogleAuthProvider();
    try { await signInWithPopup(auth, p); }
    catch (err) { if (/popup/.test(err.code || "")) signInWithRedirect(auth, p); else $("#e").textContent = "Sign-in failed. Please try again."; }
  };
}

function setup(user) {
  let photo = "";
  mountGlobe(null);
  app.innerHTML = `<h1>Create your profile</h1><p class="lead">Your username is how friends find you. Your country places you on the country leaderboard.</p>
  <div style="margin-top:24px" class="row"><span id="pv">${avatar({ name: user.displayName }, true)}</span><button class="btn line small" id="ph">Add photo</button></div>
  <label for="nm">Name</label><input type="text" id="nm" maxlength="30" value="${esc(user.displayName || "")}">
  <label for="un">Username</label><input type="text" id="un" maxlength="20" autocapitalize="none" autocomplete="off" placeholder="3–20 letters, numbers or _">
  <label for="ct">Country</label><div id="ctSlot"></div>
  <p class="err" id="e"></p><button class="btn primary" id="go">Create profile</button>`;
  countryPicker($("#ctSlot"), "");
  $("#ph").onclick = async () => { const f = await pickFile($("#pic")); if (!f) return; photo = await shrink(f, 256, true); $("#pv").innerHTML = avatar({ name: $("#nm").value, avatar: photo }, true); };
  $("#go").onclick = async () => {
    const name = $("#nm").value.trim(), un = $("#un").value.trim().toLowerCase(), country = ($("#ct")?.value || "").trim();
    if (!name) return $("#e").textContent = "Please add your name.";
    if (!/^[a-z0-9_]{3,20}$/.test(un)) return $("#e").textContent = "Usernames use 3–20 lowercase letters, numbers or _.";
    if (!country || country.startsWith("Loading")) return $("#e").textContent = "Please choose your country.";
    $("#go").disabled = true;
    if ((await getDoc(doc(db, "usernames", un))).exists()) { $("#go").disabled = false; return $("#e").textContent = "That username is taken."; }
    const b = writeBatch(db);
    b.set(doc(db, "usernames", un), { uid: user.uid });
    b.set(doc(db, "users", user.uid), { name, username: un, avatar: photo, country, points: 0, played: 0, createdAt: serverTimestamp() });
    try { await b.commit(); start(); }
    catch (err) { $("#go").disabled = false; $("#e").textContent = "Couldn’t save. That username may have just been taken."; }
  };
}

function start() {
  $("#tabs").classList.remove("hidden");
  refreshPush();
  S.unsub.push(onSnapshot(doc(db, "users", S.uid), s => { S.me = { uid: S.uid, ...s.data() }; if (s.exists() && s.data().num == null) claimNumber(); S.people[S.uid] = S.me; if (S.tab === "profile" && !S.busy) render(); }));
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
function goTab(tab, dir) {
  if (S.busy || !TABS.includes(tab)) return;
  if (tab === S.tab && !S.view.length) return window.scrollTo({ top: 0, behavior: "smooth" });
  const d = dir || Math.sign(TABS.indexOf(tab) - TABS.indexOf(S.tab));
  S.tab = tab; S.view = [];
  window.scrollTo(0, 0);
  app.dataset.dir = d > 0 ? "l" : d < 0 ? "r" : "";
  render();
}
document.querySelectorAll(".tab").forEach(t => t.onclick = () => goTab(t.dataset.tab));

/* Swipe left/right to move between sections. On the leaderboard globe, swipe switches Friends / Country / World. */
let touch = null;
document.addEventListener("touchstart", e => {
  if (e.touches.length !== 1) return (touch = null);
  const t = e.touches[0], el = e.target;
  touch = { x: t.clientX, y: t.clientY, at: Date.now(), globe: !!el.closest?.(".hero.board"), skip: !!el.closest?.("input,select,textarea,.opts,.shot,.nosw") };
}, { passive: true });
document.addEventListener("touchend", e => {
  if (!touch || touch.skip || S.busy || !S.uid || location.hash === "#host") return (touch = null);
  const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y, fast = Date.now() - touch.at < 700, g = touch.globe;
  touch = null;
  if (!fast || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
  const step = dx < 0 ? 1 : -1;
  if (S.view.length) { if (step < 0) back(); return; }
  if (g && S.tab === "board") {
    const modes = ["friends", "country", "world"], next = modes[modes.indexOf(S.board) + step];
    if (next) app.querySelector(`.seg-b[data-m="${next}"]`)?.click();
    return;
  }
  const next = TABS[TABS.indexOf(S.tab) + step];
  if (next) goTab(next, step);
}, { passive: true });
addEventListener("hashchange", () => render());

function render() {
  clearInterval(ticker);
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

/* ---------- Today ---------- */
async function todayTab() {
  const D = dayInfo(), now = Date.now();
  if (D.num >= 1 && now >= D.drop) {
    const mine = await getDoc(doc(db, "days", D.key, "plays", S.uid));
    if (S.tab !== "today" || S.busy) return;
    if (mine.exists()) return results(D, mine.data());
  }
  if (D.num < 1 || now < D.drop) {
    app.innerHTML = `<section class="card status"><span class="pill">${D.num < 1 ? "Starts tomorrow" : "Not open yet"}</span><h1>Today’s quiz</h1><p>${D.num < 1 ? "The first quiz opens tomorrow at a random time between 15:00 and 22:00." : "Opens at a random time between 15:00 and 22:00. You’ll have 5 minutes to play on time."}</p></section>
    <div id="pushSlot"></div>
    <h2>How it works</h2>
    <ul class="facts"><li><strong>Same questions for everyone</strong><span>All players get the same ${NQ} questions at the same time.</span></li><li><strong>${GAME.seconds} seconds, one attempt</strong><span>Each correct answer earns points. Ties go to the faster player.</span></li><li><strong>Results after the window closes</strong><span>Add a photo to your result. Friends’ results appear once the 5 minutes are up.</span></li></ul>
    <button class="btn line" id="prac">Try a practice round</button><p class="note">Practice rounds don’t count towards your points.</p>`;
    $("#prac").onclick = () => play(practiceSet(), null);
    pushBlock($("#pushSlot"));
    if (D.num >= 1) ticker = setInterval(() => { if (Date.now() >= D.drop && !S.busy && S.tab === "today") render(); }, 5000);
    return;
  }
  const late = now > D.close;
  app.innerHTML = (late
    ? `<section class="card status"><span class="pill muted">Opened at ${clock(D.drop)}</span><h1>Today’s quiz</h1><p>You can still play today. Your result will be marked late and won’t include the on-time bonus.</p></section>`
    : `<section class="card status live"><span class="pill">Open now</span><h1>Today’s quiz is open</h1><div class="count" id="cd">${fmt(D.close - now)}</div><p>left to play on time</p></section>`)
    + `<button class="btn primary" id="go">Start quiz</button><p class="note">${NQ} questions · ${GAME.seconds} seconds · one attempt</p>`;
  $("#go").onclick = () => play(questionsFor(D.num), D);
  if (!late) ticker = setInterval(() => { const l = D.close - Date.now(); if (l <= 0) return render(); const c = $("#cd"); if (c) c.textContent = fmt(l); }, 500);
}

function play(qs, D) {
  clearInterval(ticker); S.busy = true;
  const startedAt = Date.now(), answers = Array(NQ).fill(null);
  let i = 0, lock = false, over = false;
  app.innerHTML = `<div class="qhead"><span id="qn"></span><span id="tl"></span></div><div class="bar"><span id="tb"></span></div><div class="q" id="qt"></div><div class="opts" id="op"></div>`;
  const show = () => {
    const q = qs[i]; $("#qn").textContent = `Question ${i + 1} of ${NQ}`; $("#qt").textContent = q.q;
    $("#op").innerHTML = q.opts.map((o, k) => `<button class="opt" data-k="${k}" style="animation-delay:${k * 40}ms"><i>${"ABCD"[k]}</i><span>${esc(o)}</span></button>`).join(""); lock = false;
  };
  $("#op").onclick = e => {
    const b = e.target.closest(".opt"); if (!b || lock || over) return; lock = true;
    const q = qs[i], ok = q.opts[+b.dataset.k] === q.a; answers[i] = ok;
    b.classList.add(ok ? "right" : "wrong");
    if (!ok) $("#op").children[q.opts.indexOf(q.a)].classList.add("right");
    setTimeout(() => { if (over) return; i++; i < NQ ? show() : finish(); }, ok ? 260 : 650);
  };
  const tick = () => { const left = GAME.seconds - (Date.now() - startedAt) / 1000; $("#tb").style.width = Math.max(0, left / GAME.seconds * 100) + "%"; $("#tl").textContent = Math.max(0, Math.ceil(left)) + "s"; if (left <= 0) finish(); };
  const finish = async () => {
    if (over) return; over = true; clearInterval(ticker);
    const score = answers.filter(Boolean).length;
    const r = { score, secs: +Math.min(GAME.seconds, (Date.now() - startedAt) / 1000).toFixed(1), grid: answers.map(a => a === null ? 0 : a ? 1 : 2) };
    if (!D) { r.practice = true; return selfie(r, null); }
    r.late = startedAt > D.close; r.lateMin = Math.max(0, Math.round((startedAt - D.close) / 60000));
    r.points = pointsFor(score, r.late);
    app.innerHTML = `<div class="center">Saving your result…</div>`;
    const b = writeBatch(db);
    b.set(doc(db, "days", D.key, "plays", S.uid), { ...r, selfie: null, at: serverTimestamp() });
    b.update(doc(db, "users", S.uid), { points: increment(r.points), played: increment(1) });
    try { await b.commit(); selfie(r, D); }
    catch (err) { S.busy = false; app.innerHTML = `<h1>Your result wasn’t saved</h1><p class="lead">Check your connection and try again. Each day’s quiz can only be saved once.</p><button class="btn primary" id="bk">Back</button>`; $("#bk").onclick = render; }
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
  <p class="lead">Add a photo to your result. You can take one photo.</p>
  <div class="shot">Front camera</div><button class="btn primary" id="snap">Take photo</button><button class="btn line" id="skip">${r.practice ? "Done" : "Continue without a photo"}</button><p class="err" id="e"></p>`;
  countUp();
  $("#skip").onclick = async () => {
    if (!D) { S.busy = false; return render(); }
    try { await updateDoc(doc(db, "days", D.key, "plays", S.uid), { selfie: "none" }); S.busy = false; render(); }
    catch (err) { $("#e").textContent = "Couldn’t save. Please try again."; }
  };
  $("#snap").onclick = async () => {
    const f = await pickFile($("#cam")); if (!f) return;
    const shot = await shrink(f, 720, false);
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
  <button class="btn line" id="card">Create share image</button>
  <h2>Today’s results</h2>${open ? `<p class="lead">Results appear at ${clock(D.close)}, when the window closes.</p>` : !S.friends.length ? `<p class="lead">Add friends to compare today’s results.</p>` : all.map(post).join("")}
  ${!open && waiting.length ? `<p class="note">Not played yet: ${waiting.map(u => esc(S.people[u]?.name || "Someone")).join(", ")}</p>` : ""}`;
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
    app.innerHTML = `<img class="card-img" src="${c.toDataURL("image/jpeg", .9)}" alt="Result image"><p class="note">Press and hold the image to save or share it.</p><button class="btn primary" id="bk">Done</button>`;
    $("#bk").onclick = () => { S.busy = false; render(); };
  };
  S.busy = true;
  if (safeImg(shot)) { const img = new Image(); img.onload = () => draw(img); img.onerror = () => draw(null); img.src = shot; } else draw(null);
}

/* ---------- Leaderboard ---------- */
function personRow(p, k, right) {
  return `<li data-u="${esc(p.uid)}" style="animation-delay:${Math.min(k, 12) * 40}ms"><span class="rank">${k + 1}</span>${avatar(p)}<div class="who"><b>${esc(p.name)}${p.uid === S.uid ? " (you)" : ""}${og(p)}</b><span>${esc(tierFor(p.points).name)}${p.country ? " · " + esc(p.country) : ""}</span></div>${right}</li>`;
}
function boardTab() {
  const me = S.me || {};
  const seg = ["friends", "country", "world"].map(m => `<button class="seg-b${m === S.board ? " on" : ""}" data-m="${m}" role="tab">${m === "friends" ? "Friends" : m === "country" ? (me.country ? esc(me.country) : "Country") : "World"}</button>`).join("");
  app.innerHTML = `<h1>Leaderboard</h1>
  <section class="hero space board"><canvas class="globe" id="gl" aria-label="Globe showing the selected region"></canvas></section>
  <div class="seg" role="tablist">${seg}</div>
  <p class="note" id="sub"></p><ul class="list" id="lb"></ul><div id="extra"></div>`;
  mountGlobe($("#gl"));
  app.querySelectorAll(".seg-b").forEach(b => b.onclick = () => {
    S.board = b.dataset.m;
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
      sub = S.friends.length ? "You and your friends, by total points." : "Add friends from the Friends tab to compare points.";
      globe?.showWorld([...new Set(rows.map(p => p.country).filter(Boolean))]);
    } else if (mode === "country") {
      if (!me.country) {
        globe?.showWorld();
        $("#sub").textContent = "Choose your country to see its leaderboard.";
        $("#lb").innerHTML = "";
        $("#extra").innerHTML = `<div id="ctSlot"></div><button class="btn primary" id="saveCt">Save country</button><p class="err" id="e"></p>`;
        countryPicker($("#ctSlot"), "");
        $("#saveCt").onclick = async () => { const c = ($("#ct")?.value || "").trim(); if (!c) return $("#e").textContent = "Please choose a country."; try { await updateDoc(doc(db, "users", S.uid), { country: c }); S.me.country = c; boardTab(); } catch (e) { $("#e").textContent = "Couldn’t save. Please try again."; } };
        return;
      }
      globe?.focusCountry(me.country);
      const snap = await getDocs(query(collection(db, "users"), where("country", "==", me.country), limit(300)));
      rows = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => (b.points || 0) - (a.points || 0));
      sub = `Top players in ${me.country}, by total points.`;
    } else {
      globe?.showWorld();
      const snap = await getDocs(query(collection(db, "users"), orderBy("points", "desc"), limit(50)));
      rows = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
      sub = "Top 50 players worldwide, by total points.";
      if (S.board === "world") globe?.showWorld([...new Set(rows.map(p => p.country).filter(Boolean))]);
    }
  } catch (e) { sub = "Couldn’t load the leaderboard. Please try again."; }
  if (S.tab !== "board" || S.board !== mode || !$("#lb")) return;
  const top = rows.slice(0, 50), myIdx = rows.findIndex(p => p.uid === S.uid);
  $("#sub").textContent = sub;
  $("#lb").innerHTML = top.map((p, k) => personRow(p, k, pts(p)).replace("<li ", `<li class="${p.uid === S.uid ? "me" : ""}" `)).join("")
    + (myIdx >= 50 ? personRow(rows[myIdx], myIdx, pts(rows[myIdx])).replace("<li ", '<li class="me" ') : "");
  rows.forEach(p => { if (!S.people[p.uid]) S.people[p.uid] = p; });
  linkRows($("#lb"));
}

/* ---------- Friends ---------- */
function friendsTab() {
  const list = S.friends.map(u => S.people[u]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const person = (p, right) => `<li data-u="${esc(p.uid)}">${avatar(p)}<div class="who"><b>${esc(p.name)}${og(p)}</b><span>@${esc(p.username)}${p.country ? " · " + esc(p.country) : ""}</span></div>${right}</li>`;
  app.innerHTML = `<h1>Friends</h1><p class="lead">Add friends by username to compare daily results and points.</p>
  <label for="find">Username</label><div class="row"><input type="text" id="find" autocapitalize="none" autocomplete="off" placeholder="e.g. sara_k"><button class="btn primary small" id="add">Add</button></div><p class="err" id="e"></p>
  ${S.requestsIn.length ? `<h2>Requests</h2><ul class="list">${S.requestsIn.filter(u => S.people[u]).map(u => person(S.people[u], `<div class="row reqbtns"><button class="btn primary small" data-acc="${esc(u)}">Accept</button><button class="btn line small" data-dec="${esc(u)}">Decline</button></div>`)).join("")}</ul>` : ""}
  <h2>Your friends</h2>
  ${list.length ? `<ul class="list">${list.map(p => person(p, `<div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div>`)).join("")}</ul>` : `<p class="note">No friends yet. Share your username: <b>@${esc(S.me?.username)}</b></p>`}
  ${S.requestsOut.length ? `<h2>Sent requests</h2><ul class="list">${S.requestsOut.filter(u => S.people[u]).map(u => person(S.people[u], `<button class="btn line small" data-can="${esc(u)}">Cancel</button>`)).join("")}</ul>` : ""}`;
  $("#add").onclick = addFriend;
  $("#find").onkeydown = e => { if (e.key === "Enter") addFriend(); };
  linkRows(app);
  app.querySelectorAll("[data-acc]").forEach(b => b.onclick = e => { e.stopPropagation(); accept(b.dataset.acc); });
  app.querySelectorAll("[data-dec]").forEach(b => b.onclick = e => { e.stopPropagation(); removeReq(b.dataset.dec, S.uid); });
  app.querySelectorAll("[data-can]").forEach(b => b.onclick = e => { e.stopPropagation(); removeReq(S.uid, b.dataset.can); });
  mutualsInto(app);
}

async function addFriend() {
  const e = $("#e"), un = $("#find").value.trim().toLowerCase().replace(/^@/, "");
  e.textContent = "";
  if (!/^[a-z0-9_]{3,20}$/.test(un)) return e.textContent = "Enter a username.";
  const s = await getDoc(doc(db, "usernames", un));
  if (!s.exists()) return e.textContent = "No one has that username.";
  const them = s.data().uid;
  if (them === S.uid) return e.textContent = "That’s your own username.";
  if (S.friends.includes(them)) return e.textContent = "You’re already friends.";
  if (S.requestsIn.includes(them)) return accept(them);
  if (S.requestsOut.includes(them)) return e.textContent = "Request already sent.";
  const b = writeBatch(db);
  b.set(doc(db, "requests", `${S.uid}_${them}`), { from: S.uid, to: them, at: serverTimestamp() });
  try { await b.commit(); $("#find").value = ""; } catch (err) { e.textContent = "Couldn’t send the request."; }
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
function openUser(uid) { if (!uid) return; if (uid === S.uid && !S.view.length) return goTab("profile"); S.view.push({ uid }); app.dataset.dir = "l"; window.scrollTo(0, 0); render(); }
function openList(uid, kind) { S.view.push({ uid, list: kind }); app.dataset.dir = "l"; window.scrollTo(0, 0); render(); }
function back() { S.view.pop(); app.dataset.dir = "r"; render(); }

async function userPage(v) {
  const uid = v.uid;
  app.innerHTML = `<button class="backbtn" id="bk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>Back</button><div id="up"><div class="skeleton" style="height:120px;margin-top:16px"></div></div>`;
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
      $("#up").innerHTML = `<h1>${title}</h1><p class="lead">${rows.length} ${rows.length === 1 ? "person" : "people"}</p>
      ${rows.length ? `<ul class="list">${rows.map(row).join("")}</ul>` : `<p class="note">${v.list === "mutual" ? "No mutual friends yet." : "No friends yet."}</p>`}`;
      linkRows($("#up")); if (v.list !== "mutual") mutualsInto($("#up"));
      return;
    }
    const t = tierFor(p.points || 0), isFriend = S.friends.includes(uid), me = uid === S.uid;
    const pending = S.requestsOut.includes(uid), incoming = S.requestsIn.includes(uid);
    $("#up").innerHTML = `<div class="row" style="margin-top:16px">${avatar(p, true)}<div><h1 style="margin:0">${esc(p.name)}${og(p)}</h1><p class="lead">@${esc(p.username)}${p.country ? " · " + esc(p.country) : ""}</p></div></div>
    ${!me && mutual.length ? `<button class="mutline" id="mut"><span class="avs">${mutual.slice(0, 3).map(u => avatar(S.people[u])).join("")}</span><span>Friends with ${mutual.slice(0, 2).map(u => `<b>${esc(S.people[u]?.name || "")}</b>`).join(mutual.length === 2 ? " and " : ", ")}${mutual.length > 2 ? ` and ${mutual.length - 2} more` : ""}</span></button>` : ""}
    <div class="stats"><div><b>${(p.points || 0).toLocaleString("en")}</b><span>Points</span></div><div><b>${esc(t.name)}</b><span>Tier</span></div><button class="stat" id="fr"><b>${theirs.length}</b><span>Friends</span></button></div>
    <div class="stats two"><div><b>${p.played || 0}</b><span>Days played</span></div>${me ? `<div><b>${Number.isInteger(p.num) ? "#" + p.num : "—"}</b><span>Player number</span></div>` : `<button class="stat" id="mf"><b>${mutual.length}</b><span>Mutual friends</span></button>`}</div>
    ${isOG(p) ? `<section class="card ogcard"><span class="og big">OG</span><div><b>Player #${p.num}</b><span>One of the first 100 players on Clocked.</span></div></section>` : ""}
    ${me ? "" : isFriend ? `<p class="note">You’re friends.</p>` : incoming ? `<button class="btn primary" id="acc">Accept friend request</button>` : pending ? `<button class="btn line" disabled>Request sent</button>` : `<button class="btn primary" id="addu">Add friend</button>`}<p class="err" id="e"></p>`;
    $("#fr").onclick = () => openList(uid, "friends");
    if ($("#mf")) $("#mf").onclick = () => openList(uid, "mutual");
    if ($("#mut")) $("#mut").onclick = () => openList(uid, "mutual");
    if ($("#acc")) $("#acc").onclick = async () => { await accept(uid); render(); };
    if ($("#addu")) $("#addu").onclick = async () => {
      $("#addu").disabled = true;
      try { await setDoc(doc(db, "requests", `${S.uid}_${uid}`), { from: S.uid, to: uid, at: serverTimestamp() }); $("#addu").textContent = "Request sent"; }
      catch (e) { $("#addu").disabled = false; $("#e").textContent = "Couldn’t send the request."; }
    };
  } catch (e) { if ($("#up")) $("#up").innerHTML = `<p class="note">Couldn’t load this profile. Please try again.</p>`; }
}

/* ---------- Profile ---------- */
function profileTab() {
  const me = S.me; if (!me) return;
  const t = tierFor(me.points || 0);
  app.innerHTML = `<div style="margin-top:24px" class="row">${avatar(me, true)}<div><h1 style="margin:0">${esc(me.name)}</h1><p class="lead">@${esc(me.username)}${me.country ? " · " + esc(me.country) : ""}</p></div></div>
  ${isOG(me) ? `<section class="card ogcard"><span class="og big">OG</span><div><b>Player #${me.num}</b><span>One of the first 100 players on Clocked. This badge is permanent.</span></div></section>` : Number.isInteger(me.num) ? `<p class="lead">Player #${me.num}</p>` : ""}
  <section class="card tiercard"><span class="pill">Current tier</span><div class="tiername">${esc(t.name)}</div>
  ${t.next ? `<div class="meter"><span style="width:${Math.round(t.progress * 100)}%"></span></div><p>${(t.next.min - (me.points || 0)).toLocaleString("en")} points to ${esc(t.next.name)}</p>` : `<p>Highest tier reached.</p>`}</section>
  <div class="stats"><div><b>${(me.points || 0).toLocaleString("en")}</b><span>Points</span></div><div><b>${me.played || 0}</b><span>Days played</span></div><button class="stat" id="myFriends"><b>${S.friends.length}</b><span>Friends</span></button></div>
  <h2>Tiers</h2><ul class="list ladder">${TIERS.map((x, k) => `<li class="${k === t.index ? "on" : ""}"><div class="who"><b>${esc(x.name)}</b></div><div class="val">${x.min.toLocaleString("en")}<small>points</small></div></li>`).join("")}</ul>
  <p class="note">Each day: 10 points per correct answer, 20 for playing on time, and 50 for a perfect ${NQ}/${NQ}.</p>
  <h2>Settings</h2>
  <label for="ct">Country</label><div id="ctSlot"></div><button class="btn line" id="saveCt">Update country</button>
  <div id="pushSlot"></div><button class="btn line" id="ph">Change photo</button><button class="btn line" id="out">Sign out</button><p class="err" id="e"></p>`;
  countryPicker($("#ctSlot"), me.country || "");
  pushBlock($("#pushSlot"));
  $("#myFriends").onclick = () => openList(S.uid, "friends");
  $("#saveCt").onclick = async () => { const c = ($("#ct")?.value || "").trim(); if (!c) return $("#e").textContent = "Please choose a country."; try { await updateDoc(doc(db, "users", S.uid), { country: c }); } catch (err) { $("#e").textContent = "Couldn’t save the country."; } };
  $("#ph").onclick = async () => {
    const f = await pickFile($("#pic")); if (!f) return;
    try { await updateDoc(doc(db, "users", S.uid), { avatar: await shrink(f, 256, true) }); } catch (err) { $("#e").textContent = "Couldn’t save the photo."; }
  };
  $("#out").onclick = async () => {
    const t = local.get("clocked-token");
    if (t) { await deleteDoc(doc(db, "tokens", t)).catch(() => {}); local.set("clocked-token", null); }
    signOut(auth);
  };
}

/* ---------- Host view (#host): drop times so you can alert the group until push notifications exist ---------- */
function host() {
  const rows = [0, 1, 2, 3, 4, 5, 6].map(k => { const D = dayInfo(Date.now() + k * 864e5); return `<li><div class="who"><b>${k === 0 ? "Today" : k === 1 ? "Tomorrow" : D.key}</b><span>${D.num >= 1 ? "Day " + D.num : "Before launch"}</span></div><div class="val">${clock(D.drop)}</div></li>`; }).join("");
  app.innerHTML = `<h1>Host view</h1><p class="lead">Quiz opening times, Cairo time.</p><ul class="list" style="margin-top:20px">${rows}</ul><button class="btn line" id="bk">Back</button>`;
  $("#bk").onclick = () => { location.hash = ""; render(); };
}
