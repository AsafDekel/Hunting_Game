import { CONFIG, firebaseConfig } from "./config.js";
import * as fb from "./firebase.js";
import { loadModels, detectFaces, startCamera, stopCamera } from "./face.js";
import { emptySignature, isEmpty, allSamples, simTo, maxCross, withRecent, withAssisted, cosine, median } from "./signature.js";
import { Tracker, bodyBox, containsPoint, prepareCandidates } from "./tracker.js";
import { distanceMeters, watchLocation } from "./geo.js";
import { play, say, unlockAudio } from "./sound.js";
import { World } from "./world.js";
import { splatter, floatText, drawEffects, clearEffects } from "./effects.js";

const $ = id => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);

const state = {
  uid: null,
  me: null,               // {id, name, available, lat, lon, signature}
  location: null,
  locationError: null,
  lastUpload: null,
  geoWatch: null,
  hitsUnsub: null,
  pendingHits: [],
  screen: null
};

document.addEventListener("pointerdown", unlockAudio, { passive: true });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(e => console.warn("sw", e));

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

const currentModel = sig => sig && sig.model === CONFIG.signatureModel && !isEmpty(sig);
const hasAssisted = sig => (sig?.assisted || []).length >= Math.ceil(CONFIG.assistSamples * 0.75);
const readyToPlay = sig => currentModel(sig) && hasAssisted(sig);

const lastCheckKey = () => `facetag:lastFaceCheck:${state.uid}`;
function faceCheckDue() {
  const last = Number(localStorage.getItem(lastCheckKey()) || 0);
  return Date.now() - last > CONFIG.faceCheckIntervalMs;
}

// ---------------------------------------------------------------- startup

async function boot() {
  show("loading");
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("PASTE")) {
    return fail("חסרות הגדרות Firebase בקובץ js/config.js.");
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
    return fail("הטעינה נכשלה. בדוק את החיבור לאינטרנט ונסה שוב.", e);
  }

  if (!state.me) return show("profile");
  afterLogin();
  routeAfterSignature();
}

/** Where to go based on the state of the player's face signature. */
function routeAfterSignature() {
  const sig = state.me.signature;
  if (!currentModel(sig)) return startCapture("selfie", { upgraded: !isEmpty(sig) });
  if (!hasAssisted(sig)) return startCapture("assist");
  if (faceCheckDue()) return startCapture("refresh");
  showHome();
}

function afterLogin() {
  startLocation();
  if (!state.hitsUnsub) state.hitsUnsub = fb.listenForHits(state.uid, onHit);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.screen === "home" && state.me && readyToPlay(state.me.signature) && faceCheckDue()) startCapture("refresh");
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
  if (!force && last && pos.time - last.time < CONFIG.locationUploadMinMs && distanceMeters(pos, last) < CONFIG.locationUploadMinMeters) return;
  state.lastUpload = pos;
  fb.updateLocation(state.uid, pos).catch(e => console.warn("location upload", e));
}

function renderLocation() {
  const el = $("home-location");
  if (state.location) el.textContent = `המיקום פעיל (דיוק ±${Math.round(state.location.accuracy)} מ׳). מתעדכן בשרת רק כשהאתר פתוח.`;
  else if (state.locationError) el.textContent = `${state.locationError}. בלי מיקום, כל השחקנים נחשבים "בסביבה".`;
  else el.textContent = "מחפש מיקום…";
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
    startCapture("selfie");
  } catch (err) {
    fail("שמירת הפרופיל נכשלה.", err);
  }
});

// ---------------------------------------------------------------- face capture
//   selfie  — guided selfies (front camera): straight, both sides, chin up/down, farther away
//   assist  — MANDATORY: a friend photographs you with the back camera from 1–3 m
//   refresh — automatic quick check on app open (adds a selfie only if it clearly matches)

const capture = {
  mode: null, steps: [], stepIndex: 0, stepCount: 0, stepStarted: 0, running: false,
  samples: [], ages: [], lastSample: 0, deadline: 0, base: null, fronts: [], sign1: 0, sign2: 0, others: []
};
const totalNeeded = () => capture.steps.reduce((n, s) => n + s.count, 0);
const currentStep = () => capture.steps[capture.stepIndex];

