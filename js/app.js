import { CONFIG, firebaseConfig } from "./config.js";
import * as fb from "./firebase.js";
import { loadModels, detectFaces, startCamera, stopCamera } from "./face.js";
import { emptySignature, isEmpty, distanceTo, withRecent } from "./signature.js";
import { Tracker, bodyBox, containsPoint } from "./tracker.js";
import { distanceMeters, watchLocation } from "./geo.js";

const $ = id => document.getElementById(id);

const state = {
  uid: null,
  me: null,               // {id, name, available, lat, lon, signature}
  location: null,         // {lat, lon, accuracy, time}
  locationError: null,
  lastUpload: null,
  geoWatch: null,
  hitsUnsub: null,
  pendingHits: [],
  screen: null
};

// ---------------------------------------------------------------- helpers

function show(name) {
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== `screen-${name}`;
  state.screen = name;
}

function fail(message, err) {
  if (err) console.error(message, err);
  $("error-text").textContent = message + (err ? `\n\n(${err.code || err.message || err})` : "");
  show("error");
}

const lastCheckKey = () => `facetag:lastFaceCheck:${state.uid}`;
function faceCheckDue() {
  const last = Number(localStorage.getItem(lastCheckKey()) || 0);
  return Date.now() - last > CONFIG.faceCheckIntervalMs;
}

// ---------------------------------------------------------------- startup

async function boot() {
  show("loading");
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("PASTE")) {
    return fail("חסרות הגדרות Firebase.\nפתח את הקובץ js/config.js והדבק בו את ההגדרות מהקונסולה של Firebase (ההסבר ב-README).");
  }
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return fail("אין גישה למצלמה.\nצריך לפתוח את האתר בכתובת שמתחילה ב-https, בספארי.");
  }
  try {
    $("loading-text").textContent = "מתחבר לשרת…";
    fb.initFirebase();
    state.uid = await fb.waitForUser();
    await loadModels(step => { $("loading-text").textContent = `טוען ${step}…`; });
    $("loading-text").textContent = "טוען פרופיל…";
    state.me = await fb.fetchPlayer(state.uid);
  } catch (e) {
    return fail("הטעינה נכשלה. בדוק את החיבור לאינטרנט ואת ההגדרות ב-Firebase.", e);
  }

  if (!state.me) return show("profile");
  afterLogin();
  if (isEmpty(state.me.signature)) startCapture("enroll");
  else if (faceCheckDue()) startCapture("refresh");
  else showHome();
}

function afterLogin() {
  startLocation();
  if (!state.hitsUnsub) state.hitsUnsub = fb.listenForHits(state.uid, onHit);
}

// Automatic face check whenever the app comes back to the screen.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.screen === "home" && state.me && !isEmpty(state.me.signature) && faceCheckDue()) {
    startCapture("refresh");
  }
});

$("btn-retry").onclick = () => window.location.reload();

// ---------------------------------------------------------------- location

function startLocation() {
  if (state.geoWatch !== null) return;
  state.geoWatch = watchLocation(
    pos => {
      const first = !state.location;
      state.location = pos;
      state.locationError = null;
      maybeUpload(pos, first);
      renderLocation();
    },
    msg => { state.locationError = msg; renderLocation(); }
  );
}

function maybeUpload(pos, force) {
  const last = state.lastUpload;
  if (!force && last &&
      pos.time - last.time < CONFIG.locationUploadMinMs &&
      distanceMeters(pos, last) < CONFIG.locationUploadMinMeters) return;
  state.lastUpload = pos;
  fb.updateLocation(state.uid, pos).catch(e => console.warn("location upload", e));
}

function renderLocation() {
  const el = $("home-location");
  if (state.location) {
    el.textContent = `המיקום פעיל (דיוק ±${Math.round(state.location.accuracy)} מ׳). הוא מתעדכן בשרת רק כשהאתר פתוח.`;
  } else if (state.locationError) {
    el.textContent = `${state.locationError}. בלי מיקום, כל השחקנים נחשבים "בסביבה".`;
  } else {
    el.textContent = "מחפש מיקום…";
  }
}

// ---------------------------------------------------------------- profile

$("profile-form").addEventListener("submit", async e => {
  e.preventDefault();
  const name = $("profile-name").value.trim();
  if (!name) return;
  try {
    await fb.saveProfile(state.uid, name);
    state.me = { id: state.uid, name, available: true, lat: null, lon: null, signature: emptySignature() };
    afterLogin();
    startCapture("enroll");
  } catch (err) {
    fail("שמירת הפרופיל נכשלה.", err);
  }
});

