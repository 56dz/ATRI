'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Pure Node.js decoder for KiriKiri TJS/4s0 & TJS/ns0 (.pbd) binary structured data.
 * Implements Blake2s-256 MAC key derivation, xxHash32 nonce, ChaCha+xorshift32 stream,
 * framed LZ4 block decompression (with 64 KiB sliding history), and TJS variant unpacking.
 * Reference format: lifegpc/msg-tool src/scripts/kirikiri/tjs_ns0.rs
 */

// ----- BLAKE2s-256 (RFC 7693) -----
const BLAKE2S_IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const BLAKE2S_SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

function rotr32(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

function rotl32(x, n) {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function blake2sMac256(key, msg) {
  const outlen = 32;
  const kk = key.length;
  const h = new Uint32Array(BLAKE2S_IV);
  h[0] ^= 0x01010000 ^ (kk << 8) ^ outlen;

  const block = Buffer.alloc(64);
  const v = new Uint32Array(16);
  const m = new Uint32Array(16);
  let tLo = 0;
  let tHi = 0;

  function compress(buf, isLast) {
    for (let i = 0; i < 8; i++) {
      v[i] = h[i];
      v[i + 8] = BLAKE2S_IV[i];
    }
    v[12] ^= tLo;
    v[13] ^= tHi;
    if (isLast) v[14] ^= 0xffffffff;

    for (let i = 0; i < 16; i++) {
      m[i] = buf.readUInt32LE(i * 4);
    }

    function G(a, b, c, d, x, y) {
      v[a] = (v[a] + v[b] + x) >>> 0;
      v[d] = rotr32(v[d] ^ v[a], 16);
      v[c] = (v[c] + v[d]) >>> 0;
      v[b] = rotr32(v[b] ^ v[c], 12);
      v[a] = (v[a] + v[b] + y) >>> 0;
      v[d] = rotr32(v[d] ^ v[a], 8);
      v[c] = (v[c] + v[d]) >>> 0;
      v[b] = rotr32(v[b] ^ v[c], 7);
    }

    for (let r = 0; r < 10; r++) {
      const s = BLAKE2S_SIGMA[r];
      G(0, 4, 8, 12, m[s[0]], m[s[1]]);
      G(1, 5, 9, 13, m[s[2]], m[s[3]]);
      G(2, 6, 10, 14, m[s[4]], m[s[5]]);
      G(3, 7, 11, 15, m[s[6]], m[s[7]]);
      G(0, 5, 10, 15, m[s[8]], m[s[9]]);
      G(1, 6, 11, 12, m[s[10]], m[s[11]]);
      G(2, 7, 8, 13, m[s[12]], m[s[13]]);
      G(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }

    for (let i = 0; i < 8; i++) {
      h[i] ^= v[i] ^ v[i + 8];
    }
  }

  function addCounter(n) {
    const prev = tLo;
    tLo = (tLo + n) >>> 0;
    if (tLo < prev) tHi = (tHi + 1) >>> 0;
  }

  const input = kk > 0 ? Buffer.concat([Buffer.alloc(64, 0), msg]) : msg;
  if (kk > 0) key.copy(input, 0);

  let pos = 0;
  while (input.length - pos > 64) {
    addCounter(64);
    compress(input.subarray(pos, pos + 64), false);
    pos += 64;
  }

  const rem = input.length - pos;
  block.fill(0);
  if (rem > 0) input.copy(block, 0, pos);
  addCounter(rem);
  compress(block, true);

  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32LE(h[i] >>> 0, i * 4);
  return out;
}

// ----- xxHash32 -----
function xxh32(buf, seed) {
  const P1 = 0x9e3779b1;
  const P2 = 0x85ebca77;
  const P3 = 0xc2b2ae3d;
  const P4 = 0x27d4eb2f;
  const P5 = 0x165667b1;

  let h;
  let pos = 0;
  const len = buf.length;
  if (len >= 16) {
    let v1 = (seed + P1 + P2) >>> 0;
    let v2 = (seed + P2) >>> 0;
    let v3 = seed >>> 0;
    let v4 = (seed - P1) >>> 0;
    while (pos <= len - 16) {
      v1 = Math.imul(rotl32((v1 + Math.imul(buf.readUInt32LE(pos), P2)) >>> 0, 13), P1) >>> 0;
      v2 = Math.imul(rotl32((v2 + Math.imul(buf.readUInt32LE(pos + 4), P2)) >>> 0, 13), P1) >>> 0;
      v3 = Math.imul(rotl32((v3 + Math.imul(buf.readUInt32LE(pos + 8), P2)) >>> 0, 13), P1) >>> 0;
      v4 = Math.imul(rotl32((v4 + Math.imul(buf.readUInt32LE(pos + 12), P2)) >>> 0, 13), P1) >>> 0;
      pos += 16;
    }
    h = (rotl32(v1, 1) + rotl32(v2, 7) + rotl32(v3, 12) + rotl32(v4, 18)) >>> 0;
  } else {
    h = (seed + P5) >>> 0;
  }
  h = (h + len) >>> 0;

  while (pos <= len - 4) {
    h = Math.imul(rotl32((h + Math.imul(buf.readUInt32LE(pos), P3)) >>> 0, 17), P4) >>> 0;
    pos += 4;
  }
  while (pos < len) {
    h = Math.imul(rotl32((h + Math.imul(buf[pos], P5)) >>> 0, 11), P1) >>> 0;
    pos++;
  }
  h ^= h >>> 15;
  h = Math.imul(h, P2) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, P3) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

// ----- ChaCha + xorshift32 stream cipher -----
function cryptParams(field) {
  switch (field) {
    case 1: return [8, 0x10];
    case 2: return [0x0c, 8];
    case 3: return [0x14, 4];
    case 4: return [8, 1];
    case 5: return [0x0c, 1];
    case 6: return [0x14, 1];
    default: throw new Error(`Unsupported TJS/4s0 crypt field: ${field}`);
  }
}

function chachaBlock(key, nonceLo, nonceHi, blockCounter, rounds) {
  const st = new Uint32Array(16);
  st[0] = 0x61707865;
  st[1] = 0x3320646e;
  st[2] = 0x79622d32;
  st[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) st[4 + i] = key.readUInt32LE(i * 4);
  st[12] = blockCounter >>> 0;
  st[13] = Math.floor(blockCounter / 0x100000000) >>> 0;
  st[14] = nonceLo >>> 0;
  st[15] = nonceHi >>> 0;

  const x = new Uint32Array(st);
  function qr(a, b, c, d) {
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 16);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 12);
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 8);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 7);
  }
  for (let r = rounds; r > 0; r -= 2) {
    qr(0, 4, 8, 12);
    qr(1, 5, 9, 13);
    qr(2, 6, 10, 14);
    qr(3, 7, 11, 15);
    qr(0, 5, 10, 15);
    qr(1, 6, 11, 12);
    qr(2, 7, 8, 13);
    qr(3, 4, 9, 14);
  }
  const out = new Uint32Array(16);
  for (let i = 0; i < 16; i++) out[i] = (x[i] + st[i]) >>> 0;
  return out;
}

