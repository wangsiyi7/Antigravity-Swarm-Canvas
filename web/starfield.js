// Photorealistic procedural 3D spiral galaxy & galactic horizon engine (v3.2)
// Inspired by NebulaPKM's hero spiral galaxy & footer Milky Way horizon videos.
// Zero external assets, offscreen pre-baked radial sprites, DPR <= 1.5, ~30fps throttle.

const SKINS = {
  nebulapkm_void: {
    voidTop: '#000000',
    voidMid: '#020306',
    voidBot: '#040307',
    coreRgb: '255, 244, 219',
    bulgeRgb: '249, 155, 72',
    warmRgb: '245, 158, 11',
    coolRgb: '147, 197, 253',
    outerRgb: '191, 219, 254',
    h2Rgb: '232, 92, 168',
    h2AltRgb: '192, 132, 252',
    dustRgb: '24, 13, 9',
    starColors: ['#ffffff', '#fff7ed', '#fde68a', '#dbeafe', '#bfdbfe'],
    flareColor: '#fff7ed',
    orbitColor: 'rgba(251, 146, 60, 0.09)',
    constellationColor: 'rgba(253, 186, 116, 0.1)',
    meteorColor: '#fdba74',
    aurora: false,
  },
  obsidian_nebula: {
    voidTop: '#02050c',
    voidMid: '#040914',
    voidBot: '#060c1a',
    coreRgb: '224, 242, 254',
    bulgeRgb: '56, 189, 248',
    warmRgb: '125, 211, 252',
    coolRgb: '99, 102, 241',
    outerRgb: '165, 180, 252',
    h2Rgb: '167, 139, 250',
    h2AltRgb: '45, 212, 191',
    dustRgb: '6, 12, 28',
    starColors: ['#e0f2fe', '#bae6fd', '#c7d2fe', '#f8fafc', '#ffffff'],
    flareColor: '#e0f2fe',
    orbitColor: 'rgba(125, 211, 252, 0.085)',
    constellationColor: 'rgba(125, 211, 252, 0.1)',
    meteorColor: '#7dd3fc',
    aurora: false,
  },
  aurora_jade: {
    voidTop: '#02080a',
    voidMid: '#031114',
    voidBot: '#05171b',
    coreRgb: '236, 253, 245',
    bulgeRgb: '52, 211, 153',
    warmRgb: '110, 231, 183',
    coolRgb: '45, 212, 191',
    outerRgb: '125, 211, 252',
    h2Rgb: '56, 189, 248',
    h2AltRgb: '167, 243, 208',
    dustRgb: '4, 20, 20',
    starColors: ['#d1fae5', '#a7f3d0', '#ccfbf1', '#f0fdfa', '#ffffff'],
    flareColor: '#ecfdf5',
    orbitColor: 'rgba(110, 231, 183, 0.085)',
    constellationColor: 'rgba(110, 231, 183, 0.1)',
    meteorColor: '#6ee7b7',
    aurora: true,
    auroraColors: ['rgba(52, 211, 153, 0.16)', 'rgba(45, 212, 191, 0.12)', 'rgba(56, 189, 248, 0.08)'],
  },
  solar_amber: {
    voidTop: '#060302',
    voidMid: '#0e0704',
    voidBot: '#140b06',
    coreRgb: '255, 251, 235',
    bulgeRgb: '251, 191, 36',
    warmRgb: '249, 115, 22',
    coolRgb: '251, 146, 60',
    outerRgb: '254, 215, 170',
    h2Rgb: '244, 63, 94',
    h2AltRgb: '251, 113, 133',
    dustRgb: '26, 10, 6',
    starColors: ['#fef3c7', '#fde68a', '#fed7aa', '#fffbeb', '#ffffff'],
    flareColor: '#fffbeb',
    orbitColor: 'rgba(251, 191, 36, 0.09)',
    constellationColor: 'rgba(253, 230, 138, 0.1)',
    meteorColor: '#fbbf24',
    aurora: false,
  },
  pulsar_violet: {
    voidTop: '#04020a',
    voidMid: '#0a0516',
    voidBot: '#100820',
    coreRgb: '250, 245, 255',
    bulgeRgb: '192, 132, 252',
    warmRgb: '167, 139, 250',
    coolRgb: '129, 140, 248',
    outerRgb: '221, 214, 254',
    h2Rgb: '232, 121, 249',
    h2AltRgb: '244, 114, 182',
    dustRgb: '14, 7, 26',
    starColors: ['#ede9fe', '#f5d0fe', '#ddd6fe', '#ffffff', '#e0e7ff'],
    flareColor: '#faf5ff',
    orbitColor: 'rgba(196, 181, 253, 0.095)',
    constellationColor: 'rgba(216, 180, 254, 0.11)',
    meteorColor: '#e879f9',
    aurora: false,
  },
};

