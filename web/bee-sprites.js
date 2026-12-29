// Lightweight pixel-art bee sprites inspired by Antigravity's official Swarm Hive UI.
// Renders 22x18 crisp sprites once per (name, state, frame) and caches as data URLs.

const HUE_PRESETS = {
  coordinator: 46,
  steward: 268,
};
const PALETTE_HUES = [12, 150, 262, 330, 196, 228, 96, 28, 290, 175, 350, 60];
const spriteCache = new Map();
const canvasCache = new Map();
const TROUBLE_KINDS = new Set(['error', 'quota', 'stuck']);

function normalizeBeeState(state) {
  if (state === 'working' || state === 'running' || state === 'hot') return 'working';
  if (state === 'archived' || state === 'parked' || state === 'killed' || state === 'stopped') return 'asleep';
  return 'idle';
}

function hashStr(s) {
  let h = 7;
  const str = String(s || 'bee');
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

function hueOf(name) {
  const k = String(name || '').toLowerCase();
  if (HUE_PRESETS[k] !== undefined) return HUE_PRESETS[k];
  return PALETTE_HUES[hashStr(k) % PALETTE_HUES.length];
}

function hsl2hex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s /= 100;
  l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${[f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`;
}

function shiftHue(h, target, amt) {
  const d = ((target - h + 540) % 360) - 180;
  return h + d * amt;
}

function buildRamp(name) {
  const h = hueOf(name);
  return {
    spec: hsl2hex(shiftHue(h, 55, 0.28), 96, 90),
    hi: hsl2hex(shiftHue(h, 55, 0.18), 90, 74),
    mid: hsl2hex(h, 78, 60),
    sh: hsl2hex(shiftHue(h, 265, 0.22), 58, 44),
    ol: hsl2hex(shiftHue(h, 265, 0.35), 42, 19),
    skh: hsl2hex(shiftHue(h, 265, 0.15), 20, 30),
    sk: hsl2hex(shiftHue(h, 265, 0.3), 24, 18),
    skd: hsl2hex(shiftHue(h, 265, 0.45), 32, 10),
  };
}

export function getBeeHueColor(name) {
  return hsl2hex(hueOf(name), 78, 60);
}

export function snapDpr(px) {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  return Math.round(px * dpr) / dpr;
}

export function getBeeCanvas(name, state = 'waiting', frame = 0) {
  const normState = normalizeBeeState(state);
  const key = `${name}\0${normState}\0${frame ? 1 : 0}`;
  const cached = canvasCache.get(key);
  if (cached) return cached;
  if (canvasCache.size > 512) canvasCache.clear();

  const W = 22;
  const H = 18;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const c = cv.getContext('2d');
  c.imageSmoothingEnabled = false;

  const R = buildRamp(name);
  const lowName = String(name || '').toLowerCase();
  const queen = lowName === 'coordinator' || lowName.startsWith('queen:');
  const landed = normState !== 'working';
  const asleep = normState === 'asleep';
  const P = (x, y, col) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    c.fillStyle = col;
    c.fillRect(x, y, 1, 1);
  };
  const cx = 11;
  const cy = 10.5;
  const rx = 7.3;
  const ry = 4.8;
  const inside = (x, y) => {
    const nx = (x + 0.5 - cx) / rx;
    const ny = (y + 0.5 - cy) / ry;
    return nx * nx + ny * ny <= 1;
  };
  const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const L = [-0.42, -0.62, 0.66];
  const Ln = Math.hypot(...L);
  L[0] /= Ln; L[1] /= Ln; L[2] /= Ln;

  const rows = (spec) => {
    const pts = [];
    for (const [y, x0, x1] of spec) for (let x = x0; x <= x1; x++) pts.push([x, y]);
    return pts;
  };
  const drawWing = (pts, glint) => {
    const set = new Set(pts.map((p) => `${p[0]},${p[1]}`));
    for (const [x, y] of pts) {
      const edge = N4.some(([dx, dy]) => !set.has(`${x + dx},${y + dy}`));
      P(x, y, edge ? 'rgba(148,163,184,0.9)' : 'rgba(255,255,255,0.72)');
    }
    if (glint) {
      const top = pts
        .filter(([x, y]) => !N4.some(([dx, dy]) => !set.has(`${x + dx},${y + dy}`)))
        .sort((a, b) => (a[1] - b[1]) || (a[0] - b[0]));
      if (top[0]) P(top[0][0], top[0][1], '#FFFFFF');
    }
  };

  let back = null;
  let front;
  if (landed) {
    front = rows([[5, 14, 17], [6, 13, 18]]);
  } else if (!frame) {
    back = rows([[1, 16, 17], [2, 16, 18], [3, 15, 18], [4, 15, 17], [5, 15, 16]]);
    front = rows([[0, 13, 14], [1, 12, 15], [2, 11, 15], [3, 11, 14], [4, 11, 13], [5, 11, 12]]);
  } else {
    back = rows([[3, 16, 18], [4, 15, 19], [5, 16, 18]]);
    front = rows([[3, 13, 16], [4, 12, 17], [5, 12, 17], [6, 13, 15]]);
  }
  if (back) drawWing(back, false);

  const stripe = (x, y) => {
    const ny = (y + 0.5 - cy) / ry;
    const u = x + 0.5 + 1.15 * ny * ny;
    return (u > 10.6 && u < 12.5) || (u > 14.3 && u < 16.1) || u > 17.9;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!inside(x, y)) continue;
      const nx = (x + 0.5 - cx) / rx;
      const ny = (y + 0.5 - cy) / ry;
      const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, nx * nx + ny * ny)));
      const I = nx * L[0] + ny * L[1] + nz * L[2];
      P(x, y, stripe(x, y) ? (I > 0.8 ? R.skh : I > 0.3 ? R.sk : R.skd) : (I > 0.965 ? R.spec : I > 0.78 ? R.hi : I > 0.26 ? R.mid : R.sh));
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (inside(x, y)) continue;
      const nbs = N4.filter(([dx, dy]) => inside(x + dx, y + dy));
      if (!nbs.length) continue;
      const nx = (x + 0.5 - cx) / rx;
      const ny = (y + 0.5 - cy) / ry;
      const n = Math.hypot(nx, ny) || 1;
      const d = (nx / n) * L[0] + (ny / n) * L[1];
      const nextToStripe = nbs.some(([dx, dy]) => stripe(x + dx, y + dy));
      P(x, y, (d > 0.5 && !nextToStripe) ? R.sh : R.ol);
    }
  }
  P(19, 10, R.ol); P(20, 10, R.ol);
  if (asleep) {
    P(6, 10, R.ol); P(7, 10, R.ol);
  } else {
    P(6, 9, '#FFFFFF'); P(7, 9, R.skd); P(6, 10, R.skd); P(7, 10, R.skd);
  }
  P(5, 11, 'rgba(255,128,150,0.55)'); P(4, 11, 'rgba(255,128,150,0.35)');
  if (queen) {
    [[5, 5], [6, 5], [7, 5], [8, 5], [9, 5]].forEach(([x, y]) => P(x, y, '#F7CE5B'));
    P(5, 4, '#FFE9A6'); P(7, 4, '#FFE9A6'); P(9, 4, '#FFE9A6'); P(7, 3, '#FFE9A6');
    P(5, 5, '#C98A2B'); P(9, 5, '#C98A2B'); P(7, 5, '#E4566A');
  } else {
    [[7, 5], [6, 4], [5, 3]].forEach(([x, y]) => P(x, y, R.ol)); P(4, 3, R.sk);
    [[9, 5], [9, 4], [9, 3]].forEach(([x, y]) => P(x, y, R.ol)); P(8, 2, R.sk);
  }
  drawWing(front, true);
  if (asleep) {
    [[0, 0], [1, 0], [2, 0], [3, 0], [2, 1], [1, 2], [0, 3], [1, 3], [2, 3], [3, 3]].forEach(([x, y]) => P(x, y, '#94A3B8'));
  }

  canvasCache.set(key, cv);
  return cv;
}

export function getBeeDataUrl(name, state = 'waiting', frame = 0) {
  const normState = normalizeBeeState(state);
  const key = `${name}\0${normState}\0${frame ? 1 : 0}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;
  if (spriteCache.size > 512) spriteCache.clear();

  const url = getBeeCanvas(name, state, frame).toDataURL();
  spriteCache.set(key, url);
  return url;
}

export function renderBeeBadgeHtml(name, state = 'waiting', width = 22, trouble = '') {
  const height = Math.round((width * 18) / 22);
  const isWorking = state === 'working' || state === 'running' || state === 'hot';
  const u0 = getBeeDataUrl(name, state, 0);
  const rawTrouble = trouble ? String(trouble) : '';
  const safeTrouble = TROUBLE_KINDS.has(rawTrouble)
    ? rawTrouble
    : rawTrouble.replace(/[^a-z0-9_-]/gi, '');
  const troubleHtml = safeTrouble
    ? `<i class="bee-trouble is-${safeTrouble}" aria-hidden="true"></i>`
    : '';
  if (!isWorking) {
    return `<span class="bee-sprite" style="width:${width}px;height:${height}px"><img src="${u0}" alt="" width="${width}" height="${height}" />${troubleHtml}</span>`;
  }
  const u1 = getBeeDataUrl(name, state, 1);
  return `<span class="bee-sprite is-working" style="width:${width}px;height:${height}px"><img class="bf0" src="${u0}" alt="" width="${width}" height="${height}" /><img class="bf1" src="${u1}" alt="" width="${width}" height="${height}" />${troubleHtml}</span>`;
}
