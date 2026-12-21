// Shared wire format: 140-byte binary pose frame.
// [0] type=1 · [1..2] seq u16 LE · [3..134] 33 × (x u16, y u16) · [135..139] visibility bits
// Coordinates are body-relative: origin at mid-shoulder, unit = shoulder width,
// range [-8, 8] mapped onto 0..65535. Subject's left is +x (raw camera view).
export const FRAME_BYTES = 140;
export const FRAME_TYPE = 1;
export const N = 33;
const RANGE = 8;

export function encodePose(points, vis, seq, buf = Buffer.alloc(FRAME_BYTES)) {
  buf.fill(0);
  buf[0] = FRAME_TYPE;
  buf.writeUInt16LE(seq & 0xffff, 1);
  for (let i = 0; i < N; i++) {
    const [x, y] = points[i];
    buf.writeUInt16LE(q(x), 3 + i * 4);
    buf.writeUInt16LE(q(y), 5 + i * 4);
    if (vis[i]) buf[135 + (i >> 3)] |= 1 << (i & 7);
  }
  return buf;
}
const q = (v) => Math.max(0, Math.min(65535, Math.round(((v + RANGE) / (2 * RANGE)) * 65535)));
