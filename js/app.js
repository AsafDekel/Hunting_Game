import { CONFIG, firebaseConfig, VERSION, TEST_MODE } from "./config.js";
import { scoreTable } from "./game/scores.js";
import * as debug from "./debug.js";
import * as fb from "./firebase.js";
import { loadModels, yoloProvider, detectFaces, detectScene, startCamera, stopCamera, drawLastCrop } from "./face.js";
import { emptySignature, isEmpty, allSamples, simTo, maxCross, withRecent, withAssisted, cosine, median } from "./signature.js";
import { PersonTracker, buildEntities, containsPoint, prepareCandidates } from "./tracker.js";
import { distanceMeters, watchLocation } from "./geo.js";
import { play, say, unlockAudio } from "./sound.js";
import { normalizePhone, playerIdForPhone } from "./account.js";
import { MonsterBank, StepCounter } from "./monsters.js";
import { ShotInput } from "./game/shot-input.js";
import { damageFor, quality, linePath, pathPart, fillMs, wildEnd, missChance } from "./game/shot.js";
import { Lasers } from "./render/laser.js";
import { levelFor, maxHp, maxMana, xpFor, unlocksAt, xpToReach } from "./game/progression.js";
import { ManaPool, canCast, cast, isActive } from "./game/spells.js";
import { World3D } from "./world3d.js";
import { SceneModel } from "./scene/scene-model.js";
import { maskBoxNow } from "./scene/view.js";
import { DepthScanner } from "./scene/depth-client.js";
import { splatter, floatText, drawEffects, clearEffects } from "./effects.js";
import { Atmosphere } from "./render/atmosphere.js";

const $ = id => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const TAU = Math.PI * 2;

const state = {
  uid: null,              // Firebase sign-in (changes if the browser is cleared)
  pid: null,              // player account id (from the phone number; stable)
  legacy: null,           // old uid-keyed account to migrate
  claim: null,            // existing account being verified by face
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

const lastCheckKey = () => `facetag:lastFaceCheck:${state.pid}`;
function faceCheckDue() {
  const last = Number(localStorage.getItem(lastCheckKey()) || 0);
  return Date.now() - last > CONFIG.faceCheckIntervalMs;
}

// ---------------------------------------------------------------- startup

async function boot() {
  show("loading");
  $("version-label").textContent = `FaceTag · גרסה ${VERSION}`;
  debug.init({ version: VERSION });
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
    const crashedLoading = localStorage.getItem(LOADING_KEY);
    localStorage.setItem(LOADING_KEY, "1");     // still set on the next open = the phone closed the page while loading
    if (crashedLoading) debug.warn("the last load did not finish (the phone closed the page?)");
    // after a crash, or a load that never finished, everything runs on the processor (less memory)
    const safeMode = !!crashedLoading || Number(localStorage.getItem(CRASH_KEY) || 0) >= CONFIG.scan.crashLimit;
    await loadModels(step => { $("loading-text").textContent = `טוען ${step}…`; }, { safeMode });
    debug.set("person model on", yoloProvider());
    localStorage.removeItem(LOADING_KEY);
    $("loading-text").textContent = "טוען פרופיל…";
    state.me = await fb.findPlayerByAuth(state.uid);
    if (!state.me) {
      const legacy = await fb.fetchPlayer(state.uid); // account from before phone numbers
      state.legacy = legacy && !legacy.migratedTo && !legacy.authUid ? legacy : null;
    }
  } catch (e) {
    return fail("הטעינה נכשלה. בדוק את החיבור לאינטרנט ונסה שוב.", e);
  }

  if (!state.me) return showLogin();
  state.pid = state.me.id;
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
  if (!state.hitsUnsub) state.hitsUnsub = fb.listenForHits(state.pid, onHit);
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
  if (state.pid) fb.updateLocation(state.pid, pos).catch(e => console.warn("location upload", e));
}

function renderLocation() {
  const el = $("home-location");
  if (state.location) el.textContent = `המיקום פעיל (דיוק ±${Math.round(state.location.accuracy)} מ׳). מתעדכן בשרת רק כשהאתר פתוח.`;
  else if (state.locationError) el.textContent = `${state.locationError}. בלי מיקום, כל השחקנים נחשבים "בסביבה".`;
  else el.textContent = "מחפש מיקום…";
}

// ---------------------------------------------------------------- login (phone number)

function showLogin() {
  show("profile");
  $("login-error").textContent = "";
  $("name-row").hidden = true;
  $("login-intro").textContent = state.legacy
    ? `שלום ${state.legacy.name}! כדי שהחשבון שלך יישמר גם אם תנקה את הדפדפן, הוסף מספר טלפון. הוא משמש רק כמזהה.`
    : "הכנס מספר טלפון. הוא המזהה שלך במשחק: אם תנקה את הדפדפן או תחליף מכשיר, תוכל לחזור לחשבון שלך.";
  const saved = localStorage.getItem("facetag:phone");
  if (saved) $("login-phone").value = saved;
}

async function enterAccount(player) {
  state.me = player;
  state.pid = player.id;
  afterLogin();
  routeAfterSignature();
}

$("profile-form").addEventListener("submit", async e => {
  e.preventDefault();
  const err = t => { $("login-error").textContent = t; };
  const phone = normalizePhone($("login-phone").value);
  if (!phone) return err("מספר הטלפון לא נראה תקין");
  localStorage.setItem("facetag:phone", $("login-phone").value);
  $("btn-login").disabled = true;
  try {
    const pid = await playerIdForPhone(phone);
    const last4 = phone.slice(-4);
    const existing = await fb.fetchPlayer(pid);
    if (state.legacy && !existing) {
      await fb.migrateLegacy(state.uid, pid, state.uid, last4);
      state.legacy = null;
      return enterAccount(await fb.fetchPlayer(pid));
    }
    if (existing) {
      if (existing.authUid === state.uid) return enterAccount(existing);
      if (currentModel(existing.signature)) {
        // Someone (probably you, on a cleared browser) owns this number: prove it with your face.
        state.claim = existing;
        return startCapture("verify");
      }
      await fb.claimPlayer(pid, state.uid);
      return enterAccount(await fb.fetchPlayer(pid));
    }
    // New player: ask for a name.
    if ($("name-row").hidden) { $("name-row").hidden = false; $("profile-name").focus(); return err(""); }
    const name = $("profile-name").value.trim();
    if (!name) return err("איך קוראים לך?");
    await fb.createPlayer(pid, { name, authUid: state.uid, phoneLast4: last4 });
    state.me = { id: pid, name, available: true, lat: null, lon: null, signature: emptySignature() };
    state.pid = pid;
    afterLogin();
    startCapture("selfie");
  } catch (ex) {
    console.error(ex);
    err("משהו השתבש: " + (ex.code || ex.message || ex));
  } finally {
    $("btn-login").disabled = false;
  }
});

// ---------------------------------------------------------------- face capture
// Modes:
//   selfie  — like Face ID: face in the oval, slowly roll the head in a circle until the ring is
//             green, then hold the phone farther away.
//   assist  — MANDATORY: a friend photographs you with the back camera at three distances.
//   refresh — quick automatic check on app open (adds samples only if they clearly match).

const INTROS = {
  selfie: {
    title: "רישום פנים: צילום עצמי",
    steps: [
      "החזק את הטלפון מול הפנים, בגובה העיניים, במרחק של יד כפופה.",
      "הכנס את הפנים לאליפסה.",
      "סובב את הראש לאט במעגל, כמו ב-Face ID, עד שכל הסימונים מסביב ירוקים.",
      "בסוף: הרחק את הטלפון עד שהפנים בתוך האליפסה הקטנה."
    ],
    tip: "טיפ: מקום מואר עם אור מלפנים, לא מאחור. בלי כובע או משקפי שמש. לאט עדיף על מהר."
  },
  assist: {
    title: "שלב 2 (חובה): חבר מצלם אותך",
    steps: [
      "תן את הטלפון לחבר. הוא יצלם אותך במצלמה האחורית, כמו שהמשחק רואה אותך.",
      "חבר: עמוד מול {name} והחזק את הטלפון יציב, בגובה הפנים שלו.",
      "{name}: הסתכל לכיוון הטלפון והזז לאט את הראש קצת לצדדים.",
      "חבר: צלם משלושה מרחקים: קרוב (מטר), בינוני (2 מטר), רחוק (3 מטר). הכיתוב על המסך יגיד מתי להתקרב ומתי להתרחק."
    ],
    tip: "השלב הזה מלמד את המשחק איך {name} נראה מרחוק ובמצלמה האחורית. בלעדיו אי אפשר לשחק."
  }
};

const cap = {
  mode: null, running: false, phase: null, samples: [], ages: [], center: [], base: null, baseRatio: 0,
  sectors: new Set(), far: 0, bands: {}, bandLast: {}, lastSampleAt: 0, others: [], deadline: 0, startedAt: 0,
  flash: null, faces: [], dir: null, upgraded: false
};

const fillName = t => t.replaceAll("{name}", state.me?.name || "השחקן");

function startCapture(mode, opts = {}) {
  cap.mode = mode;
  cap.running = false;
  cap.upgraded = !!opts.upgraded;
  show("capture");
  $("capture-live").hidden = true;
  $("capture-intro").hidden = true;
  stopCamera($("capture-video"));
  if (mode === "refresh" || mode === "verify") return beginLive();

  const intro = INTROS[mode];
  $("intro-title").textContent = mode === "selfie" && cap.upgraded ? "שדרגנו את הזיהוי: צריך להירשם מחדש" : intro.title;
  $("intro-steps").innerHTML = "";
  for (const st of intro.steps) {
    const li = document.createElement("li");
    li.textContent = fillName(st);
    $("intro-steps").appendChild(li);
  }
  $("intro-tip").textContent = fillName(intro.tip);
  const firstSelfie = mode === "selfie" && !currentModel(state.me.signature);
  $("btn-intro-later").hidden = firstSelfie;
  $("btn-intro-later").textContent = mode === "assist" ? "אין חבר כרגע, אחר כך" : "ביטול";
  $("capture-intro").hidden = false;
}

$("btn-intro-start").onclick = () => { unlockAudio(); beginLive(); };
$("btn-intro-later").onclick = () => finishCapture(null);
$("btn-capture-start").onclick = () => beginLive();
$("btn-capture-skip").onclick = () => finishCapture(null);

async function beginLive() {
  const mode = cap.mode;
  Object.assign(cap, {
    running: false, phase: mode === "assist" ? "assist" : "center", samples: [], ages: [], center: [], base: null, baseRatio: 0,
    sectors: new Set(), far: 0, bands: {}, bandLast: {}, lastSampleAt: 0, flash: null, faces: [], dir: null,
    startedAt: Date.now(), deadline: Date.now() + CONFIG.faceCheckTimeoutMs, others: []
  });
  for (const b of CONFIG.assistBands) cap.bands[b.key] = 0;
  $("capture-intro").hidden = true;
  $("capture-live").hidden = false;
  $("capture-title").textContent = mode === "selfie" ? "צילום עצמי" : mode === "assist" ? `צלם את ${state.me.name}`
    : mode === "verify" ? `אימות: האם אתה ${state.claim.name}?` : "בדיקת פנים מהירה";
  $("capture-score").textContent = "";
  $("capture-msg").textContent = "מפעיל מצלמה…";
  $("btn-capture-start").hidden = true;
  $("btn-capture-skip").hidden = mode === "selfie" && !currentModel(state.me.signature);
  $("btn-capture-skip").textContent = mode === "refresh" ? "דלג" : mode === "assist" ? "אין חבר כרגע, אחר כך" : "ביטול";
  if (mode === "verify") cap.deadline = Date.now() + 25000;
  const video = $("capture-video");
  video.classList.toggle("mirror", mode !== "assist");
  renderChips();

  if (mode === "assist") {
    fb.fetchAllPlayers().then(all => { cap.others = all.filter(p => p.id !== state.pid && !p.migratedTo && currentModel(p.signature)); }).catch(() => {});
  }
  try {
    await startCamera(video, mode === "assist" ? "environment" : "user");
  } catch (e) {
    console.warn(e);
    $("capture-msg").textContent = "אין גישה למצלמה. אשר גישה ולחץ על הכפתור.";
    $("btn-capture-start").hidden = false;
    return;
  }
  cap.running = true;
  cap.startedAt = Date.now();
  cap.deadline = Date.now() + (mode === "verify" ? 25000 : CONFIG.faceCheckTimeoutMs);
  $("capture-msg").textContent = "";
  captureLoop();
}

