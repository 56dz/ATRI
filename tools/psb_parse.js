'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Pure Node.js PSB v2/v3 parser (M2 PSB format, e.g., Krkr / E-mote .scn files).
 * Supports header, names trie, strings, chunks/resources, and all standard value types:
 * null, bool, int (0..8 bytes), float/double, string, resource, int-array, list, object.
 */

function readUIntLE(buf, pos, len) {
  let v = 0;
  for (let i = 0; i < len; i++) {
    v += buf[pos + i] * Math.pow(256, i);
  }
  return v;
}

function readIntLE(buf, pos, len) {
  if (len === 0) return 0;
  if (len <= 4) {
    let v = 0;
    for (let i = 0; i < len; i++) {
      v |= buf[pos + i] << (i * 8);
    }
    // Sign-extend if len < 4
    const shift = (4 - len) * 8;
    return (v << shift) >> shift;
  }
  if (len <= 6) {
    let v = 0;
    for (let i = 0; i < len; i++) {
      v += buf[pos + i] * Math.pow(256, i);
    }
    const signBit = Math.pow(2, len * 8 - 1);
    if (v >= signBit) v -= Math.pow(2, len * 8);
    return v;
  }
  // 7 or 8 bytes: use BigInt, convert to Number if safe
  let v = 0n;
  for (let i = 0; i < len; i++) {
    v |= BigInt(buf[pos + i]) << BigInt(i * 8);
  }
  const signBit = 1n << BigInt(len * 8 - 1);
  if (v >= signBit) v -= 1n << BigInt(len * 8);
  const asNum = Number(v);
  return Number.isSafeInteger(asNum) ? asNum : v.toString();
}

function readCompactIntArray(buf, pos) {
  const countTag = buf[pos++];
  const countLen = countTag - 0x0c;
  if (countLen < 0 || countLen > 8) {
    throw new Error(`Invalid compact array count tag 0x${countTag.toString(16)} at offset ${pos - 1}`);
  }
  const count = countLen === 0 ? 0 : readUIntLE(buf, pos, countLen);
  pos += countLen;

  const elemTag = buf[pos++];
  const elemLen = elemTag - 0x0c;
  if (elemLen < 0 || elemLen > 8) {
    throw new Error(`Invalid compact array element tag 0x${elemTag.toString(16)} at offset ${pos - 1}`);
  }

  const values = new Array(count);
  for (let i = 0; i < count; i++) {
    values[i] = elemLen === 0 ? 0 : readUIntLE(buf, pos, elemLen);
    pos += elemLen;
  }
  return { values, next: pos };
}

function readCString(buf, pos) {
  let end = pos;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.toString('utf8', pos, end);
}

