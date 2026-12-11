// Small procedural textures, generated once in the browser. No image files, no network.
// Canvas textures need a document, so they are only built when a floor mounts.
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';

function canvas(w: number, h: number): { c: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('The browser could not create a drawing surface for the floor.');
  return { c, g };
}

function texture(c: HTMLCanvasElement): CanvasTexture {
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Frees the GPU copies and forgets the cached textures, so the next floor mount draws fresh ones. */
export function disposeTextures(): void {
  for (const t of [blob, glow, grid, scan, slabShadow, planks, carpet, sky]) t?.dispose();
  blob = glow = grid = scan = slabShadow = planks = carpet = sky = null;
}

let blob: Texture | null = null;
/** Soft radial falloff used for blob shadows (white with alpha; the material tints it). */
export function blobTexture(): Texture {
  if (blob) return blob;
  const { c, g } = canvas(128, 128);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.78)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.22)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  blob = texture(c);
  return blob;
}

let glow: Texture | null = null;
/** Brighter core with a long tail, for additive glows (light spill, halos). */
export function glowTexture(): Texture {
  if (glow) return glow;
  const { c, g } = canvas(128, 128);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.7)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glow = texture(c);
  return glow;
}

let grid: Texture | null = null;
/** Grid tile size in metres: one texture tile holds GRID_TILE by GRID_TILE one-metre cells. */
export const GRID_TILE = 4;
/**
 * The studio grid: an even hairline every metre, white with alpha so the material tints it ink at a few
 * percent. One tile is GRID_TILE metres square.
 */
export function gridLineTexture(): Texture {
  if (grid) return grid;
  const size = 512;
  const { c, g } = canvas(size, size);
  g.clearRect(0, 0, size, size);
  const px = size / GRID_TILE;
  g.fillStyle = 'rgba(255,255,255,1)';
  // Lines on every metre, drawn on both sides of the tile wrap so they stay centred and even.
  for (let i = 0; i <= GRID_TILE; i++) {
    const at = Math.round(i * px);
    g.fillRect(at - 1, 0, 2, size);
    g.fillRect(0, at - 1, size, 2);
  }
  const t = texture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  grid = t;
  return t;
}

let slabShadow: Texture | null = null;
/** Texture margin around the slab footprint in the soft-shadow texture, as a fraction of each side. */
export const SLAB_SHADOW_MARGIN = 0.22;
/**
 * The long soft shadow under the floating studio set: a blurred rounded rectangle (the slab's footprint)
 * in white with alpha, tinted ink by the material. Baked once, so the shadow costs one textured quad.
 */
export function slabShadowTexture(aspect: number): Texture {
  if (slabShadow) return slabShadow;
  const W = 512;
  const H = Math.max(64, Math.round(W / Math.max(0.2, aspect)));
  const { c, g } = canvas(W, H);
  g.clearRect(0, 0, W, H);
  const mx = W * SLAB_SHADOW_MARGIN;
  const my = H * SLAB_SHADOW_MARGIN;
  const blur = Math.round(Math.min(W, H) * 0.09);
  // Draw the shape far off the canvas and keep only its shadow, which every canvas implementation blurs.
  g.shadowColor = 'rgba(255,255,255,1)';
  g.shadowBlur = blur;
  g.shadowOffsetX = W * 4;
  g.shadowOffsetY = 0;
  g.fillStyle = 'rgba(255,255,255,1)';
  const x = mx - W * 4;
  const w = W - 2 * mx;
  const h = H - 2 * my;
  const r = Math.min(w, h) * 0.06;
  g.beginPath();
  g.moveTo(x + r, my);
  g.arcTo(x + w, my, x + w, my + h, r);
  g.arcTo(x + w, my + h, x, my + h, r);
  g.arcTo(x, my + h, x, my, r);
  g.arcTo(x, my, x + w, my, r);
  g.closePath();
  g.fill();
  const t = texture(c);
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  slabShadow = t;
  return t;
}

let scan: CanvasTexture | null = null;
/**
 * Screen content: faint rows of "text" and a bright scan band. The scene scrolls its offset slowly,
 * so the screens shimmer without redrawing or re-uploading the canvas.
 */
export function scanlineTexture(): CanvasTexture {
  if (scan) return scan;
  const { c, g } = canvas(64, 96);
  g.fillStyle = 'rgb(150,150,150)';
  g.fillRect(0, 0, 64, 96);
  // content rows
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 6; y < 92; y += 7) {
    const w = 14 + Math.floor(rnd() * 38);
    const v = 212 + Math.floor(rnd() * 36);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(6, y, w, 2);
  }
  // fine scanlines
  g.fillStyle = 'rgba(0,0,0,0.16)';
  for (let y = 0; y < 96; y += 3) g.fillRect(0, y, 64, 1);
  // soft bright scan band
  const band = g.createLinearGradient(0, 0, 0, 30);
  band.addColorStop(0, 'rgba(255,255,255,0)');
  band.addColorStop(0.5, 'rgba(255,255,255,0.55)');
  band.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = band;
  g.fillRect(0, 0, 64, 30);
  const t = texture(c);
  // A brightness multiplier, not a picture: keep the values linear.
  t.colorSpace = NoColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  scan = t;
  return t;
}

