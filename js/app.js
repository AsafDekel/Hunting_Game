import { CONFIG, firebaseConfig } from "./config.js";
import * as fb from "./firebase.js";
import { loadModels, detectFaces, startCamera, stopCamera } from "./face.js";
import { emptySignature, isEmpty, distanceTo, withRecent, withAssisted, allSamples } from "./signature.js";
import { Tracker, bodyBox, containsPoint } from "./tracker.js";
import { distanceMeters, watchLocation } from "./geo.js";
import { play, unlockAudio, isMuted, setMuted } from "./sound.js";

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

// Every tap unlocks audio (required on iOS; cheap to repeat).
document.addEventListener("pointerdown", unlockAudio, { passive: true });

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

// ---------------------------------------------------------------- face capture
//
// Modes:
//   enroll  — guided selfies: straight, both sides, chin up/down, and farther away.
//             Variety of angles and distances is what makes recognition work in the game.
//   assist  — a friend photographs you with the BACK camera from 1–3 m, exactly
//             like the game sees you. The best fix for "it doesn't recognise me".
//   refresh — automatic quick check on app open. A selfie is added to your
//             signature only if it already matches you closely (CONFIG.updateDistance).

const ENROLL_STEPS = [
  { key: "front", text: "הסתכל ישר למצלמה", count: 3 },
  { key: "side1", text: "סובב את הראש קצת לצד אחד", count: 2 },
  { key: "side2", text: "עכשיו קצת לצד השני", count: 2 },
  { key: "up",    text: "הרם קצת את הסנטר", count: 2 },
  { key: "down",  text: "הורד קצת את הסנטר", count: 2 },
  { key: "far",   text: "עכשיו הרחק את הטלפון, יד ישרה", count: 3 }
];
const ASSIST_STEPS = [
  { key: "assist", text: "חבר: צלם אותו מ-1 עד 3 מטרים, מכמה זוויות. רק הוא בפריים.", count: CONFIG.assistSamples }
];
const REFRESH_STEPS = [
  { key: "refresh", text: "הסתכל למצלמה", count: CONFIG.refreshSamples }
];

const capture = {
  mode: null, steps: [], stepIndex: 0, stepCount: 0, stepStarted: 0,
  running: false, samples: [], lastSample: 0, deadline: 0,
  base: null, frontPoses: [], side1Sign: 0
};

const totalNeeded = () => capture.steps.reduce((n, s) => n + s.count, 0);
const currentStep = () => capture.steps[capture.stepIndex];

function renderCaptureStep() {
  const step = currentStep();
  $("capture-step").textContent = capture.steps.length > 1 ? `שלב ${capture.stepIndex + 1} מתוך ${capture.steps.length}` : "";
  $("capture-sub").textContent = step ? step.text : "";
  $("capture-progress").max = totalNeeded();
  $("capture-progress").value = capture.samples.length;
}

async function startCapture(mode) {
  Object.assign(capture, {
    mode, stepIndex: 0, stepCount: 0, stepStarted: Date.now(), running: false,
    samples: [], lastSample: 0, base: null, frontPoses: [], side1Sign: 0,
    steps: mode === "enroll" ? ENROLL_STEPS : mode === "assist" ? ASSIST_STEPS : REFRESH_STEPS
  });

  $("capture-title").textContent =
    mode === "enroll" ? "רישום פנים" : mode === "assist" ? "שיפור זיהוי עם חבר" : "בדיקת פנים מהירה";
  $("capture-score").textContent = "";
  $("capture-msg").textContent = "מפעיל מצלמה…";
  // First enrollment can't be skipped; a re-enrollment or the other modes can be cancelled.
  $("btn-capture-skip").hidden = mode === "enroll" && isEmpty(state.me.signature);
  $("btn-capture-skip").textContent = mode === "refresh" ? "דלג" : "ביטול";
  $("btn-capture-start").hidden = true;
  const video = $("capture-video");
  video.classList.toggle("mirror", mode !== "assist");
  renderCaptureStep();
  show("capture");

  try {
    await startCamera(video, mode === "assist" ? "environment" : "user");
  } catch (e) {
    console.warn(e);
    $("capture-msg").textContent = "אין גישה למצלמה. אשר גישה ולחץ על הכפתור.";
    $("btn-capture-start").hidden = false;
    return;
  }
  capture.running = true;
  capture.stepStarted = Date.now();
  capture.deadline = Date.now() + CONFIG.faceCheckTimeoutMs;
  $("capture-msg").textContent = "";
  captureLoop();
}

$("btn-capture-start").onclick = () => startCapture(capture.mode);
$("btn-capture-skip").onclick = () => finishCapture(null);

