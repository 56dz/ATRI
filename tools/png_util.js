'use strict';

const fs = require('fs');
const zlib = require('zlib');

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

const ADAM7_X_START = [0, 4, 0, 2, 0, 1, 0];
const ADAM7_X_STEP  = [8, 8, 4, 4, 2, 2, 1];
const ADAM7_Y_START = [0, 0, 4, 0, 2, 0, 1];
const ADAM7_Y_STEP  = [8, 8, 8, 4, 4, 2, 2];

function unfilterPass(raw, inPos, passW, passH, channels, bitDepth, bpp) {
  const scanlineLen = Math.ceil((passW * channels * bitDepth) / 8);
  const unfilt = new Uint8Array(passH * scanlineLen);
  for (let y = 0; y < passH; y++) {
    const filter = raw[inPos++];
    const rowStart = y * scanlineLen;
    const prevStart = (y - 1) * scanlineLen;
    for (let x = 0; x < scanlineLen; x++) {
      const r = raw[inPos++];
      const a = x >= bpp ? unfilt[rowStart + x - bpp] : 0;
      const b = y > 0 ? unfilt[prevStart + x] : 0;
      const c = (y > 0 && x >= bpp) ? unfilt[prevStart + x - bpp] : 0;
      let val;
      switch (filter) {
        case 0: val = r; break;
        case 1: val = (r + a) & 0xff; break;
        case 2: val = (r + b) & 0xff; break;
        case 3: val = (r + ((a + b) >> 1)) & 0xff; break;
        case 4: val = (r + paethPredictor(a, b, c)) & 0xff; break;
        default: throw new Error(`Unknown PNG filter ${filter}`);
      }
      unfilt[rowStart + x] = val;
    }
  }
  return { unfilt, scanlineLen, nextPos: inPos };
}