const INTENSITY_CONFIG = {
  subtle: { bgStars: 220, armRatio: 0.58, galaxyScale: 0.88, glowAlpha: 0.62, dustAlpha: 0.52, lineAlpha: 0.45, flareAlpha: 0.55 },
  rich: { bgStars: 320, armRatio: 0.82, galaxyScale: 1.0, glowAlpha: 0.9, dustAlpha: 0.78, lineAlpha: 0.72, flareAlpha: 0.85 },
  cinematic: { bgStars: 400, armRatio: 1.0, galaxyScale: 1.12, glowAlpha: 1.14, dustAlpha: 0.92, lineAlpha: 0.95, flareAlpha: 1.1 },
};

function makeRadialSprite(rgb, midStop = 0.28, midAlpha = 0.55, size = 64) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  const half = size / 2;
  const grad = gctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(${rgb}, 1)`);
  grad.addColorStop(midStop, `rgba(${rgb}, ${midAlpha})`);
  grad.addColorStop(0.65, `rgba(${rgb}, ${(midAlpha * 0.22).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);
  gctx.fillStyle = grad;
  gctx.fillRect(0, 0, size, size);
  return c;
}

function makeDustSprite(rgb, size = 64) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  const half = size / 2;
  const grad = gctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(${rgb}, 0.86)`);
  grad.addColorStop(0.45, `rgba(${rgb}, 0.48)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);
  gctx.fillStyle = grad;
  gctx.fillRect(0, 0, size, size);
  return c;
}

function buildSprites(pal) {
  return {
    core: makeRadialSprite(pal.coreRgb, 0.22, 0.72, 64),
    bulge: makeRadialSprite(pal.bulgeRgb, 0.3, 0.48, 64),
    warm: makeRadialSprite(pal.warmRgb, 0.26, 0.5, 64),
    cool: makeRadialSprite(pal.coolRgb, 0.28, 0.48, 64),
    outer: makeRadialSprite(pal.outerRgb, 0.25, 0.45, 64),
    h2: makeRadialSprite(pal.h2Rgb, 0.3, 0.58, 64),
    h2Alt: makeRadialSprite(pal.h2AltRgb, 0.28, 0.52, 64),
    dust: makeDustSprite(pal.dustRgb, 64),
  };
}