function renderCaptureStep() {
  const step = currentStep();
  $("capture-step").textContent = capture.steps.length > 1 ? `שלב ${Math.min(capture.stepIndex + 1, capture.steps.length)} מתוך ${capture.steps.length}` : "";
  $("capture-sub").textContent = step ? step.text : "";
  $("capture-progress").max = totalNeeded();
  $("capture-progress").value = capture.samples.length;
}

async function startCapture(mode, opts = {}) {
  const steps =
    mode === "selfie" ? CONFIG.selfieSteps :
    mode === "assist" ? [{ key: "assist", text: "חבר: עמוד 1 עד 3 מטרים ממנו וצלם אותו. בקש ממנו להסתכל לכיוון הטלפון ולהזיז מעט את הראש.", count: CONFIG.assistSamples }] :
    [{ key: "refresh", text: "הסתכל למצלמה", count: CONFIG.refreshSamples }];
  Object.assign(capture, {
    mode, steps, stepIndex: 0, stepCount: 0, stepStarted: Date.now(), running: false,
    samples: [], ages: [], lastSample: 0, base: null, fronts: [], sign1: 0, sign2: 0, others: []
  });

  $("capture-title").textContent =
    mode === "selfie" ? (opts.upgraded ? "שדרגנו את הזיהוי: צריך להירשם מחדש" : "רישום פנים: צילום עצמי") :
    mode === "assist" ? "רישום פנים: חבר מצלם אותך (חובה)" : "בדיקת פנים מהירה";
  $("capture-score").textContent = "";
  $("capture-msg").textContent = "מפעיל מצלמה…";
  const firstSelfie = mode === "selfie" && !currentModel(state.me.signature);
  $("btn-capture-skip").hidden = firstSelfie;
  $("btn-capture-skip").textContent = mode === "refresh" ? "דלג" : mode === "assist" ? "אין חבר כרגע, אחר כך" : "ביטול";
  $("btn-capture-start").hidden = true;
  const video = $("capture-video");
  video.classList.toggle("mirror", mode !== "assist");
  renderCaptureStep();
  show("capture");

  if (mode === "assist") {
    // Other players' signatures: a friend photo must look like you MORE than like anyone else.
    fb.fetchAllPlayers().then(all => {
      capture.others = all.filter(p => p.id !== state.uid && currentModel(p.signature));
    }).catch(() => {});
  }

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
    const faces = await detectFaces(video, { maxEmbed: 1 });
    if (capture.running) handleCaptureFaces(faces, video);
  } catch (e) {
    console.error(e);
  }
  if (capture.running) requestAnimationFrame(captureLoop);
}

const QUALITY_HINT = { small: "קרב קצת", unsure: "לא רואה טוב, נסה אור טוב יותר", angle: "הסתכל יותר לכיוון המצלמה", "no-mesh": "לא רואה טוב" };

