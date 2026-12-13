// Pure geometry helper for face alignment (kept separate so it can be unit-tested).

/** Least-squares similarity transform (rotation + uniform scale + shift) src → dst, as canvas setTransform args. */
export function similarityTransform(src, dst) {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let a = 0, b = 0, vs = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - sx, y = src[i][1] - sy, u = dst[i][0] - dx, v = dst[i][1] - dy;
    a += x * u + y * v;
    b += x * v - y * u;
    vs += x * x + y * y;
  }
  const A = a / vs, B = b / vs; // = scale·cos, scale·sin
  return [A, B, -B, A, dx - (A * sx - B * sy), dy - (B * sx + A * sy)];
}