function parsePsb(buf, options = {}) {
  if (buf.length < 0x28) {
    throw new Error('Buffer too small to be a PSB file');
  }
  const magic = buf.toString('ascii', 0, 4);
  if (magic !== 'PSB\0') {
    throw new Error(`Invalid PSB magic: ${JSON.stringify(magic)}`);
  }

  const version = buf.readUInt16LE(0x04);
  const encrypt = buf.readUInt16LE(0x06);
  const headerLength = buf.readUInt32LE(0x08);
  const offsetNames = buf.readUInt32LE(0x0c);
  const offsetStrings = buf.readUInt32LE(0x10);
  const offsetStringsData = buf.readUInt32LE(0x14);
  const offsetChunkOffsets = buf.readUInt32LE(0x18);
  const offsetChunkLengths = buf.readUInt32LE(0x1c);
  const offsetChunkData = buf.readUInt32LE(0x20);
  const offsetEntries = buf.readUInt32LE(0x24);
  const checksum = version >= 3 ? buf.readUInt32LE(0x28) : 0;

  if (encrypt !== 0) {
    throw new Error(`PSB encryption flag is non-zero (${encrypt}); decrypt first`);
  }

  const header = {
    magic: 'PSB',
    version,
    encrypt,
    headerLength,
    offsetNames,
    offsetStrings,
    offsetStringsData,
    offsetChunkOffsets,
    offsetChunkLengths,
    offsetChunkData,
    offsetEntries,
    checksum,
  };

  // Decode names trie (3 compact integer arrays)
  const nameOffsetsRes = readCompactIntArray(buf, offsetNames);
  const nameTreeRes = readCompactIntArray(buf, nameOffsetsRes.next);
  const nameIndexesRes = readCompactIntArray(buf, nameTreeRes.next);
  const nameOffsets = nameOffsetsRes.values;
  const nameTree = nameTreeRes.values;
  const nameIndexes = nameIndexesRes.values;

  const names = new Array(nameIndexes.length);
  for (let i = 0; i < nameIndexes.length; i++) {
    const bytes = [];
    let node = nameIndexes[i];
    let parent = nameTree[node];
    while (node !== 0) {
      const ch = node - nameOffsets[parent];
      bytes.push(ch);
      node = parent;
      parent = nameTree[node];
    }
    bytes.reverse();
    // Strip trailing NUL if present
    if (bytes.length > 0 && bytes[bytes.length - 1] === 0) bytes.pop();
    names[i] = Buffer.from(bytes).toString('utf8');
  }

  // Decode strings
  const stringOffsets = readCompactIntArray(buf, offsetStrings).values;
  const strings = new Array(stringOffsets.length);
  for (let i = 0; i < stringOffsets.length; i++) {
    strings[i] = readCString(buf, offsetStringsData + stringOffsets[i]);
  }

  // Decode chunks (resources)
  const chunkOffsets = readCompactIntArray(buf, offsetChunkOffsets).values;
  const chunkLengths = readCompactIntArray(buf, offsetChunkLengths).values;
  const chunks = new Array(chunkOffsets.length);
  for (let i = 0; i < chunkOffsets.length; i++) {
    const start = offsetChunkData + chunkOffsets[i];
    const len = chunkLengths[i];
    chunks[i] = {
      index: i,
      offset: chunkOffsets[i],
      length: len,
      data: options.includeChunkBuffers ? buf.subarray(start, start + len) : undefined,
    };
  }

  const tagCounts = {};
  function readValue(pos) {
    const tag = buf[pos++];
    tagCounts[tag] = (tagCounts[tag] || 0) + 1;

    switch (tag) {
      case 0x01:
        return null;
      case 0x02:
        return true;
      case 0x03:
        return false;

      // Signed integers (0..8 bytes LE)
      case 0x04: return 0;
      case 0x05: return readIntLE(buf, pos, 1);
      case 0x06: return readIntLE(buf, pos, 2);
      case 0x07: return readIntLE(buf, pos, 3);
      case 0x08: return readIntLE(buf, pos, 4);
      case 0x09: return readIntLE(buf, pos, 5);
      case 0x0a: return readIntLE(buf, pos, 6);
      case 0x0b: return readIntLE(buf, pos, 7);
      case 0x0c: return readIntLE(buf, pos, 8);

      // Compact integer array (rarely directly as a value, handle cleanly)
      case 0x0d:
      case 0x0e:
      case 0x0f:
      case 0x10: {
        return readCompactIntArray(buf, pos - 1).values;
      }

      // 0x11..0x14: Integer / Object-key style raw uint (rare; seen in some PSB variants)
      case 0x11: return readUIntLE(buf, pos, 1);
      case 0x12: return readUIntLE(buf, pos, 2);
      case 0x13: return readUIntLE(buf, pos, 3);
      case 0x14: return readUIntLE(buf, pos, 4);

      // Strings (1..4 byte index)
      case 0x15: return strings[readUIntLE(buf, pos, 1)];
      case 0x16: return strings[readUIntLE(buf, pos, 2)];
      case 0x17: return strings[readUIntLE(buf, pos, 3)];
      case 0x18: return strings[readUIntLE(buf, pos, 4)];

      // Resources / chunks (1..4 byte index)
      case 0x19: return { __resource: readUIntLE(buf, pos, 1) };
      case 0x1a: return { __resource: readUIntLE(buf, pos, 2) };
      case 0x1b: return { __resource: readUIntLE(buf, pos, 3) };
      case 0x1c: return { __resource: readUIntLE(buf, pos, 4) };

      // Floating point
      case 0x1d: return 0.0;
      case 0x1e: return buf.readFloatLE(pos);
      case 0x1f: return buf.readDoubleLE(pos);

      // List (Array)
      case 0x20: {
        const offsetsRes = readCompactIntArray(buf, pos);
        const offsets = offsetsRes.values;
        const dataStart = offsetsRes.next;
        const arr = new Array(offsets.length);
        for (let i = 0; i < offsets.length; i++) {
          arr[i] = readValue(dataStart + offsets[i]);
        }
        return arr;
      }

      // Object (Dictionary)
      case 0x21: {
        const keysRes = readCompactIntArray(buf, pos);
        const offsetsRes = readCompactIntArray(buf, keysRes.next);
        const keys = keysRes.values;
        const offsets = offsetsRes.values;
        const dataStart = offsetsRes.next;
        const obj = {};
        for (let i = 0; i < keys.length; i++) {
          const key = names[keys[i]];
          obj[key] = readValue(dataStart + offsets[i]);
        }
        return obj;
      }

      // Extra resource (PSB v4)
      case 0x22: return { __extraResource: readUIntLE(buf, pos, 1) };
      case 0x23: return { __extraResource: readUIntLE(buf, pos, 2) };
      case 0x24: return { __extraResource: readUIntLE(buf, pos, 3) };
      case 0x25: return { __extraResource: readUIntLE(buf, pos, 4) };

      default:
        throw new Error(`Unknown PSB value tag 0x${tag.toString(16)} at offset ${pos - 1}`);
    }
  }

  const root = readValue(offsetEntries);
  return {
    header,
    names,
    stringCount: strings.length,
    chunkCount: chunks.length,
    chunks,
    tagCounts,
    root,
  };
}

function parsePsbFile(filePath, options) {
  const buf = fs.readFileSync(filePath);
  return parsePsb(buf, options);
}

module.exports = { parsePsb, parsePsbFile };

if (require.main === module) {
  const input = process.argv[2];
  const output = process.argv[3];
  if (!input) {
    console.error('Usage: node psb_parse.js <input.psb|input.scn> [output.json]');
    process.exit(1);
  }
  const res = parsePsbFile(input);
  if (output) {
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(res.root, null, 2), 'utf8');
    console.log(`Parsed ${input} -> ${output}`);
  } else {
    console.log('Header:', res.header);
    console.log('Names (' + res.names.length + '):', res.names);
    console.log('Strings:', res.stringCount, 'Chunks:', res.chunkCount);
    console.log('Root keys:', Object.keys(res.root));
    console.log('Tag counts:', Object.fromEntries(Object.entries(res.tagCounts).map(([k, v]) => ['0x' + Number(k).toString(16), v])));
  }
}
