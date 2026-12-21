// Flag passport and figure gear (hats and hand trails). The passport lives only in this browser's
// localStorage: countries you have high-fived (real strangers only), your high-five count and your
// chosen gear. The chosen gear travels as one number, {t:'gear', g}: hat | trail << 3.

export type Need = { hf?: number; stamps?: number };
export type Item = { id: string; name: string; icon: string; need?: Need };

export const HATS: Item[] = [
  { id: 'none', name: 'No hat', icon: '∅' },
  { id: 'cap', name: 'Cap', icon: '🧢', need: { hf: 1 } },
  { id: 'party', name: 'Party hat', icon: '🥳', need: { hf: 10 } },
  { id: 'tophat', name: 'Top hat', icon: '🎩', need: { hf: 25 } },
  { id: 'halo', name: 'Halo', icon: '😇', need: { stamps: 3 } },
  { id: 'horns', name: 'Horns', icon: '😈', need: { stamps: 5 } },
  { id: 'crown', name: 'Crown', icon: '👑', need: { stamps: 10 } },
];
export const TRAILS: Item[] = [
  { id: 'none', name: 'No trail', icon: '∅' },
  { id: 'spark', name: 'Sparks', icon: '✨', need: { hf: 5 } },
  { id: 'ribbon', name: 'Ribbon', icon: '🎀', need: { stamps: 2 } },
  { id: 'comet', name: 'Comet', icon: '☄️', need: { hf: 50 } },
];

export const packGear = (hat: number, trail: number) => (hat & 7) | ((trail & 3) << 3);
export function unpackGear(g: unknown): { hat: number; trail: number } {
  const n = Number(g) | 0, hat = n & 7, trail = (n >> 3) & 3;
  return { hat: hat < HATS.length ? hat : 0, trail: trail < TRAILS.length ? trail : 0 };
}

type Passport = { stamps: Record<string, number>; hf: number; hat: number; trail: number };
const KEY = 'stickcall.passport';
function load(): Passport {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { stamps: p.stamps && typeof p.stamps === 'object' ? p.stamps : {}, hf: Number(p.hf) || 0, hat: Number(p.hat) || 0, trail: Number(p.trail) || 0 };
  } catch { return { stamps: {}, hf: 0, hat: 0, trail: 0 }; }
}
export const passport = load();
function save() { try { localStorage.setItem(KEY, JSON.stringify(passport)); } catch { /* private mode */ } }

export const stampCount = () => Object.keys(passport.stamps).length;
export const unlocked = (it: Item) => !it.need || ((it.need.hf ?? 0) <= passport.hf && (it.need.stamps ?? 0) <= stampCount());
export function needText(it: Item) {
  const n = it.need; if (!n) return '';
  if (n.hf) return `${n.hf} high-five${n.hf > 1 ? 's' : ''}`;
  return `${n.stamps} countr${n.stamps === 1 ? 'y' : 'ies'}`;
}
// a stored choice that is no longer unlocked (cleared or edited storage) falls back to none
if (!unlocked(HATS[passport.hat] ?? HATS[0])) passport.hat = 0;
if (!unlocked(TRAILS[passport.trail] ?? TRAILS[0])) passport.trail = 0;

export const myGear = () => packGear(passport.hat, passport.trail);
export function choose(kind: 'hat' | 'trail', i: number) {
  const list = kind === 'hat' ? HATS : TRAILS;
  if (!list[i] || !unlocked(list[i])) return false;
  passport[kind] = i; save(); return true;
}

/** Records a confirmed high-five; returns the items it unlocked. `cc` is a real stranger's country. */
export function recordHighFive(cc: string | null): Item[] {
  const before = [...HATS, ...TRAILS].filter(unlocked);
  passport.hf++;
  if (cc && /^[A-Z]{2}$/.test(cc)) passport.stamps[cc] = (passport.stamps[cc] || 0) + 1;
  save();
  return [...HATS, ...TRAILS].filter((it) => unlocked(it) && !before.includes(it));
}
