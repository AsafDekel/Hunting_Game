// =====================================================================
// 1) Firebase web config (Firebase console → Project settings → Your apps).
//    These values are not secret; security comes from firestore.rules.
// =====================================================================
export const firebaseConfig = {
  apiKey: "AIzaSyBooyVO8XK5-cbaLEsXHeAWE_T58dZJ0IY",
  authDomain: "hunting-game-132c0.firebaseapp.com",
  projectId: "hunting-game-132c0",
  storageBucket: "hunting-game-132c0.firebasestorage.app",
  messagingSenderId: "7880869879",
  appId: "1:7880869879:web:8d152c072b524f207bd0f2"
};

// =====================================================================
// 2) Tuning.
//    Face similarity (ArcFace cosine): 1 = identical. In tests the same person in
//    different photos scored 0.51–0.89, different people at most 0.16.
// =====================================================================
export const CONFIG = {
  // --- recognition ---
  signatureModel: "arcface-w600k-mbf-v2", // changing the model forces everyone to re-register
  matchSim: 0.40,          // minimum median similarity to identify a player
  impostorGap: 0.15,       // a player's threshold is raised to (closest other player + this)
  maxPlayerThreshold: 0.60,
  minMarginSim: 0.10,      // best player must beat the second best by this much
  uncertainBand: 0.10,     // just below a threshold = "scanning", not NPC (avoids tagging a player as NPC)
  voteFrames: 5,           // good-quality frames used for the median
  voteMin: 3,              // good frames needed before any tag (player or NPC)
  trackMemoryMs: 1500,     // keep a person's tag this long when they briefly disappear
  npcMinFrames: 2,         // a person must be seen in this many frames before being tagged NPC
  personMinScore: 0.35,    // YOLO confidence needed to count a person
  screenMinScore: 0.3,     // YOLO confidence needed to count a TV / laptop / phone
  screenOverlap: 0.6,      // a face/person this much inside a TV/laptop/phone box is ignored
  minRealScore: 0.35,      // anti-spoof: faces without a detected body must look real
  ageGate: true,           // reject a match when the estimated age is far off (child vs grandparent)
  maxAgeDiffYears: 15,
  maxAgeDiffRatio: 0.35,

  // --- face quality gate: only these faces can be tagged ---
  minFacePx: 56,           // face width in camera pixels
  minDetScore: 0.6,
  maxYawDeg: 30,
  maxPitchDeg: 25,
  maxEmbedPerFrame: 3,

  // --- registration ---
  minSharpness: 40,        // below = motion blur ("move slower")
  minBrightness: 70,       // below = too dark
  maxBrightness: 235,
  enrollSectors: 12,       // directions around the ring
  enrollSectorsNeeded: 9,
  enrollCenterSamples: 3,
  enrollFarSamples: 2,
  assistBands: [           // friend photos at three distances (meters)
    { key: "near", label: "קרוב", min: 0.6, max: 1.6, count: 3 },
    { key: "mid",  label: "בינוני", min: 1.6, max: 2.6, count: 3 },
    { key: "far",  label: "רחוק", min: 2.6, max: 4.5, count: 2 }
  ],
  assistSamples: 8,        // friend photos (mandatory)
  assistMinSim: 0.35,      // a friend photo must resemble your selfies at least this much
  maxAssistedSamples: 12,
  refreshSamples: 3,
  updateSim: 0.50,         // automatic face check adds a selfie only if this similar
  maxRecentSamples: 8,
  faceCheckIntervalMs: 10 * 60 * 1000,
  faceCheckTimeoutMs: 12000,

  // --- scoring ---
  points: { playerKill: 25, npc: 1, monster: 1 },
  hitsToKill: 2,              // a registered player must be hit twice
  sameTargetCooldownMs: 5000, // between hits on the same player (time to defend/hide)
  woundMemoryMs: 120000,      // a first hit is forgotten after 2 minutes
  killProtectMs: 30000,       // after a kill, that player can't be hit again by you for 30 s
  npcKillMemoryMs: 90000,     // the same NPC can't give points again for 90 s
  npcSameSim: 0.45,
  npcSameDirectionDeg: 6,
  ignoreZoneDeg: 7,           // spots the player marked as a screen/picture are ignored in this radius     // an NPC killed in (almost) the same direction counts as the same one

  // --- shooting: timing bar ---
  timingZoneWidth: 0.10,   // green part of the bar (0.10 = 10%)
  timingSweepMs: 800,      // time for the marker to cross the bar once
  timingTimeoutMs: 2600,
  attemptCooldownMs: 400,

  // --- AR world ---
  cameraVfovDeg: 68,          // iPhone main camera, portrait video
  defaultCameraHeight: 1.35,  // meters above the floor until the player calibrates
  standingHeight: 1.45,
  sittingHeight: 1.0,
  videoLatencyMs: 50,         // camera preview delay; the 3D world is delayed to match
  fastTurnDegPerSec: 70,      // pause face scanning while the phone turns faster than this
  monsterMax: 3,
  worldClusters: 6,          // small groups of props around the player (not everywhere)
  monsterRespawnMs: [8000, 16000],

  // --- game / location ---
  nearbyRadiusMeters: 100,
  candidateRefreshMs: 20000,
  locationUploadMinMs: 30000,
  locationUploadMinMeters: 5
};
