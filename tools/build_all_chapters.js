'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { parsePsbFile } = require('./psb_parse.js');
const { parsePbdFile } = require('./pbd_parse.js');
const png = require('./png_util.js');

const ROOT = path.resolve(__dirname, '..');
const STEAM_DIR = 'D:\\Program Files\\Steam\\steamapps\\common\\ATRI -My Dear Moments-';
const GARBRO = path.join(ROOT, 'tools', 'GARbro', 'GARbro.Console.exe');
const IMG_CONVERT = path.join(ROOT, 'tools', 'GARbro', 'Image.Convert.exe');
const LIST_DIR = path.join(ROOT, 'raw_test', 'lists');
const SCN_DIR = path.join(ROOT, 'raw_test', 'all_scn');
const TMP_DIR = path.join(ROOT, 'raw_test', 'build_full_tmp');
const OUT_DIR = path.join(ROOT, 'dist_assets', 'full');

const SHARED_DIR = path.join(OUT_DIR, 'shared');
const BG_DIR = path.join(SHARED_DIR, 'bg');
const FG_DIR = path.join(SHARED_DIR, 'fg');
const BGM_DIR = path.join(SHARED_DIR, 'bgm');
const SE_DIR = path.join(SHARED_DIR, 'se');
const VIDEO_DIR = path.join(SHARED_DIR, 'video');
const CHAPTERS_DIR = path.join(OUT_DIR, 'chapters');

const VIEW_W = 472;
const VIEW_H = 266;
const PC_W = 1280;
const PC_H = 720;
const SCALE = VIEW_W / PC_W; // 0.36875
const SCALE_Y = VIEW_H / PC_H; // 0.369444
const BG_MAX_DIM = 2048;
const BG_MAX_PIXELS = 2400000;

// FG perspective & framing (verified against 7 PC 1280x720 screenshots:
// b101 #33 tcat, #59 tnat, #63 tmin, #360 tcat+tmin, b102 #103 tatr feet, b111 #34 tatr standing):
// - Effective PC/_s base scale is 1.580 (measured across tcat #360, tmin #360, tatr #103, tatr #34).
// - KiriKiri EX world perspective uses K = 100: posScale = 100 / (100 + zpos).
// - Horizontal placement adds .stand leveloffset[level][0] interpolated across levels [50,100,150,200,250]
//   (fixes tatr01 +103/+137 PC px and tatr02 -41..-225 PC px offsets; b111 #34 exact to 1.1 PC px).
// - Vertical framing accounts for per-character transparent canvas margin (srcCanvas.height - crop.height):
//     headTopPc = (FG_HEAD_TOP_BASE_PC - FG_HEAD_TOP_SLOPE_PC * effScale) - FG_PAD_SHIFT_COEF * padTot * sToPc - pcY * posScale
//   RMSE across all 7 PC screenshots: 12.5 PC px (4.6 X6 Pro px), fixing b102 #103 feet & b111 #34 standing.
const FG_BASE_M_OVER_S = 1.580;
const FG_Z_FOCAL = 100;
const FG_FEET_BELOW_PC = 915;
const FG_HEAD_TOP_BASE_PC = 151.6;
const FG_HEAD_TOP_SLOPE_PC = 20.7;
const FG_PAD_SHIFT_COEF = 0.240;
const FG_LEVELS = [50, 100, 150, 200, 250];

function interpLevelOffsetX(sp, levelPct) {
  const lo = sp && sp.leveloffset;
  if (!Array.isArray(lo) || lo.length < 5) return 0;
  if (levelPct <= FG_LEVELS[0]) return lo[0][0] || 0;
  if (levelPct >= FG_LEVELS[4]) return lo[4][0] || 0;
  for (let i = 0; i < 4; i++) {
    if (levelPct >= FG_LEVELS[i] && levelPct <= FG_LEVELS[i + 1]) {
      const t = (levelPct - FG_LEVELS[i]) / (FG_LEVELS[i + 1] - FG_LEVELS[i]);
      const x0 = lo[i][0] || 0;
      const x1 = lo[i + 1][0] || 0;
      return x0 + (x1 - x0) * t;
    }
  }
  return 0;
}

const SKIP_VIDEO = process.argv.includes('--skip-video');
const SCRIPTS_ONLY = process.argv.includes('--scripts-only');
const REBAKE_FG = process.argv.includes('--rebake-fg');
const SKIP_BG = SCRIPTS_ONLY || REBAKE_FG;
const SKIP_AUDIO = SCRIPTS_ONLY || REBAKE_FG;
const SKIP_FG_BAKE = SCRIPTS_ONLY;

const TRANSFORM_PROP_MAP = {
  xpos: 'x',
  ypos: 'y',
  zoomx: 'zoomX',
  zoomy: 'zoomY',
  opacity: 'opacity',
  visvalue: 'opacity',
  rotate: 'rotate',
};

function computeTargetSize(origW, origH) {
  const scaledW = origW * SCALE;
  const scaledH = origH * SCALE;
  let cap = 1;
  const maxSide = Math.max(scaledW, scaledH);
  if (maxSide > BG_MAX_DIM) {
    cap = Math.min(cap, BG_MAX_DIM / maxSide);
  }
  if (scaledW * scaledH * cap * cap > BG_MAX_PIXELS) {
    cap = Math.min(cap, Math.sqrt(BG_MAX_PIXELS / (scaledW * scaledH)));
  }
  return {
    w: Math.max(1, Math.round(scaledW * cap)),
    h: Math.max(1, Math.round(scaledH * cap)),
  };
}

function getImageDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  // PNG
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // JPEG
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 3 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (i + 8 < buf.length && (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return null;
}

function toFiniteNumber(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

function normalizeAccel(raw) {
  if (raw === undefined || raw === null || raw === '') return 'acdec';
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw).trim();
  if (s === 'cost') return 'const';
  if (s === 'decel') return -1;
  if (s === 'accel') return 1;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function extractLayerTransform(actionArr) {
  const staticProps = {};
  const anims = [];
  if (!Array.isArray(actionArr)) return { staticProps, anims, hasAny: false };

  const lastStaticRaw = {};
  for (const item of actionArr) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const key = item[0];
    const outProp = TRANSFORM_PROP_MAP[key];
    if (!outProp) continue;

    const val = item[1];
    const num = toFiniteNumber(val);
    if (num !== undefined) {
      lastStaticRaw[key] = num;
      if (key === 'opacity') {
        staticProps.opacity = Number((Math.max(0, Math.min(255, num)) / 255).toFixed(3));
      } else if (key === 'visvalue') {
        staticProps.opacity = Number((Math.max(0, Math.min(100, num)) / 100).toFixed(3));
      } else {
        staticProps[outProp] = Number(num.toFixed(3));
      }
      continue;
    }

    if (Array.isArray(val)) {
      let accumDelay = 0;
      let prevEnd = lastStaticRaw[key];
      const fmt = v => {
        if (key === 'opacity') return Number((Math.max(0, Math.min(255, v)) / 255).toFixed(3));
        if (key === 'visvalue') return Number((Math.max(0, Math.min(100, v)) / 100).toFixed(3));
        return Number(v.toFixed(3));
      };
      for (const seg of val) {
        if (!seg || typeof seg !== 'object') continue;
        if (seg.handler === 'wait') {
          accumDelay += toFiniteNumber(seg.time) || 0;
          continue;
        }
        if (seg.handler === 'MoveAction') {
          const endRaw = toFiniteNumber(seg.value);
          if (endRaw === undefined) continue;
          const startRawExplicit = toFiniteNumber(seg.start);
          const startRaw = startRawExplicit !== undefined ? startRawExplicit : prevEnd;
          const time = Math.max(0, Math.round(toFiniteNumber(seg.time) || 0));
          const delay = Math.max(0, Math.round((toFiniteNumber(seg.delay) || 0) + accumDelay));
          accumDelay = delay + time;
          prevEnd = endRaw;
          anims.push({
            prop: outProp,
            type: 'move',
            start: startRaw !== undefined ? fmt(startRaw) : null,
            end: fmt(endRaw),
            time,
            delay,
            accel: normalizeAccel(seg.accel),
          });
        } else if (seg.handler === 'SinAction' || seg.handler === 'CosAction') {
          const ampRaw = toFiniteNumber(seg.vibration);
          if (ampRaw === undefined || ampRaw === 0) continue;
          const cycle = Math.max(16, Math.round(toFiniteNumber(seg.cycle) || 200));
          const time = Math.max(0, Math.round(toFiniteNumber(seg.time) || cycle));
          const delay = Math.max(0, Math.round((toFiniteNumber(seg.delay) || 0) + accumDelay));
          accumDelay = delay + time;
          anims.push({
            prop: outProp,
            type: seg.handler === 'CosAction' ? 'cos' : 'sin',
            amp: fmt(ampRaw),
            cycle,
            time,
            delay,
          });
        } else if (seg.handler === 'RandomAction') {
          const ampRaw = toFiniteNumber(seg.vibration);
          if (ampRaw === undefined || ampRaw === 0) continue;
          const cycle = Math.max(16, Math.round(toFiniteNumber(seg.waittime) || 40));
          const time = Math.max(0, Math.round(toFiniteNumber(seg.time) || 300));
          const delay = Math.max(0, Math.round((toFiniteNumber(seg.delay) || 0) + accumDelay));
          accumDelay = delay + time;
          anims.push({
            prop: outProp,
            type: 'random',
            amp: fmt(ampRaw),
            cycle,
            time,
            delay,
          });
        }
      }
    }
  }

  return {
    staticProps,
    anims,
    hasAny: Object.keys(staticProps).length > 0 || anims.length > 0,
  };
}

function mapFgAnimsToCanvas(anims, ctx) {
  const { mode, xOff, loX = 0, padShiftPc = 0, posScale, spH, aY, eyeFromTop, zoom, baseZoom, fgScale } = ctx;
  const effScale = posScale * (baseZoom / 100);
  const out = [];
  let hasZoomX = anims.some(a => a.prop === 'zoomX');
  for (const a of anims) {
    if (!a || typeof a !== 'object') continue;
    const type = a.type || 'move';
    if (a.prop === 'zoomY' && hasZoomX) continue;
    if (a.prop === 'x') {
      if (type === 'move') {
        const mapX = v => Math.round((PC_W / 2 + (v + xOff) * posScale + loX) * SCALE);
        out.push({
          ...a,
          prop: 'x',
          start: a.start !== null && a.start !== undefined ? mapX(a.start) : null,
          end: mapX(a.end),
        });
      } else {
        out.push({ ...a, prop: 'x', amp: Number((a.amp * posScale * SCALE).toFixed(2)) });
      }
    } else if (a.prop === 'y') {
      if (type === 'move') {
        const mapY = v => {
          if (mode === 'cutin') {
            const targetEyeY = (280 + v * -0.12) * SCALE_Y;
            return Math.round(targetEyeY + (spH * aY - (eyeFromTop || 0)) * (zoom / 100));
          }
          if (mode === 'waku') {
            return Math.round(VIEW_H * 0.5 + (-232.5 + 40 - v) * SCALE_Y + spH * (zoom / 100) * aY);
          }
          const headTopPc = (FG_HEAD_TOP_BASE_PC - FG_HEAD_TOP_SLOPE_PC * effScale) - padShiftPc - v * posScale;
          return Math.round(headTopPc * SCALE_Y + spH * (zoom / 100) * aY);
        };
        out.push({
          ...a,
          prop: 'y',
          start: a.start !== null && a.start !== undefined ? mapY(a.start) : null,
          end: mapY(a.end),
        });
      } else {
        out.push({ ...a, prop: 'y', amp: Number((-a.amp * posScale * SCALE_Y).toFixed(2)) });
      }
    } else if (a.prop === 'zoomX' || a.prop === 'zoomY') {
      const mapZ = v => {
        if (mode === 'waku') return Math.max(50, Math.round(v * 0.84));
        const sToPc = FG_BASE_M_OVER_S * posScale * (v / 100);
        return Math.max(10, Math.round(sToPc * SCALE_Y / fgScale * 100));
      };
      if (type === 'move') {
        out.push({
          ...a,
          prop: 'zoom',
          start: a.start !== null && a.start !== undefined ? mapZ(a.start) : null,
          end: mapZ(a.end),
        });
      } else {
        out.push({ ...a, prop: 'zoom', amp: Number((a.amp * posScale).toFixed(2)) });
      }
    } else {
      // opacity, rotate pass straight through
      out.push({ ...a });
    }
  }
  return out;
}

// Character name (JP) -> ASCII slug for safe device paths
const CHAR_MAP = {
  'アトリ': 'tatr',
  'キャサリン': 'tcat',
  '水菜萌': 'tmin',
  '夏生': 'tnat',
  '凜々花': 'trir',
  '竜司': 'tryu',
  'ヤスダ': 'tyas',
};

// Position X offsets from main/envinit.tjs (PC 1280x720, center = 0)
const POS_X_PC = {
  def: 0,
  cx_c: 0,
  cx_l: -320,
  cx_r: 320,
  cx2_l: -240,
  cx2_r: 240,
  cx3_l: -426,
  cx3_r: 426,
  cx4_ll: -480,
  cx4_lr: -160,
  cx4_rl: 160,
  cx4_rr: 480,
  cx5_ll: -512,
  cx5_lr: -256,
  cx5_rl: 256,
  cx5_rr: 512,
};

// NOTE: In main/envinit.tjs, cz_s/cz_m/cz_w/cz_l/cz_ll define zorder (50/100/150/200/250), NOT zoom!
// Every showmode=1 cz_* sprite in all 34 .scn files carries an explicit zpos, so baseZoom defaults to 100.
const POS_ZOOM = {};

// Static PNG overlay fallbacks in data.xp3/video/ for AlphaMovie effects
const AMV_STATIC_ALT = {
  '12_立ち上る泡': 'tatinoboruawa',
  '13_海底': 'kaitei',
  '13_気泡': 'kihou',
  '15_沈殿物の煙': 'tindenbutu',
  '56_霧': 'kiri',
  '94_電脳空間にダイブ': 'dennoukuukan',
  '雨': 'ame',
};

const SOLID_LAYERS = {
  lay_black: [0, 0, 0, 255],
  lay_white: [255, 255, 255, 255],
  lay_red: [255, 0, 0, 255],
  lay_pink: [255, 192, 203, 255],
};

// All 5 movie files in vol1.xp3 -> normalized output filename in shared/video/
const VIDEO_FILES = [
  { xp3Name: 'OP.wmv', outName: 'op.mp4' },
  { xp3Name: 'OP_cn.wmv', outName: 'op_cn.mp4' },
  { xp3Name: 'OP_en.wmv', outName: 'op_en.mp4' },
  { xp3Name: 'OP_tw.wmv', outName: 'op_tw.mp4' },
  { xp3Name: 'ed.wmv', outName: 'ed.mp4' },
];

const ENDING_CHAPTERS = {
  b501: 'happy',
  b601: 'bad',
  b701: 'true',
};

const SPEAKER_FALLBACK = {
  'アトリ': '亚托莉',
  'キャサリン': '凯瑟琳',
  '水菜萌': '水菜萌',
  '夏生': '夏生',
  '凜々花': '凛凛花',
  '竜司': '龙司',
  'ヤスダ': '安田',
  '打ち上げ中継': '早间广播',
};

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function toAsciiSlug(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normChapterId(storage) {
  if (!storage) return null;
  const base = path.posix.basename(String(storage)).toLowerCase();
  if (base === 'start.ks' || base === 'start' || base === 'title') return 'title';
  return base.replace(/\.ks\.scn$/i, '').replace(/\.scn$/i, '').replace(/\.ks$/i, '');
}

// Batch extract from XP3 archive (skips files that already exist with non-zero size)
function extractFromXp3(arcFileName, entries, destDir) {
  const unique = [...new Set(entries.filter(Boolean))];
  const needed = unique.filter(e => {
    const p = path.join(destDir, e);
    return !fs.existsSync(p) || fs.statSync(p).size === 0;
  });
  if (needed.length === 0) return;
  mkdirp(destDir);
  const arcPath = path.join(STEAM_DIR, arcFileName);

  let batch = [];
  let len = 0;
  for (const e of needed) {
    if (batch.length > 0 && len + e.length + 4 > 14000) {
      execFileSync(GARBRO, ['-x', arcPath, ...batch], { cwd: destDir, stdio: 'pipe' });
      batch = [];
      len = 0;
    }
    batch.push(e);
    len += e.length + 4;
  }
  if (batch.length > 0) {
    execFileSync(GARBRO, ['-x', arcPath, ...batch], { cwd: destDir, stdio: 'pipe' });
  }
}

// Batch convert image files to PNG using Image.Convert.exe (multi-file invocation + single-file fallback)
function convertToPngBatch(srcPaths, outDir, batchSize = 60) {
  mkdirp(outDir);
  const unique = [...new Set(srcPaths.filter(Boolean))];
  if (unique.length === 0) return;
  for (let i = 0; i < unique.length; i += batchSize) {
    const chunk = unique.slice(i, i + batchSize);
    try {
      execFileSync(IMG_CONVERT, ['-t', 'png', ...chunk], { cwd: outDir, stdio: 'pipe' });
    } catch (err) {
      // Fallback per file so one bad file doesn't stop the batch
      for (const f of chunk) {
        try {
          execFileSync(IMG_CONVERT, ['-t', 'png', f], { cwd: outDir, stdio: 'pipe' });
        } catch (e2) {
          console.warn(`   WARNING: Image.Convert failed for ${f}: ${e2.message}`);
        }
      }
    }
  }
}

function loadXp3Indexes() {
  const archives = ['bgimage.xp3', 'fgimage.xp3', 'data.xp3', 'vol1.xp3', 'voice.xp3'];
  const idx = {};
  for (const arc of archives) {
    const listPath = path.join(LIST_DIR, `${arc}.txt`);
    if (!fs.existsSync(listPath)) {
      mkdirp(LIST_DIR);
      const out = execFileSync(GARBRO, [path.join(STEAM_DIR, arc)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      fs.writeFileSync(listPath, out, 'utf8');
    }
    const lines = fs.readFileSync(listPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const byStem = new Map();
    const byFull = new Map();
    for (const l of lines) {
      const m = l.match(/^\s*(\d+)\s+\[[0-9A-Fa-f]+\]\s+(.+)$/);
      if (!m) continue;
      const info = { arc, path: m[2].replace(/\\/g, '/'), size: Number(m[1]) };
      byFull.set(info.path.toLowerCase(), info);
      const base = path.posix.basename(info.path).toLowerCase();
      const stem = base.replace(/\.[^.]+$/, '');
      if (!byStem.has(stem)) byStem.set(stem, []);
      byStem.get(stem).push(info);
    }
    idx[arc] = { byStem, byFull };
  }
  return idx;
}

function findInIndexes(idx, stem, preferredArcs, preferredExts) {
  const lower = stem.toLowerCase();
  for (const arc of preferredArcs) {
    const hits = idx[arc].byStem.get(lower);
    if (!hits) continue;
    if (preferredExts) {
      for (const ext of preferredExts) {
        const match = hits.find(h => h.path.toLowerCase().endsWith(ext));
        if (match) return match;
      }
    }
    return hits[0];
  }
  return null;
}

function parseScnList() {
  const listPath = path.join(SCN_DIR, '!scnlist_10.txt');
  const buf = fs.readFileSync(listPath);
  const text = (buf[0] === 0xff && buf[1] === 0xfe) ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
  const ids = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!') || line.endsWith(':')) continue;
    const tok = line.split(/\t+/)[0];
    if (tok.endsWith('.ks')) {
      ids.push(normChapterId(tok));
    }
  }
  // Ensure every extracted .scn is included even if omitted from !scnlist_10.txt
  const diskIds = fs.readdirSync(SCN_DIR)
    .filter(f => f.endsWith('.ks.scn'))
    .map(f => normChapterId(f))
    .sort();
  for (const id of diskIds) {
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function parseSinfo(filePath) {
  const buf = fs.readFileSync(filePath);
  const text = (buf[0] === 0xff && buf[1] === 0xfe) ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
  const dress = {};
  const facegroups = [];
  const fgnames = {};
  const fgaliases = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\t+/).map(s => s.trim()).filter(Boolean);
    const kind = parts[0];
    if (kind === 'dress') {
      const d = parts[1];
      if (!dress[d]) dress[d] = { base: [], diff: {} };
      if (parts[2] === 'base') {
        dress[d].base.push(parts[3]);
      } else if (parts[2] === 'diff') {
        const p = parts[3];
        if (!dress[d].diff[p]) dress[d].diff[p] = [];
        dress[d].diff[p].push(parts[4]);
      }
    } else if (kind === 'facegroup') {
      facegroups.push(parts[1]);
    } else if (kind === 'fgname') {
      fgnames[parts[1]] = parts[2];
    } else if (kind === 'fgalias') {
      fgaliases[parts[1]] = parts.slice(2);
    }
  }
  return { dress, facegroups, fgnames, fgaliases };
}

function parseStand(filePath) {
  const buf = fs.readFileSync(filePath);
  const text = (buf[0] === 0xff && buf[1] === 0xfe) ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
  const entries = [];
  // Scan balanced %[ ... ] blocks so nested leveloffset [[...],[...]] arrays don't truncate early
  let idx = 0;
  while (idx < text.length) {
    const start = text.indexOf('%[', idx);
    if (start < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = start + 1; i < text.length; i++) {
      const ch = text[i];
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    const body = text.slice(start + 2, end);
    const fn = body.match(/"filename"\s*=>\s*"([^"]+)"/);
    const xo = body.match(/"xoffset"\s*=>\s*(-?\d+)/);
    const yo = body.match(/"yoffset"\s*=>\s*(-?\d+)/);
    const loIdx = body.indexOf('"leveloffset"');
    let leveloffset = null;
    if (loIdx >= 0) {
      const arrStart = body.indexOf('[', loIdx);
      if (arrStart >= 0) {
        let aDepth = 0;
        let arrEnd = -1;
        for (let i = arrStart; i < body.length; i++) {
          if (body[i] === '[') aDepth++;
          else if (body[i] === ']') {
            aDepth--;
            if (aDepth === 0) { arrEnd = i; break; }
          }
        }
        if (arrEnd > arrStart) {
          const arrBody = body.slice(arrStart, arrEnd + 1);
          leveloffset = [];
          const pairRe = /\[\s*(-?\d+|void)\s*,\s*(-?\d+|void)\s*\]/g;
          let pm;
          while ((pm = pairRe.exec(arrBody)) !== null) {
            leveloffset.push([
              pm[1] === 'void' ? 0 : Number(pm[1]),
              pm[2] === 'void' ? 0 : Number(pm[2]),
            ]);
          }
        }
      }
    }
    if (fn) {
      entries.push({
        filename: fn[1],
        xoffset: xo ? Number(xo[1]) : 0,
        yoffset: yo ? Number(yo[1]) : 0,
        ...(leveloffset && leveloffset.length > 0 ? { leveloffset } : {}),
      });
    }
    idx = end + 1;
  }
  return entries;
}

function parseColorRectSpec(rawName) {
  // e.g. "color,0x00000000,width,1280,height,250" or "color,0xffffff,width,1280,height,50"
  const m = String(rawName || '').match(/^color,0x([0-9a-fA-F]+),width,(\d+),height,(\d+)$/);
  if (!m) return null;
  const hex = m[1].padStart(6, '0');
  const rgbHex = hex.slice(-6).toLowerCase();
  const r = parseInt(rgbHex.slice(0, 2), 16);
  const g = parseInt(rgbHex.slice(2, 4), 16);
  const b = parseInt(rgbHex.slice(4, 6), 16);
  const w = Number(m[2]);
  const h = Number(m[3]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return {
    slug: `color_${rgbHex}_${w}x${h}`,
    rgba: [r, g, b, 255], // KiriKiri color,... uses opaque RGB (leading 0x00 byte is unused)
    origW: w,
    origH: h,
    rgbHex,
  };
}

function parseRedrawFilters(imgObj) {
  const rdList = imgObj && Array.isArray(imgObj.redraw) ? imgObj.redraw : null;
  if (!rdList || rdList.length === 0) return {};
  let blurSum = 0;
  let grayscale = false;
  let gamma = null;
  let overcolor = null;
  for (const item of rdList) {
    if (!Array.isArray(item) || item.length === 0) continue;
    const fn = item[0];
    if (fn === 'doBoxBlur') {
      const rx = Math.max(0, Number(item[1]) || 0);
      const ry = Math.max(0, Number(item[2]) || 0);
      blurSum += Math.max(rx, ry);
    } else if (fn === 'doGrayScale') {
      grayscale = true;
    } else if (fn === 'adjustGamma' && item.length >= 8) {
      const rg = Number(item[1]);
      const gg = Number(item[4]);
      const bg = Number(item[7]);
      if (Number.isFinite(rg) && Number.isFinite(gg) && Number.isFinite(bg) && rg > 0 && gg > 0 && bg > 0) {
        if (Math.abs(rg - 1) > 0.01 || Math.abs(gg - 1) > 0.01 || Math.abs(bg - 1) > 0.01) {
          gamma = [Number(rg.toFixed(2)), Number(gg.toFixed(2)), Number(bg.toFixed(2))];
        }
      }
    } else if (fn === 'overcolor' && item.length >= 2) {
      const argb = Number(item[1]) >>> 0;
      const a = (argb >>> 24) & 0xFF;
      const r = (argb >>> 16) & 0xFF;
      const g = (argb >>> 8) & 0xFF;
      const b = argb & 0xFF;
      if (a > 0) overcolor = [a, r, g, b];
    }
  }
  const out = {};
  if (blurSum > 0) out.blur = Math.max(1, Math.min(12, Math.round(blurSum)));
  if (grayscale) out.grayscale = true;
  if (gamma) out.gamma = gamma;
  if (overcolor) out.overcolor = overcolor;
  return out;
}

function indexPbdLayers(pbdData) {
  const canvas = { width: pbdData[0].width, height: pbdData[0].height };
  const byId = new Map();
  const layers = [];
  for (let i = 1; i < pbdData.length; i++) {
    const l = pbdData[i];
    byId.set(l.layer_id, l);
    layers.push(l);
  }
  function getFullPath(layer) {
    const parts = [layer.name];
    let gid = layer.group_layer_id;
    let guard = 0;
    while (gid !== undefined && gid !== null && byId.has(gid) && guard++ < 16) {
      const parent = byId.get(gid);
      parts.unshift(parent.name);
      gid = parent.group_layer_id;
    }
    return parts.join('/');
  }
  const byPath = new Map();
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l.layer_type === 0) {
      const fp = getFullPath(l);
      byPath.set(fp, { ...l, fullPath: fp, pbdIndex: i });
      if (!byPath.has(l.name)) byPath.set(l.name, { ...l, fullPath: fp, pbdIndex: i });
    }
  }
  return { canvas, layers, byPath, getFullPath };
}

function convertImagesToJpegBatch(jobs, quality = 90) {
  if (jobs.length === 0) return;
  const manifestPath = path.join(TMP_DIR, 'jpeg_jobs.json');
  fs.writeFileSync(manifestPath, JSON.stringify(jobs), 'utf8');
  const psScript = `
Add-Type -AssemblyName System.Drawing
$jobs = Get-Content -Raw -Encoding UTF8 '${manifestPath.replace(/'/g, "''")}' | ConvertFrom-Json
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${quality})
foreach ($j in $jobs) {
  $src = [System.Drawing.Image]::FromFile($j.src)
  $bmp = New-Object System.Drawing.Bitmap([int]$j.w, [int]$j.h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Black)
  $g.DrawImage($src, 0, 0, [int]$j.w, [int]$j.h)
  $g.Dispose()
  $src.Dispose()
  $bmp.Save($j.dst, $codec, $ep)
  $bmp.Dispose()
}
`;
  const psPath = path.join(TMP_DIR, 'convert_jpg.ps1');
  fs.writeFileSync(psPath, psScript, 'utf8');
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], { stdio: 'pipe' });
}

function hasTransparency(img) {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] < 250) return true;
  }
  return false;
}