function xorshift32(x, fallback) {
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  x >>>= 0;
  return x === 0 ? fallback : x;
}

function streamCryptDecrypt(body, seed, iv, field) {
  const [rounds, p4] = cryptParams(field);
  const seedBuf = Buffer.alloc(4);
  seedBuf.writeUInt32LE(seed >>> 0, 0);
  const key = blake2sMac256(seedBuf, iv);
  const nonceLo = xxh32(iv, seed >>> 0);
  const nonceHi = seed >>> 0;
  let fallback = (nonceHi ^ nonceLo) >>> 0;
  if (fallback === 0) fallback = seed !== 0 ? (seed >>> 0) : 0xffffffff;

  const out = Buffer.alloc(body.length);
  let produced = 0;
  let bc = 0;
  while (produced < body.length) {
    const baseWords = chachaBlock(key, nonceLo, nonceHi, bc, rounds);
    const totalWords = p4 <= 1 ? 16 : p4 * 16;
    const words = new Uint32Array(totalWords);
    words.set(baseWords, 0);
    if (p4 > 1) {
      let srcI = 0;
      let dstI = 16;
      const extra = p4 * 16 - 16;
      for (let i = 0; i < extra; i++) {
        words[dstI++] = xorshift32(words[srcI++], fallback);
      }
    }
    const ksBytes = Buffer.from(words.buffer, words.byteOffset, words.byteLength);
    const n = Math.min(ksBytes.length, body.length - produced);
    for (let i = 0; i < n; i++) {
      out[produced + i] = body[produced + i] ^ ksBytes[i];
    }
    produced += n;
    bc++;
  }
  return out;
}