export function createStarfield(canvas) {
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) {
    return {
      setSkin() {},
      setFlow() {},
      setIntensity() {},
      setGalaxyMode() {},
      setCamera() {},
      setPointer() {},
      resize() {},
    };
  }

  let skin = 'nebulapkm_void';
  let flow = 'normal'; // 'calm' | 'normal' | 'meteor' | 'off'
  let intensity = 'rich'; // 'subtle' | 'rich' | 'cinematic'
  let galaxyMode = 'spiral'; // 'spiral' | 'horizon' | 'deepfield'
  let width = 1280;
  let height = 720;
  let camX = 0;
  let camY = 0;
  let camScale = 0.75;
  let ptrX = 0;
  let ptrY = 0;
  let curPtrX = 0;
  let curPtrY = 0;
  let rafId = 0;
  let lastFrameMs = 0;
  let timeSec = 0;

  let sprites = buildSprites(SKINS[skin]);

  const prefersReduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

  // Deterministic LCG PRNG for balanced, reproducible galaxy structure
  let seed = 88317;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const gauss = () => (rand() + rand() + rand() - 1.5) * 0.85;

  // -------------------------------------------------------------------------
  // 1. Pre-generated 3D Spiral Galaxy Particles (~1,356 total)
  // -------------------------------------------------------------------------
  const galaxyStars = [];   // ~900 spiral arm & bulge clouds
  const galaxyPinpoints = []; // ~260 crisp foreground arm spark stars
  const galaxyH2 = [];      // ~36 magenta/pink star-forming H-II knots
  const galaxyDust = [];    // ~160 dark brown-amber absorption dust lanes

  const NUM_MAIN_ARMS = 2;
  const ARM_TWIST = 3.55;

  // Inner warm nuclear bulge (~210 soft particles)
  for (let i = 0; i < 210; i++) {
    const r = Math.pow(rand(), 1.85) * 0.28;
    const angle = rand() * Math.PI * 2;
    const z = gauss() * 0.085 * (1 - r);
    const omega = 0.082 / (0.28 + Math.pow(r, 0.85));
    galaxyStars.push({
      r,
      angle,
      z,
      omega,
      size: 0.065 + (1 - r) * 0.075 + rand() * 0.04,
      alpha: 0.16 + rand() * 0.22,
      kind: r < 0.13 ? 'core' : 'bulge',
      twinkle: 0.4 + rand() * 1.1,
      phase: rand() * Math.PI * 2,
    });
  }

  // 2 major + 2 minor logarithmic spiral arms (~690 nebula/cluster clouds)
  for (let i = 0; i < 690; i++) {
    const isMajor = i < 470;
    const armCount = isMajor ? NUM_MAIN_ARMS : 2;
    const armIdx = i % armCount;
    const baseOffset = isMajor ? armIdx * Math.PI : armIdx * Math.PI + Math.PI * 0.5;
    const u = Math.pow(rand(), 0.78);
    const r = 0.1 + u * (isMajor ? 0.96 : 0.78);
    const spread = (0.14 + r * 0.42) * gauss() * (isMajor ? 0.62 : 0.85);
    const angle = baseOffset + r * ARM_TWIST + spread;
    const z = gauss() * 0.032 * (1 - r * 0.55);
    const omega = 0.082 / (0.28 + Math.pow(r, 0.85));
    let kind = 'warm';
    if (r < 0.28) kind = 'bulge';
    else if (r < 0.5) kind = rand() < 0.65 ? 'warm' : 'cool';
    else if (r < 0.78) kind = rand() < 0.72 ? 'cool' : 'outer';
    else kind = 'outer';

    galaxyStars.push({
      r,
      angle,
      z,
      omega,
      size: (isMajor ? 0.055 : 0.048) + rand() * 0.085 * (0.45 + r * 0.65),
      alpha: (isMajor ? 0.14 : 0.09) + rand() * 0.16 * (1 - r * 0.45),
      kind,
      twinkle: 0.35 + rand() * 0.9,
      phase: rand() * Math.PI * 2,
    });
  }

  // Dark absorption dust clouds hugging the concave inner edge of the major arms (~160)
  for (let i = 0; i < 160; i++) {
    const armIdx = i % NUM_MAIN_ARMS;
    const baseOffset = armIdx * Math.PI - 0.18;
    const r = 0.15 + Math.pow(rand(), 0.85) * 0.76;
    const spread = gauss() * (0.09 + r * 0.16);
    const angle = baseOffset + r * ARM_TWIST + spread;
    const omega = 0.082 / (0.28 + Math.pow(r, 0.85));
    galaxyDust.push({
      r,
      angle,
      z: gauss() * 0.014,
      omega,
      size: 0.075 + rand() * 0.11,
      alpha: 0.32 + rand() * 0.36 * (1 - r * 0.35),
    });
  }

  // Pink / magenta H-II star-forming knots along outer arm ridges (~36)
  for (let i = 0; i < 36; i++) {
    const armIdx = i % NUM_MAIN_ARMS;
    const baseOffset = armIdx * Math.PI + 0.08;
    const r = 0.3 + rand() * 0.62;
    const angle = baseOffset + r * ARM_TWIST + gauss() * 0.16;
    const omega = 0.082 / (0.28 + Math.pow(r, 0.85));
    galaxyH2.push({
      r,
      angle,
      z: gauss() * 0.02,
      omega,
      size: 0.042 + rand() * 0.055,
      alpha: 0.28 + rand() * 0.26,
      kind: i % 3 === 0 ? 'h2Alt' : 'h2',
      twinkle: 0.7 + rand() * 1.4,
      phase: rand() * Math.PI * 2,
    });
  }

  // Crisp bright pinpoint stars embedded in the spiral disk (~260)
  for (let i = 0; i < 260; i++) {
    const armIdx = i % 4;
    const baseOffset = armIdx * (Math.PI * 0.5);
    const r = 0.08 + Math.pow(rand(), 0.72) * 0.98;
    const angle = baseOffset + r * ARM_TWIST + gauss() * (0.2 + r * 0.45);
    const omega = 0.082 / (0.28 + Math.pow(r, 0.85));
    galaxyPinpoints.push({
      r,
      angle,
      z: gauss() * 0.045,
      omega,
      px: 0.7 + rand() * 1.45,
      alpha: 0.4 + rand() * 0.58,
      colorIdx: r < 0.34 ? (i % 3) : (2 + (i % 3)),
      twinkle: 0.8 + rand() * 2.1,
      phase: rand() * Math.PI * 2,
    });
  }

  // -------------------------------------------------------------------------
  // 2. Pre-generated Full-Viewport Background Starfield (400 stars, 4 layers)
  // -------------------------------------------------------------------------
  const bgStars = Array.from({ length: 400 }, (_, i) => {
    const layer = i < 180 ? 0 : i < 305 ? 1 : i < 368 ? 2 : 3;
    const parallax = layer === 0 ? 0.035 : layer === 1 ? 0.095 : layer === 2 ? 0.19 : 0.32;
    const r = layer === 0
      ? 0.55 + rand() * 0.45
      : layer === 1
        ? 0.85 + rand() * 0.6
        : layer === 2
          ? 1.15 + rand() * 0.8
          : 1.55 + rand() * 1.05;
    return {
      u: rand(),
      v: rand(),
      r,
      alpha: layer === 0 ? 0.25 + rand() * 0.38 : 0.42 + rand() * 0.55,
      twinkleSpeed: 0.4 + rand() * 1.9,
      twinklePhase: rand() * Math.PI * 2,
      colorIdx: i % 5,
      parallax,
      isFlare: false,
    };
  });

  const flareIndices = [];
  for (let i = 320; i < bgStars.length && flareIndices.length < 14; i += 5) {
    bgStars[i].isFlare = true;
    bgStars[i].r = Math.max(bgStars[i].r, 1.85);
    flareIndices.push(i);
  }

  const constellationLinks = [];
  for (let a = 0; a < flareIndices.length; a++) {
    const sa = bgStars[flareIndices[a]];
    let linked = 0;
    for (let b = a + 1; b < flareIndices.length && linked < 2; b++) {
      const sb = bgStars[flareIndices[b]];
      const d = Math.hypot(sa.u - sb.u, sa.v - sb.v);
      if (d > 0.08 && d < 0.3) {
        constellationLinks.push([flareIndices[a], flareIndices[b]]);
        linked += 1;
      }
    }
  }

  const meteors = [];

  function spawnMeteor() {
    const fromTop = Math.random() < 0.66;
    meteors.push({
      x: fromTop ? Math.random() * width * 0.95 : width * (0.35 + Math.random() * 0.65),
      y: fromTop ? -14 : Math.random() * height * 0.36,
      vx: -390 - Math.random() * 280,
      vy: 195 + Math.random() * 185,
      len: 86 + Math.random() * 112,
      life: 0,
      maxLife: 0.72 + Math.random() * 0.52,
    });
  }

  function resize() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    width = Math.max(320, Math.round(rect.width));
    height = Math.max(240, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFrame(0);
  }

  function drawCrossFlare(x, y, radius, color, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const halo = ctx.createRadialGradient(x, y, 0.4, x, y, radius * 5.0);
    halo.addColorStop(0, color);
    halo.addColorStop(0.28, 'rgba(255, 255, 255, 0.22)');
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, radius * 5.0, 0, Math.PI * 2);
    ctx.fill();

    const spikeLen = radius * 6.2;
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.8;
    ctx.globalAlpha = alpha * 0.68;
    ctx.beginPath();
    ctx.moveTo(x - spikeLen, y);
    ctx.lineTo(x + spikeLen, y);
    ctx.moveTo(x, y - spikeLen * 0.85);
    ctx.lineTo(x, y + spikeLen * 0.85);
    ctx.stroke();

    ctx.globalAlpha = Math.min(1, alpha * 1.15);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.15, radius * 0.72), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawSpiralGalaxy(pal, cfg, speedMult, isHorizon) {
    const baseR = isHorizon
      ? Math.max(width, height) * 0.64 * cfg.galaxyScale
      : Math.min(width * 0.56, height * 0.86) * 0.62 * cfg.galaxyScale;

    const cx = isHorizon
      ? width * 0.5 + curPtrX * -18 + (camX * 0.028)
      : width * 0.52 + curPtrX * -24 + (camX * 0.032);
    const cy = isHorizon
      ? height * 1.02 + curPtrY * -10 + (camY * 0.015)
      : height * 0.5 + curPtrY * -16 + (camY * 0.022);

    const tiltY = isHorizon
      ? 0.21 + curPtrY * 0.025
      : 0.44 + curPtrY * 0.04;
    const roll = isHorizon
      ? curPtrX * 0.02
      : -0.21 + curPtrX * 0.045;
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);
    const rotT = timeSec * speedMult;

    // 1. Subtle wide galactic halo backdrop glow (additive)
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(roll);
    ctx.scale(1, tiltY * 1.35);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.28 * cfg.glowAlpha;
    const haloGrad = ctx.createRadialGradient(0, 0, baseR * 0.05, 0, 0, baseR * 1.18);
    haloGrad.addColorStop(0, `rgba(${pal.bulgeRgb}, 0.55)`);
    haloGrad.addColorStop(0.45, `rgba(${pal.coolRgb}, 0.18)`);
    haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = haloGrad;
    ctx.beginPath();
    ctx.arc(0, 0, baseR * 1.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 2. Dark absorption dust lanes FIRST so bright arm clouds weave organically over/under them
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const dustLimit = Math.ceil(galaxyDust.length * cfg.armRatio);
    for (let i = 0; i < dustLimit; i++) {
      const p = galaxyDust[i];
      const theta = p.angle + p.omega * rotT;
      const lx = Math.cos(theta) * p.r * baseR;
      const ly = Math.sin(theta) * p.r * baseR * tiltY + p.z * baseR;
      const sx = cx + lx * cosR - ly * sinR;
      const sy = cy + lx * sinR + ly * cosR;
      const sz = p.size * baseR * (1 + (Math.sin(theta) * 0.18));
      ctx.globalAlpha = p.alpha * cfg.dustAlpha;
      ctx.drawImage(sprites.dust, sx - sz, sy - sz * 0.65, sz * 2, sz * 1.3);
    }
    ctx.restore();

    // 3. Spiral arm nebula & bulge star clouds (additive blending for luminous depth)
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const starLimit = Math.ceil(galaxyStars.length * cfg.armRatio);
    for (let i = 0; i < starLimit; i++) {
      const p = galaxyStars[i];
      const theta = p.angle + p.omega * rotT;
      const lx = Math.cos(theta) * p.r * baseR;
      const ly = Math.sin(theta) * p.r * baseR * tiltY + p.z * baseR;
      const sx = cx + lx * cosR - ly * sinR;
      const sy = cy + lx * sinR + ly * cosR;
      const depthScale = 1 + Math.sin(theta) * 0.14;
      const sz = p.size * baseR * depthScale;
      const tw = flow === 'off' ? 1 : (0.86 + 0.14 * Math.sin(timeSec * p.twinkle + p.phase));
      ctx.globalAlpha = Math.min(0.9, p.alpha * tw * cfg.glowAlpha);
      ctx.drawImage(sprites[p.kind], sx - sz, sy - sz * 0.78, sz * 2, sz * 1.56);
    }

    // 4. Pink/magenta H-II star-forming knots along outer ridges
    const h2Limit = Math.ceil(galaxyH2.length * cfg.armRatio);
    for (let i = 0; i < h2Limit; i++) {
      const p = galaxyH2[i];
      const theta = p.angle + p.omega * rotT;
      const lx = Math.cos(theta) * p.r * baseR;
      const ly = Math.sin(theta) * p.r * baseR * tiltY + p.z * baseR;
      const sx = cx + lx * cosR - ly * sinR;
      const sy = cy + lx * sinR + ly * cosR;
      const sz = p.size * baseR;
      const tw = flow === 'off' ? 1 : (0.78 + 0.22 * Math.sin(timeSec * p.twinkle + p.phase));
      ctx.globalAlpha = Math.min(0.85, p.alpha * tw * cfg.glowAlpha);
      ctx.drawImage(sprites[p.kind], sx - sz, sy - sz * 0.85, sz * 2, sz * 1.7);
    }

    // 5. Layered incandescent galactic core bulge with subtle breathing pulse
    const pulse = flow === 'off' ? 1 : (0.96 + 0.04 * Math.sin(timeSec * 0.9));
    const bulgeW = baseR * (isHorizon ? 0.52 : 0.42) * pulse;
    ctx.globalAlpha = Math.min(0.95, 0.72 * cfg.glowAlpha);
    ctx.drawImage(sprites.bulge, cx - bulgeW, cy - bulgeW * 0.64, bulgeW * 2, bulgeW * 1.28);
    const coreW = baseR * (isHorizon ? 0.24 : 0.19) * pulse;
    ctx.globalAlpha = Math.min(1, 0.92 * cfg.glowAlpha);
    ctx.drawImage(sprites.core, cx - coreW, cy - coreW * 0.7, coreW * 2, coreW * 1.4);

    // 6. Dark foreground dust streak cutting lightly across the horizon core (NebulaPKM footer vibe)
    if (isHorizon) {
      ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.42 * cfg.dustAlpha;
      const bandGrad = ctx.createLinearGradient(0, cy - baseR * 0.14, 0, cy + baseR * 0.06);
      bandGrad.addColorStop(0, 'rgba(0,0,0,0)');
      bandGrad.addColorStop(0.5, `rgba(${pal.dustRgb}, 0.75)`);
      bandGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bandGrad;
      ctx.fillRect(0, cy - baseR * 0.14, width, baseR * 0.2);
      ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
    }

    // 7. Crisp foreground pinpoint stars embedded in the spiral disk
    const pinLimit = Math.ceil(galaxyPinpoints.length * cfg.armRatio);
    for (let i = 0; i < pinLimit; i++) {
      const p = galaxyPinpoints[i];
      const theta = p.angle + p.omega * rotT;
      const lx = Math.cos(theta) * p.r * baseR;
      const ly = Math.sin(theta) * p.r * baseR * tiltY + p.z * baseR;
      const sx = cx + lx * cosR - ly * sinR;
      const sy = cy + lx * sinR + ly * cosR;
      const tw = flow === 'off' ? 1 : (0.58 + 0.42 * Math.sin(timeSec * p.twinkle + p.phase));
      ctx.globalAlpha = Math.min(1, p.alpha * tw);
      ctx.fillStyle = pal.starColors[p.colorIdx % pal.starColors.length];
      ctx.fillRect(sx - p.px * 0.5, sy - p.px * 0.5, p.px, p.px);
    }
    ctx.restore();

    // Soft radial vignette fading galaxy rim seamlessly into pure void black
    if (!isHorizon) {
      ctx.save();
      const vig = ctx.createRadialGradient(cx, cy, baseR * 0.42, cx, cy, Math.max(width, height) * 0.85);
      vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
      vig.addColorStop(0.68, 'rgba(0, 0, 0, 0.28)');
      vig.addColorStop(1, 'rgba(0, 0, 0, 0.72)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }

  function drawDeepFieldExtras(pal, cfg) {
    // Subtle diagonal Milky Way ribbon & rotating astronomical orbital compass
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.7 * cfg.glowAlpha;
    ctx.translate(width * 0.5 + curPtrX * -12 + camX * 0.015, height * 0.5 + curPtrY * -10 + camY * 0.015);
    ctx.rotate(-0.4);
    const bandLen = Math.hypot(width, height) * 1.25;
    const bandH = Math.min(width, height) * 0.36;
    const mwGrad = ctx.createLinearGradient(0, -bandH, 0, bandH);
    mwGrad.addColorStop(0, 'rgba(0,0,0,0)');
    mwGrad.addColorStop(0.32, `rgba(${pal.bulgeRgb}, 0.07)`);
    mwGrad.addColorStop(0.5, `rgba(${pal.coreRgb}, 0.065)`);
    mwGrad.addColorStop(0.68, `rgba(${pal.coolRgb}, 0.06)`);
    mwGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = mwGrad;
    ctx.fillRect(-bandLen / 2, -bandH, bandLen, bandH * 2);
    ctx.restore();

    const cx = width * 0.5 + curPtrX * -14;
    const cy = height * 0.5 + curPtrY * -10;
    const r = Math.min(width, height) * 0.44;
    ctx.save();
    ctx.strokeStyle = pal.orbitColor;
    ctx.globalAlpha = Math.min(0.18, 0.1 * cfg.glowAlpha);
    ctx.lineWidth = 1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(timeSec * 0.018);
    ctx.scale(1.16, 0.72);
    ctx.setLineDash([12, 18, 2, 18]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.04, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-timeSec * 0.024 + 0.65);
    ctx.setLineDash([28, 34]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.68, 0, Math.PI * 1.65);
    ctx.stroke();
    ctx.restore();
    ctx.restore();
  }

  function drawFrame(dt) {
    const isLight = document.documentElement.dataset.theme === 'light';
    const pal = SKINS[skin] || SKINS.nebulapkm_void;
    const cfg = INTENSITY_CONFIG[intensity] || INTENSITY_CONFIG.rich;
    ctx.clearRect(0, 0, width, height);

    curPtrX += (ptrX - curPtrX) * 0.08;
    curPtrY += (ptrY - curPtrY) * 0.08;

    if (isLight) {
      const g = ctx.createRadialGradient(width * 0.22, height * 0.16, 20, width * 0.22, height * 0.16, Math.max(width, height) * 0.7);
      g.addColorStop(0, `rgba(${pal.bulgeRgb}, 0.12)`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
      return;
    }

    // 1. Pure void black multi-stop background
    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, pal.voidTop);
    bg.addColorStop(0.55, pal.voidMid);
    bg.addColorStop(1, pal.voidBot);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // 2. Full-viewport 4-layer parallax background starfield
    const scaleBoost = 0.88 + Math.min(0.4, Math.max(-0.14, (camScale - 0.7) * 0.34));
    const starCoords = new Array(bgStars.length);
    for (let i = 0; i < bgStars.length; i++) {
      const s = bgStars[i];
      if (i >= cfg.bgStars && !s.isFlare) continue;
      const sx = (((s.u * width + camX * s.parallax + curPtrX * (-16 * s.parallax * 3.1)) % width) + width) % width;
      const sy = (((s.v * height + camY * s.parallax + curPtrY * (-12 * s.parallax * 3.1)) % height) + height) % height;
      starCoords[i] = { x: sx, y: sy };
    }

    // Faint constellation micro-lines
    ctx.save();
    ctx.strokeStyle = pal.constellationColor;
    ctx.globalAlpha = Math.min(0.18, 0.11 * cfg.lineAlpha);
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let i = 0; i < constellationLinks.length; i++) {
      const [ia, ib] = constellationLinks[i];
      const pa = starCoords[ia];
      const pb = starCoords[ib];
      if (!pa || !pb) continue;
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y) < width * 0.38) {
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
    }
    ctx.stroke();
    ctx.restore();

    for (let i = 0; i < bgStars.length; i++) {
      const s = bgStars[i];
      const pt = starCoords[i];
      if (!pt) continue;
      const twinkle = flow === 'off' ? 1 : (0.58 + 0.42 * Math.sin(timeSec * s.twinkleSpeed + s.twinklePhase));
      if (s.isFlare) {
        drawCrossFlare(pt.x, pt.y, s.r * scaleBoost, pal.flareColor, s.alpha * twinkle * cfg.flareAlpha);
      } else {
        ctx.globalAlpha = s.alpha * twinkle;
        ctx.fillStyle = pal.starColors[s.colorIdx % pal.starColors.length];
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, s.r * scaleBoost, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // 3. Flowing Aurora ribbons (Aurora Jade skin)
    if (pal.aurora && pal.auroraColors) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = Math.min(1, cfg.glowAlpha);
      for (let band = 0; band < pal.auroraColors.length; band++) {
        ctx.beginPath();
        const baseY = height * (0.16 + band * 0.1);
        ctx.moveTo(0, baseY);
        for (let x = 0; x <= width; x += 48) {
          const wave = Math.sin(x * 0.0042 + timeSec * (0.42 + band * 0.12) + band * 1.7) * 30
            + Math.cos(x * 0.002 + timeSec * 0.26) * 18;
          ctx.lineTo(x, baseY + wave);
        }
        ctx.lineTo(width, baseY + 120);
        ctx.lineTo(0, baseY + 120);
        ctx.closePath();
        const ag = ctx.createLinearGradient(0, baseY - 36, 0, baseY + 118);
        ag.addColorStop(0, 'rgba(0,0,0,0)');
        ag.addColorStop(0.4, pal.auroraColors[band]);
        ag.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = ag;
        ctx.fill();
      }
      ctx.restore();
    }

    // 4. Centerpiece Galactic Structure
    const speedMult = flow === 'calm' ? 0.45 : flow === 'meteor' ? 1.65 : flow === 'off' ? 0 : 1.0;
    if (galaxyMode === 'spiral') {
      drawSpiralGalaxy(pal, cfg, speedMult, false);
    } else if (galaxyMode === 'horizon') {
      drawSpiralGalaxy(pal, cfg, speedMult, true);
    } else {
      drawDeepFieldExtras(pal, cfg);
    }

    // 5. Shooting stars (meteors)
    if (flow !== 'off' && !prefersReduced()) {
      const rate = flow === 'meteor' ? 1.0 : flow === 'normal' ? 0.28 : 0.08;
      if (Math.random() < rate * dt && meteors.length < (flow === 'meteor' ? 6 : 2)) {
        spawnMeteor();
      }
      for (let i = meteors.length - 1; i >= 0; i--) {
        const m = meteors[i];
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        m.life += dt;
        if (m.life >= m.maxLife || m.x < -220 || m.y > height + 220) {
          meteors.splice(i, 1);
          continue;
        }
        const fade = Math.sin((m.life / m.maxLife) * Math.PI);
        const mag = Math.hypot(m.vx, m.vy) || 1;
        const tx = m.x - (m.vx / mag) * m.len;
        const ty = m.y - (m.vy / mag) * m.len;
        const mg = ctx.createLinearGradient(m.x, m.y, tx, ty);
        mg.addColorStop(0, '#ffffff');
        mg.addColorStop(0.22, pal.meteorColor);
        mg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = fade * 0.92;
        ctx.strokeStyle = mg;
        ctx.lineWidth = 2.0;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(m.x, m.y, 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  let interacting = false;

  function loop(now) {
    if (document.hidden || flow === 'off' || interacting || prefersReduced()) {
      rafId = 0;
      return;
    }
    if (now - lastFrameMs >= 32) {
      const dt = Math.min(0.1, Math.max(0.016, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      timeSec += dt;
      drawFrame(dt);
    }
    rafId = requestAnimationFrame(loop);
  }

  function ensureLoop() {
    if (flow === 'off' || prefersReduced() || document.hidden) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      drawFrame(0);
      return;
    }
    if (interacting) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      return;
    }
    if (!rafId) {
      lastFrameMs = performance.now();
      rafId = requestAnimationFrame(loop);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ensureLoop();
  });

  resize();
  ensureLoop();

  return {
    setInteracting(flag) {
      const next = Boolean(flag);
      if (interacting === next) return;
      interacting = next;
      if (interacting) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      } else {
        ensureLoop();
      }
    },
    setSkin(next) {
      if (!SKINS[next]) return;
      skin = next;
      sprites = buildSprites(SKINS[next]);
      drawFrame(0);
      ensureLoop();
    },
    setFlow(next) {
      if (!['calm', 'normal', 'meteor', 'off'].includes(next)) return;
      flow = next;
      ensureLoop();
    },
    setIntensity(next) {
      if (!INTENSITY_CONFIG[next]) return;
      intensity = next;
      drawFrame(0);
    },
    setGalaxyMode(next) {
      if (!['spiral', 'horizon', 'deepfield'].includes(next)) return;
      galaxyMode = next;
      drawFrame(0);
      ensureLoop();
    },
    setPointer(nx, ny) {
      ptrX = Math.max(-1, Math.min(1, Number(nx) || 0));
      ptrY = Math.max(-1, Math.min(1, Number(ny) || 0));
      if (flow === 'off' || prefersReduced()) drawFrame(0);
    },
    setCamera(x, y, scale) {
      camX = x;
      camY = y;
      camScale = scale;
      if (flow === 'off' || prefersReduced()) drawFrame(0);
    },
    resize,
  };
}