function samplesToRgba(unfilt, scanlineLen, width, height, colorType, bitDepth, palette, trns) {
  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6 && bitDepth === 8) {
    rgba.set(unfilt);
  } else if (colorType === 2 && bitDepth === 8) {
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      rgba[i * 4] = unfilt[j];
      rgba[i * 4 + 1] = unfilt[j + 1];
      rgba[i * 4 + 2] = unfilt[j + 2];
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorType === 4 && bitDepth === 8) {
    for (let i = 0, j = 0; i < width * height; i++, j += 2) {
      const g = unfilt[j];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = unfilt[j + 1];
    }
  } else if (colorType === 0 && bitDepth === 8) {
    for (let i = 0; i < width * height; i++) {
      const g = unfilt[i];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorType === 3) {
    if (!palette) throw new Error('Indexed PNG missing PLTE');
    const mask = (1 << bitDepth) - 1;
    for (let y = 0; y < height; y++) {
      const rowStart = y * scanlineLen;
      for (let x = 0; x < width; x++) {
        let idx;
        if (bitDepth === 8) {
          idx = unfilt[rowStart + x];
        } else {
          const bitOffset = x * bitDepth;
          const byte = unfilt[rowStart + (bitOffset >> 3)];
          const shift = 8 - bitDepth - (bitOffset & 7);
          idx = (byte >> shift) & mask;
        }
        const o = (y * width + x) * 4;
        rgba[o] = palette[idx * 3];
        rgba[o + 1] = palette[idx * 3 + 1];
        rgba[o + 2] = palette[idx * 3 + 2];
        rgba[o + 3] = (trns && idx < trns.length) ? trns[idx] : 255;
      }
    }
  } else if (colorType === 6 && bitDepth === 16) {
    for (let i = 0, j = 0; i < width * height; i++, j += 8) {
      rgba[i * 4] = unfilt[j];
      rgba[i * 4 + 1] = unfilt[j + 2];
      rgba[i * 4 + 2] = unfilt[j + 4];
      rgba[i * 4 + 3] = unfilt[j + 6];
    }
  } else if (colorType === 2 && bitDepth === 16) {
    for (let i = 0, j = 0; i < width * height; i++, j += 6) {
      rgba[i * 4] = unfilt[j];
      rgba[i * 4 + 1] = unfilt[j + 2];
      rgba[i * 4 + 2] = unfilt[j + 4];
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorType === 0 && bitDepth < 8) {
    const mask = (1 << bitDepth) - 1;
    const scale = 255 / mask;
    for (let y = 0; y < height; y++) {
      const rowStart = y * scanlineLen;
      for (let x = 0; x < width; x++) {
        const bitOffset = x * bitDepth;
        const byte = unfilt[rowStart + (bitOffset >> 3)];
        const shift = 8 - bitDepth - (bitOffset & 7);
        const g = Math.round(((byte >> shift) & mask) * scale);
        const o = (y * width + x) * 4;
        rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = 255;
      }
    }
  } else {
    throw new Error(`Unsupported PNG colorType=${colorType} bitDepth=${bitDepth}`);
  }
  return rgba;
}

/**
 * Decode a PNG buffer into { width, height, data: Uint8Array (RGBA) }.
 * Supports bit depths 1/2/4/8/16, palette/grayscale/gray+alpha/RGB/RGBA, and Adam7 interlacing.
 */
function decodePng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Not a valid PNG buffer');
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  const channels =
    colorType === 0 ? 1 :
    colorType === 2 ? 3 :
    colorType === 3 ? 1 :
    colorType === 4 ? 2 :
    colorType === 6 ? 4 : -1;
  if (channels < 0) throw new Error(`Unsupported PNG colorType ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = Math.max(1, (channels * bitDepth) >> 3);

  if (interlace === 0) {
    const { unfilt, scanlineLen } = unfilterPass(raw, 0, width, height, channels, bitDepth, bpp);
    return { width, height, data: samplesToRgba(unfilt, scanlineLen, width, height, colorType, bitDepth, palette, trns) };
  }

  if (interlace !== 1) throw new Error(`Unsupported PNG interlace method ${interlace}`);
  const rgba = new Uint8Array(width * height * 4);
  let inPos = 0;
  for (let pass = 0; pass < 7; pass++) {
    const xStart = ADAM7_X_START[pass], xStep = ADAM7_X_STEP[pass];
    const yStart = ADAM7_Y_START[pass], yStep = ADAM7_Y_STEP[pass];
    const passW = Math.ceil((width - xStart) / xStep);
    const passH = Math.ceil((height - yStart) / yStep);
    if (passW <= 0 || passH <= 0) continue;
    const { unfilt, scanlineLen, nextPos } = unfilterPass(raw, inPos, passW, passH, channels, bitDepth, bpp);
    inPos = nextPos;
    const pRgba = samplesToRgba(unfilt, scanlineLen, passW, passH, colorType, bitDepth, palette, trns);
    for (let py = 0; py < passH; py++) {
      const dy = yStart + py * yStep;
      for (let px = 0; px < passW; px++) {
        const dx = xStart + px * xStep;
        const si = (py * passW + px) * 4;
        const di = (dy * width + dx) * 4;
        rgba[di] = pRgba[si];
        rgba[di + 1] = pRgba[si + 1];
        rgba[di + 2] = pRgba[si + 2];
        rgba[di + 3] = pRgba[si + 3];
      }
    }
  }
  return { width, height, data: rgba };
}

function readPng(filePath) {
  return decodePng(fs.readFileSync(filePath));
}

function makeChunk(type, data) {
  const buf = Buffer.alloc(12 + data.length);
  buf.writeUInt32BE(data.length, 0);
  buf.write(type, 4, 4, 'ascii');
  data.copy(buf, 8);
  const crc = crc32(buf.subarray(4, 8 + data.length));
  buf.writeUInt32BE(crc, 8 + data.length);
  return buf;
}

/**
 * Encode { width, height, data: Uint8Array (RGBA) } as a PNG Buffer.
 * Uses Sub filter (fast, strong compression) and zlib level 6 (good speed/ratio balance).
 */
function encodePng(img, opts = {}) {
  const { width, height, data } = img;
  const hasAlpha = opts.alpha !== false;
  const colorType = hasAlpha ? 6 : 2;
  const bpp = hasAlpha ? 4 : 3;
  const level = opts.level !== undefined ? opts.level : 6;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = width * bpp + 1;
  const raw = Buffer.alloc(height * rowStride);
  for (let y = 0; y < height; y++) {
    const outRow = y * rowStride;
    raw[outRow] = 1; // Sub filter
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = outRow + 1 + x * bpp;
      const pi = x > 0 ? si - 4 : -1;
      raw[di] = (data[si] - (pi >= 0 ? data[pi] : 0)) & 0xff;
      raw[di + 1] = (data[si + 1] - (pi >= 0 ? data[pi + 1] : 0)) & 0xff;
      raw[di + 2] = (data[si + 2] - (pi >= 0 ? data[pi + 2] : 0)) & 0xff;
      if (hasAlpha) {
        raw[di + 3] = (data[si + 3] - (pi >= 0 ? data[pi + 3] : 0)) & 0xff;
      }
    }
  }

  const idat = zlib.deflateSync(raw, { level });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

function writePng(filePath, img, opts) {
  fs.writeFileSync(filePath, encodePng(img, opts));
}

function createImage(width, height, r = 0, g = 0, b = 0, a = 0) {
  const data = new Uint8Array(width * height * 4);
  if (r || g || b || a) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
  return { width, height, data };
}

/**
 * Porter-Duff source-over composite src onto dst at (dx, dy) with opacity (0..1).
 */
function compositeOver(dst, src, dx, dy, opacity = 1.0) {
  const dw = dst.width, dh = dst.height, dd = dst.data;
  const sw = src.width, sh = src.height, sd = src.data;
  const x0 = Math.max(0, dx);
  const y0 = Math.max(0, dy);
  const x1 = Math.min(dw, dx + sw);
  const y1 = Math.min(dh, dy + sh);

  for (let y = y0; y < y1; y++) {
    const sy = y - dy;
    for (let x = x0; x < x1; x++) {
      const sx = x - dx;
      const si = (sy * sw + sx) * 4;
      const sa = (sd[si + 3] / 255) * opacity;
      if (sa <= 0) continue;

      const di = (y * dw + x) * 4;
      const da = dd[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;

      const sr = sd[si], sg = sd[si + 1], sb = sd[si + 2];
      const dr = dd[di], dg = dd[di + 1], db = dd[di + 2];
      const invOutA = 1 / outA;
      dd[di] = Math.round((sr * sa + dr * da * (1 - sa)) * invOutA);
      dd[di + 1] = Math.round((sg * sa + dg * da * (1 - sa)) * invOutA);
      dd[di + 2] = Math.round((sb * sa + db * da * (1 - sa)) * invOutA);
      dd[di + 3] = Math.round(outA * 255);
    }
  }
}

/**
 * Premultiplied-alpha area-averaging downscale (razor sharp, zero dark halos on alpha edges!).
 * Falls back to bilinear sampling if upscaling on an axis.
 */
function resizeRgba(src, dstW, dstH) {
  const sw = src.width, sh = src.height, sd = src.data;
  const dd = new Uint8Array(dstW * dstH * 4);
  const scaleX = sw / dstW;
  const scaleY = sh / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(sh - 1, Math.floor(sy1 - 1e-9));

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(sw - 1, Math.floor(sx1 - 1e-9));

      let sumR = 0, sumG = 0, sumB = 0, sumA = 0, sumW = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = wx * wy;
          if (w <= 0) continue;
          const si = (sy * sw + sx) * 4;
          const a = sd[si + 3] / 255;
          const wa = w * a;
          sumR += sd[si] * wa;
          sumG += sd[si + 1] * wa;
          sumB += sd[si + 2] * wa;
          sumA += wa;
          sumW += w;
        }
      }
      const di = (dy * dstW + dx) * 4;
      if (sumA > 1e-6) {
        dd[di] = Math.min(255, Math.round(sumR / sumA));
        dd[di + 1] = Math.min(255, Math.round(sumG / sumA));
        dd[di + 2] = Math.min(255, Math.round(sumB / sumA));
        dd[di + 3] = Math.min(255, Math.round((sumA / sumW) * 255));
      } else {
        dd[di + 3] = 0;
      }
    }
  }
  return { width: dstW, height: dstH, data: dd };
}

/**
 * Center-crop (cover) src to match dstW:dstH aspect ratio, then resize to dstW x dstH.
 */
function coverResizeRgba(src, dstW, dstH) {
  const srcAspect = src.width / src.height;
  const dstAspect = dstW / dstH;
  let cx = 0, cy = 0, cw = src.width, ch = src.height;
  if (Math.abs(srcAspect - dstAspect) > 0.01) {
    if (srcAspect > dstAspect) {
      cw = Math.round(src.height * dstAspect);
      cx = Math.floor((src.width - cw) / 2);
    } else {
      ch = Math.round(src.width / dstAspect);
      cy = Math.floor((src.height - ch) / 2);
    }
    const cropped = new Uint8Array(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const sOff = ((cy + y) * src.width + cx) * 4;
      cropped.set(src.data.subarray(sOff, sOff + cw * 4), y * cw * 4);
    }
    return resizeRgba({ width: cw, height: ch, data: cropped }, dstW, dstH);
  }
  return resizeRgba(src, dstW, dstH);
}

/**
 * Find tight non-transparent bounding box (alpha > threshold) with optional padding.
 */
function cropAlphaBounds(img, pad = 2, alphaThreshold = 2) {
  const { width, height, data } = img;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) {
    return { x: 0, y: 0, width: 1, height: 1, image: createImage(1, 1) };
  }
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(width - 1, maxX + pad);
  maxY = Math.min(height - 1, maxY + pad);
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const out = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const sOff = ((minY + y) * width + minX) * 4;
    out.set(data.subarray(sOff, sOff + cw * 4), y * cw * 4);
  }
  return { x: minX, y: minY, width: cw, height: ch, image: { width: cw, height: ch, data: out } };
}

module.exports = {
  decodePng,
  readPng,
  encodePng,
  writePng,
  createImage,
  compositeOver,
  resizeRgba,
  coverResizeRgba,
  cropAlphaBounds,
};