// ---------------------------------------------------------------- face capture (enroll + automatic refresh)
//
// Refresh rule: a new selfie is added to YOUR signature only if it is already
// very close to it (CONFIG.updateDistance). The signature follows a new beard or
// haircut, but someone else holding your phone can't take it over.

const capture = { mode: null, running: false, samples: [], lastSample: 0, deadline: 0 };
const neededSamples = () => (capture.mode === "enroll" ? CONFIG.enrollSamples : CONFIG.refreshSamples);

async function startCapture(mode) {
  capture.mode = mode;
  capture.samples = [];
  capture.lastSample = 0;
  capture.running = false;

  $("capture-title").textContent = mode === "enroll" ? "רישום פנים" : "בדיקת פנים מהירה";
  $("capture-sub").textContent = mode === "enroll"
    ? "נצלם כמה תמונות כדי שאחרים יוכלו לזהות אותך במשחק."
    : "מעדכנים את חתימת הפנים שלך כדי שהזיהוי יישאר מדויק.";
  $("capture-progress").max = neededSamples();
  $("capture-progress").value = 0;
  $("capture-score").textContent = "";
  $("capture-msg").textContent = "מפעיל מצלמה…";
  $("btn-capture-skip").hidden = mode !== "refresh";
  $("btn-capture-start").hidden = true;
  show("capture");

  try {
    await startCamera($("capture-video"), "user");
  } catch (e) {
    console.warn(e);
    $("capture-msg").textContent = "אין גישה למצלמה. אשר גישה ולחץ על הכפתור.";
    $("btn-capture-start").hidden = false;
    return;
  }
  capture.running = true;
  capture.deadline = Date.now() + CONFIG.faceCheckTimeoutMs;
  $("capture-msg").textContent = "הסתכל למצלמה";
  captureLoop();
}

$("btn-capture-start").onclick = () => startCapture(capture.mode);
$("btn-capture-skip").onclick = () => finishCapture(null);

async function captureLoop() {
  if (!capture.running) return;
  if (capture.mode === "refresh" && Date.now() > capture.deadline) return finishCapture(null);
  try {
    const video = $("capture-video");
    const faces = await detectFaces(video);
    if (capture.running) handleCaptureFaces(faces, video);
  } catch (e) {
    console.error(e);
  }
  if (capture.running) requestAnimationFrame(captureLoop);
}

function handleCaptureFaces(faces, video) {
  const msg = $("capture-msg");
  if (faces.length === 0) { msg.textContent = "לא רואה פנים"; return; }
  if (faces.length > 1) { msg.textContent = "רק אדם אחד בפריים, בבקשה"; return; }
  const face = faces[0];
  if (face.box.w < video.videoWidth * 0.25) { msg.textContent = "קרב את הטלפון לפנים"; return; }

  const now = Date.now();
  if (now - capture.lastSample < 500) return;
  capture.lastSample = now;

  if (capture.mode === "enroll") {
    capture.samples.push(face.descriptor);
    msg.textContent = capture.samples.length < neededSamples() ? "מעולה, סובב קצת את הראש" : "שומר…";
  } else {
    const d = distanceTo(state.me.signature, face.descriptor);
    $("capture-score").textContent = `מרחק: ${d.toFixed(2)} (סף עדכון ${CONFIG.updateDistance})`;
    if (d <= CONFIG.updateDistance) {
      capture.samples.push(face.descriptor);
      msg.textContent = "מזהה אותך…";
    } else {
      msg.textContent = "לא בטוח שזה אתה, נסה אור טוב יותר";
    }
  }
  $("capture-progress").value = capture.samples.length;

  if (capture.samples.length >= neededSamples()) {
    const sig = capture.mode === "enroll"
      ? { enrolled: capture.samples, recent: [] }
      : withRecent(state.me.signature, capture.samples, CONFIG.maxRecentSamples);
    finishCapture(sig);
  }
}

async function finishCapture(sig) {
  capture.running = false;
  stopCamera($("capture-video"));
  if (sig) {
    $("capture-msg").textContent = "שומר…";
    try {
      await fb.saveSignature(state.uid, sig);
      state.me.signature = sig;
    } catch (e) {
      console.error(e);
      alert("שמירת חתימת הפנים בשרת נכשלה. נסה שוב.");
    }
  }
  if (isEmpty(state.me.signature)) return startCapture("enroll"); // enrollment can't be skipped
  localStorage.setItem(lastCheckKey(), String(Date.now()));
  showHome();
}

// ---------------------------------------------------------------- home

function showHome() {
  show("home");
  $("home-hello").textContent = `שלום, ${state.me.name}`;
  $("home-available").checked = state.me.available !== false;
  const s = state.me.signature;
  $("home-signature").textContent = `${s.enrolled.length} תמונות רישום, ${s.recent.length} עדכונים אחרונים`;
  renderLocation();
  refreshDebugPlayers();
}