function poseHint(step, face, video) {
  const q = face.quality;
  const w = face.box.w / video.videoWidth;
  const timedOut = Date.now() - capture.stepStarted > CONFIG.poseStepTimeoutMs;
  const base = capture.base;
  const dYaw = base ? q.yaw - base.yaw : 0;
  const dPitch = base ? q.pitch - base.pitch : 0;
  switch (step.key) {
    case "front":
      if (w < 0.2) return "קרב את הטלפון לפנים";
      if (Math.abs(q.yaw) > 10 && !timedOut) return "הסתכל ישר למצלמה";
      return "";
    case "side1": return Math.abs(dYaw) < 12 && !timedOut ? "סובב עוד קצת" : "";
    case "side2": return !timedOut && (Math.abs(dYaw) < 12 || Math.sign(dYaw) === capture.sign1) ? "לצד השני" : "";
    case "tilt1": return Math.abs(dPitch) < 8 && !timedOut ? "הרם עוד קצת את הסנטר" : "";
    case "tilt2": return !timedOut && (Math.abs(dPitch) < 8 || Math.sign(dPitch) === capture.sign2) ? "הורד עוד קצת את הסנטר" : "";
    case "far": {
      const long = Date.now() - capture.stepStarted > CONFIG.poseStepTimeoutMs * 2;
      return base && !long && w > base.width * (timedOut ? 0.9 : 0.75) ? "הרחק עוד את הטלפון" : "";
    }
    case "assist":
      return ""; // distance is only a recommendation (shown after each photo)
    case "refresh":
      return w < 0.18 ? "קרב את הטלפון לפנים" : "";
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
  if (!face.quality.ok || !face.embedding) { msg.textContent = QUALITY_HINT[face.quality.reason] || "לא רואה טוב"; return; }

  const hint = poseHint(step, face, video);
  if (hint) { msg.textContent = hint; return; }
  const now = Date.now();
  if (now - capture.lastSample < (capture.mode === "assist" ? 700 : 400)) return;

  // Identity checks.
  if (capture.mode === "selfie" && capture.samples.length) {
    const s = Math.max(...capture.samples.map(x => cosine(x, face.embedding)));
    if (s < 0.3) { msg.textContent = "רק אתה בפריים, בבקשה"; return; }
  }
  if (capture.mode === "assist") {
    const mine = simTo(state.me.signature, face.embedding);
    const other = capture.others.reduce((m, p) => Math.max(m, simTo(p.signature, face.embedding)), -1);
    $("capture-score").textContent = `דמיון אליך: ${mine.toFixed(2)} (צריך ${CONFIG.assistMinSim})` + (other > -1 ? ` · לאחרים: ${other.toFixed(2)}` : "");
    if (mine < CONFIG.assistMinSim || mine - other < 0.1) { msg.textContent = "זה לא נראה כמו בעל החשבון. ודא שמצלמים את הנכון."; return; }
  }
  if (capture.mode === "refresh") {
    const s = simTo(state.me.signature, face.embedding);
    $("capture-score").textContent = `דמיון: ${s.toFixed(2)} (סף ${CONFIG.updateSim})`;
    if (s < CONFIG.updateSim) { msg.textContent = "לא בטוח שזה אתה, נסה אור טוב יותר"; return; }
  }

  capture.lastSample = now;
  capture.samples.push(face.embedding);
  if (Number.isFinite(face.age)) capture.ages.push(face.age);
  capture.stepCount++;
  play("tick");
  msg.textContent = capture.mode === "assist" && face.box.w / video.videoWidth > 0.45 ? "מעולה! עדיף לצלם גם קצת יותר מרחוק" : "מעולה!";

  const q = face.quality;
  if (step.key === "front") {
    capture.fronts.push({ yaw: q.yaw, pitch: q.pitch, width: face.box.w / video.videoWidth });
    const n = capture.fronts.length;
    capture.base = capture.fronts.reduce((a, p) => ({ yaw: a.yaw + p.yaw / n, pitch: a.pitch + p.pitch / n, width: a.width + p.width / n }), { yaw: 0, pitch: 0, width: 0 });
  }
  if (step.key === "side1" && capture.base) capture.sign1 = Math.sign(q.yaw - capture.base.yaw) || 1;
  if (step.key === "tilt1" && capture.base) capture.sign2 = Math.sign(q.pitch - capture.base.pitch) || 1;

  if (capture.stepCount >= step.count) {
    capture.stepIndex++;
    capture.stepCount = 0;
    capture.stepStarted = Date.now();
  }
  renderCaptureStep();

  if (capture.stepIndex >= capture.steps.length) {
    const sig = state.me.signature;
    let result;
    if (capture.mode === "selfie") {
      result = { enrolled: capture.samples, assisted: [], recent: [], age: median(capture.ages), model: CONFIG.signatureModel };
    } else if (capture.mode === "assist") {
      result = withAssisted(sig, capture.samples, CONFIG.maxAssistedSamples);
    } else {
      result = withRecent(sig, capture.samples, CONFIG.maxRecentSamples);
    }
    play("done");
    finishCapture(result);
  }
}

async function finishCapture(sig) {
  const mode = capture.mode;
  capture.running = false;
  stopCamera($("capture-video"));
  if (sig) {
    $("capture-msg").textContent = "שומר…";
    try {
      await fb.saveSignature(state.uid, sig);
      state.me.signature = sig;
    } catch (e) {
      console.error(e);
      alert("השמירה בשרת נכשלה. נסה שוב.");
    }
  }
  if (!currentModel(state.me.signature)) return startCapture("selfie");
  if (mode === "selfie" && sig) return startCapture("assist"); // friend step right after selfies
  if (mode !== "assist") localStorage.setItem(lastCheckKey(), String(Date.now()));
  showHome();
}

// ---------------------------------------------------------------- home

function showHome() {
  show("home");
  const sig = state.me.signature;
  $("home-hello").textContent = `שלום, ${state.me.name}`;
  $("home-available").checked = state.me.available !== false;
  $("assist-banner").hidden = hasAssisted(sig);
  $("btn-play").disabled = !readyToPlay(sig);
  $("btn-play").textContent = readyToPlay(sig) ? "התחל לשחק" : "כדי לשחק צריך להשלים זיהוי עם חבר";
  $("home-signature").textContent =
    `${allSamples(sig).length} תמונות: ${sig.enrolled.length} צילום עצמי, ${(sig.assisted || []).length} מחבר, ${(sig.recent || []).length} עדכונים.` +
    (Number.isFinite(sig.age) ? ` גיל משוער: ${Math.round(sig.age)}.` : "");
  renderLocation();
  refreshStats();
  refreshDebugPlayers();
}

$("home-available").onchange = e => {
  state.me.available = e.target.checked;
  fb.setAvailable(state.uid, state.me.available).catch(err => console.warn(err));
};
$("btn-reenroll").onclick = () => startCapture("selfie");
$("btn-assist").onclick = () => startCapture("assist");
$("btn-assist-required").onclick = () => startCapture("assist");
$("btn-play").onclick = () => startGame();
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

async function computeScores() {
  const [hits, players] = await Promise.all([fb.fetchAllHits(), fb.fetchAllPlayers()]);
  const table = new Map(players.map(p => [p.id, { id: p.id, name: p.name, points: 0, kills: 0, deaths: 0 }]));
  const row = (id, name) => {
    if (!table.has(id)) table.set(id, { id, name: name || "?", points: 0, kills: 0, deaths: 0 });
    return table.get(id);
  };
  for (const h of hits) {
    const kind = h.kind || "player-kill"; // hits from older versions count as kills
    const points = typeof h.points === "number" ? h.points : kind === "player-kill" ? CONFIG.points.playerKill : 0;
    row(h.shooterId, h.shooterName).points += points;
    if (kind === "player-kill") {
      row(h.shooterId, h.shooterName).kills++;
      if (h.targetId) row(h.targetId, h.targetName).deaths++;
    }
  }
  return [...table.values()];
}

async function refreshStats() {
  try {
    const rows = await computeScores();
    const mine = rows.find(r => r.id === state.uid) || { points: 0, kills: 0, deaths: 0 };
    $("stat-points").textContent = mine.points;
    $("stat-kills").textContent = mine.kills;
    $("stat-deaths").textContent = mine.deaths;
  } catch (e) {
    console.warn("stats", e);
    for (const id of ["stat-points", "stat-kills", "stat-deaths"]) $(id).textContent = "?";
  }
}

async function showScores() {
  show("scores");
  const body = $("scores-body");
  body.innerHTML = "<tr><td colspan='5' class='muted'>טוען…</td></tr>";
  try {
    const rows = (await computeScores()).sort((a, b) => b.points - a.points || a.deaths - b.deaths);
    body.textContent = "";
    rows.forEach((r, i) => {
      const tr = document.createElement("tr");
      if (r.id === state.uid) tr.className = "me";
      for (const v of [i + 1, r.name + (r.id === state.uid ? " (אתה)" : ""), r.points, r.kills, r.deaths]) {
        const td = document.createElement("td");
        td.textContent = v;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    });
  } catch (e) {
    console.error(e);
    body.innerHTML = "<tr><td colspan='5'>שגיאה בטעינה.</td></tr>";
  }
}

async function refreshDebugPlayers() {
  const ul = $("debug-players");
  ul.textContent = "טוען…";
  try {
    const players = await fb.fetchAllPlayers();
    const valid = players.filter(p => currentModel(p.signature));
    const prepared = prepareCandidates(valid, valid, CONFIG, maxCross);
    ul.textContent = "";
    if (!players.length) { ul.textContent = "אין שחקנים"; return; }
    for (const p of players) {
      const li = document.createElement("li");
      const dist = state.location && p.lat !== null ? `${Math.round(distanceMeters(state.location, { lat: p.lat, lon: p.lon }))} מ׳` : "מרחק לא ידוע";
      const prep = prepared.find(c => c.id === p.id);
      li.textContent = [
        p.name + (p.id === state.uid ? " (אתה)" : ""),
        dist,
        !currentModel(p.signature) ? "צריך רישום מחדש" : !hasAssisted(p.signature) ? "חסר זיהוי עם חבר" : `${allSamples(p.signature).length} תמונות`,
        prep ? `(סף ${prep.threshold.toFixed(2)})` : "",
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

const world = new World(CONFIG);
world.onEvent = (name, data) => { if (name === "growl") play("monsterGrowl", data.pan); };

const game = {
  running: false, tracker: null, tracks: [], candidates: [], note: "",
  refreshTimer: null, points: 0, feedbackTimer: null, lastAttempt: 0,
  wounds: {}, protectUntil: {}, npcKills: [], lockKey: null, lastTagSound: 0
};
const timing = { active: false, start: 0, zoneStart: 0, zoneEnd: 0, timer: null };

async function startGame() {
  unlockAudio();
  const orientation = world.enableOrientation(); // must start inside the tap (iOS permission)
  show("game");
  Object.assign(game, { points: 0, tracks: [], tracker: new Tracker(CONFIG), wounds: {}, protectUntil: {}, npcKills: [], lockKey: null, note: "טוען שחקנים…" });
  clearEffects();
  updateHud();
  try {
    await startCamera($("game-video"), "environment");
  } catch (e) {
    console.warn(e);
    alert("אין גישה למצלמה. אשר גישה למצלמה בהגדרות של ספארי ונסה שוב.");
    return exitGame();
  }
  const granted = await orientation;
  await new Promise(r => setTimeout(r, granted ? 600 : 0));
  world.generate(!world.oriented);
  await refreshCandidates();
  game.refreshTimer = setInterval(refreshCandidates, CONFIG.candidateRefreshMs);
  game.running = true;
  resizeCanvas();
  detectLoop();
  requestAnimationFrame(renderLoop);
}

function exitGame() {
  game.running = false;
  endTiming();
  clearInterval(game.refreshTimer);
  world.stop();
  stopCamera($("game-video"));
  const c = $("game-canvas");
  c.getContext("2d").clearRect(0, 0, c.width, c.height);
  $("crosshair").classList.remove("locked");
  showHome();
}
$("btn-exit").onclick = exitGame;

async function refreshCandidates() {
  try {
    const all = await fb.fetchAllPlayers();
    const valid = all.filter(p => currentModel(p.signature));
    const here = state.location;
    const nearby = valid.filter(p =>
      p.id !== state.uid && p.available && hasAssisted(p.signature) &&
      (!here || p.lat === null || distanceMeters(here, { lat: p.lat, lon: p.lon }) <= CONFIG.nearbyRadiusMeters));
    game.candidates = prepareCandidates(nearby, valid, CONFIG, maxCross);
    game.note = here ? "" : "אין מיקום, כולם נחשבים בסביבה";
  } catch (e) {
    console.error(e);
    game.note = "שגיאה בטעינת שחקנים";
  }
  updateHud();
}

function updateHud() {
  $("hud-score").textContent = `נקודות: ${game.points}`;
  $("hud-nearby").textContent = `שחקנים בסביבה: ${game.candidates.length}` + (game.note ? ` · ${game.note}` : "");
}

async function detectLoop() {
  while (game.running) {
    try {
      const faces = await detectFaces($("game-video"));
      if (!game.running) break;
      const now = Date.now();
      game.tracks = game.tracker.update(faces, game.candidates, now);
      const fresh = game.tracks.filter(t => t.newTag);
      if (fresh.length && now - game.lastTagSound > 900) {
        game.lastTagSound = now;
        play(fresh.some(t => t.kind === "player") ? "scanPlayer" : "scanNpc");
      }
    } catch (e) {
      console.error(e);
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

// --- geometry between camera pixels and the screen (video uses object-fit: cover)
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

const npcAlreadyKilled = (t, now) =>
  t.embedding && game.npcKills.some(k => now - k.at < CONFIG.npcKillMemoryMs && cosine(k.emb, t.embedding) >= CONFIG.npcSameSim);

/** What is under the crosshair right now: {type: "player"|"npc"|"monster", ...} or null. */
function targetUnderCrosshair() {
  const g = geometry();
  const p = { x: (g.dw / 2 - g.ox) / g.scale, y: (g.dh / 2 - g.oy) / g.scale };
  const faceDist = t => Math.hypot(t.box.x + t.box.w / 2 - p.x, t.box.y + t.box.h / 2 - p.y);
  const t = game.tracks
    .filter(t => t.kind !== "scan" && containsPoint(bodyBox(t.box), p))
    .sort((a, b) => faceDist(a) - faceDist(b))[0];
  if (t) {
    const s = toScreen(t.box, g);
    return { type: t.kind, track: t, x: s.x + s.w / 2, y: s.y + s.h * 0.9 };
  }
  const m = world.monsterAt(g.dw / 2, g.dh / 2);
  if (m) return { type: "monster", monster: m, x: m.screen.cx, y: m.screen.y + m.screen.h * 0.5 };
  return null;
}

function renderLoop() {
  if (!game.running) return;
  const c = $("game-canvas");
  const ctx = c.getContext("2d");
  const g = geometry();
  const now = performance.now();
  ctx.clearRect(0, 0, g.dw, g.dh);

  world.update(now);
  world.draw(ctx, g.dw, g.dh, now, game.tracks.map(t => toScreen(bodyBox(t.box), g)));
  drawTracks(ctx, g);
  drawEffects(ctx);

  if (timing.active) $("timing-marker").style.left = `${markerPos(now) * 100}%`;

  const target = targetUnderCrosshair();
  const key = target ? (target.track ? `${target.type}:${target.track.id}` : `m:${target.monster.id}`) : null;
  if (key && key !== game.lockKey) play("lock");
  game.lockKey = key;
  $("crosshair").classList.toggle("locked", !!target);

  requestAnimationFrame(renderLoop);
}

function drawTracks(ctx, g) {
  const now = Date.now();
  ctx.textAlign = "center";
  ctx.direction = "rtl";
  for (const t of game.tracks) {
    const face = toScreen(t.box, g);
    ctx.globalAlpha = t.visible ? 1 : 0.45;
    if (t.kind === "scan") {
      // Scanning brackets: not a target yet.
      const L = Math.max(8, face.w * 0.22);
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const [x, y, dx, dy] of [[face.x, face.y, 1, 1], [face.x + face.w, face.y, -1, 1], [face.x, face.y + face.h, 1, -1], [face.x + face.w, face.y + face.h, -1, -1]]) {
        ctx.moveTo(x + dx * L, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * L);
      }
      ctx.stroke();
      continue;
    }
    const isPlayer = t.kind === "player";
    const shielded = isPlayer && (game.protectUntil[t.playerId] || 0) > now;
    const dead = !isPlayer && npcAlreadyKilled(t, now);
    const color = shielded ? "#3c82ff" : isPlayer ? "#ff3b4f" : dead ? "#777" : "#ffb020";
    const body = toScreen(bodyBox(t.box), g);
    ctx.strokeStyle = color;
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 2;
    ctx.strokeRect(body.x, body.y, body.w, body.h);
    ctx.setLineDash([]);
    ctx.lineWidth = 3;
    ctx.strokeRect(face.x, face.y, face.w, face.h);

    let title;
    if (isPlayer) {
      const w = game.wounds[t.playerId];
      const wounded = w && now - w.lastHit < CONFIG.woundMemoryMs ? ` · ${w.count}/${CONFIG.hitsToKill}` : "";
      title = shielded ? `${t.name} · מוגן` : t.name + wounded;
    } else {
      title = dead ? "NPC · חוסל" : "NPC";
    }
    const sub = t.best ? `${t.best.name} ${t.best.sim.toFixed(2)}/${t.best.threshold.toFixed(2)}` : "";
    const cx = face.x + face.w / 2;
    const top = Math.max(body.y, 130);
    ctx.font = "bold 15px -apple-system, sans-serif";
    const w = Math.max(ctx.measureText(title).width, sub ? ctx.measureText(sub).width * 0.85 : 0) + 16;
    const h = sub ? 40 : 24;
    ctx.fillStyle = color;
    ctx.globalAlpha *= 0.9;
    ctx.fillRect(cx - w / 2, top - h - 4, w, h);
    ctx.globalAlpha = t.visible ? 1 : 0.45;
    ctx.fillStyle = isPlayer || shielded ? "white" : "#1a1200";
    ctx.fillText(title, cx, top - h + 13);
    if (sub) {
      ctx.font = "12px ui-monospace, Menlo, monospace";
      ctx.fillText(sub, cx, top - 10);
    }
  }
  ctx.globalAlpha = 1;
}

// --- shooting: first tap starts the timing bar, second tap fires

function markerPos(now) {
  const p = ((now - timing.start) / CONFIG.timingSweepMs) % 2;
  return p <= 1 ? p : 2 - p;
}

function endTiming() {
  timing.active = false;
  clearTimeout(timing.timer);
  $("timing").hidden = true;
  $("btn-fire").classList.remove("armed");
}

function onFire() {
  unlockAudio();
  if (!game.running) return;
  const now = performance.now();
  if (!timing.active) {
    if (now - game.lastAttempt < CONFIG.attemptCooldownMs) return;
    const width = CONFIG.timingZoneWidth;
    timing.zoneStart = rand(0.1, 0.9 - width);
    timing.zoneEnd = timing.zoneStart + width;
    timing.start = now - Math.random() * CONFIG.timingSweepMs; // start at a random point
    timing.active = true;
    const zone = $("timing-zone");
    zone.style.left = `${timing.zoneStart * 100}%`;
    zone.style.width = `${width * 100}%`;
    $("timing").hidden = false;
    $("btn-fire").classList.add("armed");
    play("charge");
    timing.timer = setTimeout(() => {
      if (!timing.active) return;
      endTiming();
      game.lastAttempt = performance.now();
      play("timingFail");
      showFeedback("איבדת את הרגע", "miss");
    }, CONFIG.timingTimeoutMs);
    return;
  }
  const pos = markerPos(now);
  endTiming();
  game.lastAttempt = now;
  play("shot");
  flash();
  if (pos >= timing.zoneStart && pos <= timing.zoneEnd) resolveShot();
  else {
    play("timingFail");
    showFeedback("פספוס תזמון", "miss");
  }
}
$("btn-fire").onclick = onFire;

function flash() {
  const el = $("game-flash");
  el.classList.remove("on");
  void el.offsetWidth;
  el.classList.add("on");
}

function addPoints(n, x, y) {
  game.points += n;
  updateHud();
  floatText(x, y, `+${n}`);
}

function resolveShot() {
  const target = targetUnderCrosshair();
  const now = Date.now();
  if (!target) { play("miss"); showFeedback("החטאה", "miss"); return; }

  if (target.type === "player") {
    const t = target.track;
    const victim = game.candidates.find(c => c.id === t.playerId);
    if ((game.protectUntil[t.playerId] || 0) > now) { play("protected"); showFeedback(`${t.name} מוגן`, "protected"); return; }
    const w = game.wounds[t.playerId];
    if (w && now - w.lastHit < CONFIG.sameTargetCooldownMs) {
      play("cooldown");
      showFeedback(`המתן ${Math.ceil((CONFIG.sameTargetCooldownMs - (now - w.lastHit)) / 1000)} שניות`, "protected");
      return;
    }
    const count = w && now - w.lastHit < CONFIG.woundMemoryMs ? w.count + 1 : 1;
    if (count >= CONFIG.hitsToKill) {
      delete game.wounds[t.playerId];
      game.protectUntil[t.playerId] = now + CONFIG.killProtectMs;
      play("kill");
      splatter(target.x, target.y, { size: 1.4, count: 40 });
      addPoints(CONFIG.points.playerKill, target.x, target.y - 40);
      say(`${CONFIG.points.playerKill} points collected`);
      showFeedback(`חיסלת את ${t.name}!`, "hit");
      if (victim) fb.recordEvent(state.me, "player-kill", CONFIG.points.playerKill, victim).catch(e => console.warn(e));
    } else {
      game.wounds[t.playerId] = { count, lastHit: now };
      play("wound");
      splatter(target.x, target.y, { size: 0.8, count: 18 });
      say("Hit! One more.");
      showFeedback(`פגעת ב${t.name}! עוד ${CONFIG.hitsToKill - count}`, "hit");
      if (victim) fb.recordEvent(state.me, "player-wound", 0, victim).catch(e => console.warn(e));
    }
    return;
  }

  if (target.type === "npc") {
    const t = target.track;
    if (npcAlreadyKilled(t, now)) { play("protected"); showFeedback("כבר חוסל, חפש מישהו אחר", "protected"); return; }
    if (t.embedding) game.npcKills.push({ emb: t.embedding, at: now });
    play("npcHit");
    setTimeout(() => play("coin"), 250);
    splatter(target.x, target.y, { size: 0.9, count: 22 });
    addPoints(CONFIG.points.npc, target.x, target.y - 40);
    say("1 point collected");
    showFeedback("NPC חוסל!", "hit");
    fb.recordEvent(state.me, "npc", CONFIG.points.npc).catch(e => console.warn(e));
    return;
  }

  // monster
  const res = world.damage(target.monster, performance.now());
  if (res.killed) {
    play("monsterDie", res.pan);
    setTimeout(() => play("coin"), 300);
    splatter(target.x, target.y, { color: "#5bd32a", size: 1.2, count: 34 });
    addPoints(CONFIG.points.monster, target.x, target.y - 40);
    say("1 point collected");
    showFeedback("מפלצת חוסלה!", "hit");
    fb.recordEvent(state.me, "monster", CONFIG.points.monster).catch(e => console.warn(e));
  } else {
    play("monsterHit", res.pan);
    splatter(target.x, target.y, { color: "#5bd32a", size: 0.6, count: 14 });
    showFeedback("פגעת! עוד פגיעה", "hit");
  }
}

function showFeedback(text, kind) {
  const el = $("game-feedback");
  el.textContent = text;
  el.className = `feedback ${kind}`;
  el.hidden = false;
  clearTimeout(game.feedbackTimer);
  game.feedbackTimer = setTimeout(() => { el.hidden = true; }, 1400);
}

// ---------------------------------------------------------------- incoming hits (victim)

function onHit(hit) {
  if (state.pendingHits.some(h => h.id === hit.id)) return;
  state.pendingHits.push(hit);
  const killed = hit.kind === "player-kill";
  play(killed ? "dead" : "hurt");
  if (state.screen === "game") {
    const el = $("hurt-layer");
    el.classList.remove("on");
    void el.offsetWidth;
    el.classList.add("on");
  }
  renderHitModal();
}

function renderHitModal() {
  const h = state.pendingHits[0];
  $("hit-modal").hidden = !h;
  if (!h) return;
  if (h.kind === "player-wound") {
    $("hit-title").textContent = "נפגעת!";
    $("hit-text").textContent = `${h.shooterName} פגע בך. עוד פגיעה אחת ואתה בחוץ. תתחבא או תסתיר את הפנים!`;
  } else {
    $("hit-title").textContent = "חוסלת!";
    $("hit-text").textContent = `${h.shooterName} חיסל אותך.`;
  }
}

$("btn-hit-ok").onclick = () => {
  const h = state.pendingHits.shift();
  if (h) fb.markHitSeen(h.id).catch(e => console.warn(e));
  renderHitModal();
  if (state.screen === "home") refreshStats();
};

boot();