let planks: Texture | null = null;
/** Metres covered by one tile of the plank texture. */
export const PLANK_TILE = 4;
/**
 * Pale oak floorboards: 20 cm boards with staggered joints, a little colour
 * variation from board to board, faint grain and hairline seams. One tile covers PLANK_TILE metres square and
 * repeats seamlessly.
 */
export function plankTexture(): Texture {
  if (planks) return planks;
  const size = 1024;
  const { c, g } = canvas(size, size);
  const px = size / PLANK_TILE;
  const boardW = 0.2 * px;
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rows = Math.round(size / boardW);
  for (let r = 0; r < rows; r++) {
    const y = Math.round(r * boardW);
    const h = Math.round((r + 1) * boardW) - y;
    let x = -rnd() * 1.6 * px;
    while (x < size) {
      const len = (1.3 + rnd() * 1.1) * px;
      const v = rnd();
      // Base pale oak with a small shift per board (never darker than a warm sand).
      const rr = Math.round(232 + v * 10);
      const gg = Math.round(219 + v * 9);
      const bb = Math.round(197 + v * 8);
      const draw = (ox: number) => {
        g.fillStyle = `rgb(${rr},${gg},${bb})`;
        g.fillRect(x + ox, y, len, h);
        // Grain: a few long faint strokes along the board.
        g.globalAlpha = 0.07;
        g.strokeStyle = 'rgb(150,120,85)';
        g.lineWidth = 1;
        for (let k = 0; k < 5; k++) {
          const gy = y + 2 + rnd() * (h - 4);
          g.beginPath();
          g.moveTo(x + ox, gy);
          g.bezierCurveTo(x + ox + len * 0.3, gy + (rnd() - 0.5) * 3, x + ox + len * 0.7, gy + (rnd() - 0.5) * 3, x + ox + len, gy);
          g.stroke();
        }
        g.globalAlpha = 1;
        // End joint.
        g.fillStyle = 'rgba(120,96,70,0.22)';
        g.fillRect(x + ox + len - 1, y, 1, h);
      };
      draw(0);
      // Wrap the board that runs off the right edge onto the left, so the tile repeats seamlessly.
      if (x + len > size) draw(-size);
      x += len;
    }
    // Long seam between rows.
    g.fillStyle = 'rgba(120,96,70,0.18)';
    g.fillRect(0, y, size, 1);
  }
  const t = texture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  planks = t;
  return t;
}

let carpet: Texture | null = null;
/**
 * Soft carpet tiles: 50 cm squares in a light warm grey with a fine speckle, each tile turned a quarter from its
 * neighbour (the woven direction shows as a faint tone change) and a hairline seam. One tile of the texture is
 * one metre (two by two carpet tiles). Multiplied by the vertex colour of the zone it covers.
 */
export function carpetTexture(): Texture {
  if (carpet) return carpet;
  const size = 256;
  const { c, g } = canvas(size, size);
  const half = size / 2;
  let seed = 5;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let ty = 0; ty < 2; ty++)
    for (let tx = 0; tx < 2; tx++) {
      const v = (tx + ty) % 2 === 0 ? 246 : 238;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(tx * half, ty * half, half, half);
      g.fillStyle = 'rgba(0,0,0,0.035)';
      const along = (tx + ty) % 2 === 0;
      for (let k = 0; k < 40; k++) {
        const o = rnd() * half;
        if (along) g.fillRect(tx * half, ty * half + o, half, 1);
        else g.fillRect(tx * half + o, ty * half, 1, half);
      }
    }
  for (let k = 0; k < 2400; k++) {
    const a = rnd() * 0.08;
    g.fillStyle = rnd() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a * 2})`;
    g.fillRect(Math.floor(rnd() * size), Math.floor(rnd() * size), 1, 1);
  }
  g.fillStyle = 'rgba(0,0,0,0.09)';
  g.fillRect(0, 0, size, 1);
  g.fillRect(0, half, size, 1);
  g.fillRect(0, 0, 1, size);
  g.fillRect(half, 0, 1, size);
  const t = texture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  carpet = t;
  return t;
}

let sky: Texture | null = null;
/**
 * The view out of the windows: a soft bright gradient from a pale sky blue down to a warm white haze, with a
 * blurred band of distant greenery at the bottom. No skyline, nothing to read: daylight, not a picture.
 */
export function skyTexture(): Texture {
  if (sky) return sky;
  const { c, g } = canvas(16, 256);
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#CFE2F6');
  grad.addColorStop(0.45, '#E4EEF8');
  grad.addColorStop(0.72, '#F6F4EE');
  grad.addColorStop(0.8, '#E3EDDC');
  grad.addColorStop(0.9, '#C9DEC4');
  grad.addColorStop(1, '#EEF2EA');
  g.fillStyle = grad;
  g.fillRect(0, 0, 16, 256);
  const t = texture(c);
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  sky = t;
  return t;
}