$("home-available").onchange = e => {
  state.me.available = e.target.checked;
  fb.setAvailable(state.uid, state.me.available).catch(err => console.warn(err));
};
$("btn-reenroll").onclick = () => startCapture("enroll");
$("btn-play").onclick = () => startGame();
$("btn-refresh-players").onclick = () => refreshDebugPlayers();

$("btn-switch-user").onclick = async () => {
  const ok = confirm("להתנתק ולרשום שחקן חדש בטלפון הזה?\n\nהשחקן הנוכחי יישאר במשחק כמטרה, אבל לא תוכל לחזור ולהתחבר אליו.");
  if (!ok) return;
  try {
    if (state.hitsUnsub) state.hitsUnsub();
    await fb.logout();
  } finally {
    window.location.reload();
  }
};

async function refreshDebugPlayers() {
  const ul = $("debug-players");
  ul.textContent = "טוען…";
  try {
    const players = await fb.fetchAllPlayers();
    ul.textContent = "";
    if (!players.length) { ul.textContent = "אין שחקנים"; return; }
    for (const p of players) {
      const li = document.createElement("li");
      const dist = state.location && p.lat !== null
        ? `${Math.round(distanceMeters(state.location, { lat: p.lat, lon: p.lon }))} מ׳ ממך`
        : "מרחק לא ידוע";
      li.textContent = [
        p.name + (p.id === state.uid ? " (אתה)" : ""),
        dist,
        isEmpty(p.signature) ? "בלי חתימה" : `חתימה: ${p.signature.enrolled.length + p.signature.recent.length} תמונות`,
        p.available ? "" : "לא זמין"
      ].filter(Boolean).join(" · ");
      ul.appendChild(li);
    }
  } catch (e) {
    console.error(e);
    ul.textContent = "שגיאה בטעינת השחקנים";
  }
}

// ---------------------------------------------------------------- game

const game = {
  running: false, tracker: null, tracks: [], candidates: [], note: "",
  refreshTimer: null, lastShot: 0, score: 0, feedbackTimer: null
};

async function startGame() {
  show("game");
  game.score = 0;
  game.tracks = [];
  game.tracker = new Tracker(CONFIG);
  game.note = "טוען שחקנים…";
  updateHud();
  try {
    await startCamera($("game-video"), "environment");
  } catch (e) {
    console.warn(e);
    alert("אין גישה למצלמה. אשר גישה למצלמה בהגדרות של ספארי ונסה שוב.");
    return exitGame();
  }
  await refreshCandidates();
  game.refreshTimer = setInterval(refreshCandidates, CONFIG.candidateRefreshMs);
  game.running = true;
  resizeCanvas();
  gameLoop();
}

function exitGame() {
  game.running = false;
  clearInterval(game.refreshTimer);
  stopCamera($("game-video"));
  const c = $("game-canvas");
  c.getContext("2d").clearRect(0, 0, c.width, c.height);
  showHome();
}
$("btn-exit").onclick = exitGame;

/** GPS step: registered players near me (or everyone, if location is unknown). */
async function refreshCandidates() {
  try {
    const all = await fb.fetchAllPlayers();
    const here = state.location;
    game.candidates = all.filter(p =>
      p.id !== state.uid && p.available && !isEmpty(p.signature) &&
      (!here || p.lat === null || distanceMeters(here, { lat: p.lat, lon: p.lon }) <= CONFIG.nearbyRadiusMeters));
    game.note = here ? "" : "אין מיקום, כולם נחשבים בסביבה";
  } catch (e) {
    console.error(e);
    game.note = "שגיאה בטעינת שחקנים";
  }
  updateHud();
}

function updateHud() {
  $("hud-score").textContent = `פגיעות: ${game.score}`;
  $("hud-nearby").textContent = `שחקנים בסביבה: ${game.candidates.length}` + (game.note ? ` · ${game.note}` : "");
}

async function gameLoop() {
  if (!game.running) return;
  try {
    const faces = await detectFaces($("game-video"));
    if (!game.running) return;
    game.tracks = game.tracker.update(faces, game.candidates, Date.now());
    draw();
  } catch (e) {
    console.error(e);
  }
  if (game.running) requestAnimationFrame(gameLoop);
}

// Mapping between video pixels and the screen (video uses object-fit: cover).
function geometry() {
  const v = $("game-video");
  const dw = v.clientWidth, dh = v.clientHeight;
  const vw = v.videoWidth || 1, vh = v.videoHeight || 1;
  const scale = Math.max(dw / vw, dh / vh);
  return { scale, ox: (dw - vw * scale) / 2, oy: (dh - vh * scale) / 2, dw, dh };
}
const toScreen = (b, g) => ({ x: g.ox + b.x * g.scale, y: g.oy + b.y * g.scale, w: b.w * g.scale, h: b.h * g.scale });