// ----- LZ4 block decompressor with optional history dict -----
function lz4DecompressBlockWithDict(src, dict) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const token = src[i++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        if (i >= src.length) return null;
        b = src[i++];
        litLen += b;
      } while (b === 255);
    }
    if (i + litLen > src.length) return null;
    for (let k = 0; k < litLen; k++) out.push(src[i + k]);
    i += litLen;
    if (i >= src.length) break;

    if (i + 2 > src.length) return null;
    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    if (offset === 0) return null;

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        if (i >= src.length) return null;
        b = src[i++];
        matchLen += b;
      } while (b === 255);
    }

    const curLen = out.length;
    for (let k = 0; k < matchLen; k++) {
      const idx = curLen + k - offset;
      if (idx >= 0) {
        out.push(out[idx]);
      } else {
        const dictIdx = dict.length + idx;
        if (dictIdx < 0 || dictIdx >= dict.length) return null;
        out.push(dict[dictIdx]);
      }
    }
  }
  return Buffer.from(out);
}

function lz4StreamDecompress(data) {
  let pos = 0;
  const chunks = [];
  let totalLen = 0;
  while (pos + 2 <= data.length) {
    const n = data.readUInt16LE(pos);
    if (n === 0 || pos + 2 + n > data.length) break;
    const chunk = data.subarray(pos + 2, pos + 2 + n);

    // Build sliding dict (last 64 KiB of previous output)
    let dict = Buffer.alloc(0);
    if (totalLen > 0) {
      const all = Buffer.concat(chunks, totalLen);
      dict = all.length > 65536 ? all.subarray(all.length - 65536) : all;
    }

    const block = lz4DecompressBlockWithDict(chunk, dict) ||
      (dict.length > 0 ? lz4DecompressBlockWithDict(chunk, Buffer.alloc(0)) : null);
    if (!block) break;
    chunks.push(block);
    totalLen += block.length;
    pos += 2 + n;
  }
  if (totalLen === 0) {
    const single = lz4DecompressBlockWithDict(data, Buffer.alloc(0));
    if (single) return single;
    throw new Error(`Failed to decompress TJS/4s0 LZ4 stream (consumed=${pos}, len=${data.length})`);
  }
  return Buffer.concat(chunks, totalLen);
}

// ----- TypeByte Checkers -----
class PackinOneTypeByteChecker {
  constructor(seed) {
    this.b0 = (((seed >>> 24) & 0xff) ^ (seed & 0xff)) & 0xff;
    this.b1 = (seed >>> 8) & 0xff;
    this.b2 = (seed >>> 16) & 0xff;
  }
  step() {
    const t = (this.b0 ^ ((this.b0 << 1) & 0xff)) & 0xff;
    this.b0 = this.b1;
    this.b1 = this.b2;
    this.b2 = (this.b2 ^ (this.b2 >>> 3) ^ t ^ (t >>> 5)) & 0xff;
    return this.b2;
  }
  expect(tag) {
    return tag === 0 ? this.b2 : this.step();
  }
}

class UpstreamByteChecker {
  constructor(seed) {
    this.b0 = seed & 0xff;
    this.b1 = (seed >>> 8) & 0xff;
    this.b2 = (seed >>> 16) & 0xff;
  }
  step() {
    const a = (this.b0 ^ ((this.b0 << 1) & 0xff)) & 0xff;
    let b = a;
    b = (b >>> 2) ^ this.b2;
    b = (b >>> 3) ^ this.b2;
    b = (b ^ a) & 0xff;
    this.b0 = this.b1;
    this.b1 = this.b2;
    this.b2 = b;
    return this.b2;
  }
  expect(tag) {
    return tag === 0 ? this.b2 : this.step();
  }
}