async function captureLoop() {
  if (!capture.running) return;
  if (capture.mode === "refresh" && Date.now() > capture.deadline) return finishCapture(null);
  try {
    const video = $("capture-video");
    const size = capture.mode === "assist" ? CONFIG.gameDetectorInputSize : CONFIG.enrollDetectorInputSize;
    const faces = await detectFaces(video, size);
    if (capture.running) handleCaptureFaces(faces, video);
  } catch (e) {
    console.error(e);
  }
  if (capture.running) requestAnimationFrame(captureLoop);
}

/** Does this face match what the current enrollment step asks for? Returns "" if OK, else a hint. */
function poseHint(step, face, video) {
  const w = face.box.w / video.videoWidth;
  const timedOut = Date.now() - capture.stepStarted > CONFIG.poseStepTimeoutMs;
  const base = capture.base;
  const dYaw = base ? face.pose.yaw - base.yaw : 0;
  const dPitch = base ? face.pose.pitch - base.pitch : 0;

  switch (step.key) {
    case "front":
      if (w < 0.2) return "קרב את הטלפון לפנים";
      if (Math.abs(face.pose.yaw) > 0.12 && !timedOut) return "הסתכל ישר למצלמה";
      return "";
    case "side1":
      if (Math.abs(dYaw) < 0.15 && !timedOut) return "סובב עוד קצת";
      return "";
    case "side2":
      if (!timedOut && (Math.abs(dYaw) < 0.15 || Math.sign(dYaw) === capture.side1Sign)) return "לצד השני";
      return "";
    case "up":
      if (dPitch > -0.07 && !timedOut) return "הרם עוד קצת את הסנטר";
      return "";
    case "down":
      if (dPitch < 0.07 && !timedOut) return "הורד עוד קצת את הסנטר";
      return "";
    case "far": {
      const longTimeout = Date.now() - capture.stepStarted > CONFIG.poseStepTimeoutMs * 2;
      if (face.box.w < CONFIG.minFacePx * 1.5) return "קצת יותר קרוב";
      if (base && !longTimeout && w > base.width * (timedOut ? 0.9 : 0.75)) return "הרחק עוד את הטלפון";
      return "";
    }
    case "assist":
      if (face.box.w < CONFIG.minFacePx) return "רחוק מדי, התקרב קצת";
      return "";
    case "refresh":
      if (w < 0.2) return "קרב את הטלפון לפנים";
      return "";
  }
  return "";
}