function resizeCanvas() {
  const c = $("game-canvas");
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(c.clientWidth * dpr);
  c.height = Math.round(c.clientHeight * dpr);
  c.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", () => { if (state.screen === "game") resizeCanvas(); });

function draw() {
  const c = $("game-canvas");
  const ctx = c.getContext("2d");
  const g = geometry();
  ctx.clearRect(0, 0, g.dw, g.dh);
  ctx.textAlign = "center";
  ctx.direction = "rtl";

  for (const t of game.tracks) {
    const known = !!t.playerId;
    const color = known ? "#ff3b4f" : "rgba(210,210,210,0.85)";
    const body = toScreen(bodyBox(t.box), g);
    const face = toScreen(t.box, g);
    ctx.globalAlpha = t.visible ? 1 : 0.45;

    // Estimated body hitbox (dashed) + face box.
    ctx.strokeStyle = color;
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = known ? 2.5 : 1.5;
    ctx.strokeRect(body.x, body.y, body.w, body.h);
    ctx.setLineDash([]);
    ctx.lineWidth = known ? 3 : 2;
    ctx.strokeRect(face.x, face.y, face.w, face.h);

    // Label: name, plus the closest candidate and its distance (calibration aid).
    const title = known ? t.name : "לא שחקן";
    const sub = t.bestName !== null && t.bestDist !== null ? `${t.bestName} ${t.bestDist.toFixed(2)}` : "";
    const cx = face.x + face.w / 2;
    const top = Math.max(body.y, 70);
    ctx.font = "bold 15px -apple-system, sans-serif";
    const w = Math.max(ctx.measureText(title).width, sub ? ctx.measureText(sub).width * 0.85 : 0) + 16;
    const h = sub ? 40 : 24;
    ctx.fillStyle = known ? "rgba(255,59,79,0.9)" : "rgba(60,60,60,0.75)";
    ctx.fillRect(cx - w / 2, top - h - 4, w, h);
    ctx.fillStyle = "white";
    ctx.fillText(title, cx, top - h + 13);
    if (sub) {
      ctx.font = "12px ui-monospace, Menlo, monospace";
      ctx.fillText(sub, cx, top - 10);
    }
  }
  ctx.globalAlpha = 1;
}

function fire() {
  const now = Date.now();
  if (!game.running || now - game.lastShot < CONFIG.shotCooldownMs) return;
  game.lastShot = now;

  const flash = $("game-flash");
  flash.classList.remove("on");
  void flash.offsetWidth; // restart the animation
  flash.classList.add("on");

  // Crosshair (screen center) in video coordinates.
  const g = geometry();
  const p = { x: (g.dw / 2 - g.ox) / g.scale, y: (g.dh / 2 - g.oy) / g.scale };
  const faceCenterDist = t => Math.hypot(t.box.x + t.box.w / 2 - p.x, t.box.y + t.box.h / 2 - p.y);
  const under = game.tracks
    .filter(t => containsPoint(bodyBox(t.box), p))
    .sort((a, b) => faceCenterDist(a) - faceCenterDist(b));

  const hit = under.find(t => t.playerId);
  if (hit) {
    const victim = game.candidates.find(c => c.id === hit.playerId);
    game.score++;
    updateHud();
    showFeedback(`פגעת ב${hit.name}!`, "hit");
    if (victim) fb.recordHit(state.me, victim).catch(e => console.warn("recordHit", e));
  } else if (under.length) {
    showFeedback("זה לא שחקן", "civilian");
  } else {
    showFeedback("החטאה", "miss");
  }
}
$("btn-fire").onclick = fire;

function showFeedback(text, kind) {
  const el = $("game-feedback");
  el.textContent = text;
  el.className = `feedback ${kind}`;
  el.hidden = false;
  clearTimeout(game.feedbackTimer);
  game.feedbackTimer = setTimeout(() => { el.hidden = true; }, 1200);
}

// ---------------------------------------------------------------- incoming hits

function onHit(hit) {
  if (state.pendingHits.some(h => h.id === hit.id)) return;
  state.pendingHits.push(hit);
  renderHitModal();
}

function renderHitModal() {
  const h = state.pendingHits[0];
  $("hit-modal").hidden = !h;
  if (h) $("hit-text").textContent = `${h.shooterName} פגע בך.`;
}

$("btn-hit-ok").onclick = () => {
  const h = state.pendingHits.shift();
  if (h) fb.markHitSeen(h.id).catch(e => console.warn(e));
  renderHitModal();
};

boot();