function renderChips() {
  const el = $("capture-chips");
  el.innerHTML = "";
  const chip = (text, cls) => { const c = document.createElement("span"); c.className = `chip ${cls}`; c.textContent = text; el.appendChild(c); };
  if (cap.mode === "selfie") {
    const order = ["center", "circle", "far"];
    const idx = order.indexOf(cap.phase);
    chip(`1. מרכז ${cap.center.length >= CONFIG.enrollCenterSamples ? "✓" : ""}`, idx > 0 ? "done" : "active");
    chip(`2. מעגל ${cap.sectors.size}/${CONFIG.enrollSectorsNeeded}`, idx > 1 ? "done" : idx === 1 ? "active" : "");
    chip(`3. מרחק ${cap.far}/${CONFIG.enrollFarSamples}`, idx === 2 ? "active" : "");
  } else if (cap.mode === "assist") {
    for (const b of CONFIG.assistBands) {
      const n = cap.bands[b.key];
      chip(`${b.label} ${n}/${b.count}`, n >= b.count ? "done" : neededBand()?.key === b.key ? "active" : "");
    }
  }
}

async function captureLoop() {
  while (cap.running) {
    if ((cap.mode === "refresh" || cap.mode === "verify") && Date.now() > cap.deadline) return finishCapture(null);
    try {
      const video = $("capture-video");
      const selfie = cap.mode !== "assist";
      const faces = await detectFaces(video, { maxEmbed: 1, maxYawDeg: selfie ? 45 : 35, maxPitchDeg: selfie ? 35 : 28 });
      if (!cap.running) break;
      cap.faces = faces;
      handleCapture(faces, video);
      drawCaptureOverlay(video);
      if (faces[0]?.embedding) drawLastCrop($("capture-thumb"));
    } catch (e) {
      console.error(e);
      await new Promise(r => setTimeout(r, 150));
    }
  }
}

// --- geometry: video pixels → capture container (object-fit: cover, optionally mirrored)
function capGeom(video) {
  const wrap = $("cam-wrap");
  const cw = wrap.clientWidth, ch = wrap.clientHeight;
  const vw = video.videoWidth || 1, vh = video.videoHeight || 1;
  const scale = Math.max(cw / vw, ch / vh);
  const ox = (cw - vw * scale) / 2, oy = (ch - vh * scale) / 2;
  const mirror = cap.mode !== "assist";
  const toScreen = b => {
    const x = ox + b.x * scale, w = b.w * scale;
    return { x: mirror ? cw - x - w : x, y: oy + b.y * scale, w, h: b.h * scale };
  };
  return { cw, ch, toScreen, oval: { cx: cw / 2, cy: ch * 0.46, rx: cw * 0.34, ry: ch * 0.34 } };
}

const MSG = {
  dark: "חשוך מדי: עבור למקום מואר יותר",
  bright: "יש יותר מדי אור מאחור: הסתובב לכיוון האור",
  blur: "לאט יותר, ותחזיק את הטלפון יציב",
  unsure: "לא רואה טוב: נסה אור טוב יותר",
  small: "קרב את הטלפון"
};
function imageIssue(face) {
  if (!face.embedding) return face.quality.reason === "small" ? MSG.small : face.quality.reason === "unsure" ? MSG.unsure : null;
  if (face.brightness < CONFIG.minBrightness) return MSG.dark;
  if (face.brightness > CONFIG.maxBrightness) return MSG.bright;
  if (face.sharpness < CONFIG.minSharpness) return MSG.blur;
  return null;
}

function addSample(face, now) {
  cap.samples.push(face.embedding);
  if (Number.isFinite(face.age)) cap.ages.push(face.age);
  cap.lastSampleAt = now;
  cap.flash = now;
  play("tick");
}

function handleCapture(faces, video) {
  const msg = t => { $("capture-msg").textContent = t; };
  const now = Date.now();
  if (!faces.length) return msg(cap.mode === "assist" ? `לא רואה פנים: כוון את הטלפון אל ${state.me.name}` : "הכנס את הפנים לאליפסה");
  if (faces.length > 1 && faces[1].box.w > faces[0].box.w * 0.5) return msg(cap.mode === "assist" ? `רק ${state.me.name} בפריים, בבקשה` : "רק פנים אחד בפריים, בבקשה");
  const face = faces[0];
  if (cap.mode === "assist") return handleAssist(face, video, now, msg);

  const g = capGeom(video);
  const s = g.toScreen(face.box);
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  const ratio = s.w / (2 * g.oval.rx);
  const issue = imageIssue(face);

  if (cap.phase === "center") {
    if (Math.abs(cx - g.oval.cx) > g.oval.rx * 0.4 || Math.abs(cy - g.oval.cy) > g.oval.ry * 0.4) return msg("מרכז את הפנים בתוך האליפסה");
    if (ratio < 0.55) return msg("קרב את הטלפון");
    if (ratio > 1.2) return msg("הרחק קצת את הטלפון");
    if (Math.abs(face.pose.x) > 0.14 || face.quality.reason === "angle") return msg("הסתכל ישר למצלמה");
    if (issue) return msg(issue);
    if (now - cap.lastSampleAt < 250) return;
    if (cap.mode === "refresh" || cap.mode === "verify") {
      const target = cap.mode === "verify" ? state.claim.signature : state.me.signature;
      const sim = simTo(target, face.embedding);
      $("capture-score").textContent = `דמיון: ${sim.toFixed(2)} (צריך ${CONFIG.updateSim})`;
      if (sim < CONFIG.updateSim) return msg("לא בטוח שזה אתה, נסה אור טוב יותר");
      addSample(face, now);
      cap.center.push({ x: face.pose.x, y: face.pose.y, ratio });
      if (cap.mode === "verify" && cap.samples.length >= 2) { play("done"); return finishVerify(true); }
      if (cap.mode === "refresh" && cap.samples.length >= CONFIG.refreshSamples) {
        play("done");
        return finishCapture(withRecent(state.me.signature, cap.samples, CONFIG.maxRecentSamples));
      }
      return msg("מעולה, עוד רגע…");
    }
    addSample(face, now);
    cap.center.push({ x: face.pose.x, y: face.pose.y, ratio });
    msg("מעולה, תישאר ככה…");
    if (cap.center.length >= CONFIG.enrollCenterSamples) {
      const n = cap.center.length;
      cap.base = cap.center.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
      cap.baseRatio = cap.center.reduce((a, p) => a + p.ratio / n, 0);
      cap.phase = "circle";
      cap.phaseStarted = now;
      play("done");
      msg("עכשיו סובב את הראש לאט במעגל");
    }
    renderChips();
    return;
  }

  if (cap.phase === "circle") {
    if (Math.abs(cx - g.oval.cx) > g.oval.rx * 0.7 || Math.abs(cy - g.oval.cy) > g.oval.ry * 0.7) return msg("השאר את הפנים בתוך האליפסה");
    const rel = { x: -(face.pose.x - cap.base.x), y: face.pose.y - cap.base.y }; // mirrored like the preview
    const mag = Math.hypot(rel.x, rel.y);
    cap.dir = mag > 0.06 ? Math.atan2(rel.y, rel.x) : null;
    if (face.quality.reason === "angle" || mag > 0.95) return msg("לא צריך לסובב כל כך הרבה");
    if (mag < 0.1) return msg(`סובב את הראש לאט במעגל (${cap.sectors.size}/${CONFIG.enrollSectorsNeeded})`);
    if (issue) return msg(issue);
    const sector = Math.floor((((Math.atan2(rel.y, rel.x) + TAU) % TAU) / TAU) * CONFIG.enrollSectors);
    if (cap.sectors.has(sector)) return msg(`המשך לסובב לאט (${cap.sectors.size}/${CONFIG.enrollSectorsNeeded})`);
    if (now - cap.lastSampleAt < 120) return;
    const consistent = Math.max(...cap.samples.slice(0, CONFIG.enrollCenterSamples).map(x => cosine(x, face.embedding)));
    $("capture-score").textContent = `התאמה: ${consistent.toFixed(2)} · חדות: ${Math.round(face.sharpness)}`;
    if (consistent < 0.25) return msg("לאט יותר, תן למצלמה להתמקד");
    addSample(face, now);
    cap.sectors.add(sector);
    renderChips();
    const elapsed = now - cap.phaseStarted;
    if (cap.sectors.size >= CONFIG.enrollSectorsNeeded || (elapsed > 45000 && cap.sectors.size >= 6)) {
      cap.phase = "far";
      cap.phaseStarted = now;
      cap.dir = null;
      play("done");
      renderChips();
      return msg("מצוין! עכשיו הרחק את הטלפון עד שהפנים בתוך האליפסה הקטנה");
    }
    return msg(`יפה! המשך לסובב לאט (${cap.sectors.size}/${CONFIG.enrollSectorsNeeded})`);
  }

  if (cap.phase === "far") {
    const target = 0.6;
    if (ratio > target) return msg("הרחק עוד את הטלפון");
    if (ratio < 0.28 || face.quality.reason === "small") return msg("קצת יותר קרוב");
    if (Math.abs(face.pose.x - cap.base.x) > 0.2) return msg("הסתכל ישר למצלמה");
    if (issue) return msg(issue);
    if (now - cap.lastSampleAt < 400) return;
    addSample(face, now);
    cap.far++;
    renderChips();
    if (cap.far >= CONFIG.enrollFarSamples) {
      play("done");
      return finishCapture({ enrolled: cap.samples, assisted: [], recent: [], age: median(cap.ages), model: CONFIG.signatureModel });
    }
    return msg("מעולה, עוד אחת…");
  }
}

// --- friend mode
function estimateDistance(face, video) {
  const longSide = Math.max(video.videoWidth, video.videoHeight);
  const f = (longSide / 2) / Math.tan((CONFIG.cameraVfovDeg * Math.PI) / 360);
  return face.pose.ipdPx > 0 ? (0.063 * f) / face.pose.ipdPx : Infinity;
}
const neededBand = () => CONFIG.assistBands.find(b => cap.bands[b.key] < b.count) || null;

function handleAssist(face, video, now, msg) {
  const d = estimateDistance(face, video);
  face.distance = d;
  const need = neededBand();
  if (!need) return;
  const band = CONFIG.assistBands.find(b => d >= b.min && d < b.max);
  const where = b => b.key === "near" ? "התקרב למרחק של בערך מטר" : b.key === "mid" ? "עמוד במרחק של בערך 2 מטרים" : "התרחק למרחק של בערך 3 מטרים";
  if (face.quality.reason === "small" || d >= 4.5) return msg("רחוק מדי: התקרב קצת");
  if (d < 0.6) return msg("קרוב מדי: התרחק קצת");
  if (!band || cap.bands[band.key] >= band.count) return msg(where(need));
  if (face.quality.reason === "angle") return msg(`${state.me.name}: הסתכל יותר לכיוון הטלפון`);
  const issue = imageIssue(face);
  if (issue) return msg(issue === MSG.blur ? "החזק את הטלפון יציב" : issue);
  const last = cap.bandLast[band.key];
  if (last && now - last.at < 600) return;
  if (last && now - last.at < 1500 && Math.hypot(face.pose.x - last.x, face.pose.y - last.y) < 0.04) return msg(`${state.me.name}: הזז קצת את הראש`);

  const mine = simTo(state.me.signature, face.embedding);
  const other = cap.others.reduce((m, p) => Math.max(m, simTo(p.signature, face.embedding)), -1);
  const minSim = band.key === "far" ? CONFIG.assistMinSim - 0.05 : CONFIG.assistMinSim;
  $("capture-score").textContent = `מרחק ≈ ${d.toFixed(1)} מ׳ · דמיון ל${state.me.name}: ${mine.toFixed(2)}` + (other > -1 ? ` · לאחרים: ${other.toFixed(2)}` : "");
  if (mine < minSim || mine - other < 0.1) return msg(`זה לא נראה כמו ${state.me.name}. ודא שמצלמים את האדם הנכון.`);

  addSample(face, now);
  cap.bands[band.key]++;
  cap.bandLast[band.key] = { at: now, x: face.pose.x, y: face.pose.y };
  renderChips();
  const next = neededBand();
  if (!next) {
    play("done");
    return finishCapture(withAssisted(state.me.signature, cap.samples, CONFIG.maxAssistedSamples));
  }
  msg(next.key === band.key ? `מעולה! עוד אחת מאותו מרחק` : `מעולה! עכשיו ${where(next)}`);
}

