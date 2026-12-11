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
  signatureModel: "arcface-w600k-mbf-v1", // changing the model forces everyone to re-register
  matchSim: 0.40,          // minimum median similarity to identify a player
  impostorGap: 0.15,       // a player's threshold is raised to (closest other player + this)
  maxPlayerThreshold: 0.60,
  minMarginSim: 0.10,      // best player must beat the second best by this much
  uncertainBand: 0.10,     // just below a threshold = "scanning", not NPC (avoids tagging a player as NPC)
  voteFrames: 5,           // good-quality frames used for the median
  voteMin: 3,              // good frames needed before any tag (player or NPC)
  identityMemoryMs: 1500,  // keep a tag this long when the face briefly turns away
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
  selfieSteps: [
    { key: "front", text: "הסתכל ישר למצלמה", count: 3 },
    { key: "side1", text: "סובב את הראש קצת לצד אחד", count: 2 },
    { key: "side2", text: "עכשיו קצת לצד השני", count: 2 },
    { key: "tilt1", text: "הרם קצת את הסנטר", count: 1 },
    { key: "tilt2", text: "הורד קצת את הסנטר", count: 1 },
    { key: "far",   text: "עכשיו הרחק את הטלפון, יד ישרה", count: 2 }
  ],
  poseStepTimeoutMs: 7000,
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

  // --- shooting: timing bar ---
  timingZoneWidth: 0.10,   // green part of the bar (0.10 = 10%)
  timingSweepMs: 800,      // time for the marker to cross the bar once
  timingTimeoutMs: 2600,
  attemptCooldownMs: 400,

  // --- AR world ---
  cameraVfovDeg: 60,
  monsterMax: 3,
  monsterRespawnMs: [8000, 16000],

  // --- game / location ---
  nearbyRadiusMeters: 100,
  candidateRefreshMs: 20000,
  locationUploadMinMs: 30000,
  locationUploadMinMeters: 5
};
