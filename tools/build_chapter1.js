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
const TMP_DIR = path.join(ROOT, 'raw_test', 'build_ch01_tmp');
const OUT_DIR = path.join(ROOT, 'dist_assets', 'ch01');

const SCN_PATH = path.join(ROOT, 'raw_test', 'sample', 'b101.ks.scn');
const VIEW_W = 472;
const VIEW_H = 266;
const PC_W = 1280;
const PC_H = 720;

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

// Zoom multipliers for cz_* depth levels
const POS_ZOOM = {
  cz_s: 70,
  cz_m: 85,
  cz_w: 100,
  cz_l: 120,
  cz_ll: 145,
};

// Known AlphaMovie effect name -> static altStorage PNG in data.xp3/video/ (from envinit.tjs)
const AMV_STATIC_ALT = {
  '12_立ち上る泡': 'tatinoboruawa',
  '13_海底': 'kaitei',
  '13_気泡': 'kihou',
  '15_沈殿物の煙': 'tindenbutu',
  '56_霧': 'kiri',
  '94_電脳空間にダイブ': 'dennoukuukan',
};

// Solid color layer names from envinit.tjs
const SOLID_LAYERS = {
  lay_black: [0, 0, 0, 255],
  lay_white: [255, 255, 255, 255],
  lay_red: [255, 0, 0, 255],
  lay_pink: [255, 192, 203, 255],
};

// Helper: ensure directory exists
function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

// Helper: clean ASCII filename slug
function toAsciiSlug(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// Helper: batch extract from an XP3 archive into destDir
function extractFromXp3(arcFileName, entries, destDir) {
  const unique = [...new Set(entries.filter(Boolean))];
  if (unique.length === 0) return;
  mkdirp(destDir);
  const arcPath = path.join(STEAM_DIR, arcFileName);

  // Batch keeping command line well under Windows 32KB limit
  let batch = [];
  let len = 0;
  for (const e of unique) {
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

// Helper: load XP3 index lists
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

// Parse .sinfo file
function parseSinfo(filePath) {
  const buf = fs.readFileSync(filePath);
  let text;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString('utf16le');
  else text = buf.toString('utf8');

  const dress = {}; // dressName -> { base: [], diff: { poseName: [] } }
  const facegroups = [];
  const fgnames = {}; // alias -> "group/layer"
  const fgaliases = {}; // alias -> [fgname...]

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

// Parse .stand file (simple TJS array-of-dicts format)
function parseStand(filePath) {
  const buf = fs.readFileSync(filePath);
  let text = (buf[0] === 0xff && buf[1] === 0xfe) ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
  const entries = [];
  const blockRe = /%\[([\s\S]*?)\]/g;
  let m;
  while ((m = blockRe.exec(text)) !== null) {
    const body = m[1];
    const fn = body.match(/"filename"\s*=>\s*"([^"]+)"/);
    const xo = body.match(/"xoffset"\s*=>\s*(-?\d+)/);
    const yo = body.match(/"yoffset"\s*=>\s*(-?\d+)/);
    if (fn) {
      entries.push({
        filename: fn[1],
        xoffset: xo ? Number(xo[1]) : 0,
        yoffset: yo ? Number(yo[1]) : 0,
      });
    }
  }
  return entries;
}

// Build layer lookup map from parsed .pbd array
function indexPbdLayers(pbdData) {
  const canvas = { width: pbdData[0].width, height: pbdData[0].height };
  const byId = new Map();
  const layers = [];
  for (let i = 1; i < pbdData.length; i++) {
    const l = pbdData[i];
    byId.set(l.layer_id, l);
    layers.push(l);
  }
  // Build full path for every layer: e.g. "私服/ベース", "眉/眉5"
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
      // Also store bare name fallback if unique
      if (!byPath.has(l.name)) byPath.set(l.name, { ...l, fullPath: fp, pbdIndex: i });
    }
  }
  return { canvas, layers, byPath, getFullPath };
}

// Encode an RGBA image to JPEG via PowerShell System.Drawing (batch script for speed)
function convertImagesToJpegBatch(jobs, quality = 90) {
  if (jobs.length === 0) return;
  const manifestPath = path.join(TMP_DIR, 'jpeg_jobs.json');
  fs.writeFileSync(manifestPath, JSON.stringify(jobs, null, 2), 'utf8');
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
  $srcAspect = $src.Width / $src.Height
  $dstAspect = $j.w / $j.h
  if ([Math]::Abs($srcAspect - $dstAspect) -gt 0.01) {
    if ($srcAspect -gt $dstAspect) {
      $cw = [int][Math]::Round($src.Height * $dstAspect)
      $cx = [int][Math]::Floor(($src.Width - $cw) / 2)
      $rect = New-Object System.Drawing.Rectangle($cx, 0, $cw, $src.Height)
    } else {
      $ch = [int][Math]::Round($src.Width / $dstAspect)
      $cy = [int][Math]::Floor(($src.Height - $ch) / 2)
      $rect = New-Object System.Drawing.Rectangle(0, $cy, $src.Width, $ch)
    }
    $g.DrawImage($src, (New-Object System.Drawing.Rectangle(0, 0, [int]$j.w, [int]$j.h)), $rect, [System.Drawing.GraphicsUnit]::Pixel)
  } else {
    $g.DrawImage($src, 0, 0, [int]$j.w, [int]$j.h)
  }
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

// Convert a batch of .tlg / .jpg files to .png into outDir using Image.Convert.exe
function convertToPngWithGarbro(srcFilePath, outDir) {
  mkdirp(outDir);
  execFileSync(IMG_CONVERT, ['-t', 'png', srcFilePath], { cwd: outDir, stdio: 'pipe' });
  const base = path.basename(srcFilePath, path.extname(srcFilePath));
  return path.join(outDir, base + '.png');
}

// Check if an image has any non-opaque pixel (alpha < 250)
function hasTransparency(img) {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] < 250) return true;
  }
  return false;
}

