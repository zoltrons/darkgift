// Port of WebCore::ImageInversionClassifier::classify (Safari 27.3).
// Input: the classifier's working buffer, <= 300 px, sRGB, *premultiplied* RGBA bytes.
// Returns 0 Unchanged, 1 SimpleInvert, 2 ColorPreservingInvert (ImagePaintTimeTransformation).
(function (global) {
  'use strict';

  const U8 = new Float64Array(256);
  for (let i = 0; i < 256; i++) U8[i] = i / 255;

  // Reusable scratch buffers (zero per-image GC churn).
  let cap = 0, R, G, B, lum, chroma, achro, flat;
  const histR = new Float64Array(64), histG = new Float64Array(64), histB = new Float64Array(64);
  const darkHist = new Float64Array(64), lightHist = new Float64Array(64);
  const hist32 = new Float64Array(32), sort32 = new Float64Array(32), sort64 = new Float64Array(64);
  const bins4096 = new Float64Array(4096), lh64 = new Float64Array(64);

  function ensureBufs(N) {
    if (N <= cap) return;
    cap = Math.max(N, 16384);
    R = new Float64Array(cap);
    G = new Float64Array(cap);
    B = new Float64Array(cap);
    lum = new Float64Array(cap);
    chroma = new Float64Array(cap);
    achro = new Uint8Array(cap);
    flat = new Uint8Array(cap);
  }

  const peakShare = (hist, total) => {
    let m = 0;
    for (let i = 1; i < hist.length; i++) if (hist[i] > hist[m]) m = i;
    let s = hist[m];
    if (m > 0) s += hist[m - 1];
    if (m < hist.length - 1) s += hist[m + 1];
    return s / total;
  };
  const bin = (v, n) => {
    const k = (v * n) | 0;
    return k < 0 ? 0 : k >= n ? n - 1 : k;
  };
  const rgbBin = (r, g, b) => (bin(r, 16) << 8) | (bin(g, 16) << 4) | bin(b, 16);
  const sq = (a, b, c, d, e, f) => (a - d) * (a - d) + (b - e) * (b - e) + (c - f) * (c - f);

  function classifyPixels(premul, W, H) {
    const N = W * H;
    if (!N) return 0;
    ensureBufs(N);
    histR.fill(0); histG.fill(0); histB.fill(0);
    darkHist.fill(0); lightHist.fill(0);

    // ---- fused pass 1: composite over white + channel histograms + achromatic/luminance stats
    let transparent = 0, achroCount = 0, dark = 0, light = 0, veryDark = 0, veryLight = 0;
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      const a = premul[p + 3], inv = 255 - a;
      let ri = premul[p] + inv; if (ri > 255) ri = 255;
      let gi = premul[p + 1] + inv; if (gi > 255) gi = 255;
      let bi = premul[p + 2] + inv; if (bi > 255) bi = 255;
      histR[ri >> 2]++; histG[gi >> 2]++; histB[bi >> 2]++;
      const r = U8[ri], g = U8[gi], b = U8[bi];
      R[i] = r; G[i] = g; B[i] = b;
      if (a <= 25) transparent++;
      const Y = g * 0.7152 + r * 0.2126 + b * 0.0722;
      lum[i] = Y;
      const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const C = max - min;
      chroma[i] = C;
      if (C > 0.12) {
        achro[i] = 0;
      } else {
        achro[i] = 1; achroCount++;
        if (Y <= 0.2) {
          dark++; darkHist[bin(Y, 64)]++;
          if (Y <= 0.05) veryDark++;
        } else if (Y >= 0.85) {
          light++; lightHist[bin(Y, 64)]++;
          if (Y >= 0.95) veryLight++;
        }
      }
    }

    // ---- channel histogram shape (cheap 3x64 loop; enables instant early exit for photos)
    let occupied = 0, entropy = 0, top8 = Number.MAX_VALUE;
    const hists = [histR, histG, histB];
    for (let h = 0; h < 3; h++) {
      const hist = hists[h];
      let total = 0;
      for (let k = 0; k < 64; k++) total += hist[k];
      if (!(total > 0)) continue;
      let occ = 0, e = 0;
      for (let k = 0; k < 64; k++) {
        const v = hist[k] / total;
        sort64[k] = v;
        if (v >= 0.005) occ++;
        if (v > 0) e -= v * Math.log2(v);
      }
      sort64.sort();
      let t8 = 0;
      for (let k = 56; k < 64; k++) t8 += sort64[k];
      if (t8 < top8) top8 = t8;
      if (occ > occupied) occupied = occ;
      const en = e / 6;
      if (en > entropy) entropy = en;
    }
    if (top8 > 1) return 0;

    const L = light / N, D = dark / N, A = achroCount / N, T = transparent / N, NC = 1 - A;
    const histStrict = top8 >= 0.9196 && occupied <= 16 && entropy <= 0.55;
    const histRelaxed = top8 >= 0.78 && occupied <= 26 && entropy <= 0.62 && NC >= 0.15;
    // Fast exit: neither achromatic branch nor any colour branch can succeed.
    if (A < 0.98 && !histStrict && !histRelaxed) return 0;

    // ---- purity & peak (tiny 64-bin check)
    const minShare = 0.005 * N;
    const lightOk = light > 0 && minShare <= light;
    let purity = 1, peak = 1;
    if (dark && minShare <= dark) {
      purity = Math.min(1, veryDark / dark);
      if (lightOk) purity = Math.min(purity, veryLight / light);
      peak = Math.min(1, peakShare(darkHist, dark));
      if (lightOk) peak = Math.min(peak, peakShare(lightHist, light));
    } else if (lightOk) {
      purity = Math.min(1, veryLight / light);
      peak = Math.min(1, peakShare(lightHist, light));
    }

    // ---- lazy smooth achromatic regions (32-bin histogram)
    let smoothComputed = false, notExtreme = true, notConcentrated = true;
    function ensureSmooth() {
      if (smoothComputed) return;
      smoothComputed = true;
      hist32.fill(0);
      let smooth = 0, extreme = 0;
      for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
          const i = row + x;
          if (!achro[i]) continue;
          const Y = lum[i];
          if (x < W - 1 && Math.abs(lum[i + 1] - Y) > 0.25) continue;
          if (x > 0 && Math.abs(lum[i - 1] - Y) > 0.25) continue;
          if (y > 0 && Math.abs(lum[i - W] - Y) > 0.25) continue;
          if (y < H - 1 && Math.abs(lum[i + W] - Y) > 0.25) continue;
          smooth++; hist32[bin(Y, 32)]++;
          if (Y >= 0.85 || Y <= 0.2) extreme++;
        }
      }
      if (smooth < 0.1 * N) {
        hist32.fill(0); smooth = 0; extreme = 0;
        for (let i = 0; i < N; i++) {
          if (!achro[i]) continue;
          const Y = lum[i];
          smooth++; hist32[bin(Y, 32)]++;
          if (Y >= 0.85 || Y <= 0.2) extreme++;
        }
      }
      if (smooth > 0) {
        sort32.set(hist32);
        sort32.sort();
        notExtreme = extreme / smooth < 0.95;
        notConcentrated = (sort32[31] + sort32[30]) / smooth < 0.92;
      }
    }

    // ---- branch 1: achromatic SimpleInvert
    const lowPeak = peak < 0.85;
    if (A >= 0.98) {
      const darkerOpaque = L < D && !(T >= 0.1);
      if (!darkerOpaque && !(Math.min(L, D) < 0.005) && !(purity < 0.7 && lowPeak)) {
        ensureSmooth();
        if (!notExtreme && !notConcentrated) return 1;
      }
    }

    // After branch 1, if neither colour histogram threshold holds, return 0 immediately.
    if (!histStrict && !histRelaxed) return 0;

    // ---- lazy dominant colourful colour (only needed when mx < 0.5309)
    const mx = Math.max(D, L), mn = Math.min(L, D);
    let domOk = false;
    if (mx < 0.5309) {
      bins4096.fill(0);
      for (let i = 0; i < N; i++) if (!achro[i]) bins4096[rgbBin(R[i], G[i], B[i])]++;
      let m = 0;
      for (let k = 1; k < 4096; k++) if (bins4096[k] > bins4096[m]) m = k;
      if (bins4096[m] > 0) {
        const cr = ((m >> 8) + 0.5) / 16, cg = (((m >> 4) & 15) + 0.5) / 16, cb = ((m & 15) + 0.5) / 16;
        lh64.fill(0);
        let n = 0;
        for (let i = 0; i < N; i++) {
          if (achro[i] || sq(R[i], G[i], B[i], cr, cg, cb) > 0.04) continue;
          n++; lh64[bin(lum[i], 64)]++;
        }
        if (n > 0) {
          let pm = 0;
          for (let k = 1; k < 64; k++) if (lh64[k] > lh64[pm]) pm = k;
          const domLumNotConc = peakShare(lh64, n) < 0.9;
          const domShareLow = n / N < 0.5309;
          const domLumBright = (pm + 0.5) / 64 > 0.2;
          domOk = domLumBright && !(domShareLow || domLumNotConc);
        }
      }
    }

    // ---- lazy hue concentration & dominance (defer Math.sin/cos until actually needed)
    let hueComputed = false, hueConc = 0, sumC = 0, sumCR = 0, sumCG = 0, sumCB = 0;
    function ensureHue() {
      if (hueComputed) return;
      hueComputed = true;
      let sumSin = 0, sumCos = 0;
      const PI3 = Math.PI / 3;
      for (let i = 0; i < N; i++) {
        if (achro[i]) continue;
        const r = R[i], g = G[i], b = B[i], C = chroma[i];
        const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
        let h = max !== g ? (r - g) / C + 4 : (b - r) / C + 2;
        if (max === r) h = (g - b) / C;
        const ang = h * PI3;
        sumSin += C * Math.sin(ang); sumCos += C * Math.cos(ang);
        sumC += C; sumCR += C * r; sumCG += C * g; sumCB += C * b;
      }
      if (sumC > 0) hueConc = Math.sqrt(sumSin * sumSin + sumCos * sumCos) / sumC;
    }

    // ---- branch 2: high-chroma colour-preserving invert
    const toColour = mx < 0.5309 ? domOk : (L >= D || T >= 0.1);
    if (toColour && !(L + D + NC < 0.9) && !(purity < 0.97) && NC >= 0.02) {
      ensureHue();
      if (hueConc >= 0.9 && sumC > 0) {
        const mr = sumCR / sumC, mg = sumCG / sumC, mb = sumCB / sumC;
        let nearC = 0;
        for (let i = 0; i < N; i++) if (!achro[i] && sq(R[i], G[i], B[i], mr, mg, mb) <= 0.04) nearC += chroma[i];
        if (nearC / sumC >= 0.91) {
          // luminance variation of colourful tiles
          let tileVariation = false;
          const tile = Math.max(4, Math.floor(Math.min(W, H) / 8));
          const need = 0.52 * tile * tile;
          let countMeans = 0, minM = Infinity, maxM = -Infinity;
          for (let ty = 0; ty < H; ty += tile) {
            const yEnd = Math.min(H, ty + tile);
            for (let tx = 0; tx < W; tx += tile) {
              const xEnd = Math.min(W, tx + tile);
              let c = 0, s = 0;
              for (let y = ty; y < yEnd; y++) {
                const row = y * W;
                for (let x = tx; x < xEnd; x++) {
                  const idx = row + x;
                  if (!achro[idx]) { c++; s += lum[idx]; }
                }
              }
              if (c >= need) {
                const m = s / c;
                countMeans++;
                if (m < minM) minM = m;
                if (m > maxM) maxM = m;
              }
            }
          }
          if (countMeans >= 6) tileVariation = maxM - minM > 0.05;
          if (!tileVariation) return 2;
        }
      }
    }

    // ---- branch 3: flat-palette graphic colour-preserving invert
    if (!histStrict) return 0;
    if (mx >= 0.5309) { if (L < D && T < 0.1) return 0; } else if (!domOk) return 0;
    if (NC < 0.04 || L + D + NC < 0.9) return 0;
    ensureHue();
    if (hueConc < 0.35) return 0;

    // If smooth achromatic regions are not concentrated, fail is always true regardless of clusters.
    ensureSmooth();
    if (notConcentrated) return 0;

    // flat colour areas
    let colorful = 0, flatCount = 0;
    const near = (i, j) => !achro[j] && Math.abs(R[i] - R[j]) + Math.abs(G[i] - G[j]) + Math.abs(B[i] - B[j]) <= 0.12;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      const interiorY = y > 0 && y < H - 1;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        flat[i] = 0;
        if (achro[i]) continue;
        colorful++;
        if (interiorY && x > 0 && x < W - 1 && near(i, i - 1) && near(i, i + 1) && near(i, i - W) && near(i, i + W)) {
          flat[i] = 1; flatCount++;
        }
      }
    }
    if (!(colorful > 0 && flatCount / colorful >= 0.2165)) return 0;

    // flatPaletteStatistics: <= 8 clusters of the chroma-weighted 12-bit palette of flat pixels
    bins4096.fill(0);
    let total = 0;
    for (let i = 0; i < N; i++) if (flat[i]) { bins4096[rgbBin(R[i], G[i], B[i])] += chroma[i]; total += chroma[i]; }
    if (!(total > 0)) return 0;

    const order = [];
    for (let k = 0; k < 4096; k++) if (bins4096[k] > 0) order.push(k);
    order.sort((a, b) => bins4096[b] - bins4096[a]);
    const cR = new Float64Array(8), cG = new Float64Array(8), cB = new Float64Array(8);
    let nClusters = 0;
    for (let oi = 0; oi < order.length; oi++) {
      const k = order[oi];
      const cr = ((k >> 8) + 0.5) / 16, cg = (((k >> 4) & 15) + 0.5) / 16, cb = ((k & 15) + 0.5) / 16;
      let close = false;
      for (let q = 0; q < nClusters; q++) {
        if (Math.sqrt(sq(cR[q], cG[q], cB[q], cr, cg, cb)) <= 0.2) { close = true; break; }
      }
      if (close) continue;
      cR[nClusters] = cr; cG[nClusters] = cg; cB[nClusters] = cb;
      if (++nClusters >= 8) break;
    }
    if (!nClusters) return 0;

    const weights = new Float64Array(nClusters);
    for (let i = 0; i < N; i++) {
      if (!flat[i]) continue;
      const ri = R[i], gi = G[i], bi = B[i];
      for (let q = 0; q < nClusters; q++) {
        if (sq(ri, gi, bi, cR[q], cG[q], cB[q]) <= 0.04) { weights[q] += chroma[i]; break; }
      }
    }
    let k = nClusters, cum = 0, found = false;
    for (let j = 0; j < nClusters; j++) {
      cum += weights[j];
      if (!found && cum / total >= 0.9) { k = j + 1; found = true; }
    }
    if (cum / total < 0.95) return 0;
    const clustersOk = (((k - 2) + (mn >= 0.1 ? 1 : 0)) >>> 0) <= 4;
    return clustersOk ? 2 : 0;
  }

  function classifyStraightPixels(px, W, H) {
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      if (a === 255) continue;
      px[i] = ((px[i] * a + 127) / 255) | 0;
      px[i + 1] = ((px[i + 1] * a + 127) / 255) | 0;
      px[i + 2] = ((px[i + 2] * a + 127) / 255) | 0;
    }
    return { type: classifyPixels(px, W, H) };
  }

  global.ADMClassifier = { classifyPixels, classifyStraightPixels };
})(typeof globalThis !== 'undefined' ? globalThis : self);