// --- overlay drawing
function drawCaptureOverlay(video) {
  const canvas = $("capture-overlay");
  const g = capGeom(video);
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(g.cw * dpr)) { canvas.width = Math.round(g.cw * dpr); canvas.height = Math.round(g.ch * dpr); }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, g.cw, g.ch);
  const now = Date.now();
  const flash = cap.flash && now - cap.flash < 350;

  if (cap.mode === "assist") {
    for (const f of cap.faces) {
      const s = g.toScreen(f.box);
      ctx.strokeStyle = flash ? "#30d158" : f.embedding ? "#ffd60a" : "rgba(255,255,255,0.6)";
      ctx.lineWidth = flash ? 5 : 3;
      ctx.strokeRect(s.x, s.y, s.w, s.h);
      if (Number.isFinite(f.distance)) {
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.fillRect(s.x, s.y - 26, 92, 22);
        ctx.fillStyle = "#fff";
        ctx.font = "bold 14px -apple-system, sans-serif";
        ctx.direction = "rtl";
        ctx.textAlign = "right";
        ctx.fillText(`${f.distance.toFixed(1)} מטר`, s.x + 86, s.y - 10);
      }
    }
    return;
  }

  // Dim everything outside the oval.
  const o = g.oval;
  const small = cap.phase === "far";
  ctx.fillStyle = "rgba(13,15,20,0.55)";
  ctx.beginPath();
  ctx.rect(0, 0, g.cw, g.ch);
  ctx.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, TAU, true);
  ctx.fill("evenodd");
  ctx.lineWidth = 3;
  ctx.strokeStyle = flash ? "#30d158" : "rgba(255,255,255,0.85)";
  ctx.beginPath(); ctx.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, TAU); ctx.stroke();
  if (small) {
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = "#ffd60a";
    ctx.beginPath(); ctx.ellipse(o.cx, o.cy, o.rx * 0.6, o.ry * 0.6, 0, 0, TAU); ctx.stroke();
    ctx.setLineDash([]);
  }
  // Tick ring (Face ID style): each sector turns green once captured.
  const ticks = CONFIG.enrollSectors * 4;
  for (let i = 0; i < ticks; i++) {
    const a = (i / ticks) * TAU;
    const sector = Math.floor((a / TAU) * CONFIG.enrollSectors);
    const done = cap.sectors.has(sector) || cap.phase === "far";
    const near = cap.dir !== null && Math.abs(((a - cap.dir + Math.PI * 3) % TAU) - Math.PI) < 0.3;
    ctx.strokeStyle = done ? "#30d158" : near && cap.phase === "circle" ? "#ffffff" : "rgba(255,255,255,0.28)";
    ctx.lineWidth = done || near ? 4 : 3;
    const r1 = 8, r2 = done ? 24 : near ? 22 : 16;
    ctx.beginPath();
    ctx.moveTo(o.cx + Math.cos(a) * (o.rx + r1), o.cy + Math.sin(a) * (o.ry + r1));
    ctx.lineTo(o.cx + Math.cos(a) * (o.rx + r2), o.cy + Math.sin(a) * (o.ry + r2));
    ctx.stroke();
  }
}

/** Account recovery: the face matched the account of this phone number (or not). */
async function finishVerify(ok) {
  cap.running = false;
  stopCamera($("capture-video"));
  const claim = state.claim;
  state.claim = null;
  if (!ok) {
    showLogin();
    $("login-error").textContent = `הפנים לא תואמות לחשבון של ${claim.name}. נסה שוב באור טוב, או בדוק את מספר הטלפון.`;
    return;
  }
  try {
    await fb.claimPlayer(claim.id, state.uid);
    localStorage.setItem(`facetag:lastFaceCheck:${claim.id}`, String(Date.now()));
    await enterAccount(await fb.fetchPlayer(claim.id));
  } catch (e) {
    console.error(e);
    showLogin();
    $("login-error").textContent = "שחזור החשבון נכשל: " + (e.code || e.message);
  }
}