function handleCaptureFaces(faces, video) {
  const msg = $("capture-msg");
  if (faces.length === 0) { msg.textContent = "לא רואה פנים"; return; }
  if (faces.length > 1) { msg.textContent = "רק אדם אחד בפריים, בבקשה"; return; }
  const face = faces[0];
  const step = currentStep();
  if (!step) return;

  const hint = poseHint(step, face, video);
  if (hint) { msg.textContent = hint; return; }

  const now = Date.now();
  const spacing = capture.mode === "assist" ? 700 : 400;
  if (now - capture.lastSample < spacing) return;

  // Identity checks: enrollment samples must be the same person as the first one;
  // assist/refresh samples must already resemble the stored signature.
  if (capture.mode === "enroll" && capture.samples.length) {
    const d = Math.min(...capture.samples.map(s => distanceTo({ enrolled: [s] }, face.descriptor)));
    if (d > 0.7) { msg.textContent = "רק אתה בפריים, בבקשה"; return; }
  }
  if (capture.mode === "assist" || capture.mode === "refresh") {
    const limit = capture.mode === "assist" ? CONFIG.assistMaxDistance : CONFIG.updateDistance;
    const d = distanceTo(state.me.signature, face.descriptor);
    $("capture-score").textContent = `מרחק: ${d.toFixed(2)} (סף ${limit})`;
    if (d > limit) {
      msg.textContent = capture.mode === "assist" ? "לא בטוח שזה אתה, נסה אור טוב יותר" : "לא בטוח שזה אתה, נסה אור טוב יותר";
      return;
    }
  }

  capture.lastSample = now;
  capture.samples.push(face.descriptor);
  capture.stepCount++;
  play("tick");
  msg.textContent = "מעולה!";

  if (step.key === "front") {
    capture.frontPoses.push({ yaw: face.pose.yaw, pitch: face.pose.pitch, width: face.box.w / video.videoWidth });
    const n = capture.frontPoses.length;
    capture.base = capture.frontPoses.reduce((a, p) => ({
      yaw: a.yaw + p.yaw / n, pitch: a.pitch + p.pitch / n, width: a.width + p.width / n
    }), { yaw: 0, pitch: 0, width: 0 });
  }
  if (step.key === "side1" && capture.base) capture.side1Sign = Math.sign(face.pose.yaw - capture.base.yaw) || 1;

  if (capture.stepCount >= step.count) {
    capture.stepIndex++;
    capture.stepCount = 0;
    capture.stepStarted = Date.now();
  }
  renderCaptureStep();

  if (capture.stepIndex >= capture.steps.length) {
    const sig = state.me.signature;
    const result =
      capture.mode === "enroll" ? { enrolled: capture.samples, assisted: [], recent: [] } :
      capture.mode === "assist" ? withAssisted(sig, capture.samples, CONFIG.maxAssistedSamples) :
      withRecent(sig, capture.samples, CONFIG.maxRecentSamples);
    play("done");
    finishCapture(result);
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
  if (capture.mode !== "assist") localStorage.setItem(lastCheckKey(), String(Date.now()));
  showHome();
}

// ---------------------------------------------------------------- home

function showHome() {
  show("home");
  $("home-hello").textContent = `שלום, ${state.me.name}`;
  $("home-available").checked = state.me.available !== false;
  $("home-sound").checked = !isMuted();
  const s = state.me.signature;
  $("home-signature").textContent =
    `${allSamples(s).length} תמונות: ${s.enrolled.length} רישום, ${(s.assisted || []).length} מחבר, ${(s.recent || []).length} עדכונים.` +
    ((s.assisted || []).length ? "" : " מומלץ מאוד: 'חבר מצלם אותי', כך המשחק לומד איך אתה נראה מהמצלמה האחורית ומרחוק.");
  renderLocation();
  refreshStats();
  refreshDebugPlayers();
}

$("home-available").onchange = e => {
  state.me.available = e.target.checked;
  fb.setAvailable(state.uid, state.me.available).catch(err => console.warn(err));
};
$("home-sound").onchange = e => {
  setMuted(!e.target.checked);
  if (e.target.checked) { unlockAudio(); play("detect"); }
};
$("btn-reenroll").onclick = () => startCapture("enroll");
$("btn-assist").onclick = () => startCapture("assist");
$("btn-play").onclick = () => { unlockAudio(); startGame(); };
$("btn-refresh-players").onclick = () => refreshDebugPlayers();
$("btn-scores").onclick = () => showScores();
$("btn-scores-back").onclick = () => showHome();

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

// ---------------------------------------------------------------- scores

/** {playerId: {given, taken}} from all hits. */
async function computeScores() {
  const [hits, players] = await Promise.all([fb.fetchAllHits(), fb.fetchAllPlayers()]);
  const table = new Map(players.map(p => [p.id, { id: p.id, name: p.name, given: 0, taken: 0 }]));
  for (const h of hits) {
    if (!table.has(h.shooterId)) table.set(h.shooterId, { id: h.shooterId, name: h.shooterName || "?", given: 0, taken: 0 });
    if (!table.has(h.targetId)) table.set(h.targetId, { id: h.targetId, name: h.targetName || "?", given: 0, taken: 0 });
    table.get(h.shooterId).given++;
    table.get(h.targetId).taken++;
  }
  return [...table.values()];
}

async function refreshStats() {
  try {
    const rows = await computeScores();
    const mine = rows.find(r => r.id === state.uid) || { given: 0, taken: 0 };
    $("stat-given").textContent = mine.given;
    $("stat-taken").textContent = mine.taken;
  } catch (e) {
    console.warn("stats", e);
    $("stat-given").textContent = "?";
    $("stat-taken").textContent = "?";
  }
}

async function showScores() {
  show("scores");
  const body = $("scores-body");
  body.innerHTML = "<tr><td colspan='4' class='muted'>טוען…</td></tr>";
  try {
    const rows = (await computeScores()).sort((a, b) => b.given - a.given || a.taken - b.taken);
    body.textContent = "";
    rows.forEach((r, i) => {
      const tr = document.createElement("tr");
      if (r.id === state.uid) tr.className = "me";
      for (const v of [i + 1, r.name + (r.id === state.uid ? " (אתה)" : ""), r.given, r.taken]) {
        const td = document.createElement("td");
        td.textContent = v;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    });
  } catch (e) {
    console.error(e);
    body.innerHTML = "<tr><td colspan='4'>שגיאה בטעינה. ודא שעדכנת את ה-Rules ב-Firebase.</td></tr>";
  }
}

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
        isEmpty(p.signature) ? "בלי חתימה" : `${allSamples(p.signature).length} תמונות`,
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
  refreshTimer: null, lastShot: 0, score: 0, feedbackTimer: null,
  protectedUntil: {}, locked: false, lastDetectSound: 0
};

async function startGame() {
  show("game");
  game.score = 0;
  game.tracks = [];
  game.tracker = new Tracker(CONFIG);
  game.protectedUntil = {};
  game.locked = false;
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
  $("crosshair").classList.remove("locked");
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

const isProtected = (playerId, now = Date.now()) => (game.protectedUntil[playerId] || 0) > now;

async function gameLoop() {
  if (!game.running) return;
  try {
    const faces = await detectFaces($("game-video"), CONFIG.gameDetectorInputSize);
    if (!game.running) return;
    const now = Date.now();
    game.tracks = game.tracker.update(faces, game.candidates, now);

    if (game.tracks.some(t => t.newlyIdentified) && now - game.lastDetectSound > 1000) {
      game.lastDetectSound = now;
      play("detect");
    }
    updateLock();
    draw();
  } catch (e) {
    console.error(e);
  }
  if (game.running) requestAnimationFrame(gameLoop);
}

/** Tracks under the crosshair, closest face first. */
function tracksUnderCrosshair() {
  const g = geometry();
  const p = { x: (g.dw / 2 - g.ox) / g.scale, y: (g.dh / 2 - g.oy) / g.scale };
  const faceDist = t => Math.hypot(t.box.x + t.box.w / 2 - p.x, t.box.y + t.box.h / 2 - p.y);
  return game.tracks
    .filter(t => containsPoint(bodyBox(t.box), p))
    .sort((a, b) => faceDist(a) - faceDist(b));
}

function updateLock() {
  const locked = tracksUnderCrosshair().some(t => t.playerId && !isProtected(t.playerId));
  if (locked && !game.locked) play("lock");
  game.locked = locked;
  $("crosshair").classList.toggle("locked", locked);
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
  const now = Date.now();
  ctx.clearRect(0, 0, g.dw, g.dh);
  ctx.textAlign = "center";
  ctx.direction = "rtl";

  for (const t of game.tracks) {
    const known = !!t.playerId;
    const shielded = known && isProtected(t.playerId, now);
    const color = shielded ? "#3c82ff" : known ? "#ff3b4f" : "rgba(210,210,210,0.85)";
    const body = toScreen(bodyBox(t.box), g);
    const face = toScreen(t.box, g);
    ctx.globalAlpha = t.visible ? 1 : 0.45;

    ctx.strokeStyle = color;
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = known ? 2.5 : 1.5;
    ctx.strokeRect(body.x, body.y, body.w, body.h);
    ctx.setLineDash([]);
    ctx.lineWidth = known ? 3 : 2;
    ctx.strokeRect(face.x, face.y, face.w, face.h);

    let title;
    if (shielded) title = `${t.name} · מוגן ${Math.ceil((game.protectedUntil[t.playerId] - now) / 1000)}`;
    else if (known) title = t.name;
    else if (t.tooSmall) title = "רחוק מדי";
    else title = "לא שחקן";
    // Calibration aid: closest player and median distance.
    const sub = !t.tooSmall && t.bestName !== null && Number.isFinite(t.bestDist) ? `${t.bestName} ${t.bestDist.toFixed(2)}` : "";

    const cx = face.x + face.w / 2;
    const top = Math.max(body.y, 70);
    ctx.font = "bold 15px -apple-system, sans-serif";
    const w = Math.max(ctx.measureText(title).width, sub ? ctx.measureText(sub).width * 0.85 : 0) + 16;
    const h = sub ? 40 : 24;
    ctx.fillStyle = shielded ? "rgba(60,130,255,0.9)" : known ? "rgba(255,59,79,0.9)" : "rgba(60,60,60,0.75)";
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
  play("shot");

  const flash = $("game-flash");
  flash.classList.remove("on");
  void flash.offsetWidth; // restart the animation
  flash.classList.add("on");

  const under = tracksUnderCrosshair();
  const hit = under.find(t => t.playerId && !isProtected(t.playerId, now));
  const shielded = under.find(t => t.playerId && isProtected(t.playerId, now));

  if (hit) {
    const victim = game.candidates.find(c => c.id === hit.playerId);
    game.score++;
    game.protectedUntil[hit.playerId] = now + CONFIG.protectMs;
    updateHud();
    play("hit");
    showFeedback(`פגעת ב${hit.name}!`, "hit");
    if (victim) fb.recordHit(state.me, victim).catch(e => console.warn("recordHit", e));
  } else if (shielded) {
    play("protected");
    showFeedback(`${shielded.name} מוגן`, "protected");
  } else if (under.length) {
    play("miss");
    showFeedback(under[0].tooSmall ? "רחוק מדי לזיהוי" : "זה לא שחקן", "civilian");
  } else {
    play("miss");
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
  play("hurt");
  navigator.vibrate?.([200, 80, 200]);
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
  if (state.screen === "home") refreshStats();
};

boot();