function extractActionNumber(actionArr, key) {
  if (!Array.isArray(actionArr)) return undefined;
  let val;
  for (const item of actionArr) {
    if (Array.isArray(item) && item[0] === key) {
      if (typeof item[1] === 'number') {
        val = item[1];
      } else if (typeof item[1] === 'string' && /^-?\d+(\.\d+)?$/.test(item[1])) {
        val = Number(item[1]);
      } else if (Array.isArray(item[1]) && item[1].length > 0) {
        const last = item[1][item[1].length - 1];
        if (last && last.value !== undefined && !Number.isNaN(Number(last.value))) {
          val = Number(last.value);
        }
      }
    }
  }
  return val;
}

function makeSpriteKey(charJP, dress, pose, face) {
  const slug = CHAR_MAP[charJP] || toAsciiSlug(charJP);
  const grpMap = { '眉': 'b', '目': 'e', '口': 'm', '足': 'f', '頬': 'c', '顔': 'g', '汗': 'sw', '涙': 'tr', '怒': 'an' };
  const faceParts = (face || '')
    .split(':')
    .filter(Boolean)
    .map(part => {
      const m = part.match(/^([^\d]+)([0-9a-zA-Z]+)$/);
      if (!m) return part.replace(/[^a-zA-Z0-9_-]/g, x => 'u' + x.charCodeAt(0).toString(16));
      const g = grpMap[m[1]] || ('x' + Buffer.from(m[1], 'utf8').toString('hex'));
      return g + m[2];
    });
  return `${slug}_${dress || 'd1'}_${pose || 'p1'}${faceParts.length ? '_' + faceParts.join('_') : ''}`;
}

function mapSysMovie(line) {
  // ["sysmovie","evalstorage","LangSwitchEval('jp:op|en:op_en|cn:op_cn|tw:op_tw|*:op')","beforewait","1000","sflag","movie_op"]
  const sflagIdx = line.indexOf('sflag');
  const sflag = sflagIdx >= 0 ? String(line[sflagIdx + 1] || '') : '';
  const bwIdx = line.indexOf('beforewait');
  const beforeWaitMs = bwIdx >= 0 ? Number(line[bwIdx + 1]) : 0;
  const esIdx = line.indexOf('evalstorage');
  const evalStorage = esIdx >= 0 ? String(line[esIdx + 1] || '') : '';

  let file = 'video/op_cn.mp4';
  if (evalStorage.includes('cn:op_cn') || sflag === 'movie_op') {
    file = 'video/op_cn.mp4';
  } else if (evalStorage.includes(':ed') || sflag === 'movie_ed') {
    file = 'video/ed.mp4';
  }
  return {
    op: 'movie',
    file,
    ...(sflag ? { id: sflag } : {}),
    ...(beforeWaitMs > 0 ? { beforeWaitMs } : {}),
  };
}

function dirStats(dir) {
  let count = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { count: 0, bytes: 0, mb: 0 };
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    const st = fs.statSync(p);
    if (st.isFile()) {
      count++;
      bytes += st.size;
    } else if (st.isDirectory()) {
      const sub = dirStats(p);
      count += sub.count;
      bytes += sub.bytes;
    }
  }
  return { count, bytes, mb: Number((bytes / (1024 * 1024)).toFixed(2)) };
}

