// Pure checks for "can a virtual thing stand here?" (no DOM, no clock).
// The rule: a hiding thing is accepted only if the part that should be hidden really is covered by a real
// object's silhouette, the rest is really visible, it stands on the floor, and (when depth is known) there is
// empty space where it stands.

/** Top edge of a silhouette: for each column, the first row that is set (−1 if none). */
export function topContour(mask, threshold = 128) {
  const out = new Int16Array(mask.gw).fill(-1);
  for (let x = 0; x < mask.gw; x++) {
    for (let y = 0; y < mask.gh; y++) if (mask.data[y * mask.gw + x] >= threshold) { out[x] = y; break; }
  }
  return out;
}

/** Left (side = −1) or right (+1) edge: for each row, the first/last column that is set (−1 if none). */
export function sideContour(mask, side, threshold = 128) {
  const out = new Int16Array(mask.gh).fill(-1);
  for (let y = 0; y < mask.gh; y++) {
    if (side < 0) { for (let x = 0; x < mask.gw; x++) if (mask.data[y * mask.gw + x] >= threshold) { out[y] = x; break; } }
    else { for (let x = mask.gw - 1; x >= 0; x--) if (mask.data[y * mask.gw + x] >= threshold) { out[y] = x; break; } }
  }
  return out;
}

/** Runs of a contour where neighbours differ by at most maxStep cells: [{start, end, mid, value}]. */
export function flatRuns(contour, maxStep, minLen) {
  const runs = [];
  let start = -1;
  for (let i = 0; i <= contour.length; i++) {
    const ok = i < contour.length && contour[i] >= 0 && (start < 0 || Math.abs(contour[i] - contour[i - 1]) <= maxStep);
    if (ok && start < 0) start = i;
    if (!ok && start >= 0) {
      if (i - start >= minLen) {
        const mid = (start + i - 1) >> 1;
        runs.push({ start, end: i - 1, mid, value: contour[mid] });
      }
      start = i < contour.length && contour[i] >= 0 ? i : -1;
    }
  }
  return runs;
}

/**
 * Coverage statistics of a thing on screen.
 * grid: rows × cols of samples {x, y, inside (inside the thing's ellipse), onScreen, hidden, realDepth|null}
 * Returns {hidden, visible, onScreen, bottomBlock, sideBlock: {left, right}, topVisible, n}.
 */
export function coverage(grid) {
  const rows = grid.length, cols = grid[0].length;
  let n = 0, hidden = 0, onScreen = 0, all = 0;
  for (const row of grid) for (const s of row) {
    if (!s.inside) continue;
    all++;
    if (!s.onScreen) continue;
    onScreen++; n++;
    if (s.hidden) hidden++;
  }
  // Bottom block: in each column, once hidden going down, it stays hidden (the cover is below, not a hole).
  let colsOk = 0, colsUsed = 0;
  for (let c = 0; c < cols; c++) {
    let seen = false, ok = true, any = false;
    for (let r = 0; r < rows; r++) {
      const s = grid[r][c];
      if (!s.inside || !s.onScreen) continue;
      any = true;
      if (s.hidden) seen = true;
      else if (seen) { ok = false; break; }
    }
    if (any) { colsUsed++; if (ok) colsOk++; }
  }
  const sideBlock = side => {
    let ok = 0, used = 0;
    for (let r = 0; r < rows; r++) {
      let seen = false, good = true, any = false;
      for (let k = 0; k < cols; k++) {
        const c = side < 0 ? k : cols - 1 - k; // walk from the covered side inwards
        const s = grid[r][c];
        if (!s.inside || !s.onScreen) continue;
        any = true;
        if (!s.hidden) seen = true;
        else if (seen) { good = false; break; }
      }
      if (any) { used++; if (good) ok++; }
    }
    return used ? ok / used : 0;
  };
  let topVis = 0, topN = 0;
  for (let r = 0; r < Math.max(1, Math.floor(rows / 4)); r++) for (const s of grid[r]) {
    if (!s.inside || !s.onScreen) continue;
    topN++; if (!s.hidden) topVis++;
  }
  return {
    n,
    hidden: n ? hidden / n : 0,
    visible: n ? 1 - hidden / n : 0,
    onScreen: all ? onScreen / all : 0,
    bottomBlock: colsUsed ? colsOk / colsUsed : 0,
    sideBlock: { left: sideBlock(-1), right: sideBlock(1) },
    topVisible: topN ? topVis / topN : 0
  };
}

/**
 * Does real depth agree? Visible samples must not have a real surface in front of the thing, and there must be
 * room behind it (the wall or furniture seen there is farther than the thing's back).
 * Returns {ok, reason, known} — known=false when there is no depth for these samples (then nothing is decided).
 */
export function depthAgrees(grid, dist, depthRoom, cfg) {
  const vis = [];
  for (const row of grid) for (const s of row) if (s.inside && s.onScreen && !s.hidden && s.realDepth != null) vis.push(s.realDepth);
  if (vis.length < 6) return { ok: true, known: false };
  const inFront = vis.filter(z => z < dist - cfg.depthInFrontMargin).length / vis.length;
  if (inFront > cfg.depthInFrontMax) return { ok: false, known: true, reason: "real object in front" };
  vis.sort((a, b) => a - b);
  const median = vis[vis.length >> 1];
  if (median < dist + depthRoom) return { ok: false, known: true, reason: "no room behind" };
  return { ok: true, known: true };
}

/** Accept or refuse a pose from its coverage. Returns {ok, reason, score 0..1}. */
export function judge(pose, cov, cfg) {
  if (cov.n < 12) return { ok: false, reason: "too small on screen", score: 0 };
  if (cov.onScreen < cfg.minOnScreen) return { ok: false, reason: "not on screen", score: 0 };
  const [hMin, hMax] = cfg.hidden[pose];
  if (cov.hidden < hMin) return { ok: false, reason: "not hidden enough", score: 0 };
  if (cov.hidden > hMax) return { ok: false, reason: "too hidden", score: 0 };
  let structure = 1;
  if (pose === "over") structure = Math.min(cov.bottomBlock, cov.topVisible);
  if (pose === "side") structure = Math.max(cov.sideBlock.left, cov.sideBlock.right);
  // "under" (table top and legs hide parts), "open" and "beside" (nothing hides them) have no edge pattern to check
  if (structure < cfg.structureMin) return { ok: false, reason: "cover is not a clean edge", score: 0 };
  // whole-standing poses: the less of it is covered and the more is on screen, the better
  if (pose === "beside" || pose === "open" || pose === "away") return { ok: true, reason: "", score: Math.min(1, cov.onScreen) * (1 - 0.3 * (hMax ? cov.hidden / hMax : 0)) };
  const mid = (hMin + hMax) / 2, half = (hMax - hMin) / 2;
  const centred = 1 - Math.abs(cov.hidden - mid) / half;   // 1 in the middle of the allowed range
  const score = Math.max(0, Math.min(1, 0.5 + 0.5 * centred)) * structure * Math.min(1, cov.onScreen);
  return { ok: true, reason: "", score };
}
