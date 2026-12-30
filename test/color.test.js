import { test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { gunzipSync } from 'zlib';
import '../src/color.js';
import '../src/classifier.js';

const X = globalThis.ADMColor;
const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const rows = (name) => fx(name).toString().trim().split('\n').map((l) => l.split(' ').map(Number));
const near = (a, b, eps = 1e-6) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(eps));

// Fixtures are outputs of Safari 27.3's own WebCore functions, called through research/safari-harness.

test('a=0.8, b=0.2 reproduces the open-source AppleInvertLightness toDarkModeMatrix', () => {
  near(X.neutralizeMatrix(0.8, 0.2).flat(), [
    -0.770, 0.059, -0.089, 0, 1,
    0.030, -0.741, -0.089, 0, 1,
    0.030, 0.059, -0.890, 0, 1,
  ], 0.0011); // old matrix rounds -0.889 to -0.890; the binary stores K_b = -0.089
});

test('neutralize matches computeNeutralizeFilter + AppleNeutralize::transformColor', () => {
  for (const [a, b, r, g, bl, al, R, G, B, Al] of rows('neutral.txt')) {
    near(X.neutralize([r, g, bl, al], a, b), [R, G, B, Al], 2e-6);
  }
});

test('relativeLuminance matches WebCore', () => {
  for (const [r, g, b, , , , L] of rows('lum.txt')) {
    expect(Math.abs(X.relativeLuminance([r / 255, g / 255, b / 255, 1]) - L)).toBeLessThan(1e-7);
  }
});

test('ImageInversionClassifier::classify matches Safari on its own working buffers', () => {
  const buf = gunzipSync(fx('classifier.bin.gz'));
  let off = 0, n = 0;
  while (off < buf.length) {
    const nameLen = buf[off]; const name = buf.subarray(off + 1, off + 1 + nameLen).toString(); off += 1 + nameLen;
    const want = buf[off]; const len = buf.readUInt32LE(off + 1); off += 5;
    const raw = buf.subarray(off, off + len); off += len;
    const W = Number(raw.readBigUInt64LE(0)), H = Number(raw.readBigUInt64LE(8));
    const got = globalThis.ADMClassifier.classifyPixels(new Uint8Array(raw.buffer, raw.byteOffset + 16, W * H * 4), W, H);
    expect([name, got]).toEqual([name, want]);
    n++;
  }
  expect(n).toBe(16);
});

test('parse/serialize rgb and color(srgb)', () => {
  near(X.parseColor('rgba(255, 0, 0, 0.5)'), [1, 0, 0, 0.5]);
  near(X.parseColor('color(srgb 0 0.5 1 / 25%)'), [0, 0.5, 1, 0.25]);
  expect(X.parseColor('rgba(0, 0, 0, 0)')).toBeNull();
  expect(X.serialize([0.12, 0.12, 0.12, 1])).toBe('rgb(30.6 30.6 30.6)');
});

test('huedColor threshold', () => {
  expect(X.isHued([0.5, 0.5, 0.5, 1])).toBe(false);
  expect(X.isHued([0.2, 0.4, 0.9, 1])).toBe(true);
});

test('extractColors scans modern color functions and skips url()', () => {
  const colors = X.extractColors('linear-gradient(in oklch, rgb(255, 255, 255), color(srgb 0 0 0 / 50%)), url("https://example.com/rgb(1,2,3).png")');
  expect(colors.length).toBe(2);
  near(colors[0], [1, 1, 1, 1]);
  near(colors[1], [0, 0, 0, 0.5]);
});

test('every surface and text color the roles can produce stays readable', () => {
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const steps = [0, 32, 64, 96, 128, 160, 192, 224, 255].map((v) => v / 255);
  const page = X.relativeLuminance(X.roles.b([1, 1, 1, 1]));
  let onSurface = Infinity, onPage = Infinity;
  for (const r of steps) for (const g of steps) for (const b of steps) {
    onSurface = Math.min(onSurface, contrast(1, X.relativeLuminance(X.roles.b([r, g, b, 1]))));
    onPage = Math.min(onPage, contrast(page, X.relativeLuminance(X.roles.t([r, g, b, 1]))));
  }
  expect(onSurface).toBeGreaterThan(4); // white text on any background; saturated greens are the worst case
  expect(onPage).toBeGreaterThan(4.5);  // any text on a former white page
});
