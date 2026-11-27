import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, deleteDoc, collection, query, where, getDocs, writeBatch, updateDoc, increment, serverTimestamp, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getMessaging, getToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import { firebaseConfig, vapidKey, GAME } from "./config.js";
import { dayInfo, clock, fmt, questionsFor, practiceSet, pointsFor, tierFor, TIERS } from "./game.js";

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

const $ = s => document.querySelector(s);
const app = $("#app");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeImg = u => typeof u === "string" && u.startsWith("data:image/") ? u : "";
const pair = (a, b) => a < b ? `${a}_${b}` : `${b}_${a}`;
const NQ = GAME.questions;

const S = { uid: null, me: null, friends: [], people: {}, requestsIn: [], requestsOut: [], tab: "today", busy: false, unsub: [] };
let ticker = null;

/* ---------- small helpers ---------- */
function avatar(p, big) {
  const img = safeImg(p?.avatar);
  const ini = esc((p?.name || "?").trim().charAt(0).toUpperCase());
  return `<span class="av${big ? " big" : ""}">${img ? `<img src="${img}" alt="">` : ini}</span>`;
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
    off: "Turn on notifications so your phone tells you the moment the drop lands.",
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

const DIAL = `<svg class="dial" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" stroke-width="6"/>${Array.from({ length: 12 }, (_, i) => `<line x1="60" y1="12" x2="60" y2="${i % 3 ? 18 : 24}" stroke="currentColor" stroke-width="${i % 3 ? 3 : 5}" transform="rotate(${i * 30} 60 60)"/>`).join("")}<line class="hand" x1="60" y1="60" x2="60" y2="20" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><circle cx="60" cy="60" r="6" fill="currentColor"/></svg>`;

function signIn() {
  $("#dayTag").textContent = "";
  app.innerHTML = `<section class="hero">${DIAL}<p class="kicker">Once a day. No warning.</p><h1>Nobody knows when.<br>Everybody plays.</h1></section>
  <p class="lead big">Your phone goes off. You have <b>5 minutes</b> to show up, <b>60 seconds</b> to answer <b>20 questions</b>, and <b>one selfie</b> to prove it was you. Then everyone sees who’s sharpest.</p>
  <button class="btn go" id="g">Continue with Google</button><p class="err" id="e"></p>
  <ol class="steps"><li><b>01</b><div><strong>The drop</strong><span>A random moment between 3 and 10 pm. Same time for everyone.</span></div></li><li><b>02</b><div><strong>The sprint</strong><span>20 questions against the clock. One shot. No do-overs.</span></div></li><li><b>03</b><div><strong>The proof</strong><span>Snap a selfie, see your friends’ scores, climb from Second to Century.</span></div></li></ol>`;
  $("#g").onclick = async () => {
    const p = new GoogleAuthProvider();
    try { await signInWithPopup(auth, p); }
    catch (err) { if (/popup/.test(err.code || "")) signInWithRedirect(auth, p); else $("#e").textContent = "Sign-in failed. Try again."; }
  };
}

function setup(user) {
  let photo = "";
  app.innerHTML = `<h1>Who’s playing?</h1><p class="lead">Pick a name your friends will recognise. Your username is how they find you.</p>
  <div style="margin-top:24px" class="row"><span id="pv">${avatar({ name: user.displayName }, true)}</span><button class="btn line small" id="ph">Add photo</button></div>
  <label for="nm">Name</label><input type="text" id="nm" maxlength="30" value="${esc(user.displayName || "")}">
  <label for="un">Username</label><input type="text" id="un" maxlength="20" autocapitalize="none" autocomplete="off" placeholder="3–20 letters, numbers or _">
  <p class="err" id="e"></p><button class="btn" id="go">Create profile</button>`;
  $("#ph").onclick = async () => { const f = await pickFile($("#pic")); if (!f) return; photo = await shrink(f, 256, true); $("#pv").innerHTML = avatar({ name: $("#nm").value, avatar: photo }, true); };
  $("#go").onclick = async () => {
    const name = $("#nm").value.trim(), un = $("#un").value.trim().toLowerCase();
    if (!name) return $("#e").textContent = "Add your name.";
    if (!/^[a-z0-9_]{3,20}$/.test(un)) return $("#e").textContent = "Usernames use 3–20 lowercase letters, numbers or _.";
    $("#go").disabled = true;
    if ((await getDoc(doc(db, "usernames", un))).exists()) { $("#go").disabled = false; return $("#e").textContent = "That username is taken."; }
    const b = writeBatch(db);
    b.set(doc(db, "usernames", un), { uid: user.uid });
    b.set(doc(db, "users", user.uid), { name, username: un, avatar: photo, points: 0, played: 0, createdAt: serverTimestamp() });
    try { await b.commit(); start(); }
    catch (err) { $("#go").disabled = false; $("#e").textContent = "Couldn't save. That username may have just been taken."; }
  };
}

function start() {
  $("#tabs").classList.remove("hidden");
  refreshPush();
  S.unsub.push(onSnapshot(doc(db, "users", S.uid), s => { S.me = { uid: S.uid, ...s.data() }; S.people[S.uid] = S.me; if (S.tab === "profile" && !S.busy) render(); }));
  S.unsub.push(onSnapshot(query(collection(db, "friendships"), where("members", "array-contains", S.uid)), async s => {
    S.friends = s.docs.map(d => d.data().members.find(m => m !== S.uid));
    await loadPeople(S.friends);
    if (S.tab === "friends" && !S.busy) render();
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

document.querySelectorAll(".tab").forEach(t => t.onclick = () => { if (S.busy) return; S.tab = t.dataset.tab; render(); });
addEventListener("hashchange", () => render());

function render() {
  clearInterval(ticker);
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === S.tab));
  const D = dayInfo();
  $("#dayTag").textContent = D.num >= 1 ? `Drop ${D.num}` : "Before launch";
  if (location.hash === "#host") return host();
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
    app.innerHTML = `<section class="hero dark">${DIAL}<p class="kicker">${D.num < 1 ? "Drop 1 lands tomorrow" : `Drop ${D.num} is coming`}</p><h1>Not yet.<br>Stay ready.</h1></section>
    <p class="lead big">${D.num < 1 ? "The very first drop lands tomorrow, somewhere between 3 and 10 pm. Nobody knows the exact minute. Not even us." : "Today’s drop is hiding somewhere between 3 and 10 pm. When your phone buzzes, you’ve got 5 minutes."}</p>
    <div id="pushSlot"></div>
    <ol class="steps"><li><b>01</b><div><strong>Same questions, same moment</strong><span>Everyone gets the exact same ${NQ} at the exact same time.</span></div></li><li><b>02</b><div><strong>${GAME.seconds} seconds. One shot.</strong><span>Every right answer counts. If it’s a tie, the faster player wins.</span></div></li><li><b>03</b><div><strong>Selfie or it didn’t happen</strong><span>One photo, no retakes. Friends’ results unlock when the window closes.</span></div></li></ol>
    <button class="btn line" id="prac">Warm up with a practice round</button><p class="note">Practice rounds don’t count. Use them to get fast.</p>`;
    $("#prac").onclick = () => play(practiceSet(), null);
    pushBlock($("#pushSlot"));
    if (D.num >= 1) ticker = setInterval(() => { if (Date.now() >= D.drop && !S.busy && S.tab === "today") render(); }, 5000);
    return;
  }
  const late = now > D.close;
  app.innerHTML = (late
    ? `<section class="hero dark">${DIAL}<p class="kicker">Dropped at ${clock(D.drop)}</p><h1>You missed it.</h1></section><p class="lead big">You can still play today, but your card will say <b>late</b> for everyone to see, and you lose the on-time bonus.</p>`
    : `<section class="hero live">${DIAL}<p class="kicker">Drop ${D.num} is live</p><h1>Go. Go. Go.</h1><div class="num" id="cd">${fmt(D.close - now)}</div><p class="sub">left to play on time</p></section>`)
    + `<button class="btn go" id="go">${late ? "Play anyway" : "Start the clock"}</button><p class="note">${NQ} questions. ${GAME.seconds} seconds. One go. No pausing.</p>`;
  $("#go").onclick = () => play(questionsFor(D.num), D);
  if (!late) ticker = setInterval(() => { const l = D.close - Date.now(); if (l <= 0) return render(); const c = $("#cd"); if (c) c.textContent = fmt(l); }, 500);
}

function play(qs, D) {
  clearInterval(ticker); S.busy = true;
  const startedAt = Date.now(), answers = Array(NQ).fill(null);
  let i = 0, lock = false, over = false;
  app.innerHTML = `<div class="bar"><span id="tb"></span></div><div class="qhead"><span id="qn"></span><span id="tl"></span></div><div class="q" id="qt"></div><div class="opts" id="op"></div>`;
  const show = () => {
    const q = qs[i]; $("#qn").textContent = `Question ${i + 1} of ${NQ}`; $("#qt").textContent = q.q;
    $("#op").innerHTML = q.opts.map((o, k) => `<button class="opt" data-k="${k}"><i>${"ABCD"[k]}</i><span>${esc(o)}</span></button>`).join(""); lock = false;
  };
  $("#op").onclick = e => {
    const b = e.target.closest(".opt"); if (!b || lock || over) return; lock = true;
    const q = qs[i], ok = q.opts[+b.dataset.k] === q.a; answers[i] = ok;
    b.classList.add(ok ? "right" : "wrong");
    if (!ok) $("#op").children[q.opts.indexOf(q.a)].classList.add("right");
    setTimeout(() => { if (over) return; i++; i < NQ ? show() : finish(); }, ok ? 220 : 600);
  };
  const tick = () => { const left = GAME.seconds - (Date.now() - startedAt) / 1000; $("#tb").style.width = Math.max(0, left / GAME.seconds * 100) + "%"; $("#tl").textContent = Math.max(0, Math.ceil(left)) + " s"; if (left <= 0) finish(); };
  const finish = async () => {
    if (over) return; over = true; clearInterval(ticker);
    const score = answers.filter(Boolean).length;
    const r = { score, secs: +Math.min(GAME.seconds, (Date.now() - startedAt) / 1000).toFixed(1), grid: answers.map(a => a === null ? 0 : a ? 1 : 2) };
    if (!D) { r.practice = true; return selfie(r, null); }
    r.late = startedAt > D.close; r.lateMin = Math.max(0, Math.round((startedAt - D.close) / 60000));
    r.points = pointsFor(score, r.late);
    app.innerHTML = `<div class="center">Saving your score…</div>`;
    const b = writeBatch(db);
    b.set(doc(db, "days", D.key, "plays", S.uid), { ...r, selfie: null, at: serverTimestamp() });
    b.update(doc(db, "users", S.uid), { points: increment(r.points), played: increment(1) });
    try { await b.commit(); selfie(r, D); }
    catch (err) { S.busy = false; app.innerHTML = `<h1>Couldn’t save.</h1><p class="lead">Your score didn’t go through. Check your connection. If you already played today, it only counts once.</p><button class="btn" id="bk">Back</button>`; $("#bk").onclick = render; }
  };
  show(); tick(); ticker = setInterval(tick, 200);
}

function selfie(r, D) {
  app.innerHTML = `<section class="hero dark"><p class="kicker">${r.practice ? "Practice round" : "You clocked"}</p><div class="num">${r.score}<span class="mute">/${NQ}</span></div><p class="sub">${r.secs} seconds${r.points != null ? ` · +${r.points} points` : ""}</p></section>
  <p class="lead big">${r.score >= 18 ? "Ridiculous." : r.score >= 14 ? "Sharp." : r.score >= 10 ? "Not bad." : "Rough one."} Now prove it was you. One selfie, no retakes.</p>
  <div class="shot">Front camera</div><button class="btn" id="snap">Take selfie</button><button class="btn line" id="skip">${r.practice ? "Skip" : "Post without a photo"}</button><p class="err" id="e"></p>`;
  $("#skip").onclick = async () => {
    if (!D) { S.busy = false; return render(); }
    try { await updateDoc(doc(db, "days", D.key, "plays", S.uid), { selfie: "none" }); S.busy = false; render(); }
    catch (err) { $("#e").textContent = "Couldn’t post. Try again."; }
  };
  $("#snap").onclick = async () => {
    const f = await pickFile($("#cam")); if (!f) return;
    const shot = await shrink(f, 720, false);
    if (!D) { S.busy = false; return showCard(r, shot, null); }
    try { await updateDoc(doc(db, "days", D.key, "plays", S.uid), { selfie: shot }); S.busy = false; render(); }
    catch (err) { $("#e").textContent = "Couldn’t upload the photo. Try again."; }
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
  const post = (p, k) => { const who = S.people[p.uid] || {}; return `<article class="post"><div class="row">${avatar(who)}<div class="who" style="flex:1"><b>${k + 1}. ${esc(who.name)}${p.uid === S.uid ? " (you)" : ""}</b><span class="mute">${esc(tierFor(who.points).name)} · ${p.late ? `<span class="red">${p.lateMin} min late</span>` : "on time"}</span></div><div class="val" style="font-weight:700;text-align:right">${p.score}/${NQ}<small class="mute" style="display:block;font-weight:500">${p.secs}s</small></div></div>
    ${safeImg(p.selfie) ? `<div class="shot"><img src="${safeImg(p.selfie)}" alt="${esc(who.name)}’s selfie"></div>` : ""}</article>`; };
  app.innerHTML = `<section class="hero dark"><p class="kicker">Drop ${D.num} · ${mine.late ? `${mine.lateMin} min late` : "on time"}</p><div class="num">${mine.score}<span class="mute">/${NQ}</span></div><p class="sub">${mine.secs} seconds · +${mine.points} points</p></section>
  <button class="btn line" id="card">Make share card</button>
  <h2>Today</h2>${open ? `<p class="lead">Everyone’s still playing. Results unlock at <b>${clock(D.close)}</b>.</p>` : !S.friends.length ? `<p class="lead">Nobody to beat yet. Add friends from the Friends tab and this becomes a leaderboard.</p>` : all.map(post).join("")}
  ${!open && waiting.length ? `<p class="note">Not played yet: ${waiting.map(u => esc(S.people[u]?.name || "Someone")).join(", ")}</p>` : ""}`;
  $("#card").onclick = () => showCard(mine, mine.selfie, D);
  if (open) ticker = setInterval(() => { if (Date.now() >= D.close && !S.busy && S.tab === "today") render(); }, 5000);
}

function showCard(r, shot, D) {
  const W = 1080, H = 1350, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  const F = '"Inter Tight", system-ui, sans-serif', me = S.me || {};
  const draw = img => {
    x.fillStyle = "#111113"; x.fillRect(0, 0, W, H);
    const px = 64, py = 150, pw = W - 128, ph = 800;
    x.save(); x.beginPath(); x.roundRect(px, py, pw, ph, 20); x.clip();
    if (img) { const s = Math.max(pw / img.width, ph / img.height), w = img.width * s, h = img.height * s; x.drawImage(img, px + (pw - w) / 2, py + (ph - h) / 2, w, h); }
    else { x.fillStyle = "#1d1d20"; x.fillRect(px, py, pw, ph); }
    x.restore();
    x.fillStyle = "#ededee"; x.font = `600 46px ${F}`; x.textAlign = "left"; x.fillText(r.practice ? "Clocked · Practice" : `Clocked · Drop ${D.num}`, px, 96);
    const tag = r.practice ? "Practice" : r.late ? `Late ${r.lateMin} min` : "On time";
    x.textAlign = "right"; x.fillStyle = r.late ? "#d7261e" : "#9a9aa0"; x.font = `500 40px ${F}`; x.fillText(tag, W - px, 96); x.textAlign = "left";
    x.fillStyle = "#ededee"; x.font = `800 170px ${F}`; x.fillText(`${r.score}/${NQ}`, px - 6, py + ph + 180);
    x.fillStyle = "#9a9aa0"; x.font = `500 44px ${F}`; x.fillText(`${r.secs}s · ${me.name ? me.name + " · " : ""}${tierFor(me.points).name}`, px, py + ph + 250);
    const sq = 30, gap = 9, gx = W - px - (10 * sq + 9 * gap);
    r.grid.forEach((g, k) => { x.fillStyle = g === 1 ? "#ededee" : g === 2 ? "#d7261e" : "#3a3a3f"; x.fillRect(gx + (k % 10) * (sq + gap), py + ph + 92 + Math.floor(k / 10) * (sq + gap), sq, sq); });
    app.innerHTML = `<img class="card" src="${c.toDataURL("image/jpeg", .9)}" alt="Result card"><p class="note">Press and hold the card to save or share it.</p><button class="btn" id="bk">Done</button>`;
    $("#bk").onclick = () => { S.busy = false; render(); };
  };
  S.busy = true;
  if (safeImg(shot)) { const img = new Image(); img.onload = () => draw(img); img.onerror = () => draw(null); img.src = shot; } else draw(null);
}

/* ---------- Friends ---------- */
function friendsTab() {
  const ranked = [S.uid, ...S.friends].map(u => S.people[u]).filter(Boolean).sort((a, b) => (b.points || 0) - (a.points || 0));
  const person = (p, right) => `<li>${avatar(p)}<div class="who"><b>${esc(p.name)}${p.uid === S.uid ? " (you)" : ""}</b><span>@${esc(p.username)} · ${esc(tierFor(p.points).name)}</span></div>${right}</li>`;
  app.innerHTML = `<h1>Your rivals</h1><p class="lead">Add people by username. The more friends, the better the bragging.</p>
  <label for="find">Add a friend by username</label><div class="row"><input type="text" id="find" autocapitalize="none" autocomplete="off" placeholder="username"><button class="btn small" id="add" style="min-height:50px">Add</button></div><p class="err" id="e"></p>
  ${S.requestsIn.length ? `<h2>Requests</h2><ul class="list">${S.requestsIn.filter(u => S.people[u]).map(u => person(S.people[u], `<div class="row"><button class="btn small" data-acc="${esc(u)}">Accept</button><button class="btn line small" data-dec="${esc(u)}">Decline</button></div>`)).join("")}</ul>` : ""}
  <h2>All-time leaderboard</h2><p class="note" style="margin:0 0 8px">Every drop adds up. Nobody ever drops down.</p>
  <ul class="list">${ranked.map((p, k) => person(p, `<div class="val">${(p.points || 0).toLocaleString("en")}<small>points</small></div>`).replace("<li>", `<li><span class="rank">${k + 1}</span>`)).join("")}</ul>
  ${!S.friends.length ? `<p class="note">No rivals yet. Send friends your username: <b>@${esc(S.me?.username)}</b></p>` : ""}
  ${S.requestsOut.length ? `<h2>Sent</h2><ul class="list">${S.requestsOut.filter(u => S.people[u]).map(u => person(S.people[u], `<button class="btn line small" data-can="${esc(u)}">Cancel</button>`)).join("")}</ul>` : ""}`;
  $("#add").onclick = addFriend;
  $("#find").onkeydown = e => { if (e.key === "Enter") addFriend(); };
  app.querySelectorAll("[data-acc]").forEach(b => b.onclick = () => accept(b.dataset.acc));
  app.querySelectorAll("[data-dec]").forEach(b => b.onclick = () => removeReq(b.dataset.dec, S.uid));
  app.querySelectorAll("[data-can]").forEach(b => b.onclick = () => removeReq(S.uid, b.dataset.can));
}

async function addFriend() {
  const e = $("#e"), un = $("#find").value.trim().toLowerCase().replace(/^@/, "");
  e.textContent = "";
  if (!/^[a-z0-9_]{3,20}$/.test(un)) return e.textContent = "Type a username.";
  const s = await getDoc(doc(db, "usernames", un));
  if (!s.exists()) return e.textContent = "No one has that username.";
  const them = s.data().uid;
  if (them === S.uid) return e.textContent = "That’s you.";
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
  try { await b.commit(); } catch (err) { const e = $("#e"); if (e) e.textContent = "Couldn’t accept. Try again."; }
}
async function removeReq(from, to) {
  const b = writeBatch(db); b.delete(doc(db, "requests", `${from}_${to}`));
  try { await b.commit(); } catch (err) {}
}

/* ---------- Profile ---------- */
function profileTab() {
  const me = S.me; if (!me) return;
  const t = tierFor(me.points || 0);
  app.innerHTML = `<div style="margin-top:32px" class="row">${avatar(me, true)}<div><h1 style="margin:0">${esc(me.name)}</h1><p class="lead">@${esc(me.username)}</p></div></div>
  <section class="hero dark rankhero"><p class="kicker">Your rank</p><h1>${esc(t.name)}</h1></section><div class="stats"><div><b>${t.next ? esc(t.next.name) : "Top"}</b><span>Next tier</span></div><div><b>${(me.points || 0).toLocaleString("en")}</b><span>Points</span></div><div><b>${me.played || 0}</b><span>Drops played</span></div></div>
  ${t.next ? `<div class="meter"><span style="width:${Math.round(t.progress * 100)}%"></span></div><p class="note" style="margin:0">${(t.next.min - (me.points || 0)).toLocaleString("en")} points to ${esc(t.next.name)}</p>` : `<p class="note">Top tier reached.</p>`}
  <h2>The ladder</h2><p class="note" style="margin:0 0 8px">Climb from a Second to a Century.</p><ul class="list ladder">${TIERS.map((x, k) => `<li class="${k === t.index ? "on" : ""}"><div class="who"><b>${esc(x.name)}</b></div><div class="val">${x.min.toLocaleString("en")}<small>points</small></div></li>`).join("")}</ul>
  <p class="note">Each drop: 10 points per correct answer, 20 for playing on time, 50 for a perfect ${NQ}/${NQ}.</p>
  <div id="pushSlot"></div><button class="btn line" id="ph">Change photo</button><button class="btn line" id="out">Sign out</button><p class="err" id="e"></p>`;
  pushBlock($("#pushSlot"));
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
  const rows = [0, 1, 2, 3, 4, 5, 6].map(k => { const D = dayInfo(Date.now() + k * 864e5); return `<li><div class="who"><b>${k === 0 ? "Today" : k === 1 ? "Tomorrow" : D.key}</b><span>${D.num >= 1 ? "Drop " + D.num : "Before launch"}</span></div><div class="val">${clock(D.drop)}</div></li>`; }).join("");
  app.innerHTML = `<h1>Host view</h1><p class="lead">Drop times in Cairo time.</p><ul class="list" style="margin-top:20px">${rows}</ul><button class="btn line" id="bk">Back</button>`;
  $("#bk").onclick = () => { location.hash = ""; render(); };
}