async function finishCapture(sig) {
  const mode = cap.mode;
  if (mode === "verify") return finishVerify(false);
  cap.running = false;
  stopCamera($("capture-video"));
  if (sig) {
    $("capture-msg").textContent = "שומר…";
    try {
      await fb.saveSignature(state.pid, sig);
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
  $("home-dark").checked = darkWanted();
  $("assist-banner").hidden = hasAssisted(sig);
  $("btn-play").disabled = !readyToPlay(sig);
  $("btn-play").textContent = readyToPlay(sig) ? "התחל לשחק" : "כדי לשחק צריך להשלים זיהוי עם חבר";
  $("home-signature").textContent =
    `${allSamples(sig).length} תמונות: ${sig.enrolled.length} צילום עצמי, ${(sig.assisted || []).length} מחבר, ${(sig.recent || []).length} עדכונים.` +
    (Number.isFinite(sig.age) ? ` גיל משוער: ${Math.round(sig.age)}.` : "");
  renderLocation();
  loadProgress();
  renderHomeLevel();
  refreshStats();
  refreshDebugPlayers();
}

$("home-dark").onchange = e => localStorage.setItem(DARK_KEY, e.target.checked ? "1" : "0");
$("home-available").onchange = e => {
  state.me.available = e.target.checked;
  fb.setAvailable(state.pid, state.me.available).catch(err => console.warn(err));
};
$("btn-reenroll").onclick = () => startCapture("selfie");
$("btn-assist").onclick = () => startCapture("assist");
$("btn-assist-required").onclick = () => startCapture("assist");
$("btn-play").onclick = () => startGame();
$("btn-refresh-players").onclick = () => refreshDebugPlayers();
$("btn-scores").onclick = () => showScores();
$("btn-scores-back").onclick = () => showHome();

$("btn-switch-user").onclick = async () => {
  const ok = confirm("להתנתק ולהיכנס עם מספר טלפון אחר?\n\nהשחקן הנוכחי יישאר במשחק כמטרה. אפשר לחזור אליו עם אותו מספר טלפון ובדיקת פנים.");
  if (!ok) return;
  try {
    if (state.hitsUnsub) state.hitsUnsub();
    localStorage.removeItem("facetag:phone");
    await fb.logout();
  } finally {
    window.location.reload();
  }
};

// ---------------------------------------------------------------- scores

async function computeScores() {
  const [hits, players] = await Promise.all([fb.fetchAllHits(), fb.fetchAllPlayers()]);
  return scoreTable(hits, players, CONFIG);
}

async function refreshStats() {
  try {
    const rows = await computeScores();
    const mine = rows.find(r => r.id === state.pid) || { points: 0, kills: 0, deaths: 0 };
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
  body.innerHTML = "<tr><td colspan='6' class='muted'>טוען…</td></tr>";
  try {
    const rows = (await computeScores()).sort((a, b) => b.points - a.points || a.deaths - b.deaths);
    body.textContent = "";
    rows.forEach((r, i) => {
      const tr = document.createElement("tr");
      if (r.id === state.pid) tr.className = "me";
      const lv = r.id === state.pid ? Math.max(prog.level, r.level || 1) : r.level || 1;
      for (const v of [i + 1, r.name + (r.id === state.pid ? " (אתה)" : ""), lv, r.points, r.kills, r.deaths]) {
        const td = document.createElement("td");
        td.textContent = v;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    });
  } catch (e) {
    console.error(e);
    body.innerHTML = "<tr><td colspan='6'>שגיאה בטעינה.</td></tr>";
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
        p.name + (p.id === state.pid ? " (אתה)" : ""),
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

const world = new World3D(CONFIG, $("world-canvas"));
const atmosphere = new Atmosphere($("darkness"), CONFIG);
const DARK_KEY = "facetag:dark";
const darkWanted = () => localStorage.getItem(DARK_KEY) !== "0"; // on unless the player switched it off
const sceneModel = new SceneModel(CONFIG);
world.sceneModel = sceneModel;
const depth = new DepthScanner(CONFIG);

// --- crash guard. iPhone closes a page that uses too much memory ("Can't open this page"). A game that was
// still marked as running when the page opens again ended that way; after scan.crashLimit such games the depth
// model (the biggest one) is switched off on this phone, so the game keeps working without it.
const RUN_KEY = "facetag:gameRunning", CRASH_KEY = "facetag:crashes", LOADING_KEY = "facetag:loading";
(function noteCrash() {
  if (localStorage.getItem(RUN_KEY)) {
    localStorage.removeItem(RUN_KEY);
    localStorage.setItem(CRASH_KEY, String(Number(localStorage.getItem(CRASH_KEY) || 0) + 1));
  }
  const crashes = Number(localStorage.getItem(CRASH_KEY) || 0);
  if (crashes >= CONFIG.scan.crashLimit) depth.disabled = true;
  debug.set("crashes", { games: crashes, depthOff: depth.disabled });
})();
const markRunning = on => on && game.running ? localStorage.setItem(RUN_KEY, "1") : localStorage.removeItem(RUN_KEY);
// leaving the app (home button, other app) is not a crash: iPhone may close a page in the background
document.addEventListener("visibilitychange", () => markRunning(document.visibilityState === "visible"));
window.addEventListener("pagehide", () => markRunning(false));
world.gunCanvas = $("gun-canvas");
world.onEvent = (name, data) => {
  if (name === "growl") play("monsterGrowl", data.pan);
  if (name === "teleport") play("teleport");
  if (name === "monsterCharge") play("monsterCharge", data.pan);
  if (name === "monsterShot") play("monsterShot", data.pan);
  if (name === "orbMiss") play("whoosh", data.pan);
  if (name === "playerHit") damagePlayer(1, { type: "monster", monster: data.monster, pan: data.pan });
};

const game = {
  running: false, tracker: null, tracks: [], candidates: [], note: "",
  refreshTimer: null, points: 0, feedbackTimer: null, lastAttempt: 0,
  wounds: {}, protectUntil: {}, npcKills: [], lockKey: null, lastTagSound: 0
};

async function startGame() {
  unlockAudio();
  const orientation = world.enableOrientation(); // must start inside the tap (iOS permission)
  game.bank = new MonsterBank(CONFIG, state.pid);
  game.steps = game.steps || new StepCounter(n => { game.bank?.addSteps(n); world.gun?.step(); onStep(); });
  game.steps.start();                             // walking brings monsters sooner (also needs the tap)
  show("game");
  Object.assign(game, { points: 0, tracks: [], tracker: new PersonTracker(CONFIG), wounds: {}, protectUntil: {}, npcKills: [], labels: new Map(), ignoreZones: [], lockKey: null, note: "טוען שחקנים…" });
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
  atmosphere.setEnabled(darkWanted());
  world.setDark(darkWanted());
  sceneModel.invalidate(performance.now()); // a new game: nothing known about this room yet
  game.monsterTimer = setInterval(() => { syncMonsters(false); tickLife(); renderProgress(); }, 1000);
  depth.start();                                   // in the background; the game works without it
  game.scanTimer = setInterval(depthTick, 250);
  resizeCanvas();
  $("btn-floor").hidden = false;
  if (!world.calibrated) openFloorCalib(); else closeFloorCalib(false);
  await refreshCandidates();
  game.refreshTimer = setInterval(refreshCandidates, CONFIG.candidateRefreshMs); // fallback; the listener is faster
  game.playersUnsub = fb.listenPlayers(players => {
    clearTimeout(game.playersTimer);
    game.playersTimer = setTimeout(() => refreshCandidates(players), CONFIG.playersDebounceMs);
  });
  game.running = true;
  markRunning(true);
  game.startedAt = Date.now();
  game.lasers = new Lasers(CONFIG.laser);
  loadProgress();
  game.hp = myMaxHp();
  game.lastDamage = Date.now();
  game.deadUntil = Number(localStorage.getItem(deadKey()) || 0);
  renderHealth();
  renderProgress();
  tickLife();
  syncLoot();
  game.lootTimer = setInterval(syncLoot, CONFIG.lootRefreshMs);
  resizeCanvas();
  detectLoop();
  startShotInput();
  if (!localStorage.getItem(TUTORIAL_KEY)) openTutorial();
  requestAnimationFrame(renderLoop);
}

function exitGame() {
  game.running = false;
  markRunning(false);
  game.shot?.destroy();
  game.shot = null;
  clearInterval(game.refreshTimer);
  game.playersUnsub?.(); game.playersUnsub = null;
  clearTimeout(game.playersTimer);
  saveProgressNow();
  clearInterval(game.monsterTimer);
  clearInterval(game.lootTimer);
  clearInterval(game.scanTimer);
  world.attacks = false;
  if (game.steps) game.steps.stop();
  world.showGun(false);
  atmosphere.setEnabled(false);
  world.stop();
  closeFloorCalib(false);
  stopCamera($("game-video"));
  const c = $("game-canvas");
  c.getContext("2d").clearRect(0, 0, c.width, c.height);
  showHome();
}
$("btn-exit").onclick = exitGame;
// proof of concept: a new monster now (the one in the room, if any, leaves)
$("btn-spawn").onclick = () => {
  if (!game.running || !game.bank) return;
  for (const m of world.monsters.filter(m => !m.dying && !m.loot)) world._remove(m);
  game.bank.grantNow();
  play("teleport");
  syncMonsters(false);
  if (!world.aliveCount()) showFeedback("מחפש מקום למפלצת… כוון לרהיט", "info");
};
// --- floor calibration: standing/sitting preset + move a green circle onto the real floor
function openFloorCalib() {
  $("floor-calib").hidden = false;
  $("screen-game").classList.add("calibrating");
  world.showGrid(true);
  renderFloorHeight();
}
function closeFloorCalib(save) {
  if (save) world.setFloorHeight(world.floorHeight, true);
  $("floor-calib").hidden = true;
  $("screen-game").classList.remove("calibrating");
  world.showGrid(false);
}
function renderFloorHeight() {
  const h = world.floorHeight;
  $("floor-height").textContent = `${h.toFixed(2)} מ׳`;
  $("btn-floor-stand").classList.toggle("active", Math.abs(h - CONFIG.standingHeight) < 0.01);
  $("btn-floor-sit").classList.toggle("active", Math.abs(h - CONFIG.sittingHeight) < 0.01);
}
// The circle moves UP on the screen when the phone is assumed LOWER above the floor.
function nudgeFloor(dir) { world.setFloorHeight(world.floorHeight + dir * 0.03); renderFloorHeight(); }
$("btn-floor").onclick = () => openFloorCalib();
$("btn-floor-stand").onclick = () => { world.setFloorHeight(CONFIG.standingHeight); renderFloorHeight(); };
$("btn-floor-sit").onclick = () => { world.setFloorHeight(CONFIG.sittingHeight); renderFloorHeight(); };
$("btn-floor-save").onclick = () => { closeFloorCalib(true); play("done"); showFeedback("הרצפה נשמרה", "hit"); };
for (const [id, dir] of [["btn-floor-up", -1], ["btn-floor-down", 1]]) {
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  $(id).addEventListener("pointerdown", e => { e.preventDefault(); nudgeFloor(dir); stop(); timer = setInterval(() => nudgeFloor(dir), 120); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) $(id).addEventListener(ev, stop);
}
// Drag anywhere on the camera image: finger down = circle down.
let floorDrag = null;
$("screen-game").addEventListener("pointerdown", e => {
  if ($("floor-calib").hidden || e.target.closest("#floor-calib, button")) return;
  floorDrag = { y: e.clientY, h: world.floorHeight };
});
$("screen-game").addEventListener("pointermove", e => {
  if (!floorDrag) return;
  e.preventDefault();
  world.setFloorHeight(floorDrag.h + (e.clientY - floorDrag.y) * 0.004);
  renderFloorHeight();
});
window.addEventListener("pointerup", () => { floorDrag = null; });
window.addEventListener("pointercancel", () => { floorDrag = null; });

async function refreshCandidates(list) {
  try {
    const all = Array.isArray(list) ? list : await fb.fetchAllPlayers();
    const valid = all.filter(p => currentModel(p.signature));
    const here = state.location;
    const nearby = valid.filter(p =>
      p.id !== state.pid && !p.migratedTo && p.available && hasAssisted(p.signature) &&
      (!here || p.lat === null || distanceMeters(here, { lat: p.lat, lon: p.lon }) <= CONFIG.nearbyRadiusMeters));
    // Never let the shooter hit himself (mirror, reflection, or an old duplicate account with his face):
    // the shooter is added as a special "self" candidate, and accounts that look like him are dropped.
    const meSig = state.me.signature;
    const others = nearby.filter(p => maxCross(meSig, p.signature) < CONFIG.selfDuplicateSim);
    const prepared = prepareCandidates([...others, { ...state.me, signature: meSig }], valid, CONFIG, maxCross);
    for (const c of prepared) if (c.id === state.pid) c.self = true;
    game.candidates = prepared;
    game.otherCount = others.length;
    game.note = here ? "" : "אין מיקום, כולם נחשבים בסביבה";
  } catch (e) {
    console.error(e);
    game.note = "שגיאה בטעינת שחקנים";
  }
  updateHud();
}

function updateHud() {
  $("hud-score").textContent = `נקודות: ${game.points}`;
  $("hud-nearby").textContent = `שחקנים בסביבה: ${game.otherCount ?? 0}` + (game.note ? ` · ${game.note}` : "");
}

async function detectLoop() {
  while (game.running) {
    // While the phone turns fast, faces are blurry: pause scanning (keeps the 3D world smooth).
    if (world.angularSpeed > CONFIG.fastTurnDegPerSec) {
      game.rotating = true;
      await new Promise(r => setTimeout(r, 100));
      continue;
    }
    game.rotating = false;
    try {
      game.frameNo = (game.frameNo || 0) + 1;
      const q = world.getQuaternion(); // camera rotation when this frame was taken
      const t0 = performance.now();
      // Tests can feed exact detections (boxes, masks) instead of running the models.
      const scene = window.__ft?.injectScene ? await window.__ft.injectScene() : await detectScene($("game-video"), { age: game.frameNo % 4 === 1 });
      debug.tick("detect", performance.now() - t0);
      if (!game.running) break;
      const now = Date.now();
      // furniture and people: their silhouettes hide virtual things, furniture gives hiding places
      const view = q ? world.view(q) : null;
      if (view) {
        const g = geometry();
        const toScreen = b => ({ x: g.ox + b.x * g.scale, y: g.oy + b.y * g.scale, w: b.w * g.scale, h: b.h * g.scale });
        const conv = o => ({ ...o, box: toScreen(o.box), mask: o.mask ? { ...o.mask, box: toScreen(o.mask.box) } : null });
        const tNow = performance.now();
        sceneModel.ingest({ furniture: (scene.furniture || []).map(conv), persons: scene.persons.map(conv) }, view, tNow);
        sceneModel.prune(world.view(), tNow);
        world.revalidate(tNow);
        debug.set("scene", { anchors: sceneModel.anchors.map(a => `${a.label}:${a.count}:${a.near.toFixed(1)}m`).join(" "), refusal: sceneModel.lastRefusal });
      }
      const tracks = game.tracker.update(buildEntities(scene, CONFIG), game.candidates, now);
      for (const t of tracks) if (t.visible) t.q = q;
      game.tracks = tracks;
      for (const t of tracks.filter(t => t.promoted)) {
        play("scanPlayer");
        showBanner(`זוהה! ה-NPC הוא ${t.name}, שחקן משתתף. חיסול שלו שווה ${CONFIG.points.playerKill} נקודות`);
      }
      const fresh = tracks.filter(t => t.newTag && !t.self);
      if (fresh.length && now - game.lastTagSound > 900) {
        game.lastTagSound = now;
        play(fresh.some(t => t.kind === "player") ? "scanPlayer" : "scanNpc");
      }
      await new Promise(r => setTimeout(r, 30)); // give the screen time to draw
    } catch (e) {
      console.error(e);
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

function showBanner(text) {
  const el = $("game-banner");
  el.textContent = text;
  el.hidden = false;
  el.classList.remove("pop");
  void el.offsetWidth;
  el.classList.add("pop");
  clearTimeout(game.bannerTimer);
  game.bannerTimer = setTimeout(() => { el.hidden = true; }, 3500);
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
  const v = $("game-video");
  world.resize(v.clientWidth, v.clientHeight, v.videoWidth, v.videoHeight);
  const dpr = window.devicePixelRatio || 1;
  for (const id of ["game-canvas"]) {
    const c = $(id);
    c.width = Math.round(c.clientWidth * dpr);
    c.height = Math.round(c.clientHeight * dpr);
    c.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}
window.addEventListener("resize", () => { if (state.screen === "game") resizeCanvas(); });

/** Has this NPC already been "killed" recently? (same track, same face, or same direction) */
function npcAlreadyKilled(t, now) {
  return game.npcKills.some(k => now - k.at < CONFIG.npcKillMemoryMs && (
    k.trackId === t.id ||
    (k.emb && t.embedding && cosine(k.emb, t.embedding) >= CONFIG.npcSameSim) ||
    (k.yaw !== null && t.yaw !== null && t.yaw !== undefined && Math.abs(((k.yaw - t.yaw + 540) % 360) - 180) < CONFIG.npcSameDirectionDeg)
  ));
}

/**
 * Screen position of each person, stabilised: the detection is a few frames old, so we move it
 * by how much the phone has turned since then (gyroscope), and smooth the result.
 */
function updateViews(g) {
  const seen = new Set();
  for (const t of game.tracks) {
    if (t.kind === "new") continue;
    seen.add(t.id);
    const body = toScreen(t.box, g);
    const head = t.face ? toScreen(t.face, g) : { x: body.x + body.w * 0.3, y: body.y, w: body.w * 0.4, h: body.h * 0.15 };
    const anchor = { x: head.x + head.w / 2, y: head.y };
    const now = world.reproject(anchor.x, anchor.y, t.q);
    const dx = now.x - anchor.x, dy = now.y - anchor.y;
    let lab = game.labels.get(t.id);
    if (!lab) { lab = { x: now.x, y: now.y }; game.labels.set(t.id, lab); }
    lab.x += (now.x - lab.x) * 0.5;
    lab.y += (now.y - lab.y) * 0.5;
    const ox = lab.x - anchor.x, oy = lab.y - anchor.y;
    t.view = {
      body: { x: body.x + ox, y: body.y + oy, w: body.w, h: body.h },
      head: { x: head.x + ox, y: head.y + oy, w: head.w, h: head.h },
      label: { x: lab.x, y: lab.y }
    };
    const dir = world.dirAt(t.view.head.x + t.view.head.w / 2, t.view.head.y + t.view.head.h / 2);
    t.yaw = dir ? dir.yaw : null;
    t.pitch = dir ? dir.pitch : null;
    t.ignored = isIgnored(t);
  }
  for (const id of [...game.labels.keys()]) if (!seen.has(id)) game.labels.delete(id);
}

// --- "this is a screen/picture": the player taps a tag to ignore that spot (TV, poster…)
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
function isIgnored(t) {
  if (t.yaw === null || t.yaw === undefined || t.kind === "player") return false;
  return (game.ignoreZones || []).some(z => angDiff(z.yaw, t.yaw) < CONFIG.ignoreZoneDeg && Math.abs(z.pitch - t.pitch) < CONFIG.ignoreZoneDeg);
}

function tagAt(x, y) {
  return game.tracks.find(t => t.view && !t.ignored && t.kind === "npc" &&
    Math.abs(x - t.view.label.x) < 60 && y > t.view.label.y - 50 && y < t.view.label.y + 10);
}

/** A quick tap on an NPC tag: "this is a screen or a picture" (the game ignores that spot). */
function onTagTap(x, y) {
  const t = tagAt(x, y);
  if (!t || t.yaw === null) return;
  if (!confirm("לסמן את זה כמסך או תמונה (לא בן אדם)?\nהמשחק יתעלם מהמקום הזה עד סוף המשחק.")) return;
  (game.ignoreZones ||= []).push({ yaw: t.yaw, pitch: t.pitch });
  showFeedback("סומן כמסך: לא ייספר", "protected");
}

/**
 * Where a person can be hit (v20: tighter than the detection box, which is loose around arms and legs and
 * made the green lock fire on empty space). With a detected body: its middle 60% wide, top 85% tall.
 * With only a face: head and shoulders.
 */
function hitZone(t) {
  const b = t.view.body, h = t.view.head;
  if (t.hasBody) return { x: b.x + b.w * 0.2, y: b.y, w: b.w * 0.6, h: b.h * 0.85 };
  return { x: h.x - h.w * 0.6, y: h.y - h.h * 0.2, w: h.w * 2.2, h: h.h * 3.2 };
}

/** What is under the crosshair (or the aim point) right now: {type: "player"|"npc"|"monster", ...} or null. */
function targetUnderCrosshair(point) {
  const g = geometry();
  const c = point || { x: g.dw / 2, y: g.dh / 2 };
  const orb = world.orbAt(c.x, c.y); // a monster's shot flying at you: shoot it down
  if (orb) return { type: "orb", orb: orb.orb, x: orb.x, y: orb.y };
  const t = (game.rotating ? [] : game.tracks)
    .filter(t => t.visible && t.view && !t.ignored && !t.self && (t.kind === "player" || t.kind === "npc") && containsPoint(hitZone(t), c))
    .sort((a, b) => Math.hypot(a.view.label.x - c.x, a.view.label.y - c.y) - Math.hypot(b.view.label.x - c.x, b.view.label.y - c.y))[0];
  if (t) {
    const h = t.view.head;
    return { type: t.kind, track: t, x: h.x + h.w / 2, y: h.y + h.h * 1.2 };
  }
  const m = world.monsterAt(c.x, c.y);
  // a shot at the hidden part of a monster hits the sofa, not the monster
  const v = m && world.view();
  if (m && !(v && sceneModel.isHidden(v, c.x, c.y, m.dist - m.spec.radius * 0.5, performance.now()))) return { type: "monster", monster: m, x: m.screen.cx, y: m.screen.cy };
  return null;
}

function renderLoop() {
  if (!game.running) return;
  debug.tick("frame");
  const c = $("game-canvas");
  const ctx = c.getContext("2d");
  const g = geometry();
  const now = performance.now();
  ctx.clearRect(0, 0, g.dw, g.dh);

  updateViews(g);
  world.render(now, $("game-video"), game.tracks.filter(t => t.view).map(t => t.view.body));
  drawSceneDebug();
  world.attacks = game.running && !isDead() && $("floor-calib").hidden && !state.pendingHits.length;
  drawTags(ctx);
  drawLootTags(ctx);
  drawEffects(ctx);

  // aim: the marker while aiming, else the screen centre; the pistol shows whether the target can be hit
  game.shot?.tick(now);
  const sv = game.shot ? game.shot.view(now) : null;
  world.showGun($("floor-calib").hidden);
  // the lock colour always reports the screen centre: the hidden aim point is never shown (the player learns the swing)
  const target = targetUnderCrosshair();
  const good = target && shootable(target);
  if (world.gun) {
    world.gun.setLock(target ? (good ? "good" : "bad") : null);
    world.gun.setCharge(sv ? sv.power : 0);
    world.gun.setAim(0, 0);
  }
  drawShotUI(ctx, g, sv, target, good);
  drawMonsterHint(ctx, g);
  const torchAt = null;
  atmosphere.update(now, { w: g.dw, h: g.dh, brightness: world.brightness, aim: torchAt });
  if (atmosphere.on) world.aimTorch(atmosphere.tx, atmosphere.ty, CONFIG.dark.torchRadius);
  game.lasers?.draw(ctx, now);
  debug.drawShapes(ctx);
  const key = target ? (target.track ? `${target.type}:${target.track.id}` : target.monster ? `m:${target.monster.id}` : `o:${target.orb?.id}`) : null;
  if (key && key !== game.lockKey && good) play("lock"); // only a target you can actually score on beeps
  game.lockKey = key;

  requestAnimationFrame(renderLoop);
}

/** Small floating tag above each person's head (no boxes). */
function drawTags(ctx) {
  if (game.rotating) return;
  const now = Date.now();
  ctx.textAlign = "center";
  ctx.direction = "rtl";
  for (const t of game.tracks) {
    if (!t.view || t.ignored || (t.kind !== "player" && t.kind !== "npc")) continue;
    if (t.self) {
      const { x, y } = t.view.label;
      ctx.font = "bold 14px -apple-system, sans-serif";
      const w = ctx.measureText("זה אתה").width + 18;
      ctx.fillStyle = "rgba(120,120,140,0.85)";
      ctx.beginPath(); ctx.roundRect(x - w / 2, Math.max(y - 14, 120) - 24, w, 24, 12); ctx.fill();
      ctx.fillStyle = "white"; ctx.fillText("זה אתה", x, Math.max(y - 14, 120) - 7);
      continue;
    }
    const isPlayer = t.kind === "player";
    const magic = isPlayer && shieldOf(t.playerId) > now;
    const shielded = isPlayer && ((game.protectUntil[t.playerId] || 0) > now || downOf(t.playerId) > Date.now() || magic);
    const dead = !isPlayer && npcAlreadyKilled(t, now);
    const color = shielded ? "#3c82ff" : isPlayer ? "#ff3b4f" : dead ? "#6b6b6b" : "#ffb020";
    let title;
    if (isPlayer) {
      const w = game.wounds[t.playerId];
      const wounded = w && now - w.lastHit < CONFIG.woundMemoryMs ? ` · −${Math.round((w.damage / maxHp(levelOf(t.playerId), CONFIG)) * 100)}%` : "";
      const lv = ` · Lv ${levelOf(t.playerId)}`;
      title = magic ? `🛡️ ${t.name}${lv}` : shielded ? `${t.name} · מוגן` : t.name + lv + wounded;
    } else {
      title = dead ? "NPC · חוסל" : "NPC";
    }
    const { x, y } = t.view.label;
    const ty = Math.max(y - 14, 120);
    ctx.globalAlpha = t.visible ? 1 : 0.5;
    ctx.font = "bold 14px -apple-system, sans-serif";
    const w = ctx.measureText(title).width + 18, h = 24;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, ty - h, w, h, 12);
    ctx.moveTo(x - 6, ty); ctx.lineTo(x + 6, ty); ctx.lineTo(x, ty + 7);
    ctx.fill();
    ctx.fillStyle = isPlayer || shielded || dead ? "white" : "#1a1200";
    ctx.fillText(title, x, ty - 7);
  }
  ctx.globalAlpha = 1;
}

// --- shooting: press to charge, slide (without lifting) to aim, lift to fire (docs/wp/WP3-shooting.md)

function startShotInput() {
  game.shot?.destroy();
  const el = $("screen-game");
  game.shot = new ShotInput(el, {
    cfg: CONFIG.shot,
    now: () => performance.now(),
    size: () => ({ w: el.clientWidth, h: el.clientHeight }),
    canStart: e => game.running && $("floor-calib").hidden && !isDead() && $("hit-modal").hidden &&
      !e.target.closest("button, .hud, .floor-calib, .modal") && performance.now() - (game.lastAttempt || 0) > CONFIG.attemptCooldownMs,
    isTagTap: (x, y) => !!tagAt(x, y),
    onTagTap,
    onLock: () => {},
    onDud: () => play("cooldown"),
    onOverheat: () => misfire(),   // held too long without sliding
    onFire: shotFired
  });
}

function shotFired({ aim, power, fill, timing }) {
  unlockAudio();
  if (!game.running || deadBlock()) return;
  const now = performance.now();
  game.lastAttempt = now;
  const g = geometry();
  const size = { w: g.dw, h: g.dh };
  const q = quality(power, CONFIG.shot);
  play("shot");
  if (q === "perfect") setTimeout(() => play("lock"), 40);
  flash();
  world.gun?.fire(now, power);
  shake();
  // v23: the red dot inside a target's frame aims it; how much of the line was lit when the finger lifted
  // decides the chance to miss anyway (2.5 × the part still dark; the light reaching the dot first = sure miss)
  const target = timing === "lifted" ? targetUnderCrosshair(aim) : null;
  const chance = missChance(fill, CONFIG.shot);
  const hit = target && Math.random() >= chance;
  if (hit) {
    shootBullet(shotOrigin(g), aim, target, () => resolveShot(target, { damage: damageFor(power, CONFIG.shot), power }), power);
  } else {
    const from = shotOrigin(g);
    const why = timing === "noline" ? "צייר קו מהמרכז אל המטרה ושחרר"
      : timing === "late" ? "האור הגיע לסימן, הרם רגע לפני"
      : !target ? "האצבע לא עצרה על מטרה"
      : chance >= 1 ? "מוקדם מדי! חכה שהאור יתקרב לנקודה"
      : `פספוס (סיכוי פספוס ${Math.round(chance * 100)}%)`;
    shootBullet(from, wildEnd(from, aim, power, size, CONFIG.shot, Math.random), null, () => { play("miss"); showFeedback(why, "miss"); }, power);
  }
  game.shotsFired = (game.shotsFired || 0) + 1;
  if (game.shotsFired >= 3) localStorage.setItem("facetag:shotHintDone", "1");
  debug.set("shot", { power: +power.toFixed(2), timing, fill: +(fill || 0).toFixed(2), missChance: +chance.toFixed(2), hit: !!hit, quality: q });
}

/**
 * The line the finger draws (v22). While drawing: a faint track. Once set: ultraviolet light fills it from the
 * centre to the red dot at its end, where the finger should lift. Shared with the lesson's demo (scale).
 */
// Where the "stop" mark of the aim line is drawn (v26, owner 16 Dec: under the finger it is hidden). Two options to
// compare, switched in the game with the 🎯 button: "cross" = a fluorescent orange bar across the line where the
// finger stopped, longer than a finger is wide; "start" = the red dot at the line's start, and the light runs from the
// finger back to it. The aim is the finger's stop point either way.
const MARKER_KEY = "facetag:aimMarker";
const MARKERS = { cross: "קו רוחבי כתום איפה שהאצבע עצרה", start: "נקודה אדומה בהתחלה, האור רץ אליה" };
const aimMarker = () => (MARKERS[localStorage.getItem(MARKER_KEY)] ? localStorage.getItem(MARKER_KEY) : "cross");

function drawAimLine(ctx, { path, fill, state }, scale = 1, mode = aimMarker()) {
  const stroke = (p, color, width) => {
    ctx.strokeStyle = color; ctx.lineWidth = width * scale;
    ctx.beginPath(); ctx.moveTo(p[0].x, p[0].y);
    for (let i = 1; i < p.length; i++) ctx.lineTo(p[i].x, p[i].y);
    ctx.stroke();
  };
  const set = state === "filling";
  // the light runs toward the mark: from the start to the finger ("cross"), or from the finger back to the start ("start")
  const run = mode === "start" ? [...path].reverse() : path;
  const mark = run[run.length - 1];
  const flare = set && fill >= 0.9 ? 0.4 + 0.6 * Math.sin(performance.now() / 40) ** 2 : 0;
  ctx.save();
  ctx.lineCap = ctx.lineJoin = "round";
  stroke(path, "rgba(20,0,50,0.35)", 12);
  stroke(path, set ? "rgba(190,150,255,0.45)" : "rgba(255,255,255,0.45)", 5);
  // the light: purple while a shot would surely miss, turning green as it nears the mark (v23: the miss chance
  // is 2.5 × the part still dark, so the last 40% matter)
  const sure = set ? 1 - missChance(fill, CONFIG.shot) : 0; // 0 … 1 chance the aim holds
  const tint = (a, k) => `rgba(${Math.round(150 - 90 * sure)},${Math.round(70 + 185 * sure)},${Math.round(255 - 140 * sure)},${a * k})`;
  if (set && fill > 0) {
    const lit = pathPart(run, fill);
    ctx.globalCompositeOperation = "lighter";
    stroke(lit, tint(0.3, 1), 30);
    stroke(lit, tint(0.55, 1), 17);
    stroke(lit, tint(0.95, 1), 9);
    ctx.globalCompositeOperation = "source-over";
    stroke(lit, "rgba(255,250,255,1)", 4);
  }
  if (mode === "cross") {
    // a bar across the line at the finger, wider than the finger so both ends show
    const a = run[Math.max(0, run.length - 4)], d = Math.hypot(mark.x - a.x, mark.y - a.y) || 1;
    const nx = -(mark.y - a.y) / d, ny = (mark.x - a.x) / d, half = 40 * scale;
    const bar = (w, color) => { ctx.strokeStyle = color; ctx.lineWidth = w * scale; ctx.beginPath(); ctx.moveTo(mark.x - nx * half, mark.y - ny * half); ctx.lineTo(mark.x + nx * half, mark.y + ny * half); ctx.stroke(); };
    ctx.globalCompositeOperation = "lighter";
    bar(16 + 10 * flare, `rgba(255,120,0,${0.35 + 0.4 * flare})`);
    ctx.globalCompositeOperation = "source-over";
    bar(6, set ? "rgb(255,150,20)" : "rgba(255,150,20,0.7)");
    bar(2, "rgba(255,240,200,0.95)");
  } else {
    if (flare) { ctx.fillStyle = `rgba(255,60,70,${0.25 + 0.3 * flare})`; ctx.beginPath(); ctx.arc(mark.x, mark.y, 24 * scale, 0, Math.PI * 2); ctx.fill(); }
    ctx.beginPath(); ctx.arc(mark.x, mark.y, 10 * scale, 0, Math.PI * 2);
    if (set) { ctx.fillStyle = "rgb(255,35,50)"; ctx.fill(); }
    ctx.strokeStyle = set ? "white" : "rgba(255,60,70,0.9)"; ctx.lineWidth = 2.5 * scale; ctx.stroke();
  }
  ctx.restore();
}

$("btn-marker").onclick = () => {
  const next = aimMarker() === "cross" ? "start" : "cross";
  localStorage.setItem(MARKER_KEY, next);
  showFeedback(`סימן העצירה: ${MARKERS[next]}`, "info");
};

/**
 * A monster not found for a while (CONFIG.monsterHintAfterMs) gets a small pulsing arrow at the screen's edge,
 * pointing the way to turn (v26: monsters can be out of view; searching is part of the game, so only late).
 */
function drawMonsterHint(ctx, g) {
  const now = performance.now();
  for (const m of world.monsters) {
    if (m.dying) continue;
    if (world.isOnScreen(m)) { m.seenAt = now; continue; }
    if (now - Math.max(m.born || 0, m.seenAt || 0) < CONFIG.monsterHintAfterMs) continue;
    const a = world.bearingOf(m);
    const side = a > 0 ? 1 : -1, behind = Math.abs(a) > Math.PI / 2;
    const x = side > 0 ? g.dw - 26 : 26, y = g.dh * (behind ? 0.62 : 0.45);
    const pulse = 0.55 + 0.45 * Math.sin(now / 220) ** 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(side, 1);
    ctx.fillStyle = `rgba(255,90,90,${pulse})`;
    ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-8, -14); ctx.lineTo(-3, 0); ctx.lineTo(-8, 14); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
}

/** Charge ring at the centre, then the line the finger draws. */
function drawShotUI(ctx, g, sv, target, good) {
  const c = { x: g.dw / 2, y: g.dh / 2 };
  const color = target ? (good ? "57,255,122" : "255,59,79") : "255,255,255";
  ctx.save();
  ctx.lineCap = "round";
  if (!sv || sv.state === "idle") {
    ctx.fillStyle = `rgba(${color},0.9)`;
    ctx.beginPath(); ctx.arc(c.x, c.y, target ? 6 : 4, 0, Math.PI * 2); ctx.fill();
  } else {
    // charge ring (fills while holding; frozen once aiming)
    const full = sv.power >= 1;
    ctx.strokeStyle = "rgba(255,255,255,0.25)"; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(c.x, c.y, 26, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = full ? `rgba(255,${200 + Math.sin(performance.now() / 60) * 55},80,1)` : "rgba(120,230,255,0.95)";
    ctx.beginPath(); ctx.arc(c.x, c.y, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * sv.power); ctx.stroke();
    if (sv.path) drawAimLine(ctx, sv);
  }
  if (!localStorage.getItem("facetag:shotHintDone")) {
    ctx.font = "bold 15px -apple-system, sans-serif"; ctx.textAlign = "center";
    ctx.fillStyle = "rgba(0,0,0,0.5)"; ctx.fillText("החזק לטעינה · מתח קו למטרה · הרם רגע לפני הסימן", c.x + 1, g.dh - 129);
    ctx.fillStyle = "white"; ctx.fillText("החזק לטעינה · מתח קו למטרה · הרם רגע לפני הסימן", c.x, g.dh - 130);
  }
  ctx.restore();
}

/** Where shots start on screen: the pistol muzzle, or the bottom of the screen. */
// --- learning the shot: an explanation with a moving example (first game, or "איך יורים?" on the home screen)
const TUTORIAL_KEY = "facetag:shotTutorialSeen26";

function openTutorial() {
  $("tutorial").hidden = false;
  localStorage.setItem(TUTORIAL_KEY, "1");
  const cv = $("tutorial-demo"), dpr = window.devicePixelRatio || 1;
  cv.width = 280 * dpr; cv.height = 210 * dpr;
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cfg = CONFIG.shot, center = { x: 95, y: 138 }, target = { x: 205, y: 60 }, power = 0.75;
  const size = { w: 280, h: 210 }, drawMs = 600, holdMs = cfg.chargeMs * power;
  // the finger's path: a gentle curve from where the finger pressed (lower, beside the power ring) to the target
  const start = { x: 150, y: 172 };
  const pts = Array.from({ length: 21 }, (_, i) => {
    const k = i / 20;
    return { x: start.x + (target.x - start.x) * k, y: start.y + (target.y - start.y) * k + Math.sin(k * Math.PI) * 18 };
  });
  const path = linePath(pts, size);
  const lineSetAt = holdMs + drawMs + cfg.settleMs, liftAt = lineSetAt + fillMs(power, cfg) * 0.94, cycle = liftAt + 1500;
  $("tutorial-marker").textContent = aimMarker() === "cross" ? "הקו הכתום" : "הנקודה האדומה";
  const t0 = performance.now();
  const loop = now => {
    if ($("tutorial").hidden) return;
    const t = (now - t0) % cycle;
    g.clearRect(0, 0, size.w, size.h);
    g.fillStyle = "rgba(120,255,140,0.25)"; g.strokeStyle = "rgba(120,255,140,0.9)"; g.lineWidth = 2;
    g.beginPath(); g.arc(target.x, target.y, 20, 0, Math.PI * 2); g.fill(); g.stroke();
    const p = Math.min(power, t / cfg.chargeMs);
    g.strokeStyle = "rgba(255,255,255,0.25)"; g.lineWidth = 4;
    g.beginPath(); g.arc(center.x, center.y, 16, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = "rgba(120,230,255,0.95)";
    g.beginPath(); g.arc(center.x, center.y, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p); g.stroke();
    let label = "1. החזק במקום: העוצמה נטענת", at = start;
    if (t > holdMs && t < liftAt) {
      const drawn = pathPart(path, (t - holdMs) / drawMs), set = t >= lineSetAt;
      at = drawn[drawn.length - 1];
      const fill = set ? (t - lineSetAt) / fillMs(power, cfg) : 0;
      drawAimLine(g, { path: drawn, fill, state: set ? "filling" : "drawing" }, 0.75);
      label = !set ? "2. מתח קו עד שהנקודה על המטרה" : fill < 0.6 ? "3. האור ממלא את הקו… חכה" : "3. כמעט… (ירוק = סיכוי טוב)";
    } else if (t >= liftAt) {
      drawAimLine(g, { path, fill: 0.94, state: "filling" }, 0.75);
      label = "4. הרם רגע לפני שהאור מגיע לסימן!";
      at = null;
    }
    if (at) { g.fillStyle = "rgba(255,255,255,0.35)"; g.beginPath(); g.arc(at.x, at.y, 14, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = "white"; g.font = "bold 15px -apple-system, sans-serif"; g.textAlign = "center"; g.direction = "rtl";
    g.fillText(label, 140, 198);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
$("btn-tutorial-ok").onclick = $("btn-tutorial-close").onclick = () => { $("tutorial").hidden = true; };
$("btn-how-to-shoot").onclick = () => { localStorage.removeItem(TUTORIAL_KEY); $("btn-how-to-shoot").textContent = "✓ ההסבר יופיע במשחק הבא"; };

/** A shot gone wrong (held too long): it breaks into four beams, one toward each side of the screen, at random points. */
function misfire() {
  if (!game.running) return;
  const g = geometry(), from = shotOrigin(g);
  const r = () => 0.1 + Math.random() * 0.8;
  const ends = [{ x: g.dw * r(), y: 0 }, { x: g.dw, y: g.dh * r() }, { x: g.dw * r(), y: g.dh }, { x: 0, y: g.dh * r() }];
  for (const to of ends) game.lasers?.fire(from, to, { power: 0.45, color: "255,110,50", hit: false });
  play("timingFail");
  play("shot");
  world.gun?.fire(performance.now(), 0.6);
  shake();
}

function shotOrigin(g) {
  if (world.gun?.visible) return world.gun.muzzleScreen(g.dw, g.dh);
  return { x: g.dw / 2, y: g.dh + 20 };
}

function shootBullet(from, to, target, onArrive, power = 1) {
  const color = target ? (target.type === "monster" || target.type === "orb" ? "120,255,140" : "255,190,90") : "90,220,255";
  game.lasers?.fire(from, to, { color, hit: !!target, power, onArrive });
}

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

function resolveShot(given, { damage = 1 } = {}) {
  const target = given === undefined ? targetUnderCrosshair() : given;
  const now = Date.now();
  if (!target) { play("miss"); showFeedback("החטאה", "miss"); return; }

  if (target.type === "player") {
    const t = target.track;
    const victim = game.candidates.find(c => c.id === t.playerId);
    if ((game.protectUntil[t.playerId] || 0) > now) { play("protected"); showFeedback(`${t.name} מוגן`, "protected"); return; }
    if ((victim?.downUntil || 0) > now) { play("protected"); showFeedback(`${t.name} מחוץ למשחק כרגע`, "protected"); return; }
    if ((victim?.shieldUntil || 0) > now) { play("shieldPing"); showFeedback(`${t.name} מוגן בקסם`, "protected"); return; }
    const w = game.wounds[t.playerId];
    if (w && now - w.lastHit < CONFIG.sameTargetCooldownMs) {
      play("cooldown");
      showFeedback(`המתן ${Math.ceil((CONFIG.sameTargetCooldownMs - (now - w.lastHit)) / 1000)} שניות`, "protected");
      return;
    }
    // damage (health points) adds up until it reaches the victim's health, which depends on his level
    const total = (w && now - w.lastHit < CONFIG.woundMemoryMs ? w.damage : 0) + damage;
    const victimHp = maxHp(victim?.level || 1, CONFIG);
    if (total >= victimHp - 1e-6) {
      delete game.wounds[t.playerId];
      game.protectUntil[t.playerId] = now + CONFIG.killProtectMs;
      play("kill");
      splatter(target.x, target.y, { size: 1.4, count: 40 });
      addPoints(CONFIG.points.playerKill, target.x, target.y - 40);
      say(`${CONFIG.points.playerKill} points collected`);
      showFeedback(`חיסלת את ${t.name}! ועוד עד ${CONFIG.stealPoints} נקודות שלו`, "hit");
      if (victim) fb.recordEvent(state.me, "player-kill", CONFIG.points.playerKill, victim, { steal: true }).catch(e => console.warn(e));
      if (killXpAllowed(t.playerId)) gainXp(xpFor("playerKill", { myLevel: prog.level, victimLevel: victim?.level || 1 }, CONFIG), target.x, target.y);
    } else {
      game.wounds[t.playerId] = { damage: total, lastHit: now };
      play("wound");
      const strong = damage >= CONFIG.shot.fullPowerHp * 0.6;
      splatter(target.x, target.y, { size: strong ? 0.8 : 0.5, count: strong ? 18 : 10 });
      say(strong ? "Hit!" : "Weak hit");
      showFeedback(`פגעת ב${t.name}! ${Math.round((total / victimHp) * 100)}% מהחיים שלו`, "hit");
      if (victim) fb.recordEvent(state.me, "player-wound", 0, victim, { hp: damage }).catch(e => console.warn(e));
      gainXp(xpFor("playerWound", { damage: damage / CONFIG.shot.fullPowerHp }, CONFIG), target.x, target.y);
    }
    return;
  }

  if (target.type === "npc") {
    const t = target.track;
    if (npcAlreadyKilled(t, now)) { play("protected"); showFeedback("כבר חוסל, חפש מישהו אחר", "protected"); return; }
    game.npcKills.push({ trackId: t.id, emb: t.embedding, yaw: t.yaw ?? null, at: now });
    play("npcHit");
    setTimeout(() => play("coin"), 250);
    splatter(target.x, target.y, { size: 0.9, count: 22 });
    addPoints(CONFIG.points.npc, target.x, target.y - 40);
    say("1 point collected");
    showFeedback("NPC חוסל!", "hit");
    fb.recordEvent(state.me, "npc", CONFIG.points.npc).catch(e => console.warn(e));
    gainXp(xpFor("npc", {}, CONFIG), target.x, target.y);
    return;
  }

  if (target.type === "orb") {
    if (!world.orbs.includes(target.orb)) { play("miss"); showFeedback("מאוחר מדי", "miss"); return; }
    world.destroyOrb(target.orb);
    play("orbPop");
    showFeedback("יירטת את הירייה!", "hit");
    gainXp(xpFor("orb", {}, CONFIG), target.x, target.y);
    return;
  }

  // monster
  const res = world.damage(target.monster, performance.now(), damage);
  if (res.killed && res.loot) claimLootBag(res.loot, target.x, target.y)
    .then(ok => gainXp(xpFor(ok ? "lootMonster" : "monster", {}, CONFIG), target.x, target.y));
  if (res.killed) {
    if (!res.loot) game.bank.consume();
    syncMonsters(false);
    play("monsterDie", res.pan);
    setTimeout(() => play("coin"), 300);
    splatter(target.x, target.y, { color: "#5bd32a", size: 1.2, count: 34 });
    addPoints(CONFIG.points.monster, target.x, target.y - 40);
    say("1 point collected");
    showFeedback("מפלצת חוסלה!", "hit");
    fb.recordEvent(state.me, "monster", CONFIG.points.monster).catch(e => console.warn(e));
    if (!res.loot) gainXp(xpFor("monster", {}, CONFIG), target.x, target.y);
  } else {
    play("monsterHit", res.pan);
    splatter(target.x, target.y, { color: "#5bd32a", size: 0.6, count: 14 });
    showFeedback(`פגעת! למפלצת נשארו ${Math.max(1, Math.round((target.monster.hp / target.monster.maxHp) * 100))}%`, "hit");
  }
}

// --- targets -------------------------------------------------------------------------

/** Can this target be scored right now? (green laser) */
function shootable(target) {
  if (!target) return false;
  const now = Date.now();
  if (target.type === "player") {
    const id = target.track.playerId;
    const w = game.wounds[id];
    return !((game.protectUntil[id] || 0) > now) && !(downOf(id) > now) && !(shieldOf(id) > now) && !(w && now - w.lastHit < CONFIG.sameTargetCooldownMs);
  }
  if (target.type === "npc") return !npcAlreadyKilled(target.track, now);
  return true;
}

function downOf(playerId) {
  const c = game.candidates.find(c => c.id === playerId);
  return c ? c.downUntil || 0 : 0;
}
function shieldOf(playerId) {
  const c = game.candidates.find(c => c.id === playerId);
  return c ? c.shieldUntil || 0 : 0;
}
function levelOf(playerId) {
  const c = game.candidates.find(c => c.id === playerId);
  return c ? c.level || 1 : 1;
}

function shake() {
  if (navigator.vibrate) navigator.vibrate(25);
  const el = $("screen-game");
  el.classList.remove("recoil"); void el.offsetWidth; el.classList.add("recoil");
}

// --- the real room ---------------------------------------------------------------------

/** Depth scans: when the phone is steady and looks somewhere new (see CONFIG.scan). */
async function depthTick() {
  if (!game.running || !world.oriented) return;
  const now = performance.now();
  if (world.angularSpeed > CONFIG.scan.steadyDegPerSec) game.steadySince = now;
  game.steadySince ??= now;
  const view = world.view();
  if (!view) return;
  const forward = view.dirOf(view.w / 2, view.h / 2);
  if (!depth.wants(now, now - game.steadySince, forward, sceneModel.scans)) return;
  const scan = await depth.scan($("game-video"), world.camera.position, world.camera.quaternion, now, (v, x, y) => sceneModel.insideKnown(v, x, y));
  const agree = scan ? sceneModel.scanAgrees(scan) : null;
  if (scan && agree.ok && game.running && scan.at > sceneModel.invalidatedAt) sceneModel.addScan(scan);
  debug.set("depth", { provider: depth.provider, ms: depth.medianMs(), scans: sceneModel.scans.length, lastQuality: scan ? +scan.quality.toFixed(2) : null,
    scaleError: agree?.error != null ? +agree.error.toFixed(2) : null, rejected: scan ? !agree.ok : "no floor", off: depth.disabled });
}

/** Walking: directions to furniture are no longer right, so the scene starts over (monsters re-place). */
function onStep() {
  const now = performance.now();
  game.stepTimes = (game.stepTimes || []).filter(t => now - t < CONFIG.walk.windowMs);
  game.stepTimes.push(now);
  if (game.stepTimes.length >= CONFIG.walk.steps) {
    game.stepTimes = [];
    sceneModel.invalidate(now);
    debug.warn("walk: scene reset");
  }
}

/** ?debug=1: outlines of known furniture (green = can hide a monster, grey = cannot). */
function drawSceneDebug() {
  if (!debug.ON) return;
  const view = world.view();
  if (!view) return;
  for (const a of sceneModel.anchors) {
    const b = maskBoxNow(a.mask, view);
    if (b) debug.shape({ rect: b, color: a.kind.hide ? "#3f6" : "#999", label: `${a.label} ${a.near.toFixed(1)}m ×${a.count}` });
  }
  for (const m of world.monsters) if (m.spot) {
    const p = view.project(m.group.position);
    if (p.front) debug.shape({ dot: p, color: "#f0f", label: `${m.spot.pose} ${m.spot.dist.toFixed(1)}m ${m.spot.score.toFixed(2)}` });
  }
}

// --- levels, XP, mana, the Invulnerable spell (docs/wp/WP5-progression.md) ------------------

// XP only grows. It is kept locally (so a failed save is retried) and on my player document (shown to others).
const prog = { pid: null, xp: 0, level: 1, serverXp: 0, mana: null, spells: {}, saveTimer: null, lastSave: 0, shieldWas: false };
const xpKey = () => `facetag:xp:${state.pid}`;
const spellKey = () => `facetag:spell:${state.pid}`;

function loadProgress() {
  if (!state.pid) return;
  const local = Number(localStorage.getItem(xpKey()) || 0);
  if (prog.pid !== state.pid) {
    prog.pid = state.pid;
    prog.serverXp = state.me?.xp || 0;
    prog.xp = 0;
    prog.mana = new ManaPool(CONFIG, state.pid);
    try { prog.spells = JSON.parse(localStorage.getItem(spellKey()) || "{}"); } catch { prog.spells = {}; }
  }
  prog.xp = Math.max(prog.xp, local, state.me?.xp || 0); // a second phone may have played
  prog.level = levelFor(prog.xp, CONFIG).level;
  prog.mana.setMax(maxMana(prog.level, CONFIG));
  if (prog.xp > prog.serverXp) saveProgressSoon();
}

/** Adds XP: "+N XP" floats at the hit, a level-up refills health and mana. */
function gainXp(n, x, y) {
  if (!n || n <= 0 || !state.pid) return;
  const before = prog.level;
  prog.xp += n;
  localStorage.setItem(xpKey(), String(prog.xp));
  prog.level = levelFor(prog.xp, CONFIG).level;
  if (x != null) floatText(x + 24, y + 4, `+${n} XP`, "#8fd4ff");
  if (prog.level > before) levelUp(before, prog.level);
  saveProgressSoon();
  renderProgress();
}

function levelUp(from, to) {
  const lines = [];
  if (maxHp(to, CONFIG) > maxHp(from, CONFIG)) lines.push("+חיים");
  if (maxMana(to, CONFIG) > maxMana(from, CONFIG)) lines.push("+מאנה");
  for (let l = from + 1; l <= to; l++) for (const id of unlocksAt(l, CONFIG)) lines.push(`קסם חדש: ${SPELL_NAMES[id] || id}`);
  prog.mana.setMax(maxMana(to, CONFIG));
  prog.mana.refill();
  if (game.running && !isDead()) { game.hp = myMaxHp(); renderHealth(); }
  play("levelUp");
  say("Level up");
  if (game.running) {
    showBanner(`עלית לרמה ${to}!` + (lines.length ? ` ${lines.join(" · ")}` : ""));
    $("game-banner").classList.add("level");
    setTimeout(() => $("game-banner").classList.remove("level"), 3600);
  }
}

/** Every pick-up is saved at most every xp.saveEveryMs; a write may add at most 500 XP (firestore.rules). */
function saveProgressSoon() {
  if (prog.saveTimer) return;
  const wait = Math.max(0, CONFIG.xp.saveEveryMs - (Date.now() - prog.lastSave));
  prog.saveTimer = setTimeout(saveProgressNow, wait);
}

async function saveProgressNow() {
  clearTimeout(prog.saveTimer);
  prog.saveTimer = null;
  if (!state.pid || prog.xp <= prog.serverXp) return;
  const xp = Math.min(prog.xp, prog.serverXp + 500);
  const level = levelFor(xp, CONFIG).level;
  prog.lastSave = Date.now();
  try {
    await fb.saveProgress(state.pid, xp, level);
    prog.serverXp = xp;
    if (state.me) { state.me.xp = xp; state.me.level = level; }
  } catch (e) {
    console.warn("xp save", e);
  }
  if (prog.xp > prog.serverXp) saveProgressSoon();
}

/** At most xp.sameVictimPerDay kills of the same player a day give XP (two friends cannot farm each other). */
function killXpAllowed(victimId) {
  const key = `facetag:killxp:${state.pid}:${new Date().toISOString().slice(0, 10)}`;
  let m = {};
  try { m = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
  m[victimId] = (m[victimId] || 0) + 1;
  localStorage.setItem(key, JSON.stringify(m));
  return m[victimId] <= CONFIG.xp.sameVictimPerDay;
}

const SPELL_NAMES = { invulnerable: "בלתי פגיע" };
const shielded = (now = Date.now()) => isActive(prog.spells, "invulnerable", now);

function castState(now) {
  return { level: prog.level, mana: prog.mana ? prog.mana.value(now) : 0, dead: isDead(), spells: prog.spells };
}

function castInvulnerable() {
  unlockAudio();
  if (!game.running) return;
  const now = Date.now();
  const c = canCast("invulnerable", castState(now), now, CONFIG);
  if (!c.ok) {
    play("cooldown");
    const msg = { level: `נפתח ברמה ${CONFIG.spells.invulnerable.level}`, dead: "אי אפשר להטיל קסם כשאתה מחוץ למשחק",
      active: "המגן כבר פעיל", cooldown: `המגן מתקרר: עוד ${Math.ceil(c.wait / 1000)} שניות`, mana: `חסרה מאנה: עוד ${c.missing}` }[c.reason];
    showFeedback(msg, "protected");
    return;
  }
  prog.mana.spend(CONFIG.spells.invulnerable.cost, now);
  prog.spells = { ...prog.spells, invulnerable: cast("invulnerable", now, CONFIG) };
  localStorage.setItem(spellKey(), JSON.stringify(prog.spells));
  fb.setShieldUntil(state.pid, prog.spells.invulnerable.activeUntil).catch(e => console.warn(e));
  play("shieldUp");
  say("Shield up");
  showFeedback("בלתי פגיע! 6 שניות", "info");
  renderProgress();
}
$("btn-spell").onclick = castInvulnerable;

/** HUD: level + XP bar, mana bar, spell button, shield glow. Called every second and after changes. */
function renderProgress() {
  if (!prog.mana) return;
  const now = Date.now();
  const lf = levelFor(prog.xp, CONFIG);
  $("hud-lv").textContent = `Lv ${lf.level}`;
  $("hud-xp").style.width = lf.need ? `${Math.round((lf.into / lf.need) * 100)}%` : "100%";
  const maxM = maxMana(lf.level, CONFIG), mana = prog.mana.value(now);
  $("hud-mana").hidden = maxM === 0;
  $("hud-mana").querySelector("i").style.width = maxM ? `${(mana / maxM) * 100}%` : "0";
  $("hud-mana").querySelector("span").textContent = `${mana}/${maxM}`;

  const sp = CONFIG.spells.invulnerable, st = prog.spells.invulnerable || {};
  const c = canCast("invulnerable", castState(now), now, CONFIG);
  const btn = $("btn-spell");
  btn.className = "spell-btn " + (c.ok ? "ready" : c.reason === "level" ? "locked" : c.reason === "active" ? "active" : c.reason === "cooldown" ? "cooling" : c.reason === "mana" ? "nomana" : "cooling");
  let text = "מגן", p = 1;
  if (c.reason === "level") { text = `רמה ${sp.level}`; p = 0; }
  else if (c.reason === "active") { text = `${Math.ceil(c.wait / 1000)}`; p = c.wait / sp.durationMs; }
  else if (c.reason === "cooldown") { text = `${Math.ceil(c.wait / 1000)} ש׳`; p = 1 - c.wait / (sp.cooldownMs - sp.durationMs); }
  else if (c.reason === "mana") { text = `${mana}/${sp.cost}`; p = mana / sp.cost; }
  else if (c.reason === "dead") { text = "—"; p = 0; }
  $("spell-text").textContent = text;
  btn.style.setProperty("--p", Math.max(0, Math.min(1, p)).toFixed(3));

  const on = shielded(now);
  $("shield-layer").classList.toggle("on", on);
  if (prog.shieldWas && !on) play("shieldDown");
  prog.shieldWas = on;
  void st;
}

function renderHomeLevel() {
  if (!prog.mana) return;
  const lf = levelFor(prog.xp, CONFIG);
  $("home-level").textContent = `רמה ${lf.level}`;
  $("home-xp").style.width = lf.need ? `${Math.round((lf.into / lf.need) * 100)}%` : "100%";
  $("home-xp-text").textContent = lf.need ? `${lf.into} / ${lf.need} XP` : `${prog.xp} XP`;
  const nextSpell = Object.entries(CONFIG.spells).map(([id, s]) => ({ id, ...s })).filter(s => s.level > lf.level).sort((a, b) => a.level - b.level)[0];
  const parts = [];
  if (lf.need) parts.push(`עוד ${lf.need - lf.into} XP לרמה ${lf.level + 1}`);
  if (nextSpell) parts.push(`ברמה ${nextSpell.level}: קסם "${SPELL_NAMES[nextSpell.id] || nextSpell.id}"`);
  else if (maxHp(lf.level + 1, CONFIG) > maxHp(lf.level, CONFIG) && lf.need) parts.push(`ברמה ${lf.level + 1}: +חיים`);
  parts.push(`חיים ${maxHp(lf.level, CONFIG)}` + (maxMana(lf.level, CONFIG) ? ` · מאנה ${maxMana(lf.level, CONFIG)}` : ""));
  $("home-next").textContent = parts.join(" · ");
  void xpToReach;
}

// --- health, death and loot ---------------------------------------------------------------

const deadKey = () => `facetag:deadUntil:${state.pid}`;
const isDead = () => Date.now() < (game.deadUntil || 0);

function deadBlock() {
  if (!isDead()) return false;
  play("cooldown");
  showFeedback(`אתה מחוץ למשחק עוד ${Math.ceil((game.deadUntil - Date.now()) / 1000)} שניות`, "protected");
  return true;
}

const myMaxHp = () => maxHp(prog.level, CONFIG);

function renderHealth() {
  const el = $("hud-health");
  el.textContent = "";
  const max = myMaxHp();
  el.classList.toggle("many", max > 6);
  for (let i = 0; i < max; i++) {
    const seg = document.createElement("span");
    const hp = game.hp ?? max;  // health can be fractional (a hit takes power × 2.5)
    if (i + 1 <= hp + 1e-6) seg.className = "on";
    else if (i < hp) seg.className = "part";
    el.appendChild(seg);
  }
  el.classList.toggle("low", (game.hp ?? 4) <= 1);
}

/** Damage to this player (monster ball = 1, a player hit = half of my max health × shot damage). */
function damagePlayer(n, source, fromNetwork = false) {
  if (isDead()) return;
  if (!game.running) return; // health exists only while playing (a kill still counts, see die())
  if (shielded()) {          // Invulnerable: the ball bursts on the shield
    play("shieldPing", source.pan || 0);
    showFeedback("המגן עצר את הפגיעה!", "protected");
    return;
  }
  game.hp = Math.max(0, (game.hp ?? myMaxHp()) - n);
  game.lastDamage = Date.now();
  renderHealth();
  const el = $("hurt-layer");
  el.style.setProperty("--pan", `${50 + (source.pan || 0) * 45}%`);
  el.classList.remove("on"); void el.offsetWidth; el.classList.add("on");
  if (!fromNetwork) { play("playerHurt", source.pan || 0); if (navigator.vibrate) navigator.vibrate(90); }
  if (game.hp <= 0) die(source);
  else if (source.type === "monster") showFeedback(game.hp <= 1 ? "כמעט מת! יירט את הכדורים" : "מפלצת פגעה בך!", "miss");
}

/** Dead for 30 s: can't shoot, can't be hit. */
function die(source) {
  const until = Date.now() + CONFIG.deadMs;
  game.deadUntil = until;
  localStorage.setItem(deadKey(), String(until));
  fb.setDownUntil(state.pid, until).catch(e => console.warn(e));
  game.hp = 0;
  if (!game.running) return;
  renderHealth();
  world.attacks = false;
  play("dead");
  say("You are dead");
  let text;
  if (source.type === "monster") {
    const id = "l_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    if (source.monster && !source.monster.dying) world.setLoot(source.monster, id, CONFIG.stealPoints);
    fb.recordEvent(state.me, "monster-death", 0, null, { lootId: id }).catch(e => console.warn(e));
    fb.createLoot(id, state.me, state.location).catch(e => console.warn(e));
    text = `מפלצת חיסלה אותך וגנבה עד ${CONFIG.stealPoints} נקודות. מי שיחסל אותה (גם אתה) יקבל אותן — היא מסומנת בשק זהב.`;
  } else {
    text = `${source.name || "שחקן"} חיסל אותך ולקח עד ${CONFIG.stealPoints} נקודות שלך.`;
  }
  $("death-text").textContent = text;
  $("death-overlay").hidden = false;
  $("screen-game").classList.add("dead");
  tickLife();
}

/** Every second: death countdown, coming back, slow healing. */
function tickLife() {
  if (!game.running) return;
  const now = Date.now();
  if (isDead()) {
    $("death-overlay").hidden = false;
    $("screen-game").classList.add("dead");
    $("death-count").textContent = Math.ceil((game.deadUntil - now) / 1000);
    return;
  }
  if (!$("death-overlay").hidden || game.hp <= 0) {
    $("death-overlay").hidden = true;
    $("screen-game").classList.remove("dead");
    game.hp = myMaxHp();
    game.lastDamage = now;
    world.delayShots(4000);
    renderHealth();
    play("done");
    showFeedback("חזרת למשחק!", "info");
    return;
  }
  if (game.hp < myMaxHp() && now - game.lastDamage > CONFIG.regenMs) {
    game.hp++;
    game.lastDamage = now;
    renderHealth();
  }
}

/** Loot bags of points stolen by monsters near here: they appear as monsters with a gold bag. */
async function syncLoot() {
  if (!game.running) return;
  try {
    const open = await fb.fetchOpenLoot();
    const here = state.location;
    for (const l of open) {
      if (Date.now() - (l.at || 0) > CONFIG.lootMaxAgeMs) continue;
      const near = l.victimId === state.pid || !here || l.lat == null || distanceMeters(here, { lat: l.lat, lon: l.lon }) <= CONFIG.lootRadiusMeters;
      if (!near || world.hasLoot(l.id) || (game.lootDone || new Set()).has(l.id)) continue;
      world.spawnMonster(false, { id: l.id, points: CONFIG.stealPoints });
      if (l.victimId !== state.pid) showFeedback(`מפלצת עם שלל של ${l.victimName} מסתובבת כאן!`, "info");
    }
  } catch (e) {
    console.warn("loot", e);
  }
}

async function claimLootBag(loot, x, y) {
  (game.lootDone ||= new Set()).add(loot.id);
  const ok = await fb.claimLoot(loot.id, state.pid);
  if (!ok) { showFeedback("מישהו אחר כבר לקח את השלל", "protected"); return false; }
  await fb.recordEvent(state.me, "loot", 0, null, { lootId: loot.id }).catch(e => console.warn(e));
  play("loot");
  floatText(x, y - 80, "💰 שלל!");
  say("Loot recovered");
  setTimeout(() => showFeedback(`השלל שלך! עד ${CONFIG.stealPoints} נקודות גנובות`, "hit"), 900);
  return true;
}

function drawLootTags(ctx) {
  for (const m of world.lootMonsters()) {
    const s = world.screenOf(m);
    if (!s.visible) continue;
    ctx.save();
    ctx.font = "bold 14px -apple-system, sans-serif";
    ctx.textAlign = "center";
    const text = "💰 שלל";
    const w = ctx.measureText(text).width + 20;
    ctx.fillStyle = "rgba(255,190,40,0.92)";
    ctx.beginPath(); ctx.roundRect(s.x - w / 2, s.y - 26, w, 24, 12); ctx.fill();
    ctx.fillStyle = "#3a2600";
    ctx.fillText(text, s.x, s.y - 9);
    ctx.restore();
  }
}

/** Keeps the monsters in the world equal to the player's bank, and shows when the next one comes. */
function syncMonsters(first) {
  const bank = game.bank;
  if (!bank) return;
  const added = bank.accrue();
  let alive = world.aliveCount();
  // monsters appear only at a place the scene model validated; until then nothing is shown
  let spawned = 0;
  while (alive < bank.available && world.spawnMonster(first && alive === 0)) { alive++; spawned++; }
  if (alive < bank.available) {
    $("hud-monsters").textContent = "מפלצת מחפשת מקום מסתור… כוון לספה, שולחן או כיסא";
    debug.set("spawn", sceneModel.lastRefusal);
    return;
  }
  if (spawned && !first) { play("teleport"); showFeedback("מפלצת חדשה הגיעה! חפש אותה", "info"); }
  const ms = bank.msToNext();
  const el = $("hud-monsters");
  if (ms == null) el.textContent = alive ? "מפלצת בחדר: מצא אותה" : "";
  else {
    const sec = Math.ceil(ms / 1000);
    el.textContent = `מפלצת הבאה בעוד ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")} (הליכה מקרבת)`;
  }
  void added;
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
  // safety net: a hit made while my shield was up does nothing (the shooter's phone should have refused it)
  if (hit.at && prog.spells.invulnerable && hit.at >= prog.spells.invulnerable.activeUntil - CONFIG.spells.invulnerable.durationMs && hit.at < prog.spells.invulnerable.activeUntil) {
    fb.markHitSeen(hit.id).catch(e => console.warn(e));
    if (state.screen === "game") { play("shieldPing"); showFeedback(`המגן עצר את ${hit.shooterName}`, "protected"); }
    return;
  }
  state.pendingHits.push(hit);
  const killed = hit.kind === "player-kill";
  // only hits that just happened change your health (not old ones you hadn't seen yet)
  if (Date.now() - (hit.at || 0) < 60000) {
    if (killed) die({ type: "player", name: hit.shooterName });
    else damagePlayer(typeof hit.hp === "number" ? hit.hp : Math.ceil(myMaxHp() / 2), { type: "player", name: hit.shooterName }, true);
  }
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

// ---------------------------------------------------------------- test hooks (localhost + ?test=1 only)
if (TEST_MODE) {
  window.__ft = { game, world, state, sceneModel, config: CONFIG, resolveShot, targetUnderCrosshair, computeScores, injectScene: null, prog, gainXp, castInvulnerable, saveProgressNow };
}