// Read numeric action parameter (last numeric value set for a key in action array)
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

// Format face key into concise ASCII slug
function makeSpriteKey(charJP, dress, pose, face) {
  const slug = CHAR_MAP[charJP] || toAsciiSlug(charJP);
  const faceParts = (face || '')
    .split(':')
    .filter(Boolean)
    .map(part => {
      const m = part.match(/^([^\d]+)([0-9a-zA-Z]+)$/);
      if (!m) return toAsciiSlug(part);
      const grpMap = { '眉': 'b', '目': 'e', '口': 'm', '足': 'f', '頬': 'c' };
      return (grpMap[m[1]] || toAsciiSlug(m[1])) + m[2];
    });
  return `${slug}_${dress || 'd1'}_${pose || 'p1'}${faceParts.length ? '_' + faceParts.join('_') : ''}`;
}

// Clean Chinese speaker name (JP fallback if CN slot null)
const SPEAKER_FALLBACK = {
  'アトリ': '亚托莉',
  'キャサリン': '凯瑟琳',
  '水菜萌': '水菜萌',
  '夏生': '夏生',
  '打ち上げ中継': '早间广播',
};

function main() {
  const t0 = Date.now();
  console.log('=== ATRI Chapter 1 (b101.ks.scn) Asset & Script Pipeline ===');

  mkdirp(TMP_DIR);
  const bgDir = path.join(OUT_DIR, 'bg');
  const fgDir = path.join(OUT_DIR, 'fg');
  const voiceDir = path.join(OUT_DIR, 'voice');
  const bgmDir = path.join(OUT_DIR, 'bgm');
  const seDir = path.join(OUT_DIR, 'se');
  [bgDir, fgDir, voiceDir, bgmDir, seDir].forEach(mkdirp);

  console.log('1. Loading XP3 archive indexes...');
  const idx = loadXp3Indexes();

  console.log('2. Parsing PSB v3 scenario:', SCN_PATH);
  const psb = parsePsbFile(SCN_PATH);
  const root = psb.root;
  const scenes = root.scenes;

  // Build flat instruction stream + collect all referenced assets
  console.log('3. Collecting asset references and building instruction stream...');
  const bgAssets = new Map();     // logicalName -> { type: 'image'|'solid'|'amv_alt'|'skip', file, srcInfo }
  const spriteCombos = new Map(); // spriteKey -> { charJP, dress, pose, face, file }
  const voiceAssets = new Map();  // voiceName -> srcInfo
  const bgmAssets = new Map();    // bgmName -> srcInfo
  const seAssets = new Map();     // seName -> srcInfo
  const skippedEffects = new Set();

  function registerBgAsset(rawName, role) {
    if (!rawName) return null;
    if (rawName.startsWith('color,')) {
      // Dynamic color mask/bar (e.g. letterbox) - ignore as static BG file, record as overlay hint
      return { skip: true, reason: 'dynamic_color' };
    }
    if (SOLID_LAYERS[rawName]) {
      if (!bgAssets.has(rawName)) {
        bgAssets.set(rawName, { kind: 'solid', rgba: SOLID_LAYERS[rawName], name: rawName, role });
      }
      return { file: `bg/${rawName}.png`, name: rawName };
    }
    if (AMV_STATIC_ALT[rawName]) {
      const altStem = AMV_STATIC_ALT[rawName];
      const info = findInIndexes(idx, altStem, ['data.xp3'], ['.png']);
      if (info) {
        const slug = `fx_${altStem}`;
        if (!bgAssets.has(slug)) {
          bgAssets.set(slug, { kind: 'overlay_png', srcInfo: info, name: slug, role: 'effect' });
        }
        return { file: `bg/${slug}.png`, name: rawName, isEffect: true };
      }
    }
    const info = findInIndexes(idx, rawName, ['bgimage.xp3', 'vol1.xp3', 'data.xp3'], ['.png', '.jpg', '.tlg']);
    if (info) {
      const slug = toAsciiSlug(rawName);
      if (!bgAssets.has(slug)) {
        const isJpg = info.path.toLowerCase().endsWith('.jpg');
        const isCg = /^ev\d+/i.test(rawName);
        const isOverlay = /^(item|bgi_|mask_|clip_|waku)/i.test(rawName);
        bgAssets.set(slug, {
          kind: isOverlay ? 'overlay_png' : (isJpg ? 'opaque_jpg' : 'auto_bg'),
          srcInfo: info,
          name: slug,
          origName: rawName,
          role: isCg ? 'cg' : (isOverlay ? 'overlay' : 'bg'),
        });
      }
      return { info: bgAssets.get(slug), slug, isCg: /^ev\d+/i.test(rawName), isOverlay: /^(item|bgi_|mask_|clip_|waku)/i.test(rawName) };
    }
    skippedEffects.add(rawName);
    return { skip: true, reason: 'amv_or_procedural' };
  }

  // First pass: register all assets & emit raw instructions (BG/FG extensions finalized after image inspection)
  const instructions = [];
  let dialogueCount = 0;
  let activeCharSlots = new Map(); // slotName -> charJP

  for (let si = 0; si < scenes.length; si++) {
    const sc = scenes[si];
    const titleCN = Array.isArray(sc.title) ? sc.title[2] : sc.title;
    instructions.push({
      op: 'scene_start',
      label: sc.label || `*scene${si}`,
      title: titleCN || '',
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
            voiceAssets.set(vn, vInfo);
            const ext = path.extname(vInfo.path).toLowerCase();
            voiceFile = `voice/${vn}${ext}`;
            instructions.push({
              op: 'voice',
              file: voiceFile,
              char: spJP ? (CHAR_MAP[spJP] || spJP) : undefined,
            });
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
        if (typeof cmd === 'number') {
          // State snapshot checkpoint (save/backlog point), skip for linear instruction stream
          continue;
        }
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
        } else if (cmd === 'er') {
          instructions.push({ op: 'clear_text' });
        } else if (cmd === 'envupdate') {
          const uIdx = line.indexOf('update');
          const upd = uIdx >= 0 ? line[uIdx + 1] : null;
          if (!Array.isArray(upd)) continue;

          for (const op of upd) {
            if (Array.isArray(op)) {
              if (op[0] === 'del') {
                const name = op[1];
                if (activeCharSlots.has(name)) {
                  activeCharSlots.delete(name);
                  instructions.push({ op: 'clear_fg', slot: name });
                } else if (name === 'bg') {
                  instructions.push({ op: 'clear_bg' });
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
                }
              }
              continue;
            }

            // Visual layers (stage / event / bu)
            const imgObj = op.redraw && op.redraw.imageFile;
            const showmode = op.showmode;

            // Hide / clear layer
            if (showmode === 2 && !imgObj) {
              if (activeCharSlots.has(op.name)) {
                activeCharSlots.delete(op.name);
                instructions.push({ op: 'clear_fg', slot: op.name });
              }
              continue;
            }

            if (!imgObj || !imgObj.file) continue;

            // Character sprite (.stand)
            if (imgObj.file.endsWith('.stand')) {
              const charJP = imgObj.file.replace(/\.stand$/, '');
              const opts = imgObj.options || {};
              const dress = opts.dress || 'd1';
              const pose = opts.pose || 'p1';
              const face = opts.face || '';
              const key = makeSpriteKey(charJP, dress, pose, face);
              if (!spriteCombos.has(key)) {
                spriteCombos.set(key, { key, charJP, dress, pose, face, file: `fg/${key}.png` });
              }

              const posName = (op.redraw && op.redraw.posName) || null;
              const rawX = extractActionNumber(op.action, 'xpos');
              const rawY = extractActionNumber(op.action, 'ypos');
              const rawZoom = extractActionNumber(op.action, 'zoomx');
              const rawZ = extractActionNumber(op.action, 'zpos');

              const pcX = rawX !== undefined ? rawX : (posName && POS_X_PC[posName] !== undefined ? POS_X_PC[posName] : 0);
              const pcY = rawY !== undefined ? rawY : 0;
              const zoom = rawZoom !== undefined ? rawZoom : (posName && POS_ZOOM[posName] !== undefined ? POS_ZOOM[posName] : 100);
              const mappedX = Math.round((PC_W / 2 + pcX) * (VIEW_W / PC_W));
              const mappedY = Math.round(VIEW_H + pcY * (VIEW_H / PC_H) * 0.25); // base anchor near bottom

              activeCharSlots.set(op.name, charJP);
              instructions.push({
                op: 'fg',
                slot: op.name,
                char: CHAR_MAP[charJP] || charJP,
                file: `fg/${key}.png`,
                pos: posName || 'cx_c',
                x: Math.max(0, Math.min(VIEW_W, mappedX)),
                y: mappedY,
                zoom,
                z: rawZ !== undefined ? Math.round(rawZ) : 0,
                ...(op.trans && op.trans.time ? { transMs: Number(op.trans.time) } : {}),
              });
              continue;
            }

            // Background / CG / Overlay
            const reg = registerBgAsset(imgObj.file, op.class);
            if (!reg || reg.skip) continue;

            const transMs = op.trans && op.trans.time ? Number(op.trans.time) : 0;
            const transMethod = (op.trans && op.trans.method) || (transMs > 0 ? 'crossfade' : 'cut');

            if (reg.file) {
              // solid / fx alt already finalized
              if (SOLID_LAYERS[reg.name]) {
                instructions.push({
                  op: op.class === 'stage' ? 'bg' : 'effect',
                  file: reg.file,
                  layer: op.name,
                  ...(transMs ? { transMs } : {}),
                });
              } else {
                instructions.push({
                  op: 'effect',
                  file: reg.file,
                  layer: op.name,
                  ...(transMs ? { transMs } : {}),
                });
              }
            } else if (reg.isCg) {
              instructions.push({
                op: 'cg',
                __bgSlug: reg.slug,
                file: `bg/${reg.slug}.jpg`, // patched after export
                trans: transMethod,
                ...(transMs ? { transMs } : {}),
              });
            } else if (op.class === 'stage' && op.name === 'bg') {
              instructions.push({
                op: 'bg',
                __bgSlug: reg.slug,
                file: `bg/${reg.slug}.jpg`, // patched after export
                trans: transMethod,
                ...(transMs ? { transMs } : {}),
              });
            } else {
              instructions.push({
                op: 'effect',
                __bgSlug: reg.slug,
                file: `bg/${reg.slug}.png`, // patched after export
                layer: op.name,
                ...(transMs ? { transMs } : {}),
              });
            }
          }
        }
      }
    }

    // Scene jump / nexts
    if (Array.isArray(sc.nexts) && sc.nexts.length > 0) {
      const n = sc.nexts[0];
      if (n.storage && n.storage !== root.name) {
        instructions.push({ op: 'jump', target: n.storage, label: n.target || '*start' });
      }
    }
  }

  console.log(`   Collected: ${dialogueCount} dialogue lines, ${bgAssets.size} bg/cg/overlay, ${spriteCombos.size} fg combos, ${voiceAssets.size} voices, ${bgmAssets.size} bgm, ${seAssets.size} se`);
  console.log(`   Skipped procedural/AMV overlays (${skippedEffects.size}):`, [...skippedEffects]);

  // ---------------------------------------------------------------------------
  // 4. Extract & Process BG / CG / Overlays
  // ---------------------------------------------------------------------------
  console.log('4. Extracting & resizing backgrounds/CGs/overlays to 472x266...');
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

  const finalBgFile = new Map(); // slug -> "bg/xxx.(jpg|png)"
  const jpegJobs = [];
  const bgPngConvertDir = path.join(TMP_DIR, 'bg_png_conv');
  mkdirp(bgPngConvertDir);

  for (const [slug, asset] of bgAssets.entries()) {
    if (asset.kind === 'solid') {
      const [r, g, b, a] = asset.rgba;
      const outPath = path.join(bgDir, `${slug}.png`);
      png.writePng(outPath, png.createImage(VIEW_W, VIEW_H, r, g, b, a));
      finalBgFile.set(slug, `bg/${slug}.png`);
      continue;
    }

    const srcPath = path.join(bgExtractRoot, asset.srcInfo.arc, asset.srcInfo.path);
    if (!fs.existsSync(srcPath)) {
      console.warn(`   WARNING: missing extracted BG file ${srcPath}`);
      continue;
    }

    if (asset.kind === 'opaque_jpg') {
      const outPath = path.join(bgDir, `${slug}.jpg`);
      jpegJobs.push({ src: srcPath, dst: outPath, w: VIEW_W, h: VIEW_H });
      finalBgFile.set(slug, `bg/${slug}.jpg`);
    } else if (asset.kind === 'overlay_png') {
      const pngSrc = srcPath.toLowerCase().endsWith('.png') ? srcPath : convertToPngWithGarbro(srcPath, bgPngConvertDir);
      const img = png.readPng(pngSrc);
      const resized = png.coverResizeRgba(img, VIEW_W, VIEW_H);
      const outPath = path.join(bgDir, `${slug}.png`);
      png.writePng(outPath, resized, { alpha: true });
      finalBgFile.set(slug, `bg/${slug}.png`);
    } else {
      // auto_bg: inspect alpha; opaque -> crisp JPEG q90, alpha -> RGBA PNG
      const pngSrc = srcPath.toLowerCase().endsWith('.png') ? srcPath : convertToPngWithGarbro(srcPath, bgPngConvertDir);
      const img = png.readPng(pngSrc);
      if (hasTransparency(img)) {
        const resized = png.coverResizeRgba(img, VIEW_W, VIEW_H);
        const outPath = path.join(bgDir, `${slug}.png`);
        png.writePng(outPath, resized, { alpha: true });
        finalBgFile.set(slug, `bg/${slug}.png`);
      } else {
        const outPath = path.join(bgDir, `${slug}.jpg`);
        jpegJobs.push({ src: pngSrc, dst: outPath, w: VIEW_W, h: VIEW_H });
        finalBgFile.set(slug, `bg/${slug}.jpg`);
      }
    }
  }

  if (jpegJobs.length > 0) {
    console.log(`   Encoding ${jpegJobs.length} opaque BG/CG images as JPEG (q90, ${VIEW_W}x${VIEW_H})...`);
    convertImagesToJpegBatch(jpegJobs, 90);
  }

  // Patch BG/CG filenames in instruction stream
  for (const inst of instructions) {
    if (inst.__bgSlug) {
      const resolved = finalBgFile.get(inst.__bgSlug);
      if (resolved) inst.file = resolved;
      delete inst.__bgSlug;
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Extract, Resolve & Composite Character Sprites (FG)
  // ---------------------------------------------------------------------------
  console.log('5. Extracting & compositing character sprites (fg/)...');
  const fgExtractRoot = path.join(TMP_DIR, 'fg_raw');
  const neededChars = [...new Set([...spriteCombos.values()].map(s => s.charJP))];
  const fgMetaEntries = [];
  for (const ch of neededChars) {
    fgMetaEntries.push(`${ch}.stand`);
  }
  extractFromXp3('fgimage.xp3', fgMetaEntries, fgExtractRoot);

  // Parse .stand files to find all .sinfo / _s.pbd files for these characters
  const standInfo = {}; // charJP -> [{ filename, xoffset, yoffset, sinfo, pbd }]
  const sinfoPbdEntries = [];
  for (const ch of neededChars) {
    const entries = parseStand(path.join(fgExtractRoot, `${ch}.stand`));
    standInfo[ch] = entries;
    for (const e of entries) {
      sinfoPbdEntries.push(`${e.filename}.sinfo`);
      sinfoPbdEntries.push(`${ch}/${e.filename}_s.pbd`);
    }
  }
  extractFromXp3('fgimage.xp3', sinfoPbdEntries, fgExtractRoot);

  for (const ch of neededChars) {
    for (const e of standInfo[ch]) {
      e.sinfo = parseSinfo(path.join(fgExtractRoot, `${e.filename}.sinfo`));
      e.pbd = indexPbdLayers(parsePbdFile(path.join(fgExtractRoot, ch, `${e.filename}_s.pbd`)));
    }
  }

  // Resolve exact layers for each of the sprite combos
  const requiredTlgEntries = new Set();
  const comboPlans = [];
  let maxCanvasH = 0;

  for (const combo of spriteCombos.values()) {
    const variants = standInfo[combo.charJP];
    // Choose variant (.sinfo) that defines the requested pose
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

    // Resolve face parts (expand fgalias if present)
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

    // Include default visible facegroup layers (like 足1) if not explicitly overridden
    for (const fgGroup of sinfo.facegroups) {
      if (specifiedGroups.has(fgGroup)) continue;
      // Only add if the group has a layer marked visible===1 in pbd (skip 頬 which is optional blush)
      if (fgGroup === '頬') continue;
      const defaultLayer = pbd.layers.find(l => l.layer_type === 0 && l.visible === 1 && pbd.getFullPath(l).startsWith(fgGroup + '/'));
      if (defaultLayer) targetPaths.push(pbd.getFullPath(defaultLayer));
    }

    // Map paths to pbd layer objects, deduplicate, sort bottom-to-top (descending pbdIndex)
    const layerMap = new Map();
    for (const tp of targetPaths) {
      if (tp === 'dummy') continue;
      const l = pbd.byPath.get(tp);
      if (l) layerMap.set(l.layer_id, l);
    }
    const drawLayers = [...layerMap.values()].sort((a, b) => b.pbdIndex - a.pbdIndex);

    for (const l of drawLayers) {
      const tlgPath = `${combo.charJP}/${chosen.filename}_s_${l.layer_id}.tlg`;
      requiredTlgEntries.add(tlgPath);
    }
    comboPlans.push({ combo, chosen, drawLayers });
  }

  console.log(`   Extracting ${requiredTlgEntries.size} unique .tlg layers from fgimage.xp3...`);
  extractFromXp3('fgimage.xp3', [...requiredTlgEntries], fgExtractRoot);

  // Convert all unique .tlg layers to .png & cache decoded RGBA in memory
  console.log(`   Decoding ${requiredTlgEntries.size} .tlg layers via Image.Convert.exe...`);
  const fgPngCacheDir = path.join(TMP_DIR, 'fg_png_cache');
  mkdirp(fgPngCacheDir);
  const layerImgCache = new Map();
  for (const tlgEntry of requiredTlgEntries) {
    const srcTlg = path.join(fgExtractRoot, tlgEntry);
    if (!fs.existsSync(srcTlg)) {
      console.warn(`   WARNING: missing tlg layer ${tlgEntry}`);
      continue;
    }
    const outPng = path.join(fgPngCacheDir, tlgEntry.replace(/[\/\\]/g, '__').replace(/\.tlg$/i, '.png'));
    const convDir = path.join(fgPngCacheDir, '_work');
    const converted = convertToPngWithGarbro(srcTlg, convDir);
    fs.renameSync(converted, outPng);
    layerImgCache.set(tlgEntry, png.readPng(outPng));
  }

  // Uniform scale so largest _s canvas fits comfortably in 266px height
  // (slightly > 1.0 crop? No: use exact uniform scale so full canvas height fits VIEW_H=266, preserving inter-character height ratios!)
  const fgScale = VIEW_H / maxCanvasH;
  console.log(`   Compositing ${comboPlans.length} character sprites (uniform scale = ${fgScale.toFixed(4)}, maxCanvasH = ${maxCanvasH})...`);

  const fgMeta = {
    canvas: { width: VIEW_W, height: VIEW_H },
    sourceTier: 's',
    uniformScale: Number(fgScale.toFixed(6)),
    maxSourceCanvasHeight: maxCanvasH,
    sprites: {},
  };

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

    const outPath = path.join(fgDir, `${combo.key}.png`);
    png.writePng(outPath, resized, { alpha: true });

    // Record exact anchor relative to source canvas center-bottom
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
      layerCount: drawLayers.length,
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Extract Audio Assets (Voice .opus, BGM .ogg, SE .ogg) verbatim
  // ---------------------------------------------------------------------------
  console.log('6. Extracting audio assets (voice/.opus, bgm/.ogg, se/.ogg)...');
  const voiceExtractRoot = path.join(TMP_DIR, 'voice_raw');
  const voiceByArc = {};
  for (const [vn, info] of voiceAssets.entries()) {
    if (!voiceByArc[info.arc]) voiceByArc[info.arc] = [];
    voiceByArc[info.arc].push(info.path);
  }
  for (const [arc, entries] of Object.entries(voiceByArc)) {
    extractFromXp3(arc, entries, path.join(voiceExtractRoot, arc));
  }
  for (const [vn, info] of voiceAssets.entries()) {
    const src = path.join(voiceExtractRoot, info.arc, info.path);
    const dst = path.join(voiceDir, `${vn}${path.extname(info.path).toLowerCase()}`);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }

  const audioExtractRoot = path.join(TMP_DIR, 'audio_raw');
  const bgmEntries = [...bgmAssets.values()].map(i => i.path);
  const seEntries = [...seAssets.values()].map(i => i.path);
  extractFromXp3('data.xp3', [...bgmEntries, ...seEntries], audioExtractRoot);
  for (const [key, info] of bgmAssets.entries()) {
    const src = path.join(audioExtractRoot, info.path);
    const dst = path.join(bgmDir, `${key}${path.extname(info.path).toLowerCase()}`);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }
  for (const [key, info] of seAssets.entries()) {
    const src = path.join(audioExtractRoot, info.path);
    const dst = path.join(seDir, `${key}${path.extname(info.path).toLowerCase()}`);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }

  // ---------------------------------------------------------------------------
  // 7. Write script.json & fg_meta.json
  // ---------------------------------------------------------------------------
  console.log('7. Writing script.json and fg_meta.json...');
  const scriptObj = {
    meta: {
      source: 'b101.ks.scn',
      chapter: 1,
      title: '打捞作业',
      language: 'zh-CN',
      viewport: { width: VIEW_W, height: VIEW_H },
      dialogueCount,
      instructionCount: instructions.length,
    },
    instructions,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'script.json'), JSON.stringify(scriptObj, null, 2), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'fg_meta.json'), JSON.stringify(fgMeta, null, 2), 'utf8');

  // ---------------------------------------------------------------------------
  // 8. Validate every single asset reference
  // ---------------------------------------------------------------------------
  console.log('8. Validating all asset references...');
  const refs = new Set();
  const missing = [];
  for (const inst of instructions) {
    if (inst.file) {
      refs.add(inst.file);
      const full = path.join(OUT_DIR, inst.file);
      if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
        missing.push({ op: inst.op, file: inst.file });
      }
    }
    if (inst.voice) {
      refs.add(inst.voice);
      const full = path.join(OUT_DIR, inst.voice);
      if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
        missing.push({ op: 'text.voice', file: inst.voice });
      }
    }
  }

  // Directory size summary
  function dirStats(dir) {
    let count = 0, bytes = 0;
    for (const f of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, f));
      if (st.isFile()) { count++; bytes += st.size; }
    }
    return { count, bytes, mb: Number((bytes / (1024 * 1024)).toFixed(2)) };
  }
  const stats = {
    bg: dirStats(bgDir),
    fg: dirStats(fgDir),
    voice: dirStats(voiceDir),
    bgm: dirStats(bgmDir),
    se: dirStats(seDir),
  };
  const totalBytes = Object.values(stats).reduce((s, x) => s + x.bytes, 0)
    + fs.statSync(path.join(OUT_DIR, 'script.json')).size
    + fs.statSync(path.join(OUT_DIR, 'fg_meta.json')).size;

  console.log('\n=== BUILD COMPLETE ===');
  console.log(`Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`Dialogue lines: ${dialogueCount}, Instructions: ${instructions.length}`);
  console.log(`Unique referenced files: ${refs.size}, Missing: ${missing.length}`);
  if (missing.length > 0) console.log('Missing:', missing.slice(0, 20));
  console.log('Folder stats:', stats);
  console.log(`Total dist_assets/ch01 size: ${(totalBytes / (1024 * 1024)).toFixed(2)} MB`);
}

main();