// ----- Variant Unpacker -----
function unpackVariantStream(buf, checker) {
  let pos = 0;

  function readString() {
    const len = buf.readUInt32LE(pos);
    pos += 4;
    const byteLen = len * 2;
    const s = buf.toString('utf16le', pos, pos + byteLen);
    pos += byteLen;
    return s;
  }

  function readValue() {
    const typ = buf.readUInt16LE(pos);
    pos += 2;
    const typByte = typ & 0xff;
    const checkByte = (typ >>> 8) & 0xff;
    const expected = checker.expect(typByte);
    if (checkByte !== expected) {
      throw new Error(`TJS/ns0 check mismatch at pos ${pos - 2}: tag=0x${typByte.toString(16)}, got=0x${checkByte.toString(16)}, expected=0x${expected.toString(16)}`);
    }
    switch (typByte) {
      case 0: return null;
      case 2: return readString();
      case 4: {
        const lo = buf.readUInt32LE(pos);
        const hi = buf.readInt32LE(pos + 4);
        pos += 8;
        const val = hi * 0x100000000 + lo;
        return Number.isSafeInteger(val) ? val : BigInt(hi) * 0x100000000n + BigInt(lo);
      }
      case 5: {
        const d = buf.readDoubleLE(pos);
        pos += 8;
        return d;
      }
      case 0x81: {
        const len = buf.readUInt32LE(pos);
        pos += 4;
        const arr = new Array(len);
        for (let i = 0; i < len; i++) arr[i] = readValue();
        return arr;
      }
      case 0xc1: {
        const len = buf.readUInt32LE(pos);
        pos += 4;
        const obj = {};
        for (let i = 0; i < len; i++) {
          const k = readString();
          obj[k] = readValue();
        }
        return obj;
      }
      default:
        throw new Error(`Unsupported TJS/ns0 value tag 0x${typByte.toString(16)} at pos ${pos - 2}`);
    }
  }

  return readValue();
}

function parsePbd(buf) {
  if (buf.length < 16) throw new Error('Buffer too small for TJS/ns0/4s0');
  const magic = buf.toString('ascii', 0, 4);
  const check = buf.toString('ascii', 4, 8);
  if (magic !== 'TJS/' || (check !== '4s0\0' && check !== 'ns0\0')) {
    throw new Error(`Invalid TJS header: ${JSON.stringify(magic + check)}`);
  }
  const seed = buf.readUInt32LE(8);
  const crypt = buf.readUInt16LE(12);
  const ivLen = buf.readUInt16LE(14);
  let pos = 16;
  const iv = buf.subarray(pos, pos + ivLen);
  pos += ivLen;
  let body = buf.subarray(pos);

  if (check === '4s0\0') {
    if (crypt !== 0) body = streamCryptDecrypt(body, seed, iv, crypt);
    const plain = lz4StreamDecompress(body);
    const checker = new PackinOneTypeByteChecker(seed);
    return unpackVariantStream(plain, checker);
  } else {
    if (crypt !== 0 || ivLen !== 0) throw new Error('Encrypted TJS/ns0 not supported');
    const checker = new UpstreamByteChecker(seed);
    return unpackVariantStream(body, checker);
  }
}

function parsePbdFile(filePath) {
  return parsePbd(fs.readFileSync(filePath));
}

module.exports = { parsePbd, parsePbdFile };

if (require.main === module) {
  const input = process.argv[2];
  const output = process.argv[3];
  if (!input) {
    console.error('Usage: node pbd_parse.js <input.pbd> [output.json]');
    process.exit(1);
  }
  const data = parsePbdFile(input);
  if (output) {
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(data, null, 2), 'utf8');
    console.log(`Parsed ${input} -> ${output}`);
  } else {
    console.log(JSON.stringify(data, null, 2).slice(0, 3000));
  }
}