function main() {
  const t0 = Date.now();
  console.log('=== ATRI Full 34-Chapter Asset & Script Pipeline ===');

  [TMP_DIR, OUT_DIR, SHARED_DIR, BG_DIR, FG_DIR, BGM_DIR, SE_DIR, VIDEO_DIR, CHAPTERS_DIR].forEach(mkdirp);

  console.log('1. Loading XP3 archive indexes...');
  const idx = loadXp3Indexes();

  // Ensure all 34 .scn + !scnlist_10.txt exist
  if (!fs.existsSync(path.join(SCN_DIR, '!scnlist_10.txt'))) {
    const listEntries = [...idx['vol1.xp3'].byFull.values()]
      .filter(e => e.path.endsWith('.ks.scn') || e.path === '!scnlist_10.txt')
      .map(e => e.path);
    extractFromXp3('vol1.xp3', listEntries, SCN_DIR);
  }

  const chapterIds = parseScnList();
  console.log(`2. Parsing ${chapterIds.length} chapters in canonical order...`);

  // Shared asset registries
  const bgAssets = new Map();     // slug -> { kind, srcInfo, rgba, name, origName, role, isOpaque }
  const spriteCombos = new Map(); // key -> { key, charJP, dress, pose, face, file }
  const comboSigToKey = new Map();
  const bgmAssets = new Map();    // key -> srcInfo
  const seAssets = new Map();     // key -> srcInfo
  const allVoiceMap = new Map();  // vn -> srcInfo (shared extraction cache)
  const skippedEffects = new Set();
  const missingVoicesUpstream = [];
  const missingSeUpstream = [];

  // Always include BGM01.ogg for title screen
  const bgm01 = findInIndexes(idx, 'BGM01', ['data.xp3', 'vol1.xp3'], ['.ogg', '.opus']);
  if (bgm01) bgmAssets.set('bgm01', bgm01);

  function registerBgAsset(rawName, role) {
    if (!rawName) return null;
    if (rawName.startsWith('color,')) {
      const spec = parseColorRectSpec(rawName);
      if (!spec) {
        skippedEffects.add(rawName);
        return { skip: true, reason: 'dynamic_color_unparsed' };
      }
      if (!bgAssets.has(spec.slug)) {
        bgAssets.set(spec.slug, {
          kind: 'color_rect',
          rgba: spec.rgba,
          origW: spec.origW,
          origH: spec.origH,
          name: spec.slug,
          origName: rawName,
          role: 'color_rect',
          isOpaque: spec.origH >= PC_H && spec.origW >= PC_W,
        });
      }
      return {
        slug: spec.slug,
        file: `bg/${spec.slug}.png`,
        name: rawName,
        origName: rawName,
        isColorRect: true,
        isFullColor: spec.origH >= PC_H && spec.origW >= PC_W,
      };
    }
    if (SOLID_LAYERS[rawName]) {
      if (!bgAssets.has(rawName)) {
        bgAssets.set(rawName, {
          kind: 'solid',
          rgba: SOLID_LAYERS[rawName],
          name: rawName,
          origName: rawName,
          role: 'solid',
          isOpaque: true,
        });
      }
      return { slug: rawName, file: `bg/${rawName}.png`, name: rawName, isSolid: true };
    }
    if (AMV_STATIC_ALT[rawName]) {
      const altStem = AMV_STATIC_ALT[rawName];
      const info = findInIndexes(idx, altStem, ['data.xp3'], ['.png']);
      if (info) {
        const slug = `fx_${altStem}`;
        if (!bgAssets.has(slug)) {
          bgAssets.set(slug, {
            kind: 'overlay_png',
            srcInfo: info,
            name: slug,
            origName: rawName,
            role: 'effect',
            isOpaque: false,
          });
        }
        return { slug, file: `bg/${slug}.png`, name: rawName, isEffect: true };
      }
    }
    const info = findInIndexes(idx, rawName, ['bgimage.xp3', 'vol1.xp3', 'data.xp3'], ['.png', '.jpg', '.tlg', '.psd']);
    if (info) {
      const slug = toAsciiSlug(rawName);
      if (!bgAssets.has(slug)) {
        const isJpg = info.path.toLowerCase().endsWith('.jpg');
        const isCg = /^(ev|sd)\d+/i.test(rawName);
        const isBgName = /^bge?\d+/i.test(rawName);
        const isOverlay = /^(item|bgi_|mask_|clip_|waku|title_logo|fin\d+|str\d+)/i.test(rawName);
        bgAssets.set(slug, {
          kind: isOverlay ? 'overlay_png' : (isJpg ? 'opaque_jpg' : 'auto_bg'),
          srcInfo: info,
          name: slug,
          origName: rawName,
          role: isCg ? 'cg' : (isOverlay ? 'overlay' : (isBgName ? 'bg' : (role === 'stage' ? 'bg' : 'overlay'))),
          isOpaque: isJpg ? true : undefined,
        });
      }
      return {
        slug,
        origName: rawName,
        isCg: /^(ev|sd)\d+/i.test(rawName),
        isBgName: /^bge?\d+/i.test(rawName),
        isOverlay: /^(item|bgi_|mask_|clip_|waku|title_logo|fin\d+|str\d+)/i.test(rawName),
      };
    }
    skippedEffects.add(rawName);
    return { skip: true, reason: 'amv_or_procedural' };
  }

  // Pass 1: parse all 34 .scn files into raw instruction streams & collect asset refs
  const chapterData = []; // { id, title, dialogueCount, hasChoices, labels, instructions, voices: Map, nextChapters, ending }
  let totalDialogue = 0;
  let totalChoices = 0;
  let totalOptions = 0;
  let totalMovies = 0;
  let totalInstructions = 0;
  let totalTransformOnlyFound = 0;
  let totalTransformOnlyEmitted = 0;
  let totalTransformPropsInst = 0;
  let totalAnimsCount = 0;
  let totalColorRects = 0;
  let totalBlurInsts = 0;
  let totalGrayInsts = 0;
  let totalEnvWaitsRecovered = 0;
  let b101Stats = { colorRects: 0, blur: 0, grayscale: 0, fg: 0, envWaits: 0 };

  for (const chId of chapterIds) {
    const scnPath = path.join(SCN_DIR, `${chId}.ks.scn`);
    const psb = parsePsbFile(scnPath);
    const root = psb.root;
    const scenes = root.scenes || [];

    const instructions = [];
    const labels = {};
    const chVoices = new Map(); // vn -> srcInfo
    const nextChapters = new Set();
    const activeCharSlots = new Map();
    const fgSlotState = new Map();
    const bgLayerState = new Map();
    let dialogueCount = 0;
    let hasChoices = false;
    let chTitle = '';
    let injectedOpening = false;

    for (let si = 0; si < scenes.length; si++) {
      const sc = scenes[si];
      const titleCN = (Array.isArray(sc.title) ? sc.title[2] : sc.title) || '';
      if (!chTitle && titleCN) chTitle = titleCN;
      const scLabel = sc.label || `*scene${si}`;
      labels[scLabel] = instructions.length;
      instructions.push({
        op: 'scene_start',
        label: scLabel,
        title: titleCN,
      });

      const texts = sc.texts || [];
      const lines = sc.lines || [];

      for (const line of lines) {
        if (typeof line === 'number') {
          const t = texts[line - 1];
          if (!t) continue;
          const spJP = t[0] || null;
          const dispJP = t[1] || null;
          const cnPair = (t[2] && t[2][2]) ? t[2][2] : [null, ''];
          const speakerCN = cnPair[0] || (spJP && !dispJP ? (SPEAKER_FALLBACK[spJP] || spJP) : null);
          const textCN = cnPair[1] || '';

          let voiceFile = null;
          if (Array.isArray(t[3]) && t[3].length > 0 && t[3][0] && t[3][0].voice) {
            const vn = t[3][0].voice;
            const vInfo = findInIndexes(idx, vn, ['vol1.xp3', 'voice.xp3', 'data.xp3'], ['.opus', '.ogg']);
            if (vInfo) {
              chVoices.set(vn, vInfo);
              allVoiceMap.set(vn, vInfo);
              const ext = path.extname(vInfo.path).toLowerCase();
              voiceFile = `voice/${vn}${ext}`;
              instructions.push({
                op: 'voice',
                file: voiceFile,
                char: spJP ? (CHAR_MAP[spJP] || spJP) : undefined,
              });
            } else {
              missingVoicesUpstream.push(`${chId}:${vn}`);
            }
          }

          instructions.push({
            op: 'text',
            id: line,
            speaker: speakerCN,
            text: textCN,
            ...(voiceFile ? { voice: voiceFile } : {}),
          });
          dialogueCount++;
        } else if (Array.isArray(line)) {
          const cmd = line[0];
          if (typeof cmd === 'number') continue;

          if (cmd === 'wait') {
            const tIdx = line.indexOf('time');
            const ms = tIdx >= 0 ? Number(line[tIdx + 1]) : 0;
            if (ms > 0) instructions.push({ op: 'wait', ms });
          } else if (cmd === 'quake') {
            const tIdx = line.indexOf('time');
            const ms = tIdx >= 0 ? Number(line[tIdx + 1]) : 300;
            instructions.push({ op: 'quake', ms });
          } else if (cmd === 'msgoff') {
            instructions.push({ op: 'hide_ui' });
            // Preserve the patched opening.mp4 movie at the start of b999
            if (chId === 'b999' && !injectedOpening) {
              instructions.push({ op: 'movie', file: 'video/opening.mp4', id: 'opening' });
              totalMovies++;
              injectedOpening = true;
            }
          } else if (cmd === 'er') {
            instructions.push({ op: 'clear_text' });
          } else if (cmd === 'sysmovie') {
            const mv = mapSysMovie(line);
            instructions.push(mv);
            totalMovies++;
          } else if (cmd === 'envupdate') {
            const uIdx = line.indexOf('update');
            const upd = uIdx >= 0 ? line[uIdx + 1] : null;
            const wIdx = line.indexOf('wait');
            const envWaitObj = (wIdx >= 0 && line[wIdx + 1] && typeof line[wIdx + 1] === 'object') ? line[wIdx + 1] : null;
            const envWaitMs = (envWaitObj && Number(envWaitObj.wait) > 0) ? Math.round(Number(envWaitObj.wait)) : 0;
            if (!Array.isArray(upd)) {
              if (envWaitMs > 0) {
                instructions.push({ op: 'wait', ms: envWaitMs, fromEnv: true });
                totalEnvWaitsRecovered++;
                if (chId === 'b101') b101Stats.envWaits++;
              }
              continue;
            }

            // Separate deletes/hides from visual draws:
            // 1) Run deletes/hides first (in original order) so a del+recreate never wipes the new layer!
            // 2) Run draws/updates bottom-to-top (reversed) because KiriKiri envupdate lists top-to-bottom.
            const delOps = [];
            const otherOps = [];
            for (const op of upd) {
              if (Array.isArray(op)) {
                if (op[0] === 'del') delOps.push(op);
                continue;
              }
              if (op && typeof op === 'object') {
                const imgObj = op.redraw && op.redraw.imageFile;
                if (op.showmode === 2 && !imgObj) {
                  delOps.push(op);
                } else {
                  otherOps.push(op);
                }
              }
            }
            const updIter = [...delOps, ...otherOps.reverse()];
            for (const op of updIter) {
              if (Array.isArray(op)) {
                if (op[0] === 'del') {
                  const name = op[1];
                  if (activeCharSlots.has(name)) {
                    activeCharSlots.delete(name);
                    fgSlotState.delete(name);
                    instructions.push({ op: 'clear_fg', slot: name });
                  } else if (name === 'bg') {
                    bgLayerState.delete('bg');
                    instructions.push({ op: 'clear_bg' });
                  } else if (name && /^(bg\d+|ev\d*|cutin)$/i.test(name)) {
                    bgLayerState.delete(name);
                    instructions.push({ op: 'clear_effect', layer: name });
                  }
                }
                continue;
              }
              if (!op || typeof op !== 'object') continue;

              // BGM
              if (op.name === 'bgm' && op.replay) {
                const r = op.replay;
                if (r.state === 0) {
                  instructions.push({
                    op: 'stop_bgm',
                    fadeMs: op.trans && op.trans.time ? Number(op.trans.time) : 0,
                  });
                } else if (r.filename && r.state !== 0) {
                  const info = findInIndexes(idx, r.filename, ['data.xp3', 'vol1.xp3'], ['.ogg', '.opus']);
                  if (info) {
                    const key = toAsciiSlug(r.filename);
                    bgmAssets.set(key, info);
                    const ext = path.extname(info.path).toLowerCase();
                    instructions.push({
                      op: 'bgm',
                      file: `bgm/${key}${ext}`,
                      loop: r.loop !== 0,
                      volume: r.volume !== undefined && r.volume !== null ? r.volume : 100,
                    });
                  }
                }
                continue;
              }

              // SE / Loop SE
              if (op.name && (op.name.startsWith('se') || op.name.startsWith('lse'))) {
                if (op.stop || (op.replay && op.replay.state === 0)) {
                  instructions.push({
                    op: 'stop_se',
                    channel: op.name,
                    fadeMs: op.trans && op.trans.time ? Number(op.trans.time) : 0,
                  });
                } else if (op.replay && op.replay.filename) {
                  const fn = op.replay.filename;
                  const info = findInIndexes(idx, fn, ['data.xp3', 'vol1.xp3'], ['.ogg', '.opus']);
                  if (info) {
                    const key = toAsciiSlug(fn);
                    seAssets.set(key, info);
                    const ext = path.extname(info.path).toLowerCase();
                    instructions.push({
                      op: 'se',
                      channel: op.name,
                      file: `se/${key}${ext}`,
                      loop: Boolean(op.name.startsWith('lse') || op.replay.loop),
                      volume: op.replay.volume !== undefined && op.replay.volume !== null ? op.replay.volume : 100,
                    });
                  } else {
                    missingSeUpstream.push(`${chId}:${fn}`);
                  }
                }
                continue;
              }

              // Visual layers (stage / event / noevent / bu)
              const imgObj = op.redraw && op.redraw.imageFile;
              const showmode = op.showmode;

              if (showmode === 2 && !imgObj) {
                if (activeCharSlots.has(op.name)) {
                  activeCharSlots.delete(op.name);
                  fgSlotState.delete(op.name);
                  instructions.push({ op: 'clear_fg', slot: op.name });
                } else if (op.name === 'bg') {
                  bgLayerState.delete('bg');
                  instructions.push({ op: 'clear_bg' });
                } else if (op.name && /^(bg\d+|ev\d*|cutin)$/i.test(op.name)) {
                  bgLayerState.delete(op.name);
                  instructions.push({ op: 'clear_effect', layer: op.name });
                }
                continue;
              }

              if (!imgObj || !imgObj.file) {
                // Action-only update on an existing visual layer or visible FG sprite
                const layerName = op.name;
                if (!layerName || layerName === 'env') {
                  continue;
                }
                if (activeCharSlots.has(layerName) || /^t(atr|cat|min|nat|rir|ryu|yas)$/i.test(layerName)) {
                  const prevFg = fgSlotState.get(layerName);
                  if (!prevFg || !prevFg.file) continue;
                  const tr = extractLayerTransform(op.action);
                  const rawX = extractActionNumber(op.action, 'xpos');
                  const rawY = extractActionNumber(op.action, 'ypos');
                  const rawZoom = extractActionNumber(op.action, 'zoomx');
                  const rawZ = extractActionNumber(op.action, 'zpos');
                  const rawOffsetY = extractActionNumber(op.action, 'offsety');
                  const rawOrder = extractActionNumber(op.action, 'order');
                  const hasOpacity = tr.staticProps.opacity !== undefined;
                  const hasRotate = tr.staticProps.rotate !== undefined;
                  if (rawX === undefined && rawY === undefined && rawZoom === undefined && rawZ === undefined &&
                      rawOffsetY === undefined && rawOrder === undefined && !hasOpacity && !hasRotate && tr.anims.length === 0) {
                    continue;
                  }
                  const posName = (op.redraw && op.redraw.posName) || prevFg.posName || null;
                  const pcX = rawX !== undefined ? rawX : prevFg.pcX;
                  const pcY = rawY !== undefined ? rawY : prevFg.pcY;
                  const baseZoom = rawZoom !== undefined ? rawZoom : prevFg.baseZoom;
                  const zVal = rawZ !== undefined ? rawZ : prevFg.zVal;
                  const offsetY = rawOffsetY !== undefined ? rawOffsetY : prevFg.offsetY;
                  const opacity = hasOpacity ? tr.staticProps.opacity : (prevFg.opacity !== undefined ? prevFg.opacity : 1);
                  const rotate = hasRotate ? tr.staticProps.rotate : (prevFg.rotate !== undefined ? prevFg.rotate : 0);
                  const opLink = (typeof op.link === 'string' && op.link.length > 0) ? op.link : '';
                  const effLink = opLink || prevFg.link || '';
                  fgSlotState.set(layerName, {
                    ...prevFg,
                    posName,
                    pcX,
                    pcY,
                    baseZoom,
                    zVal,
                    offsetY,
                    opacity,
                    rotate,
                    link: effLink,
                  });
                  const posScale = (FG_Z_FOCAL + zVal > 1) ? (FG_Z_FOCAL / (FG_Z_FOCAL + zVal)) : 1;
                  const zoom = Math.max(10, Math.round(baseZoom * posScale));
                  const mappedX = Math.round((PC_W / 2 + pcX * posScale) * SCALE);
                  const mappedY = Math.round((PC_H + (FG_FEET_BELOW_PC + pcY) * posScale) * SCALE_Y);
                  if (chId === 'b101') b101Stats.fg++;
                  if (tr.anims.length > 0) {
                    totalTransformPropsInst++;
                    totalAnimsCount += tr.anims.length;
                  }
                  instructions.push({
                    op: 'fg',
                    slot: layerName,
                    char: prevFg.char,
                    file: prevFg.file,
                    pos: posName || 'cx_c',
                    x: mappedX,
                    y: mappedY,
                    zoom,
                    z: Math.round(zVal),
                    ...(opacity < 0.999 || tr.anims.some(a => a.prop === 'opacity') ? { opacity } : {}),
                    ...(Math.abs(rotate) > 0.05 || tr.anims.some(a => a.prop === 'rotate') ? { rotate } : {}),
                    ...(prevFg.filters && Object.keys(prevFg.filters).length > 0 ? prevFg.filters : {}),
                    ...(rawOrder !== undefined ? { order: Math.round(rawOrder) } : {}),
                    ...(tr.anims.length > 0 ? { anims: tr.anims } : {}),
                    ...(effLink ? { link: effLink } : {}),
                    ...(prevFg.clip ? { clip: prevFg.clip, clipMode: prevFg.clipMode } : {}),
                    __pcX: pcX,
                    __pcY: pcY,
                    __baseZoom: baseZoom,
                    __zVal: zVal,
                    __offsetY: offsetY,
                    ...(op.trans && op.trans.time ? { transMs: Number(op.trans.time) } : {}),
                  });
                  continue;
                }
                const tr = extractLayerTransform(op.action);
                if (tr.hasAny) {
                  totalTransformOnlyFound++;
                  const rawZpos = extractActionNumber(op.action, 'zpos');
                  const rawOrder = extractActionNumber(op.action, 'order');
                  const inst = {
                    op: 'transform',
                    layer: layerName,
                    ...tr.staticProps,
                    ...(tr.anims.length > 0 ? { anims: tr.anims } : {}),
                    ...(rawZpos !== undefined ? { z: Math.round(rawZpos) } : {}),
                    ...(rawOrder !== undefined ? { order: Math.round(rawOrder) } : {}),
                  };
                  instructions.push(inst);
                  totalTransformOnlyEmitted++;
                  totalTransformPropsInst++;
                  totalAnimsCount += tr.anims.length;
                }
                continue;
              }

              // Character sprite (.stand)
              if (imgObj.file.endsWith('.stand')) {
                const charJP = imgObj.file.replace(/\.stand$/, '');
                const opts = imgObj.options || {};
                const dress = opts.dress || 'd1';
                const pose = opts.pose || 'p1';
                const face = opts.face || '';
                const sig = `${charJP}|${dress}|${pose}|${face}`;
                let key = comboSigToKey.get(sig);
                if (!key) {
                  key = makeSpriteKey(charJP, dress, pose, face);
                  if (spriteCombos.has(key)) {
                    throw new Error(`Sprite key collision: ${key} for ${sig} vs existing`);
                  }
                  comboSigToKey.set(sig, key);
                  spriteCombos.set(key, { key, charJP, dress, pose, face, file: `fg/${key}.png` });
                }

                const prevFg = (showmode === 3) ? fgSlotState.get(op.name) : null;
                const tr = extractLayerTransform(op.action);
                const fgFilters = parseRedrawFilters(imgObj);
                const posName = (op.redraw && op.redraw.posName) || (prevFg && prevFg.posName) || null;
                const rawX = extractActionNumber(op.action, 'xpos');
                const rawY = extractActionNumber(op.action, 'ypos');
                const rawZoom = extractActionNumber(op.action, 'zoomx');
                const rawZ = extractActionNumber(op.action, 'zpos');
                const rawOffsetY = extractActionNumber(op.action, 'offsety');
                const rawOrder = extractActionNumber(op.action, 'order');

                const opLink = (typeof op.link === 'string' && op.link.length > 0) ? op.link : '';
                const clipObj = op.redraw && op.redraw.clip;
                const opClipImg = (clipObj && typeof clipObj === 'object' && clipObj.image)
                  ? String(clipObj.image)
                  : (typeof clipObj === 'string' ? clipObj : '');
                const opClipMode = (clipObj && typeof clipObj === 'object' && clipObj.mode !== undefined)
                  ? Number(clipObj.mode) || 0
                  : 0;

                const pcX = rawX !== undefined ? rawX : (prevFg ? prevFg.pcX : (posName && POS_X_PC[posName] !== undefined ? POS_X_PC[posName] : 0));
                const pcY = rawY !== undefined ? rawY : (prevFg ? prevFg.pcY : 0);
                const baseZoom = rawZoom !== undefined ? rawZoom : (prevFg ? prevFg.baseZoom : (posName && POS_ZOOM[posName] !== undefined ? POS_ZOOM[posName] : 100));
                const zVal = rawZ !== undefined ? rawZ : (prevFg ? prevFg.zVal : 0);
                const offsetY = rawOffsetY !== undefined ? rawOffsetY : (prevFg ? prevFg.offsetY : 0);
                const opacity = tr.staticProps.opacity !== undefined
                  ? tr.staticProps.opacity
                  : (prevFg && prevFg.opacity !== undefined ? prevFg.opacity : 1);
                const rotate = tr.staticProps.rotate !== undefined
                  ? tr.staticProps.rotate
                  : (prevFg && prevFg.rotate !== undefined ? prevFg.rotate : 0);
                const effLink = opLink || (prevFg ? prevFg.link : '');
                const effClipFile = opClipImg
                  ? `bg/${toAsciiSlug(opClipImg)}.png`
                  : (prevFg ? prevFg.clip : '');
                const effClipMode = opClipImg
                  ? opClipMode
                  : (prevFg ? prevFg.clipMode : 0);

                fgSlotState.set(op.name, {
                  file: `fg/${key}.png`,
                  char: CHAR_MAP[charJP] || charJP,
                  posName,
                  pcX,
                  pcY,
                  baseZoom,
                  zVal,
                  offsetY,
                  opacity,
                  rotate,
                  filters: fgFilters,
                  link: effLink,
                  clip: effClipFile,
                  clipMode: effClipMode,
                });

                const posScale = (FG_Z_FOCAL + zVal > 1) ? (FG_Z_FOCAL / (FG_Z_FOCAL + zVal)) : 1;
                const zoom = Math.max(10, Math.round(baseZoom * posScale));
                const mappedX = Math.round((PC_W / 2 + pcX * posScale) * SCALE);
                const mappedY = Math.round((PC_H + (FG_FEET_BELOW_PC + pcY) * posScale) * SCALE_Y);

                activeCharSlots.set(op.name, charJP);
                if (chId === 'b101') b101Stats.fg++;
                if (tr.anims.length > 0) {
                  totalTransformPropsInst++;
                  totalAnimsCount += tr.anims.length;
                }
                instructions.push({
                  op: 'fg',
                  slot: op.name,
                  char: CHAR_MAP[charJP] || charJP,
                  file: `fg/${key}.png`,
                  pos: posName || 'cx_c',
                  x: mappedX,
                  y: mappedY,
                  zoom,
                  z: Math.round(zVal),
                  ...(opacity < 0.999 || tr.anims.some(a => a.prop === 'opacity') ? { opacity } : {}),
                  ...(Math.abs(rotate) > 0.05 || tr.anims.some(a => a.prop === 'rotate') ? { rotate } : {}),
                  ...fgFilters,
                  ...(rawOrder !== undefined ? { order: Math.round(rawOrder) } : {}),
                  ...(tr.anims.length > 0 ? { anims: tr.anims } : {}),
                  ...(effLink ? { link: effLink } : {}),
                  ...(effClipFile ? { clip: effClipFile, clipMode: effClipMode } : {}),
                  __pcX: pcX,
                  __pcY: pcY,
                  __baseZoom: baseZoom,
                  __zVal: zVal,
                  __offsetY: offsetY,
                  ...(op.trans && op.trans.time ? { transMs: Number(op.trans.time) } : {}),
                });
                continue;
              }

              // Background / CG / Overlay
              const reg = registerBgAsset(imgObj.file, op.class);
              if (!reg || reg.skip) continue;

              const filters = parseRedrawFilters(imgObj);
              if (filters.blur) {
                totalBlurInsts++;
                if (chId === 'b101') b101Stats.blur++;
              }
              if (filters.grayscale) {
                totalGrayInsts++;
                if (chId === 'b101') b101Stats.grayscale++;
              }
              if (reg.isColorRect) {
                totalColorRects++;
                if (chId === 'b101') b101Stats.colorRects++;
              }

              const transMs = op.trans && op.trans.time ? Number(op.trans.time) : 0;
              const transMethod = (op.trans && op.trans.method) || (transMs > 0 ? 'crossfade' : 'cut');
              const tr = extractLayerTransform(op.action);
              const rawZpos = extractActionNumber(op.action, 'zpos');
              const rawOrder = extractActionNumber(op.action, 'order');
              const staticOut = { ...tr.staticProps };
              // Omit default opacity: 1 unless an opacity animation is also present
              if (staticOut.opacity === 1 && !tr.anims.some(a => a.prop === 'opacity')) {
                delete staticOut.opacity;
              }
              const zProp = rawZpos !== undefined ? { z: Math.round(rawZpos) } : {};
              const orderProp = rawOrder !== undefined ? { order: Math.round(rawOrder) } : {};
              const animProp = tr.anims.length > 0 ? { anims: tr.anims } : {};
              if (Object.keys(staticOut).length > 0 || tr.anims.length > 0) {
                totalTransformPropsInst++;
                totalAnimsCount += tr.anims.length;
              }
              const layerName = op.name || 'bg';
              const prevBg = (showmode === 3) ? bgLayerState.get(layerName) : null;
              const effZpos = rawZpos !== undefined ? Math.round(rawZpos) : (prevBg && prevBg.z !== undefined ? prevBg.z : undefined);
              const effOrder = rawOrder !== undefined ? Math.round(rawOrder) : (prevBg && prevBg.order !== undefined ? prevBg.order : undefined);
              const opLink = (typeof op.link === 'string' && op.link.length > 0) ? op.link : '';
              const clipObj = op.redraw && op.redraw.clip;
              const opClipImg = (clipObj && typeof clipObj === 'object' && clipObj.image)
                ? String(clipObj.image)
                : (typeof clipObj === 'string' ? clipObj : '');
              const opClipMode = (clipObj && typeof clipObj === 'object' && clipObj.mode !== undefined)
                ? Number(clipObj.mode) || 0
                : 0;
              const effClipFile = opClipImg ? `bg/${toAsciiSlug(opClipImg)}.png` : '';
              const effClipMode = opClipImg ? opClipMode : 0;

              bgLayerState.set(layerName, { z: effZpos, order: effOrder });

              const zPropEff = effZpos !== undefined ? { z: effZpos } : {};
              const orderPropEff = effOrder !== undefined ? { order: effOrder } : {};
              const linkClipProps = {
                ...(opLink ? { link: opLink } : {}),
                ...(effClipFile ? { clip: effClipFile, clipMode: effClipMode } : {}),
              };

              if (layerName === 'bg') {
                instructions.push({
                  op: reg.isCg ? 'cg' : 'bg',
                  ...(reg.isSolid ? { solid: true } : (reg.isColorRect ? { colorRect: true, __bgSlug: reg.slug } : { __bgSlug: reg.slug, __origName: reg.origName, __layerClass: op.class })),
                  file: (reg.isSolid || reg.isColorRect) ? reg.file : `bg/${reg.slug}.jpg`,
                  layer: 'bg',
                  trans: transMethod,
                  ...staticOut,
                  ...animProp,
                  ...zPropEff,
                  ...orderPropEff,
                  ...linkClipProps,
                  ...filters,
                  ...(transMs ? { transMs } : {}),
                });
              } else {
                // Non-'bg' stage/event layers (bg2/bg3/bg4/ev/ev1..ev10/cutin) stay as independent keyed layers!
                instructions.push({
                  op: 'effect',
                  ...(reg.isSolid ? { solid: true } : (reg.isEffect ? {} : (reg.isColorRect ? { colorRect: true, __bgSlug: reg.slug } : { __bgSlug: reg.slug, __origName: reg.origName, __layerClass: op.class }))),
                  file: (reg.isSolid || reg.isEffect || reg.isColorRect) ? reg.file : `bg/${reg.slug}.png`,
                  layer: layerName,
                  cls: op.class || 'event',
                  ...staticOut,
                  ...animProp,
                  ...zPropEff,
                  ...orderPropEff,
                  ...linkClipProps,
                  ...filters,
                  ...(transMs ? { transMs } : {}),
                });
              }
            }
            if (envWaitMs > 0) {
              instructions.push({ op: 'wait', ms: envWaitMs, fromEnv: true });
              totalEnvWaitsRecovered++;
              if (chId === 'b101') b101Stats.envWaits++;
            }
          }
        }
      }

      // Scene selects (choices)
      if (Array.isArray(sc.selects) && sc.selects.length > 0) {
        hasChoices = true;
        totalChoices++;
        const options = sc.selects.map(sel => {
          totalOptions++;
          const textCN = (sel.language && sel.language[2] && sel.language[2].text) || sel.text || '';
          const opt = { text: textCN };
          if (sel.storage) opt.storage = normChapterId(sel.storage);
          if (sel.target) opt.target = sel.target;
          if (sel.exp) opt.flag = String(sel.exp).trim();
          if (sel.eval) opt.cond = String(sel.eval).trim();
          if (sel.disabled === true || sel.disabled === 'true') opt.disabled = true;
          if (opt.storage && opt.storage !== chId) nextChapters.add(opt.storage);
          return opt;
        });
        instructions.push({ op: 'choice', options });
        // Note: do NOT emit sc.nexts fallback when scene has explicit selects (b402 has a redundant nexts->*402_a)
      }

      // Scene postevals (skip achievement errorCmds, keep real flags like sf.allcflag=1)
      if (Array.isArray(sc.postevals)) {
        for (const pe of sc.postevals) {
          const expr = String(pe || '').trim();
          if (!expr || expr.startsWith('kag.errorCmd(')) continue;
          instructions.push({ op: 'set_flag', expr });
        }
      }

      // Scene nexts (conditional and unconditional jumps)
      if ((!sc.selects || sc.selects.length === 0) && Array.isArray(sc.nexts) && sc.nexts.length > 0) {
        for (const n of sc.nexts) {
          const dstStorage = normChapterId(n.storage || chId);
          const dstTarget = n.target || '*start';
          if (dstStorage && dstStorage !== chId && dstStorage !== 'title') {
            nextChapters.add(dstStorage);
          }
          if (n.eval) {
            instructions.push({
              op: 'jump_if',
              cond: String(n.eval).trim(),
              storage: dstStorage,
              target: dstTarget,
            });
          } else {
            const jmp = {
              op: 'jump',
              storage: dstStorage,
              target: dstTarget,
            };
            if (dstStorage === 'title' && ENDING_CHAPTERS[chId]) {
              jmp.ending = ENDING_CHAPTERS[chId];
            }
            instructions.push(jmp);
          }
        }
      }
    }

    // In b999, strip the duplicate 3s static bubble wait after opening.mp4
    // (opening.mp4 already plays the bubbles + title sequence)
    if (chId === 'b999' && injectedOpening) {
      const openIdx = instructions.findIndex(x => x.op === 'movie' && x.id === 'opening');
      const bgmIdx = instructions.findIndex((x, i) => i > openIdx && x.op === 'bgm');
      if (openIdx >= 0 && bgmIdx > openIdx) {
        const cleaned = instructions.slice(openIdx + 1, bgmIdx).filter(x => {
          if (x.op === 'se' && x.file === 'se/se162b.ogg') return false;
          if (x.op === 'stop_se' && x.channel === 'lse1') return false;
          if (x.op === 'effect' && x.file === 'bg/fx_tatinoboruawa.png' && x.layer === 'bg3') return false;
          if (x.op === 'wait' && x.ms === 3000) return false;
          return true;
        });
        const removed = (bgmIdx - (openIdx + 1)) - cleaned.length;
        if (removed > 0) {
          instructions.splice(openIdx + 1, bgmIdx - (openIdx + 1), ...cleaned);
          for (const k of Object.keys(labels)) {
            if (labels[k] >= bgmIdx) labels[k] -= removed;
          }
        }
      }
    }

    totalDialogue += dialogueCount;
    totalInstructions += instructions.length;

    chapterData.push({
      id: chId,
      title: chTitle,
      dialogueCount,
      hasChoices,
      labels,
      instructions,
      voices: chVoices,
      nextChapters: [...nextChapters],
      ending: ENDING_CHAPTERS[chId] || null,
    });
  }

  console.log(`   Parsed ${chapterData.length} chapters: ${totalDialogue} dialogues, ${totalInstructions} instructions, ${totalChoices} choices (${totalOptions} options), ${totalMovies} movies`);
  console.log(`   Transforms: ${totalTransformPropsInst} insts with transform/anim (${totalAnimsCount} MoveAction anims); ${totalTransformOnlyEmitted}/${totalTransformOnlyFound} transform-only BG/EV camera ops emitted`);
  console.log(`   Fidelity ops: ${totalColorRects} color rects, ${totalBlurInsts} blur insts, ${totalGrayInsts} grayscale insts, ${totalEnvWaitsRecovered} envupdate waits (b101: fg=${b101Stats.fg}, color=${b101Stats.colorRects}, blur=${b101Stats.blur}, gray=${b101Stats.grayscale}, envWaits=${b101Stats.envWaits})`);
  console.log(`   Shared registries: ${bgAssets.size} bg/cg/fx, ${spriteCombos.size} fg combos, ${bgmAssets.size} bgm, ${seAssets.size} se, ${allVoiceMap.size} unique voices`);
  if (missingVoicesUpstream.length > 0) console.log(`   Upstream missing voices skipped (${missingVoicesUpstream.length}):`, missingVoicesUpstream);
  if (missingSeUpstream.length > 0) console.log(`   Upstream missing SE skipped (${missingSeUpstream.length}):`, missingSeUpstream);
  console.log(`   Skipped procedural/AMV overlays (${skippedEffects.size}):`, [...skippedEffects]);

  // ---------------------------------------------------------------------------
  // 3. Extract & Process Shared BG / CG / Overlays (aspect-preserving, capped)
  // ---------------------------------------------------------------------------
  const finalBgFile = new Map();  // slug -> "bg/xxx.(jpg|png)"
  const bgIsOpaque = new Map();   // slug -> boolean
  const bgMetaImages = {};        // "bg/xxx.(jpg|png)" -> { origW, origH, w, h }
  let maxBgOutW = 0, maxBgOutH = 0, maxBgOutPx = 0, largestBgDesc = '';
  let cappedBgCount = 0;

  function recordBgMeta(relFile, origW, origH, w, h) {
    bgMetaImages[relFile] = { origW, origH, w, h };
    if (w * h > maxBgOutPx) {
      maxBgOutPx = w * h;
      maxBgOutW = w;
      maxBgOutH = h;
      largestBgDesc = `${relFile} (${origW}x${origH} -> ${w}x${h})`;
    }
    if (Math.max(origW * SCALE, origH * SCALE) > BG_MAX_DIM || (origW * SCALE * origH * SCALE) > BG_MAX_PIXELS) {
      cappedBgCount++;
    }
  }

  let colorRectsGenerated = 0;
  function buildColorRectPng(slug, asset) {
    const [r, g, b, a] = asset.rgba;
    const target = computeTargetSize(asset.origW, asset.origH);
    const relFile = `bg/${slug}.png`;
    const outPath = path.join(BG_DIR, `${slug}.png`);
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0 || !SKIP_BG) {
      png.writePng(outPath, png.createImage(target.w, target.h, r, g, b, a), { alpha: true });
      colorRectsGenerated++;
    }
    finalBgFile.set(slug, relFile);
    bgIsOpaque.set(slug, asset.isOpaque);
    recordBgMeta(relFile, asset.origW, asset.origH, target.w, target.h);
  }

  if (SKIP_BG) {
    console.log(`3. [${REBAKE_FG ? '--rebake-fg' : '--scripts-only'}] Reusing existing bg_meta.json & generating color_rect PNGs...`);
    const existingBgMeta = JSON.parse(fs.readFileSync(path.join(SHARED_DIR, 'bg_meta.json'), 'utf8'));
    for (const [relFile, m] of Object.entries(existingBgMeta.images || {})) {
      recordBgMeta(relFile, m.origW, m.origH, m.w, m.h);
      const slug = path.basename(relFile, path.extname(relFile));
      finalBgFile.set(slug, relFile);
      bgIsOpaque.set(slug, relFile.toLowerCase().endsWith('.jpg') || slug.startsWith('lay_'));
    }
    for (const [slug, asset] of bgAssets.entries()) {
      if (asset.kind === 'color_rect') {
        buildColorRectPng(slug, asset);
      }
    }
    // Ensure all 6 clip_* mask PNGs are scaled from raw extractions and registered in bg_meta.json
    const clipMaskSources = [
      { slug: 'clip_waku', rel: 'bgimage.xp3/waku/clip_waku.png' },
      { slug: 'clip_w', rel: 'data.xp3/image/clip/clip_w.png' },
      { slug: 'clip_h', rel: 'data.xp3/image/clip/clip_h.png' },
      { slug: 'clip_str2l', rel: 'data.xp3/image/clip/clip_str2L.png' },
      { slug: 'clip_str2r', rel: 'data.xp3/image/clip/clip_str2R.png' },
      { slug: 'clip_str3r', rel: 'data.xp3/image/clip/clip_str3R.png' },
    ];
    let clipMasksGenerated = 0;
    for (const cm of clipMaskSources) {
      const srcPath = path.join(TMP_DIR, 'bg_raw', cm.rel);
      const outPath = path.join(BG_DIR, `${cm.slug}.png`);
      const relFile = `bg/${cm.slug}.png`;
      if (fs.existsSync(srcPath)) {
        const img = png.readPng(srcPath);
        const target = computeTargetSize(img.width, img.height);
        const resized = (img.width === target.w && img.height === target.h)
          ? img
          : png.resizeRgba(img, target.w, target.h);
        png.writePng(outPath, resized, { alpha: true });
        finalBgFile.set(cm.slug, relFile);
        bgIsOpaque.set(cm.slug, false);
        recordBgMeta(relFile, img.width, img.height, target.w, target.h);
        clipMasksGenerated++;
      } else if (fs.existsSync(outPath)) {
        const dims = getImageDimensions(outPath);
        if (dims && !bgMetaImages[relFile]) {
          recordBgMeta(relFile, PC_W, PC_H, dims.w, dims.h);
        }
      }
    }
    console.log(`   Generated ${colorRectsGenerated} color_rect PNGs and ${clipMasksGenerated} clip_* mask PNGs; bg_meta has ${Object.keys(bgMetaImages).length} images`);
  } else {
    console.log(`3. Extracting & converting shared BG/CG/overlays (scale=${SCALE}, maxDim=${BG_MAX_DIM}, maxPx=${BG_MAX_PIXELS})...`);
    const bgExtractRoot = path.join(TMP_DIR, 'bg_raw');
    const bgByArc = {};
    for (const asset of bgAssets.values()) {
      if (!asset.srcInfo) continue;
      if (!bgByArc[asset.srcInfo.arc]) bgByArc[asset.srcInfo.arc] = [];
      bgByArc[asset.srcInfo.arc].push(asset.srcInfo.path);
    }
    for (const [arc, entries] of Object.entries(bgByArc)) {
      console.log(`   Extracting ${entries.length} entries from ${arc}...`);
      extractFromXp3(arc, entries, path.join(bgExtractRoot, arc));
    }

    // Batch convert any non-png/non-jpg BG files (e.g., .tlg / .psd)
    const bgPngConvertDir = path.join(TMP_DIR, 'bg_png_conv');
    mkdirp(bgPngConvertDir);
    const bgNeedConvert = [];
    for (const asset of bgAssets.values()) {
      if (!asset.srcInfo) continue;
      const ext = path.extname(asset.srcInfo.path).toLowerCase();
      if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') {
        const srcPath = path.join(bgExtractRoot, asset.srcInfo.arc, asset.srcInfo.path);
        if (fs.existsSync(srcPath)) bgNeedConvert.push(srcPath);
      }
    }
    if (bgNeedConvert.length > 0) {
      console.log(`   Batch converting ${bgNeedConvert.length} non-PNG/JPG BG files via Image.Convert.exe...`);
      convertToPngBatch(bgNeedConvert, bgPngConvertDir, 40);
    }

    const jpegJobs = [];
    for (const [slug, asset] of bgAssets.entries()) {
      if (asset.kind === 'color_rect') {
        buildColorRectPng(slug, asset);
        continue;
      }
      if (asset.kind === 'solid') {
        const [r, g, b, a] = asset.rgba;
        const relFile = `bg/${slug}.png`;
        const outPath = path.join(BG_DIR, `${slug}.png`);
        png.writePng(outPath, png.createImage(VIEW_W, VIEW_H, r, g, b, a));
        finalBgFile.set(slug, relFile);
        bgIsOpaque.set(slug, true);
        recordBgMeta(relFile, PC_W, PC_H, VIEW_W, VIEW_H);
        continue;
      }

      const srcPath = path.join(bgExtractRoot, asset.srcInfo.arc, asset.srcInfo.path);
      if (!fs.existsSync(srcPath)) {
        console.warn(`   WARNING: missing extracted BG file ${srcPath}`);
        continue;
      }
      const ext = path.extname(srcPath).toLowerCase();
      const pngSrc = (ext === '.png' || ext === '.jpg' || ext === '.jpeg')
        ? srcPath
        : path.join(bgPngConvertDir, path.basename(srcPath, ext) + '.png');

      if (asset.kind === 'opaque_jpg') {
        const dims = getImageDimensions(srcPath);
        if (!dims) throw new Error(`Failed to read dimensions for ${srcPath}`);
        const target = computeTargetSize(dims.w, dims.h);
        const relFile = `bg/${slug}.jpg`;
        const outPath = path.join(BG_DIR, `${slug}.jpg`);
        jpegJobs.push({ src: srcPath, dst: outPath, w: target.w, h: target.h });
        finalBgFile.set(slug, relFile);
        bgIsOpaque.set(slug, true);
        recordBgMeta(relFile, dims.w, dims.h, target.w, target.h);
      } else if (asset.kind === 'overlay_png') {
        const img = png.readPng(pngSrc);
        const isOp = !hasTransparency(img);
        const target = computeTargetSize(img.width, img.height);
        const resized = (img.width === target.w && img.height === target.h)
          ? img
          : png.resizeRgba(img, target.w, target.h);
        const relFile = `bg/${slug}.png`;
        const outPath = path.join(BG_DIR, `${slug}.png`);
        png.writePng(outPath, resized, { alpha: true });
        finalBgFile.set(slug, relFile);
        bgIsOpaque.set(slug, isOp);
        recordBgMeta(relFile, img.width, img.height, target.w, target.h);
      } else {
        // auto_bg: inspect alpha; opaque -> JPEG q90, transparent -> RGBA PNG
        const img = png.readPng(pngSrc);
        const target = computeTargetSize(img.width, img.height);
        if (hasTransparency(img)) {
          const resized = (img.width === target.w && img.height === target.h)
            ? img
            : png.resizeRgba(img, target.w, target.h);
          const relFile = `bg/${slug}.png`;
          const outPath = path.join(BG_DIR, `${slug}.png`);
          png.writePng(outPath, resized, { alpha: true });
          finalBgFile.set(slug, relFile);
          bgIsOpaque.set(slug, false);
          recordBgMeta(relFile, img.width, img.height, target.w, target.h);
        } else {
          const relFile = `bg/${slug}.jpg`;
          const outPath = path.join(BG_DIR, `${slug}.jpg`);
          jpegJobs.push({ src: pngSrc, dst: outPath, w: target.w, h: target.h });
          finalBgFile.set(slug, relFile);
          bgIsOpaque.set(slug, true);
          recordBgMeta(relFile, img.width, img.height, target.w, target.h);
        }
      }
    }

    if (jpegJobs.length > 0) {
      console.log(`   Encoding ${jpegJobs.length} opaque BG/CG images as JPEG (q90, aspect-preserving)...`);
      convertImagesToJpegBatch(jpegJobs, 90);
    }
    console.log(`   BG meta: ${Object.keys(bgMetaImages).length} images, ${cappedBgCount} capped, largest = ${largestBgDesc}`);
  }

  const bgMeta = {
    version: 1,
    pcW: PC_W,
    pcH: PC_H,
    viewW: VIEW_W,
    viewH: VIEW_H,
    images: bgMetaImages,
  };

  // Patch BG/CG filenames AND fix opaque bg/ev images misclassified as 'effect'!
  let promotedToBg = 0;
  let promotedToCg = 0;
  for (const ch of chapterData) {
    for (const inst of ch.instructions) {
      if (inst.__bgSlug) {
        const slug = inst.__bgSlug;
        const origName = inst.__origName || '';
        const resolved = finalBgFile.get(slug);
        if (resolved) inst.file = resolved;
        const opaque = bgIsOpaque.get(slug) === true;

        // Keep partial-height color rects and clipped layers non-opaque so engine.js always composites them above bg/fg!
        if (inst.op === 'effect' && opaque && !inst.colorRect && !inst.clip && !/^(title_logo|fin\d+)/i.test(origName)) {
          inst.opaque = true;
          promotedToBg++;
        }
        delete inst.__bgSlug;
        delete inst.__origName;
        delete inst.__layerClass;
      } else if (inst.op === 'effect' && inst.solid) {
        inst.opaque = true;
      }
    }
  }
  console.log(`   Layer metadata applied: marked ${promotedToBg} opaque keyed layers (no destructive promotion)`);

  // ---------------------------------------------------------------------------
  // 4. Extract, Resolve & Composite Shared Character Sprites (FG)
  // ---------------------------------------------------------------------------
  const fgExtractRoot = path.join(TMP_DIR, 'fg_raw');
  const neededChars = [...new Set([...spriteCombos.values()].map(s => s.charJP))];
  extractFromXp3('fgimage.xp3', neededChars.map(ch => `${ch}.stand`), fgExtractRoot);

  const standInfo = {};
  const standByBase = {};
  const sinfoPbdEntries = [];
  for (const ch of neededChars) {
    const entries = parseStand(path.join(fgExtractRoot, `${ch}.stand`));
    standInfo[ch] = entries;
    for (const e of entries) {
      standByBase[e.filename] = e;
      if (!SKIP_FG_BAKE) {
        sinfoPbdEntries.push(`${e.filename}.sinfo`);
        sinfoPbdEntries.push(`${ch}/${e.filename}_s.pbd`);
      }
    }
  }

  let fgMeta;
  let fgScale;
  if (SKIP_FG_BAKE) {
    console.log('4. [--scripts-only] Reusing existing fg_meta.json & refreshing .stand offsets...');
    fgMeta = JSON.parse(fs.readFileSync(path.join(SHARED_DIR, 'fg_meta.json'), 'utf8'));
    fgScale = fgMeta.uniformScale || (VIEW_H / (fgMeta.maxSourceCanvasHeight || 1258));
    for (const sp of Object.values(fgMeta.sprites || {})) {
      const st = standByBase[sp.base];
      if (st) {
        sp.standOffset = { x: st.xoffset, y: st.yoffset };
        if (st.leveloffset) sp.leveloffset = st.leveloffset;
      }
    }
  } else {
    console.log('4. Extracting & compositing shared character sprites (fg/)...');
    extractFromXp3('fgimage.xp3', sinfoPbdEntries, fgExtractRoot);

    for (const ch of neededChars) {
      for (const e of standInfo[ch]) {
        e.sinfo = parseSinfo(path.join(fgExtractRoot, `${e.filename}.sinfo`));
        e.pbd = indexPbdLayers(parsePbdFile(path.join(fgExtractRoot, ch, `${e.filename}_s.pbd`)));
      }
    }

    const requiredTlgEntries = new Set();
    const comboPlans = [];
    let maxCanvasH = 0;

    for (const combo of spriteCombos.values()) {
      const variants = standInfo[combo.charJP];
      let chosen = variants.find(v => v.sinfo.dress[combo.dress] && v.sinfo.dress[combo.dress].diff && v.sinfo.dress[combo.dress].diff[combo.pose]);
      if (!chosen) chosen = variants.find(v => v.sinfo.dress[combo.dress]);
      if (!chosen) chosen = variants[0];

      const sinfo = chosen.sinfo;
      const pbd = chosen.pbd;
      if (pbd.canvas.height > maxCanvasH) maxCanvasH = pbd.canvas.height;

      const targetPaths = [];
      const dInfo = sinfo.dress[combo.dress];
      if (dInfo) {
        for (const b of (dInfo.base || [])) targetPaths.push(b);
        for (const df of (dInfo.diff[combo.pose] || [])) targetPaths.push(df);
      }

      const specifiedGroups = new Set();
      const faceTokens = (combo.face || '').split(':').filter(Boolean);
      for (const tok of faceTokens) {
        if (sinfo.fgaliases[tok]) {
          for (const sub of sinfo.fgaliases[tok]) {
            const mapped = sinfo.fgnames[sub];
            if (mapped && mapped !== 'dummy') {
              targetPaths.push(mapped);
              specifiedGroups.add(mapped.split('/')[0]);
            }
          }
        } else if (sinfo.fgnames[tok]) {
          const mapped = sinfo.fgnames[tok];
          if (mapped !== 'dummy') {
            targetPaths.push(mapped);
            specifiedGroups.add(mapped.split('/')[0]);
          }
        } else {
          targetPaths.push(tok);
        }
      }

      for (const fgGroup of sinfo.facegroups) {
        if (specifiedGroups.has(fgGroup)) continue;
        if (fgGroup === '頬') continue;
        const defaultLayer = pbd.layers.find(l => l.layer_type === 0 && l.visible === 1 && pbd.getFullPath(l).startsWith(fgGroup + '/'));
        if (defaultLayer) targetPaths.push(pbd.getFullPath(defaultLayer));
      }

      const layerMap = new Map();
      for (const tp of targetPaths) {
        if (tp === 'dummy') continue;
        const l = pbd.byPath.get(tp);
        if (l) layerMap.set(l.layer_id, l);
      }
      const drawLayers = [...layerMap.values()].sort((a, b) => b.pbdIndex - a.pbdIndex);

      for (const l of drawLayers) {
        requiredTlgEntries.add(`${combo.charJP}/${chosen.filename}_s_${l.layer_id}.tlg`);
      }
      comboPlans.push({ combo, chosen, drawLayers });
    }

    console.log(`   Extracting ${requiredTlgEntries.size} unique .tlg layers from fgimage.xp3...`);
    extractFromXp3('fgimage.xp3', [...requiredTlgEntries], fgExtractRoot);

    // Batch convert .tlg -> .png (unique basenames, e.g. tatr01_s_694.png)
    const fgPngCacheDir = path.join(TMP_DIR, 'fg_png_cache');
    mkdirp(fgPngCacheDir);
    const tlgToConvert = [];
    const tlgBasenameSeen = new Set();
    for (const tlgEntry of requiredTlgEntries) {
      const srcTlg = path.join(fgExtractRoot, tlgEntry);
      if (!fs.existsSync(srcTlg)) {
        console.warn(`   WARNING: missing tlg layer ${tlgEntry}`);
        continue;
      }
      const bn = path.basename(tlgEntry, '.tlg');
      if (tlgBasenameSeen.has(bn)) {
        throw new Error(`Duplicate TLG basename across characters: ${bn}`);
      }
      tlgBasenameSeen.add(bn);
      const outPng = path.join(fgPngCacheDir, `${bn}.png`);
      if (!fs.existsSync(outPng) || fs.statSync(outPng).size === 0) {
        tlgToConvert.push(srcTlg);
      }
    }
    console.log(`   Batch converting ${tlgToConvert.length} new .tlg layers via Image.Convert.exe (cached: ${requiredTlgEntries.size - tlgToConvert.length})...`);
    convertToPngBatch(tlgToConvert, fgPngCacheDir, 80);

    // Preload decoded layer PNGs into memory (only what exists)
    const layerImgCache = new Map();
    for (const tlgEntry of requiredTlgEntries) {
      const bn = path.basename(tlgEntry, '.tlg');
      const outPng = path.join(fgPngCacheDir, `${bn}.png`);
      if (fs.existsSync(outPng) && fs.statSync(outPng).size > 0) {
        layerImgCache.set(tlgEntry, png.readPng(outPng));
      }
    }

    fgScale = Math.min(1.0, FG_BASE_M_OVER_S * SCALE_Y);
    console.log(`   Compositing ${comboPlans.length} character sprites (HD uniform scale = ${fgScale.toFixed(6)}, 1:1 with _m @ ${VIEW_H}p, maxCanvasH = ${maxCanvasH})...`);

    fgMeta = {
      canvas: { width: VIEW_W, height: VIEW_H },
      sourceTier: 's',
      uniformScale: Number(fgScale.toFixed(6)),
      maxSourceCanvasHeight: maxCanvasH,
      sprites: {},
    };

    let doneFg = 0;
    for (const { combo, chosen, drawLayers } of comboPlans) {
      const { width: cw, height: ch } = chosen.pbd.canvas;
      const canvas = png.createImage(cw, ch, 0, 0, 0, 0);
      for (const l of drawLayers) {
        const tlgEntry = `${combo.charJP}/${chosen.filename}_s_${l.layer_id}.tlg`;
        const img = layerImgCache.get(tlgEntry);
        if (!img) continue;
        png.compositeOver(canvas, img, l.left, l.top, (l.opacity !== undefined ? l.opacity : 255) / 255);
      }

      const cropped = png.cropAlphaBounds(canvas, 2, 2);
      const dstW = Math.max(1, Math.round(cropped.width * fgScale));
      const dstH = Math.max(1, Math.round(cropped.height * fgScale));
      const resized = png.resizeRgba(cropped.image, dstW, dstH);

      const outPath = path.join(FG_DIR, `${combo.key}.png`);
      png.writePng(outPath, resized, { alpha: true });

      const srcCenterX = cw / 2;
      const anchorX = Number(((srcCenterX - cropped.x) / cropped.width).toFixed(4));
      const anchorY = Number(((ch - cropped.y) / cropped.height).toFixed(4));

      fgMeta.sprites[combo.file] = {
        char: CHAR_MAP[combo.charJP] || combo.charJP,
        base: chosen.filename,
        dress: combo.dress,
        pose: combo.pose,
        face: combo.face,
        width: dstW,
        height: dstH,
        anchorX,
        anchorY,
        srcCanvas: { width: cw, height: ch },
        crop: { x: cropped.x, y: cropped.y, width: cropped.width, height: cropped.height },
        standOffset: { x: chosen.xoffset, y: chosen.yoffset },
        ...(chosen.leveloffset ? { leveloffset: chosen.leveloffset } : {}),
        layerCount: drawLayers.length,
      };

      doneFg++;
      if (doneFg % 200 === 0 || doneFg === comboPlans.length) {
        console.log(`     composited ${doneFg}/${comboPlans.length} sprites`);
      }
    }
    layerImgCache.clear();
  }

  // Compute exact PC-matched FG placement & scale using KiriKiri perspective (K=100) + grounded feet anchor
  // (replaces the old uniformScale / eye-pivot pass which shrank all sprites ~1.8-2.0x and floated zpos=100 sprites).
  let refinedFgCount = 0;
  let maxEmittedFgZoom = 0;
  let maxEmittedFgZoomInfo = null;
  let fgOver400Count = 0;
  for (const ch of chapterData) {
    for (const inst of ch.instructions) {
      if (inst.op !== 'fg') continue;
      const sp = fgMeta.sprites[inst.file];
      const pcX = inst.__pcX !== undefined ? inst.__pcX : 0;
      const pcY = inst.__pcY !== undefined ? inst.__pcY : 0;
      const baseZoom = inst.__baseZoom !== undefined ? inst.__baseZoom : 100;
      const zVal = inst.__zVal !== undefined ? inst.__zVal : (inst.z || 0);
      const posScale = (FG_Z_FOCAL + zVal > 1) ? (FG_Z_FOCAL / (FG_Z_FOCAL + zVal)) : 1;
      const sToPc = FG_BASE_M_OVER_S * posScale * (baseZoom / 100);
      const xOff = (sp && sp.standOffset && sp.standOffset.x) || 0;
      if (inst.clip === 'bg/clip_waku.png' && inst.link) {
        // Linked face-window (waku.png 389x477 / clip_waku 377x465).
        // Position is relative to the linked waku layer's animated center; C compose() adds linked (x, y).
        // Verified against PC b101 #103: eyes/bow scale is ~0.84x of z=0 standing sprite, hair top ~40 PC px below clip_waku top.
        const wakuZoom = Math.max(50, Math.round(baseZoom * 0.84));
        const spH = (sp && sp.height) || 547;
        const aY = (sp && sp.anchorY !== undefined) ? sp.anchorY : 1.0;
        inst.zoom = wakuZoom;
        inst.x = Math.round((PC_W / 2 + (pcX + xOff)) * SCALE);
        inst.y = Math.round(VIEW_H * 0.5 + (-232.5 + 40) * SCALE_Y + spH * (wakuZoom / 100) * aY);
        if (Array.isArray(inst.anims) && inst.anims.length > 0) {
          inst.anims = mapFgAnimsToCanvas(inst.anims, { mode: 'waku', xOff, posScale: 1, spH, aY, zoom: wakuZoom, baseZoom, fgScale });
        }
      } else if (inst.clip === 'bg/clip_w.png' && !inst.link && zVal <= -50) {
        // Full-width eye cut-in strip (clip_w bbox y=[155..404], center y=280 PC px).
        // Keep exact PC zoom (e.g. 375 for tnat in b101 #37) and center eye line inside clip_w instead of anchoring feet.
        const cutinZoom = Math.max(10, Math.round(sToPc * SCALE_Y / fgScale * 100));
        const spH = (sp && sp.height) || 758;
        const aY = (sp && sp.anchorY !== undefined) ? sp.anchorY : 1.0;
        const eyeFromTop = spH * 0.092;
        const targetEyeY = (280 + (pcY * -0.12)) * SCALE_Y;
        inst.zoom = cutinZoom;
        inst.x = Math.round((PC_W / 2 + (pcX + xOff)) * SCALE);
        inst.y = Math.round(targetEyeY + (spH * aY - eyeFromTop) * (cutinZoom / 100));
        if (Array.isArray(inst.anims) && inst.anims.length > 0) {
          inst.anims = mapFgAnimsToCanvas(inst.anims, { mode: 'cutin', xOff, posScale: 1, spH, aY, eyeFromTop, zoom: cutinZoom, baseZoom, fgScale });
        }
      } else {
        const spH = (sp && sp.height) || 547;
        const aY = (sp && sp.anchorY !== undefined) ? sp.anchorY : 1.0;
        const effScale = posScale * (baseZoom / 100);
        const loX = interpLevelOffsetX(sp, posScale * 100);
        const padTot = (sp && sp.srcCanvas && sp.crop) ? Math.max(0, sp.srcCanvas.height - sp.crop.height) : 0;
        const padShiftPc = FG_PAD_SHIFT_COEF * padTot * sToPc;
        const headTopPc = (FG_HEAD_TOP_BASE_PC - FG_HEAD_TOP_SLOPE_PC * effScale) - padShiftPc - pcY * posScale;
        inst.zoom = Math.max(10, Math.round(sToPc * SCALE_Y / fgScale * 100));
        inst.x = Math.round((PC_W / 2 + (pcX + xOff) * posScale + loX) * SCALE);
        inst.y = Math.round(headTopPc * SCALE_Y + spH * (inst.zoom / 100) * aY);
        if (Array.isArray(inst.anims) && inst.anims.length > 0) {
          inst.anims = mapFgAnimsToCanvas(inst.anims, { mode: 'stand', xOff, loX, padShiftPc, posScale, spH, aY, zoom: inst.zoom, baseZoom, fgScale });
        }
      }
      if (inst.zoom > 400) fgOver400Count++;
      if (inst.zoom > maxEmittedFgZoom) {
        maxEmittedFgZoom = inst.zoom;
        maxEmittedFgZoomInfo = { ch: ch.id, file: inst.file, z: inst.z, baseZoom, zoom: inst.zoom };
      }
      refinedFgCount++;
      delete inst.__pcX;
      delete inst.__pcY;
      delete inst.__baseZoom;
      delete inst.__zVal;
      delete inst.__offsetY;
    }
  }
  console.log(`   FG PC-matched pass refined ${refinedFgCount} sprites (K=${FG_Z_FOCAL}, base_m/s=${FG_BASE_M_OVER_S}, feetBelow=${FG_FEET_BELOW_PC}, >400 clamp: ${fgOver400Count}, maxZoom=${maxEmittedFgZoom} ${JSON.stringify(maxEmittedFgZoomInfo)})`);

  // ---------------------------------------------------------------------------
  // 5. Extract Shared Audio (BGM, SE) & Chapter-Local Voices (.opus)
  // ---------------------------------------------------------------------------
  const voiceExtractRoot = path.join(TMP_DIR, 'voice_raw');
  if (SKIP_AUDIO) {
    console.log(`5. [${REBAKE_FG ? '--rebake-fg' : '--scripts-only'}] Skipping audio/voice extraction (reusing existing dist_assets/full audio)...`);
  } else {
    console.log('5. Extracting shared BGM/SE and chapter-local voices...');
    const audioExtractRoot = path.join(TMP_DIR, 'audio_raw');
    const bgmEntries = [...bgmAssets.values()].map(i => i.path);
    const seEntries = [...seAssets.values()].map(i => i.path);
    extractFromXp3('data.xp3', [...bgmEntries, ...seEntries], audioExtractRoot);

    for (const [key, info] of bgmAssets.entries()) {
      const src = path.join(audioExtractRoot, info.path);
      const dst = path.join(BGM_DIR, `${key}${path.extname(info.path).toLowerCase()}`);
      if (fs.existsSync(src)) fs.copyFileSync(src, dst);
    }
    for (const [key, info] of seAssets.entries()) {
      const src = path.join(audioExtractRoot, info.path);
      const dst = path.join(SE_DIR, `${key}${path.extname(info.path).toLowerCase()}`);
      if (fs.existsSync(src)) fs.copyFileSync(src, dst);
    }

    const voiceByArc = {};
    for (const info of allVoiceMap.values()) {
      if (!voiceByArc[info.arc]) voiceByArc[info.arc] = [];
      voiceByArc[info.arc].push(info.path);
    }
    for (const [arc, entries] of Object.entries(voiceByArc)) {
      console.log(`   Extracting ${entries.length} voice files from ${arc}...`);
      extractFromXp3(arc, entries, path.join(voiceExtractRoot, arc));
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Write per-chapter script.json + voice/, shared/fg_meta.json, chapters.json
  // ---------------------------------------------------------------------------
  console.log('6. Writing chapters/*, shared/fg_meta.json, and chapters.json...');
  const chaptersManifest = [];
  for (const ch of chapterData) {
    const chDir = path.join(CHAPTERS_DIR, ch.id);
    const chVoiceDir = path.join(chDir, 'voice');
    mkdirp(chVoiceDir);

    if (!SKIP_AUDIO) {
      for (const [vn, info] of ch.voices.entries()) {
        const src = path.join(voiceExtractRoot, info.arc, info.path);
        const dst = path.join(chVoiceDir, `${vn}${path.extname(info.path).toLowerCase()}`);
        if (fs.existsSync(src)) fs.copyFileSync(src, dst);
      }
    }

    const scriptObj = {
      meta: {
        id: ch.id,
        source: `${ch.id}.ks.scn`,
        title: ch.title,
        language: 'zh-CN',
        viewport: { width: VIEW_W, height: VIEW_H },
        dialogueCount: ch.dialogueCount,
        instructionCount: ch.instructions.length,
        hasChoices: ch.hasChoices,
        ...(ch.ending ? { ending: ch.ending } : {}),
      },
      labels: ch.labels,
      instructions: ch.instructions,
    };
    fs.writeFileSync(path.join(chDir, 'script.json'), JSON.stringify(scriptObj), 'utf8');

    chaptersManifest.push({
      id: ch.id,
      title: ch.title,
      file: `chapters/${ch.id}/script.json`,
      dialogueCount: ch.dialogueCount,
      instructionCount: ch.instructions.length,
      voiceCount: ch.voices.size,
      hasChoices: ch.hasChoices,
      labels: Object.keys(ch.labels),
      nextChapters: ch.nextChapters,
      ...(ch.ending ? { ending: ch.ending } : {}),
    });
  }

  fs.writeFileSync(path.join(SHARED_DIR, 'bg_meta.json'), JSON.stringify(bgMeta), 'utf8');
  fs.writeFileSync(path.join(SHARED_DIR, 'fg_meta.json'), JSON.stringify(fgMeta), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'chapters.json'), JSON.stringify(chaptersManifest, null, 2), 'utf8');

  // ---------------------------------------------------------------------------
  // 7. Strict 100% Integrity Validation
  // ---------------------------------------------------------------------------
  console.log('7. Running strict integrity validation across all 34 chapters...');
  const chapterMap = new Map(chapterData.map(c => [c.id, c]));
  const missingAssets = [];
  const brokenJumps = [];
  const badEffectOverlays = [];
  let checkedAssetRefs = 0;
  let checkedVoiceRefs = 0;
  let checkedJumpRefs = 0;

  for (const ch of chapterData) {
    const chVoiceDir = path.join(CHAPTERS_DIR, ch.id);
    for (const inst of ch.instructions) {
      // Check shared asset file references
      if (inst.file && inst.op !== 'voice') {
        checkedAssetRefs++;
        if (inst.op === 'movie' && SKIP_VIDEO) {
          // Allow skipping video check when invoked with --skip-video
        } else {
          const full = path.join(SHARED_DIR, inst.file);
          if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
            missingAssets.push({ ch: ch.id, op: inst.op, file: inst.file });
          }
        }
        // Verify no opaque unclipped bg*.jpg / bge*.jpg emitted as 'effect' without inst.opaque === true
        if (inst.op === 'effect' && /^bg\/bge?\d+.*\.jpg$/i.test(inst.file) && inst.opaque !== true && !inst.clip) {
          badEffectOverlays.push({ ch: ch.id, file: inst.file });
        }
      }
      // Check chapter-local voice references
      if (inst.op === 'voice' && inst.file) {
        checkedVoiceRefs++;
        const full = path.join(chVoiceDir, inst.file);
        if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
          missingAssets.push({ ch: ch.id, op: 'voice', file: inst.file });
        }
      }
      if (inst.voice) {
        const full = path.join(chVoiceDir, inst.voice);
        if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
          missingAssets.push({ ch: ch.id, op: 'text.voice', file: inst.voice });
        }
      }
      // Check jump / jump_if targets
      if (inst.op === 'jump' || inst.op === 'jump_if') {
        checkedJumpRefs++;
        if (inst.storage !== 'title') {
          const dst = chapterMap.get(inst.storage);
          if (!dst) {
            brokenJumps.push({ ch: ch.id, op: inst.op, storage: inst.storage, target: inst.target, reason: 'missing_chapter' });
          } else if (inst.target && dst.labels[inst.target] === undefined) {
            brokenJumps.push({ ch: ch.id, op: inst.op, storage: inst.storage, target: inst.target, reason: 'missing_label' });
          }
        }
      }
      // Check choice option targets
      if (inst.op === 'choice') {
        for (const opt of inst.options) {
          if (opt.disabled || !opt.storage) continue;
          checkedJumpRefs++;
          const dst = chapterMap.get(opt.storage);
          if (!dst) {
            brokenJumps.push({ ch: ch.id, op: 'choice', storage: opt.storage, target: opt.target, reason: 'missing_chapter' });
          } else if (opt.target && dst.labels[opt.target] === undefined) {
            brokenJumps.push({ ch: ch.id, op: 'choice', storage: opt.storage, target: opt.target, reason: 'missing_label' });
          }
        }
      }
    }
  }

  const stats = {
    bg: dirStats(BG_DIR),
    fg: dirStats(FG_DIR),
    bgm: dirStats(BGM_DIR),
    se: dirStats(SE_DIR),
    video: dirStats(VIDEO_DIR),
    chapters: dirStats(CHAPTERS_DIR),
  };
  const bgMetaBytes = fs.statSync(path.join(SHARED_DIR, 'bg_meta.json')).size;
  const sharedMetaBytes = fs.statSync(path.join(SHARED_DIR, 'fg_meta.json')).size + bgMetaBytes;
  const chaptersJsonBytes = fs.statSync(path.join(OUT_DIR, 'chapters.json')).size;
  const totalBytes = Object.values(stats).reduce((s, x) => s + x.bytes, 0) + sharedMetaBytes + chaptersJsonBytes;

  console.log('\n=== FULL BUILD COMPLETE ===');
  console.log(`Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`Chapters: ${chapterData.length}, Dialogues: ${totalDialogue}, Instructions: ${totalInstructions}`);
  console.log(`Choices: ${totalChoices} (${totalOptions} options), Movies: ${totalMovies}`);
  console.log(`Checked: ${checkedAssetRefs} shared asset refs, ${checkedVoiceRefs} voice refs, ${checkedJumpRefs} jump/choice targets`);
  console.log(`Missing assets: ${missingAssets.length}`);
  if (missingAssets.length > 0) console.log('  sample:', missingAssets.slice(0, 20));
  console.log(`Broken jumps: ${brokenJumps.length}`);
  if (brokenJumps.length > 0) console.log('  sample:', brokenJumps.slice(0, 20));
  console.log(`Bad opaque 'effect' overlays: ${badEffectOverlays.length}`);
  if (badEffectOverlays.length > 0) console.log('  sample:', badEffectOverlays.slice(0, 20));
  console.log('Folder stats:', stats);
  console.log(`Total dist_assets/full size: ${(totalBytes / (1024 * 1024)).toFixed(2)} MB`);

  if (missingAssets.length > 0 || brokenJumps.length > 0 || badEffectOverlays.length > 0) {
    process.exitCode = 1;
  }
}

main();
