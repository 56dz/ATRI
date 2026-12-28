#!/usr/bin/env node
'use strict';

/**
 * Pure Node.js AJPM / AlphaMovie (AMV) decoder.
 * Ported from xmoezzz/amv_decoder (amv.rs, bit.rs, huffman.rs, idct.rs, decoder.rs).
 *
 * Usage:
 *   node amv_decode.js <input.amv> <out_dir> [max_frames] [--format rgba|ppm|png-info] [--stdout-rgba]
 *
 * If --stdout-rgba is passed, writes raw RGBA frames (width*height*4 bytes each) to stdout
 * and logs progress/diagnostics to stderr (ideal for piping directly into ffmpeg!).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MAGIC_AJPM = 0x4D504A41;

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

// --- Huffman table with 9-bit fast lookup + canonical fallback ---
class HuffmanTable {
  constructor(bits, values) {
    this.firstCode = new Int32Array(17);
    this.count = new Int32Array(17);
    this.firstSymbol = new Int32Array(17);
    this.maxCode = new Int32Array(17);
    this.symbols = Uint8Array.from(values);

    let total = 0;
    for (let i = 0; i < 16; i++) {
      this.count[i + 1] = bits[i];
      total += bits[i];
    }
    if (total !== values.length) {
      throw new Error(`huffman table mismatch: ${total} != ${values.length}`);
    }

    let code = 0;
    let symIdx = 0;
    for (let len = 1; len <= 16; len++) {
      this.firstCode[len] = code;
      this.firstSymbol[len] = symIdx;
      const cnt = this.count[len];
      this.maxCode[len] = cnt > 0 ? code + cnt - 1 : -1;
      symIdx += cnt;
      code = (code + cnt) << 1;
    }

    // Build 9-bit fast lookup table: (sym << 5) | len, or -1 if code > 9 bits.
    this.fast = new Int32Array(512).fill(-1);
    for (let len = 1; len <= 9; len++) {
      const cnt = this.count[len];
      const fc = this.firstCode[len];
      const fsIdx = this.firstSymbol[len];
      const shift = 9 - len;
      const span = 1 << shift;
      for (let i = 0; i < cnt; i++) {
        const sym = this.symbols[fsIdx + i];
        const base = (fc + i) << shift;
        const packed = (sym << 5) | len;
        for (let j = 0; j < span; j++) {
          this.fast[base + j] = packed;
        }
      }
    }
  }

  decodeSymbol(br) {
    const peek = br.peekBits9();
    if (peek >= 0) {
      const entry = this.fast[peek];
      if (entry !== -1) {
        br.skipBits(entry & 31);
        return entry >> 5;
      }
    }
    let code = 0;
    for (let len = 1; len <= 16; len++) {
      code = (code << 1) | br.readBit();
      const cnt = this.count[len];
      if (cnt === 0) continue;
      const first = this.firstCode[len];
      if (code >= first && code < first + cnt) {
        return this.symbols[this.firstSymbol[len] + (code - first)];
      }
    }
    throw new Error(`invalid huffman code at byte=${br.bytePos} bit=${br.bitPos} code=0x${code.toString(16)}`);
  }
}

function makeStdTables() {
  // Annex K.3 ISO/IEC 10918-1
  const dcLuma = new HuffmanTable(
    [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  );
  const acLuma = new HuffmanTable(
    [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
    [
      0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51,
      0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1,
      0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18,
      0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39,
      0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57,
      0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75,
      0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92,
      0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
      0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
      0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8,
      0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2,
      0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
    ]
  );
  const dcChroma = new HuffmanTable(
    [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  );
  const acChroma = new HuffmanTable(
    [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
    [
      0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07,
      0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09,
      0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25,
      0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38,
      0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56,
      0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74,
      0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
      0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
      0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba,
      0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6,
      0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2,
      0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
    ]
  );
  return { dcLuma, acLuma, dcChroma, acChroma };
}

class BitReader {
  constructor(data, offset, len) {
    this.data = data;
    this.start = offset;
    this.end = offset + len;
    this.bytePos = offset;
    this.bitBuf = 0; // MSB-aligned in 32-bit unsigned? We keep bitsLeft low bits.
    this.bitsLeft = 0;
  }

  fill() {
    while (this.bitsLeft <= 24 && this.bytePos < this.end) {
      this.bitBuf = ((this.bitBuf << 8) | this.data[this.bytePos++]) >>> 0;
      this.bitsLeft += 8;
    }
  }

  peekBits9() {
    if (this.bitsLeft < 9) this.fill();
    if (this.bitsLeft < 9) return -1;
    return (this.bitBuf >>> (this.bitsLeft - 9)) & 0x1FF;
  }

  skipBits(n) {
    this.bitsLeft -= n;
  }

  readBit() {
    if (this.bitsLeft === 0) {
      this.fill();
      if (this.bitsLeft === 0) throw new Error('bitstream underrun');
    }
    this.bitsLeft -= 1;
    return (this.bitBuf >>> this.bitsLeft) & 1;
  }

  readBits(n) {
    if (n === 0) return 0;
    if (this.bitsLeft < n) this.fill();
    if (this.bitsLeft < n) throw new Error(`bitstream underrun need ${n} have ${this.bitsLeft}`);
    this.bitsLeft -= n;
    return (this.bitBuf >>> this.bitsLeft) & ((1 << n) - 1);
  }

  readJpegSigned(n) {
    if (n === 0) return 0;
    const raw = this.readBits(n);
    const half = 1 << (n - 1);
    return raw < half ? raw - ((1 << n) - 1) : raw;
  }
}

// Precompute separable 1D cosine matrix (8x8): C[x * 8 + u] = cu * cos((2x+1)*u*PI/16)
const COS = new Float64Array(64);
for (let x = 0; x < 8; x++) {
  for (let u = 0; u < 8; u++) {
    const cu = u === 0 ? Math.SQRT1_2 : 1.0;
    COS[x * 8 + u] = cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16.0);
  }
}

const _tmp = new Float64Array(64);
function idct8x8(deq, outPx) {
  // 1D along rows (u -> x)
  for (let v = 0; v < 8; v++) {
    const row = v * 8;
    const c0 = deq[row], c1 = deq[row + 1], c2 = deq[row + 2], c3 = deq[row + 3];
    const c4 = deq[row + 4], c5 = deq[row + 5], c6 = deq[row + 6], c7 = deq[row + 7];
    if ((c1 | c2 | c3 | c4 | c5 | c6 | c7) === 0) {
      const val = c0 * 0.7071067811865475;
      _tmp[row] = val; _tmp[row + 1] = val; _tmp[row + 2] = val; _tmp[row + 3] = val;
      _tmp[row + 4] = val; _tmp[row + 5] = val; _tmp[row + 6] = val; _tmp[row + 7] = val;
    } else {
      for (let x = 0; x < 8; x++) {
        const k = x * 8;
        _tmp[row + x] =
          c0 * COS[k] + c1 * COS[k + 1] + c2 * COS[k + 2] + c3 * COS[k + 3] +
          c4 * COS[k + 4] + c5 * COS[k + 5] + c6 * COS[k + 6] + c7 * COS[k + 7];
      }
    }
  }
  // 1D along cols (v -> y)
  for (let x = 0; x < 8; x++) {
    const t0 = _tmp[x], t1 = _tmp[8 + x], t2 = _tmp[16 + x], t3 = _tmp[24 + x];
    const t4 = _tmp[32 + x], t5 = _tmp[40 + x], t6 = _tmp[48 + x], t7 = _tmp[56 + x];
    for (let y = 0; y < 8; y++) {
      const k = y * 8;
      const sum =
        t0 * COS[k] + t1 * COS[k + 1] + t2 * COS[k + 2] + t3 * COS[k + 3] +
        t4 * COS[k + 4] + t5 * COS[k + 5] + t6 * COS[k + 6] + t7 * COS[k + 7];
      let v = Math.round(sum * 0.25) + 128;
      if (v < 0) v = 0; else if (v > 255) v = 255;
      outPx[y * 8 + x] = v;
    }
  }
}

const _coeff = new Int32Array(64);
const _deq = new Int32Array(64);

function decodeBlock(br, dcHuf, acHuf, predRef, q, qscale, outPx) {
  _coeff.fill(0);
  const s = dcHuf.decodeSymbol(br);
  const diff = br.readJpegSigned(s);
  predRef.v += diff;
  _coeff[0] = predRef.v;

  let k = 1;
  let sawAc = false;
  while (k < 64) {
    const sym = acHuf.decodeSymbol(br);
    if (sym === 0x00) break;
    if (sym === 0xF0) { k += 16; continue; }
    k += (sym >> 4);
    if (k >= 64) break;
    const v = br.readJpegSigned(sym & 0x0F);
    _coeff[ZIGZAG[k]] = v;
    sawAc = true;
    k++;
  }

  if (!sawAc) {
    const dc = _coeff[0] * q[0] * qscale;
    let v = (dc >= 0 ? (dc + 4) >> 3 : -((-dc + 4) >> 3)) + 128;
    if (v < 0) v = 0; else if (v > 255) v = 255;
    outPx.fill(v);
    return;
  }

  for (let i = 0; i < 64; i++) {
    _deq[i] = _coeff[i] * q[i] * qscale;
  }
  idct8x8(_deq, outPx);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error('Usage: node amv_decode.js <input.amv> <out_dir_or_-> [max_frames] [--stdout-rgba] [--sep-pred] [--qscale N] [--dump-ppm] [--save-list 0,10,50,90]');
    process.exit(1);
  }
  const inputPath = args[0];
  const outDir = args[1];
  let maxFramesArg = null;
  let qscale = 1;
  let saveList = null;
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--qscale') { qscale = parseFloat(args[++i]); continue; }
    if (args[i] === '--save-list') { saveList = new Set(args[++i].split(',').map(Number)); continue; }
    if (/^\d+$/.test(args[i])) maxFramesArg = args[i];
  }
  const stdoutRgba = args.includes('--stdout-rgba');
  const sepPred = args.includes('--sep-pred');
  const dumpPpm = args.includes('--dump-ppm');
  const swapChroma = args.includes('--swap-chroma');
  const qZigzag = args.includes('--q-zigzag');

  const t0 = Date.now();
  const buf = fs.readFileSync(inputPath);
  const magic = buf.readUInt32LE(0);
  if (magic !== MAGIC_AJPM) throw new Error(`Bad magic: 0x${magic.toString(16)}`);
  const headerSize = buf.readUInt32LE(12);
  const frameCount = buf.readUInt32LE(20);
  const fpsNum = buf.readUInt32LE(24);
  const fpsDen = buf.readUInt32LE(28);
  const width = buf.readUInt16LE(32);
  const height = buf.readUInt16LE(34);
  const attr = buf[36];
  const mode = (attr & 1) ? 'B' : ((attr & 2) ? 'A' : '?');
  if (mode === '?') throw new Error(`Invalid attr: 0x${attr.toString(16)}`);

  const unzz = (raw) => {
    const out = new Uint8Array(64);
    for (let k = 0; k < 64; k++) out[ZIGZAG[k]] = raw[k];
    return out;
  };
  const q0Raw = new Uint8Array(buf.buffer, buf.byteOffset + 40, 64);
  const q1Raw = new Uint8Array(buf.buffer, buf.byteOffset + 104, 64);
  const q2Raw = mode === 'B' ? new Uint8Array(buf.buffer, buf.byteOffset + 168, 64) : null;
  const q0 = qZigzag ? unzz(q0Raw) : q0Raw;
  const q1 = qZigzag ? unzz(q1Raw) : q1Raw;
  const q2 = q2Raw ? (qZigzag ? unzz(q2Raw) : q2Raw) : null;

  const maxFrames = maxFramesArg ? Math.min(parseInt(maxFramesArg, 10), frameCount) : frameCount;
  console.error(`[amv] ${width}x${height} mode=${mode} attr=0x${attr.toString(16)} frames=${frameCount} (decode ${maxFrames}) fps=${fpsDen}/${fpsNum} qscale=${qscale} sepPred=${sepPred} swapChroma=${swapChroma}`);

  const huf = makeStdTables();
  const rgba = new Uint8Array(width * height * 4);
  const cbPx = new Uint8Array(64);
  const crPx = new Uint8Array(64);
  const yPx = [new Uint8Array(64), new Uint8Array(64), new Uint8Array(64), new Uint8Array(64)];
  const aPx = [new Uint8Array(64), new Uint8Array(64), new Uint8Array(64), new Uint8Array(64)];
  const stride = width * 4;

  if (!stdoutRgba) fs.mkdirSync(outDir, { recursive: true });

  let off = headerSize;
  for (let fi = 0; fi < maxFrames; fi++) {
    const tag = buf.toString('ascii', off, off + 4);
    const chunkSize = buf.readUInt32LE(off + 4);
    if (tag !== 'FRAM') throw new Error(`Expected FRAM at frame ${fi} off=${off}, got ${tag}`);

    let x0, y0, rw, rh, payloadOff, payloadLen, alphaBuf = null, hasAlpha = false;
    if (mode === 'A') {
      x0 = buf.readInt16LE(off + 12);
      y0 = buf.readInt16LE(off + 14);
      rw = buf.readUInt16LE(off + 16);
      rh = buf.readUInt16LE(off + 18);
      const seg0Len = buf.readUInt32LE(off + 20);
      const seg0 = buf.subarray(off + 24, off + 24 + seg0Len);
      alphaBuf = zlib.inflateSync(seg0);
      payloadOff = off + 24 + seg0Len;
      payloadLen = (chunkSize - 16) - seg0Len;
    } else {
      x0 = buf.readInt16LE(off + 12);
      y0 = buf.readInt16LE(off + 14);
      rw = buf.readUInt16LE(off + 16);
      rh = buf.readUInt16LE(off + 18);
      payloadOff = off + 20;
      payloadLen = chunkSize - 12;
      hasAlpha = true;
    }

    const br = new BitReader(buf, payloadOff, payloadLen);
    const predCb = { v: 0 };
    const predCr = sepPred ? { v: 0 } : predCb;
    const predY = { v: 0 };
    const predA = sepPred ? { v: 0 } : predY;

    const mbW = rw >> 4;
    const mbH = rh >> 4;

    let err = null;
    try {
      for (let my = 0; my < mbH; my++) {
        for (let mx = 0; mx < mbW; mx++) {
          decodeBlock(br, huf.dcChroma, huf.acChroma, predCb, q1, qscale, swapChroma ? crPx : cbPx);
          decodeBlock(br, huf.dcChroma, huf.acChroma, predCr, q1, qscale, swapChroma ? cbPx : crPx);
          decodeBlock(br, huf.dcLuma, huf.acLuma, predY, q0, qscale, yPx[0]);
          decodeBlock(br, huf.dcLuma, huf.acLuma, predY, q0, qscale, yPx[1]);
          decodeBlock(br, huf.dcLuma, huf.acLuma, predY, q0, qscale, yPx[2]);
          decodeBlock(br, huf.dcLuma, huf.acLuma, predY, q0, qscale, yPx[3]);
          if (hasAlpha) {
            decodeBlock(br, huf.dcLuma, huf.acLuma, predA, q2, qscale, aPx[0]);
            decodeBlock(br, huf.dcLuma, huf.acLuma, predA, q2, qscale, aPx[1]);
            decodeBlock(br, huf.dcLuma, huf.acLuma, predA, q2, qscale, aPx[2]);
            decodeBlock(br, huf.dcLuma, huf.acLuma, predA, q2, qscale, aPx[3]);
          }

          const baseX = x0 + (mx << 4);
          const baseY = y0 + (my << 4);
          if (baseX >= width || baseY >= height || baseX + 16 <= 0 || baseY + 16 <= 0) continue;

          for (let dy = 0; dy < 16; dy++) {
            const py = baseY + dy;
            if (py < 0 || py >= height) continue;
            const rowOff = py * stride;
            const aRowOff = py * rw;
            const yy = dy & 7;
            const cv = (dy >> 1) * 8;
            const yHi = dy >= 8 ? 2 : 0;
            for (let dx = 0; dx < 16; dx++) {
              const px = baseX + dx;
              if (px < 0 || px >= width) continue;
              const yb = yHi + (dx >= 8 ? 1 : 0);
              const yIdx = yy * 8 + (dx & 7);
              const yv = yPx[yb][yIdx];
              const cIdx = cv + (dx >> 1);
              const cbf = cbPx[cIdx] - 128;
              const crf = crPx[cIdx] - 128;
              let r = Math.round(yv + 1.402 * crf);
              let g = Math.round(yv - 0.344136 * cbf - 0.714136 * crf);
              let b = Math.round(yv + 1.772 * cbf);
              if (r < 0) r = 0; else if (r > 255) r = 255;
              if (g < 0) g = 0; else if (g > 255) g = 255;
              if (b < 0) b = 0; else if (b > 255) b = 255;
              const a = hasAlpha ? aPx[yb][yIdx] : (alphaBuf ? alphaBuf[aRowOff + (px - x0)] : 255);
              const o = rowOff + px * 4;
              rgba[o] = r;
              rgba[o + 1] = g;
              rgba[o + 2] = b;
              rgba[o + 3] = a;
            }
          }
        }
      }
    } catch (e) {
      err = e;
      console.error(`[amv] frame ${fi} decode error: ${e.message} (consumed ${br.bytePos - payloadOff}/${payloadLen} bytes)`);
    }

    if (fi === 0 || fi === maxFrames - 1 || fi % 25 === 0 || err) {
      const remBytes = (payloadOff + payloadLen) - br.bytePos + (br.bitsLeft >> 3);
      console.error(`[amv] frame ${fi}/${maxFrames}: rect=(${x0},${y0},${rw}x${rh}) payload=${payloadLen} remBytes=${remBytes}`);
    }

    const shouldSave = !saveList || saveList.has(fi);
    if (stdoutRgba) {
      if (shouldSave) process.stdout.write(rgba);
    } else if (shouldSave && dumpPpm) {
      const ppmPath = path.join(outDir, `frame_${String(fi).padStart(4, '0')}.ppm`);
      const hdr = Buffer.from(`P6\n${width} ${height}\n255\n`);
      const rgb = Buffer.allocUnsafe(width * height * 3);
      for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        rgb[j] = rgba[i];
        rgb[j + 1] = rgba[i + 1];
        rgb[j + 2] = rgba[i + 2];
      }
      fs.writeFileSync(ppmPath, Buffer.concat([hdr, rgb]));
    } else if (shouldSave) {
      fs.writeFileSync(path.join(outDir, `frame_${String(fi).padStart(4, '0')}.rgba`), rgba);
    }

    if (err) break;
    off += 8 + chunkSize;
  }

  console.error(`[amv] done in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
}

main();
