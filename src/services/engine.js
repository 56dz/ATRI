// Full 34-chapter script interpreter and safe flag evaluator for ATRI X6 Pro (v1.1.0)
import * as native from './native.js';

export const ROOT_DIR = '/userdisk/atri';
export const SHARED_DIR = '/userdisk/atri/shared';
export const CHAPTERS_DIR = '/userdisk/atri/chapters';
export const CHAPTERS_JSON = '/userdisk/atri/chapters.json';
export const FIRST_CHAPTER = 'b999';
export const TRUE_END_CHAPTER = 'b701';
export const TITLE_BGM = 'bgm/bgm20.ogg';

function charUnits(ch) {
  const code = ch.charCodeAt(0);
  if (code <= 0x7f) return 1;
  if (ch === '“' || ch === '”' || ch === '‘' || ch === '’') return 1;
  return 2;
}

export function cleanDialogueText(raw) {
  if (!raw) return '';
  let s = String(raw).replace(/\\n/g, '\n').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  s = s.trim();
  if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
    s = s.slice(1, s.length - 1);
  }
  return s.trim();
}

const NO_LINE_START = '。、，！？；：.,!?;:)）」』】》…—';

export function wrapDialogueText(text, maxUnits) {
  const limit = maxUnits || 48;
  const paras = String(text || '').split('\n');
  const lines = [];
  for (let p = 0; p < paras.length; p++) {
    const para = paras[p];
    if (!para) continue;
    let cur = '';
    let u = 0;
    for (let i = 0; i < para.length; i++) {
      const ch = para.charAt(i);
      const w = charUnits(ch);
      const isKinsoku = NO_LINE_START.indexOf(ch) >= 0;
      if (u + w > limit && cur.length > 0 && !(isKinsoku && u + w <= limit + 4)) {
        lines.push(cur);
        cur = ch;
        u = w;
      } else {
        cur += ch;
        u += w;
      }
    }
    if (cur.length > 0) lines.push(cur);
  }
  return lines.length > 0 ? lines.join('\n') : '';
}

export function clipText(str, maxChars) {
  const s = String(str || '').replace(/\n/g, ' ');
  return s.length > maxChars ? s.slice(0, maxChars) + '…' : s;
}

// -------- Safe expression parser (zero eval / Function) --------
function readAtom(tok, flags, sf) {
  const t = String(tok || '').trim();
  if (!t) return 0;
  if (t === 'true') return 1;
  if (t === 'false') return 0;
  const vm = t.match(/^(f|sf)\.([a-zA-Z_][a-zA-Z0-9_]*)$/);
  if (vm) {
    const bag = vm[1] === 'sf' ? sf : flags;
    const v = bag ? bag[vm[2]] : 0;
    return typeof v === 'number' ? v : (Number(v) || 0);
  }
  const n = Number(t);
  return isNaN(n) ? 0 : n;
}

function evalArith(expr, flags, sf) {
  const s = String(expr || '').trim();
  if (!s) return 0;
  // Split into signed terms on + and - (outside leading sign)
  let total = 0;
  let i = 0;
  let sign = 1;
  while (i < s.length) {
    while (i < s.length && s.charAt(i) === ' ') i++;
    if (i >= s.length) break;
    const ch = s.charAt(i);
    if (ch === '+') {
      sign = 1;
      i++;
      continue;
    }
    if (ch === '-') {
      sign = -sign;
      i++;
      continue;
    }
    let start = i;
    while (i < s.length && s.charAt(i) !== '+' && s.charAt(i) !== '-') {
      i++;
    }
    const token = s.slice(start, i).trim();
    if (token) {
      total += sign * readAtom(token, flags, sf);
      sign = 1;
    }
  }
  return total;
}

function evalSimpleCond(expr, flags, sf) {
  const s = String(expr || '').trim();
  if (!s) return true;
  const m = s.match(/^(.+?)(==|!=|>=|<=|>|<)(.+)$/);
  if (!m) {
    return evalArith(s, flags, sf) !== 0;
  }
  const lv = evalArith(m[1], flags, sf);
  const op = m[2];
  const rv = evalArith(m[3], flags, sf);
  if (op === '==') return lv === rv;
  if (op === '!=') return lv !== rv;
  if (op === '>=') return lv >= rv;
  if (op === '<=') return lv <= rv;
  if (op === '>') return lv > rv;
  if (op === '<') return lv < rv;
  return false;
}

export function evalCond(expr, flags, sf) {
  const s = String(expr || '').trim();
  if (!s) return true;
  const orParts = s.split('||');
  for (let i = 0; i < orParts.length; i++) {
    const andParts = orParts[i].split('&&');
    let allOk = true;
    for (let j = 0; j < andParts.length; j++) {
      if (!evalSimpleCond(andParts[j], flags, sf)) {
        allOk = false;
        break;
      }
    }
    if (allOk) return true;
  }
  return false;
}

export function execSetFlag(expr, flags, sf) {
  const res = { changedF: false, changedSf: false };
  const s = String(expr || '').trim();
  if (!s) return res;
  const stmts = s.split(';');
  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i].trim();
    if (!stmt) continue;
    const eqIdx = stmt.indexOf('=');
    if (eqIdx <= 0) continue;
    const lhs = stmt.slice(0, eqIdx).trim();
    const rhs = stmt.slice(eqIdx + 1).trim();
    const lm = lhs.match(/^(f|sf)\.([a-zA-Z_][a-zA-Z0-9_]*)$/);
    if (!lm) continue;
    const val = evalArith(rhs, flags, sf);
    if (lm[1] === 'sf') {
      if (sf) {
        sf[lm[2]] = val;
        res.changedSf = true;
      }
    } else if (flags) {
      flags[lm[2]] = val;
      res.changedF = true;
    }
  }
  return res;
}

const LAYER_BASE_ORDER = {
  bg: 0,
  bg2: 1,
  bg3: 2,
  bg4: 3,
  ev: 10,
  ev1: 11,
  ev2: 12,
  ev3: 13,
  ev4: 14,
  ev5: 15,
  ev10: 20,
  cutin: 30,
};

function layerBaseOrder(name) {
  if (Object.prototype.hasOwnProperty.call(LAYER_BASE_ORDER, name)) {
    return LAYER_BASE_ORDER[name];
  }
  return 18;
}

function effectLayerOrder(a, b) {
  const oa = layerBaseOrder(a);
  const ob = layerBaseOrder(b);
  if (oa !== ob) return oa - ob;
  return a < b ? -1 : (a > b ? 1 : 0);
}

function isOpaqueAsset(entry) {
  if (!entry || !entry.file) return false;
  if (entry.opaque === true || entry.solid === true) return true;
  const f = String(entry.file).toLowerCase();
  if (f.endsWith('.jpg') || f.endsWith('.jpeg')) return true;
  if (f.indexOf('lay_white') >= 0 || f.indexOf('lay_black') >= 0) return true;
  return false;
}

function isFxOverlay(entry) {
  if (!entry || !entry.file) return false;
  const f = String(entry.file).toLowerCase();
  return f.indexOf('fx_') >= 0 || f.indexOf('bgi_') >= 0 || f.indexOf('mask_') >= 0 || f.indexOf('clip_') >= 0 || f.indexOf('title_logo') >= 0 || f.indexOf('fin0') >= 0;
}

function normalizeAccelForNative(accel) {
  if (accel === -1 || accel === '-1' || accel === 'decel') return 'acdec';
  if (accel === 1 || accel === '1' || accel === 'accel') return 'acacc';
  if (accel === 0 || accel === '0') return 'const';
  if (accel === 'acdec' || accel === 'acacc' || accel === 'acaccdec' || accel === 'const') return accel;
  return 'acdec';
}

function readNum(v) {
  return (typeof v === 'number' && !isNaN(v)) ? v : undefined;
}

function applyTransformToLayer(entry, inst, snapAnimsToEnd) {
  if (!entry || !inst) return [];
  const x = readNum(inst.x);
  const y = readNum(inst.y);
  const zx = readNum(inst.zoomX);
  const zy = readNum(inst.zoomY);
  const op = readNum(inst.opacity);
  const rot = readNum(inst.rotate);
  if (x !== undefined) entry.x = x;
  if (y !== undefined) entry.y = y;
  if (zx !== undefined) entry.zoomX = zx;
  if (zy !== undefined) entry.zoomY = zy;
  if (op !== undefined) entry.opacity = op;
  if (rot !== undefined) entry.rotate = rot;

  const added = [];
  if (Array.isArray(inst.anims) && inst.anims.length > 0) {
    for (let i = 0; i < inst.anims.length; i++) {
      const a = inst.anims[i];
      if (!a || !a.prop) continue;
      const type = a.type || 'move';
      if (type === 'move') {
        if (typeof a.end !== 'number' || isNaN(a.end)) continue;
        if (snapAnimsToEnd) {
          if (a.prop === 'x') entry.x = a.end;
          else if (a.prop === 'y') entry.y = a.end;
          else if (a.prop === 'zoomX') entry.zoomX = a.end;
          else if (a.prop === 'zoomY') entry.zoomY = a.end;
          else if (a.prop === 'zoom') entry.zoom = a.end;
          else if (a.prop === 'opacity') entry.opacity = a.end;
          else if (a.prop === 'rotate') entry.rotate = a.end;
        } else {
          added.push({
            prop: a.prop,
            type: 'move',
            start: (typeof a.start === 'number' && !isNaN(a.start)) ? a.start : null,
            end: a.end,
            time: (typeof a.time === 'number' && a.time >= 0) ? a.time : 0,
            delay: (typeof a.delay === 'number' && a.delay > 0) ? a.delay : 0,
            accel: normalizeAccelForNative(a.accel),
            amp: 0,
            cycle: 100,
          });
        }
      } else if (!snapAnimsToEnd && typeof a.amp === 'number' && !isNaN(a.amp) && a.amp !== 0) {
        added.push({
          prop: a.prop,
          type,
          start: null,
          end: 0,
          time: (typeof a.time === 'number' && a.time >= 0) ? a.time : 200,
          delay: (typeof a.delay === 'number' && a.delay > 0) ? a.delay : 0,
          accel: 'const',
          amp: a.amp,
          cycle: (typeof a.cycle === 'number' && a.cycle > 0) ? a.cycle : 100,
        });
      }
    }
  }
  return added;
}

export class ScriptRunner {
  constructor() {
    this.chapters = [];
    this.chapterId = FIRST_CHAPTER;
    this.meta = {
      id: FIRST_CHAPTER,
      title: '沉没的星星',
      dialogueCount: 13,
      instructionCount: 0,
      hasChoices: false,
    };
    this.labels = {};
    this.instructions = [];
    this.loaded = false;
    this.pc = 0;

    this.flags = { sen_flag: 0 };
    this.sf = { allcflag: 0 };
    this.onSfChanged = null;

    this.activeBg = null;
    this.lastBgWasCg = false;
    this.activeEffects = {};
    this.activeFgs = {};
    this.layerSeq = 0;
    this._lastBaseLayer = null;
    this.pendingVoice = null;
    this.currentDialogue = null;
    this.currentBgm = null;
    this.pendingChoice = null;
    this.chapterEnded = false;
  }

  setSfRef(sfObj, onChanged) {
    this.sf = sfObj || { allcflag: 0 };
    this.onSfChanged = typeof onChanged === 'function' ? onChanged : null;
  }

  loadChaptersList() {
    const res = native.readText(CHAPTERS_JSON);
    if (!res || !res.ok || !res.text) {
      return { ok: false, error: (res && res.error) ? res.error : 'chapters.json read failed' };
    }
    try {
      const list = JSON.parse(res.text);
      if (Array.isArray(list)) {
        this.chapters = list;
        return { ok: true, chapters: list };
      }
      return { ok: false, error: 'chapters.json invalid' };
    } catch (e) {
      return { ok: false, error: 'chapters.json parse failed' };
    }
  }

  getTotalDialogues() {
    let sum = 0;
    for (let i = 0; i < this.chapters.length; i++) {
      sum += Number(this.chapters[i].dialogueCount) || 0;
    }
    return sum;
  }

  loadChapter(chapterId) {
    const id = chapterId || FIRST_CHAPTER;
    const dir = CHAPTERS_DIR + '/' + id;
    native.setChapterDir(dir);
    const res = native.readText(dir + '/script.json');
    if (!res || !res.ok || !res.text) {
      return { ok: false, error: (res && res.error) ? res.error : ('read failed: ' + id) };
    }
    try {
      const data = JSON.parse(res.text);
      this.chapterId = id;
      this.meta = data.meta || {
        id,
        title: id,
        dialogueCount: 0,
        instructionCount: 0,
      };
      if (!this.meta.id) this.meta.id = id;
      this.labels = (data.labels && typeof data.labels === 'object') ? data.labels : {};
      this.instructions = Array.isArray(data.instructions) ? data.instructions : [];
      this.loaded = true;
      this.pc = 0;
      this.pendingVoice = null;
      this.pendingChoice = null;
      this.currentDialogue = null;
      this.chapterEnded = false;
      return { ok: true, meta: this.meta };
    } catch (e) {
      return { ok: false, error: 'parse failed: ' + id };
    }
  }

  resetVisualAndAudio() {
    native.clearAllFg();
    native.clearEffects();
    native.clearBg();
    native.stopVoice();
    native.stopSe('');
    this.activeBg = null;
    this.lastBgWasCg = false;
    this.activeEffects = {};
    this.activeFgs = {};
    this.layerSeq = 0;
    this._lastBaseLayer = null;
    this.pendingVoice = null;
    this.pendingChoice = null;
    this.currentDialogue = null;
    this.currentBgm = null;
    this.chapterEnded = false;
  }

  _emitEffects() {
    this._syncVisuals('cut', 0);
  }

  _getLogicalLayer(layerName) {
    if (layerName === 'bg') return this.activeBg;
    if (this.activeEffects && Object.prototype.hasOwnProperty.call(this.activeEffects, layerName)) {
      return this.activeEffects[layerName];
    }
    return null;
  }

  _sendLayerFilter(nativeSlot, entry) {
    if (!entry) return;
    const blur = typeof entry.blur === 'number' ? entry.blur : 0;
    const grayscale = !!entry.grayscale;
    const g = Array.isArray(entry.gamma) ? entry.gamma : null;
    const gr = g && typeof g[0] === 'number' ? g[0] : 1.0;
    const gg = g && typeof g[1] === 'number' ? g[1] : 1.0;
    const gb = g && typeof g[2] === 'number' ? g[2] : 1.0;
    const oc = Array.isArray(entry.overcolor) ? entry.overcolor : null;
    const ocA = oc && typeof oc[0] === 'number' ? oc[0] : 0;
    const ocR = oc && typeof oc[1] === 'number' ? oc[1] : 0;
    const ocG = oc && typeof oc[2] === 'number' ? oc[2] : 0;
    const ocB = oc && typeof oc[3] === 'number' ? oc[3] : 0;
    if (blur <= 0 && !grayscale && gr === 1.0 && gg === 1.0 && gb === 1.0 && ocA <= 0) return;
    if (nativeSlot === 'bg') {
      native.setBgFilter(blur, grayscale, gr, gg, gb, ocA, ocR, ocG, ocB);
    } else {
      native.setEffectFilter(nativeSlot, blur, grayscale, gr, gg, gb, ocA, ocR, ocG, ocB);
    }
  }

  _sendFgFilter(slot, entry) {
    if (!entry) return;
    const blur = typeof entry.blur === 'number' ? entry.blur : 0;
    const grayscale = !!entry.grayscale;
    const g = Array.isArray(entry.gamma) ? entry.gamma : null;
    const gr = g && typeof g[0] === 'number' ? g[0] : 1.0;
    const gg = g && typeof g[1] === 'number' ? g[1] : 1.0;
    const gb = g && typeof g[2] === 'number' ? g[2] : 1.0;
    const oc = Array.isArray(entry.overcolor) ? entry.overcolor : null;
    const ocA = oc && typeof oc[0] === 'number' ? oc[0] : 0;
    const ocR = oc && typeof oc[1] === 'number' ? oc[1] : 0;
    const ocG = oc && typeof oc[2] === 'number' ? oc[2] : 0;
    const ocB = oc && typeof oc[3] === 'number' ? oc[3] : 0;
    if (blur <= 0 && !grayscale && gr === 1.0 && gg === 1.0 && gb === 1.0 && ocA <= 0) return;
    native.setFgFilter(slot, blur, grayscale, gr, gg, gb, ocA, ocR, ocG, ocB);
  }

  _sendLayerTransformAndAnims(nativeSlot, entry, anims) {
    if (!entry) return;
    const x = typeof entry.x === 'number' ? entry.x : 0;
    const y = typeof entry.y === 'number' ? entry.y : 0;
    const zx = typeof entry.zoomX === 'number' ? entry.zoomX : 100;
    const zy = typeof entry.zoomY === 'number' ? entry.zoomY : 100;
    const op = typeof entry.opacity === 'number' ? entry.opacity : 1.0;
    const rot = typeof entry.rotate === 'number' ? entry.rotate : 0.0;
    if (nativeSlot === 'bg') {
      native.setBgTransform(x, y, zx, zy, op, rot);
    } else {
      native.setEffectTransform(nativeSlot, x, y, zx, zy, op, rot);
    }
    if (Array.isArray(anims) && anims.length > 0) {
      for (let i = 0; i < anims.length; i++) {
        const a = anims[i];
        native.addLayerAnim(nativeSlot, a.prop, a.start, a.end, a.time, a.delay, a.accel,
          a.type || 'move', a.amp || 0, a.cycle || 100);
      }
    }
  }

  _syncVisuals(bgTrans, bgTransMs, pendingAnimsByLayer) {
    // Collect active foreground sprites and find the back-most fg zpos
    const fgKeys = Object.keys(this.activeFgs);
    const hasFg = fgKeys.length > 0;
    let minFgZ = Infinity;
    for (let i = 0; i < fgKeys.length; i++) {
      const f = this.activeFgs[fgKeys[i]];
      const fz = (typeof f.z === 'number') ? f.z : 0;
      if (fz < minFgZ) minFgZ = fz;
    }

    // Build sorted list of all active stage/event layers (bottom -> top)
    const candidates = [];
    if (this.activeBg && this.activeBg.file) {
      candidates.push({
        layer: 'bg',
        cls: 'stage',
        file: this.activeBg.file,
        opacity: typeof this.activeBg.opacity === 'number' ? this.activeBg.opacity : 1.0,
        x: typeof this.activeBg.x === 'number' ? this.activeBg.x : 0,
        y: typeof this.activeBg.y === 'number' ? this.activeBg.y : 0,
        zoomX: typeof this.activeBg.zoomX === 'number' ? this.activeBg.zoomX : 100,
        zoomY: typeof this.activeBg.zoomY === 'number' ? this.activeBg.zoomY : 100,
        opaque: isOpaqueAsset(this.activeBg),
        solid: !!this.activeBg.solid,
        blur: typeof this.activeBg.blur === 'number' ? this.activeBg.blur : 0,
        grayscale: !!this.activeBg.grayscale,
        gamma: Array.isArray(this.activeBg.gamma) ? this.activeBg.gamma : null,
        overcolor: Array.isArray(this.activeBg.overcolor) ? this.activeBg.overcolor : null,
        rotate: typeof this.activeBg.rotate === 'number' ? this.activeBg.rotate : 0,
        z: typeof this.activeBg.z === 'number' ? this.activeBg.z : 0,
        order: typeof this.activeBg.order === 'number' ? this.activeBg.order : 0,
        seq: this.activeBg.seq || 0,
      });
    }
    const efKeys = Object.keys(this.activeEffects);
    for (let i = 0; i < efKeys.length; i++) {
      const k = efKeys[i];
      const ef = this.activeEffects[k];
      if (!ef || !ef.file) continue;
      candidates.push({
        layer: k,
        cls: ef.cls || (k.indexOf('bg') === 0 ? 'stage' : 'event'),
        file: ef.file,
        opacity: typeof ef.opacity === 'number' ? ef.opacity : 1.0,
        x: typeof ef.x === 'number' ? ef.x : 0,
        y: typeof ef.y === 'number' ? ef.y : 0,
        zoomX: typeof ef.zoomX === 'number' ? ef.zoomX : 100,
        zoomY: typeof ef.zoomY === 'number' ? ef.zoomY : 100,
        opaque: isOpaqueAsset(ef) && !ef.clip,
        solid: !!ef.solid,
        blur: typeof ef.blur === 'number' ? ef.blur : 0,
        grayscale: !!ef.grayscale,
        gamma: Array.isArray(ef.gamma) ? ef.gamma : null,
        overcolor: Array.isArray(ef.overcolor) ? ef.overcolor : null,
        rotate: typeof ef.rotate === 'number' ? ef.rotate : 0,
        link: ef.link || '',
        clip: ef.clip || '',
        clipMode: typeof ef.clipMode === 'number' ? ef.clipMode : 0,
        z: typeof ef.z === 'number' ? ef.z : (k.indexOf('bg') === 0 ? 0 : -60),
        order: typeof ef.order === 'number' ? ef.order : 0,
        seq: ef.seq || 0,
      });
    }

    candidates.sort((a, b) => {
      const aSolidBase = (a.layer === 'bg' && a.solid);
      const bSolidBase = (b.layer === 'bg' && b.solid);
      if (aSolidBase !== bSolidBase) return aSolidBase ? -1 : 1;
      // In KiriKiri EX, larger zpos is farther from camera (drawn first / behind).
      if (a.z !== b.z) return b.z - a.z;
      const ba = layerBaseOrder(a.layer);
      const bb = layerBaseOrder(b.layer);
      if (ba !== bb) return ba - bb;
      if (a.order !== b.order) return a.order - b.order;
      return a.seq - b.seq;
    });

    // Pick the topmost opaque layer that sits BEHIND fg sprites (larger zpos = farther)
    let chosenBase = null;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const isStage = c.layer.indexOf('bg') === 0;
      const belowFg = !hasFg || isStage || c.z > minFgZ;
      if (c.opaque && c.opacity >= 0.99 && belowFg && !isFxOverlay(c)) {
        chosenBase = c;
      }
    }
    // Fallback: if no full opaque base matched, pick the lowest layer (or highest non-solid)
    if (!chosenBase && candidates.length > 0) {
      chosenBase = candidates[0];
    }

    if (chosenBase) {
      this._lastBaseLayer = chosenBase.layer;
      native.setBg(chosenBase.file, bgTrans || 'cut', bgTransMs || 0, chosenBase.opacity);
      this._sendLayerFilter('bg', chosenBase);
      const bAnims = (pendingAnimsByLayer && pendingAnimsByLayer[chosenBase.layer]) || null;
      this._sendLayerTransformAndAnims('bg', chosenBase, bAnims);
    } else {
      this._lastBaseLayer = null;
      native.clearBg();
    }

    // Emit remaining visible overlay layers strictly above chosenBase
    native.clearEffects();
    let passedBase = !chosenBase;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!passedBase) {
        if (c === chosenBase) passedBase = true;
        continue;
      }
      // Skip opaque full-frame background/CG layers that were pushed behind fg sprites
      const isStage = c.layer.indexOf('bg') === 0;
      if (c.opaque && c.opacity >= 0.99 && hasFg && (isStage || c.z > minFgZ) && !isFxOverlay(c)) {
        continue;
      }
      native.setEffect(c.layer, c.file, c.opacity);
      this._sendLayerFilter(c.layer, c);
      if (c.clip || c.link) {
        native.setEffectClip(c.layer, c.link || '', c.clip || '', c.clipMode || 0);
      }
      const eAnims = (pendingAnimsByLayer && pendingAnimsByLayer[c.layer]) || null;
      this._sendLayerTransformAndAnims(c.layer, c, eAnims);
    }
  }

  _buildDialogueNode(inst, idx, voice) {
    const cleanText = cleanDialogueText(inst.text);
    const wrapped = wrapDialogueText(cleanText, 48);
    return {
      index: idx,
      id: inst.id || 0,
      speaker: inst.speaker || '',
      cleanText,
      wrapped,
      voice: voice || '',
      chapterId: this.chapterId,
      chapterTitle: this.meta.title || this.chapterId,
      total: this.meta.dialogueCount || 0,
    };
  }

  _filterChoiceOptions(rawOpts) {
    const out = [];
    if (!Array.isArray(rawOpts)) return out;
    for (let i = 0; i < rawOpts.length; i++) {
      const o = rawOpts[i];
      if (!o || typeof o !== 'object') continue;
      if (o.cond && !evalCond(o.cond, this.flags, this.sf)) {
        continue;
      }
      out.push({
        idx: out.length,
        text: String(o.text || ''),
        storage: o.storage || this.chapterId,
        target: o.target || '',
        flag: o.flag || '',
        disabled: !!o.disabled,
      });
    }
    return out;
  }

  _jumpTo(storage, target) {
    const destChapter = storage || this.chapterId;
    if (destChapter === 'title') {
      return { ok: true, isTitle: true };
    }
    if (destChapter !== this.chapterId) {
      // Clear previous chapter's lingering overlay/fg layers so transition curtains
      // (e.g. b999's trailing ev=lay_black.png at z=-60) never leak into the next chapter.
      this.activeBg = null;
      this.activeEffects = {};
      this.activeFgs = {};
      this._lastBaseLayer = null;
      native.clearAllFg();
      native.clearEffects();
      native.clearBg();
      const lr = this.loadChapter(destChapter);
      if (!lr.ok) return lr;
    }
    const lbl = target || '*start';
    if (lbl && Object.prototype.hasOwnProperty.call(this.labels, lbl)) {
      this.pc = this.labels[lbl];
    } else {
      this.pc = 0;
    }
    return { ok: true, isTitle: false };
  }

  startNew() {
    this.flags = { sen_flag: 0 };
    return this.startChapter(FIRST_CHAPTER, '*start', true);
  }

  startChapter(chapterId, targetLabel, resetFlags) {
    if (resetFlags) {
      this.flags = { sen_flag: 0 };
    }
    this.resetVisualAndAudio();
    native.stopBgm(0);
    const lr = this.loadChapter(chapterId);
    if (!lr.ok) return lr;
    if (targetLabel && Object.prototype.hasOwnProperty.call(this.labels, targetLabel)) {
      this.pc = this.labels[targetLabel];
    } else {
      this.pc = 0;
    }
    if (this.pc > 0) {
      this._replayVisualStateUpTo(this.pc);
    }
    return this.stepNext();
  }

  _replayVisualStateUpTo(targetIdx) {
    const insts = this.instructions;
    let bg = null;
    let lastBgWasCg = false;
    let effects = {};
    let fgs = {};
    let bgm = null;
    let pendingVoice = null;

    let seq = 0;
    for (let i = 0; i < targetIdx && i < insts.length; i++) {
      const inst = insts[i];
      const op = inst.op;
      if (op === 'bg') {
        bg = {
          file: inst.file,
          opacity: typeof inst.opacity === 'number' ? inst.opacity : 1.0,
          x: 0,
          y: 0,
          zoomX: 100,
          zoomY: 100,
          opaque: inst.opaque !== false,
          solid: !!inst.solid,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          z: typeof inst.z === 'number' ? inst.z : 0,
          order: typeof inst.order === 'number' ? inst.order : 0,
          seq: ++seq,
        };
        applyTransformToLayer(bg, inst, true);
        lastBgWasCg = false;
      } else if (op === 'cg') {
        bg = {
          file: inst.file,
          opacity: typeof inst.opacity === 'number' ? inst.opacity : 1.0,
          x: 0,
          y: 0,
          zoomX: 100,
          zoomY: 100,
          opaque: inst.opaque !== false,
          solid: !!inst.solid,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          z: typeof inst.z === 'number' ? inst.z : 0,
          order: typeof inst.order === 'number' ? inst.order : 0,
          seq: ++seq,
        };
        applyTransformToLayer(bg, inst, true);
        lastBgWasCg = true;
      } else if (op === 'clear_bg') {
        bg = null;
      } else if (op === 'effect') {
        const layer = inst.layer || 'ev';
        const efObj = {
          file: inst.file,
          cls: inst.cls || (layer.indexOf('bg') === 0 ? 'stage' : 'event'),
          opacity: typeof inst.opacity === 'number' ? inst.opacity : 1.0,
          x: 0,
          y: 0,
          zoomX: 100,
          zoomY: 100,
          opaque: !!inst.opaque && !inst.clip,
          solid: !!inst.solid,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          overcolor: Array.isArray(inst.overcolor) ? inst.overcolor : null,
          rotate: typeof inst.rotate === 'number' ? inst.rotate : 0,
          link: inst.link || '',
          clip: inst.clip || '',
          clipMode: typeof inst.clipMode === 'number' ? inst.clipMode : 0,
          z: typeof inst.z === 'number' ? inst.z : (layer.indexOf('bg') === 0 ? 0 : -60),
          order: typeof inst.order === 'number' ? inst.order : 0,
          seq: ++seq,
        };
        applyTransformToLayer(efObj, inst, true);
        effects[layer] = efObj;
      } else if (op === 'transform') {
        const layer = inst.layer || 'bg';
        const target = layer === 'bg' ? bg : effects[layer];
        if (target) applyTransformToLayer(target, inst, true);
      } else if (op === 'clear_effect') {
        if (inst.layer) {
          delete effects[inst.layer];
        } else {
          effects = {};
        }
      } else if (op === 'fg') {
        const slot = inst.slot || inst.char || '0';
        const fgObj = {
          slot,
          file: inst.file,
          x: typeof inst.x === 'number' ? inst.x : 236,
          y: typeof inst.y === 'number' ? inst.y : 266,
          zoom: typeof inst.zoom === 'number' ? inst.zoom : 100,
          z: typeof inst.z === 'number' ? inst.z : 0,
          opacity: typeof inst.opacity === 'number' ? inst.opacity : 1.0,
          rotate: typeof inst.rotate === 'number' ? inst.rotate : 0.0,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          overcolor: Array.isArray(inst.overcolor) ? inst.overcolor : null,
          link: inst.link || '',
          clip: inst.clip || '',
          clipMode: typeof inst.clipMode === 'number' ? inst.clipMode : 0,
        };
        applyTransformToLayer(fgObj, inst, true);
        fgs[slot] = fgObj;
      } else if (op === 'clear_fg') {
        if (inst.slot) delete fgs[inst.slot];
        else fgs = {};
      } else if (op === 'bgm') {
        bgm = { file: inst.file, loop: inst.loop !== false, vol: inst.volume != null ? inst.volume : 100 };
      } else if (op === 'stop_bgm') {
        bgm = null;
      } else if (op === 'voice') {
        pendingVoice = inst.file || null;
      } else if (op === 'text') {
        pendingVoice = null;
      }
    }

    this.activeBg = bg;
    this.lastBgWasCg = lastBgWasCg;
    this.activeEffects = effects;
    this.activeFgs = fgs;
    this.layerSeq = seq;
    this.currentBgm = bgm;
    this.pendingVoice = pendingVoice;

    native.clearAllFg();
    native.stopVoice();
    native.stopSe('');

    this._syncVisuals('cut', 0);

    const fgKeys = Object.keys(fgs);
    for (let i = 0; i < fgKeys.length; i++) {
      const f = fgs[fgKeys[i]];
      native.setFg(f.slot, f.file, f.x, f.y, f.zoom, f.z, f.opacity, f.rotate);
      this._sendFgFilter(f.slot, f);
      if (f.clip || f.link) {
        native.setFgClip(f.slot, f.link || '', f.clip || '', f.clipMode || 0);
      }
    }
    native.render();

    if (bgm && bgm.file) {
      native.playBgm(bgm.file, bgm.loop, bgm.vol);
    } else {
      native.stopBgm(0);
    }
  }

  _flushVisualChanges(visualDirty, transformDirty, pendingTrans, pendingTransMs, pendingAnimsByLayer) {
    if (visualDirty) {
      this._syncVisuals(pendingTrans, pendingTransMs, pendingAnimsByLayer);
      native.render();
      return;
    }
    if (transformDirty) {
      const keys = Object.keys(transformDirty);
      for (let i = 0; i < keys.length; i++) {
        const layer = keys[i];
        const entry = this._getLogicalLayer(layer);
        if (!entry) continue;
        const nativeSlot = (layer === this._lastBaseLayer) ? 'bg' : layer;
        this._sendLayerTransformAndAnims(nativeSlot, entry, pendingAnimsByLayer[layer]);
      }
      native.render();
    }
  }

  // Execute instructions until next text / choice / movie / ending
  stepNext() {
    if (!this.loaded) return { ok: false, error: 'not loaded' };
    let visualDirty = false;
    let transformDirty = null;
    let pendingAnims = {};
    let pendingTrans = 'cut';
    let pendingTransMs = 0;
    let voicePlayed = null;
    let jumpHops = 0;

    while (this.pc < this.instructions.length) {
      const curIdx = this.pc;
      const inst = this.instructions[this.pc++];
      const op = inst.op;

      if (op === 'scene_start') {
        if (inst.title) this.meta.title = inst.title;
      } else if (op === 'bg') {
        const trans = inst.trans || 'cut';
        const transMs = (typeof inst.transMs === 'number' && trans !== 'cut') ? inst.transMs : 0;
        const opacity = typeof inst.opacity === 'number' ? inst.opacity : 1.0;
        this.activeBg = {
          file: inst.file,
          opacity,
          x: 0,
          y: 0,
          zoomX: 100,
          zoomY: 100,
          opaque: inst.opaque !== false,
          solid: !!inst.solid,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          overcolor: Array.isArray(inst.overcolor) ? inst.overcolor : null,
          rotate: typeof inst.rotate === 'number' ? inst.rotate : 0,
          z: typeof inst.z === 'number' ? inst.z : 0,
          order: typeof inst.order === 'number' ? inst.order : 0,
          seq: ++this.layerSeq,
        };
        pendingAnims['bg'] = applyTransformToLayer(this.activeBg, inst, false);
        this.lastBgWasCg = false;
        pendingTrans = trans;
        pendingTransMs = transMs;
        visualDirty = true;
      } else if (op === 'cg') {
        const trans = inst.trans || 'cut';
        const transMs = (typeof inst.transMs === 'number' && trans !== 'cut') ? inst.transMs : 0;
        const opacity = typeof inst.opacity === 'number' ? inst.opacity : 1.0;
        this.activeBg = {
          file: inst.file,
          opacity,
          x: 0,
          y: 0,
          zoomX: 100,
          zoomY: 100,
          opaque: inst.opaque !== false,
          solid: !!inst.solid,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          overcolor: Array.isArray(inst.overcolor) ? inst.overcolor : null,
          rotate: typeof inst.rotate === 'number' ? inst.rotate : 0,
          z: typeof inst.z === 'number' ? inst.z : 0,
          order: typeof inst.order === 'number' ? inst.order : 0,
          seq: ++this.layerSeq,
        };
        pendingAnims['bg'] = applyTransformToLayer(this.activeBg, inst, false);
        this.lastBgWasCg = true;
        pendingTrans = trans;
        pendingTransMs = transMs;
        visualDirty = true;
      } else if (op === 'clear_bg') {
        this.activeBg = null;
        delete pendingAnims['bg'];
        this.lastBgWasCg = false;
        visualDirty = true;
      } else if (op === 'effect') {
        const layer = inst.layer || 'ev';
        const opacity = typeof inst.opacity === 'number' ? inst.opacity : 1.0;
        const efObj = {
          file: inst.file,
          cls: inst.cls || (layer.indexOf('bg') === 0 ? 'stage' : 'event'),
          opacity,
          x: 0,
          y: 0,
          zoomX: 100,
          zoomY: 100,
          opaque: !!inst.opaque && !inst.clip,
          solid: !!inst.solid,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          overcolor: Array.isArray(inst.overcolor) ? inst.overcolor : null,
          rotate: typeof inst.rotate === 'number' ? inst.rotate : 0,
          link: inst.link || '',
          clip: inst.clip || '',
          clipMode: typeof inst.clipMode === 'number' ? inst.clipMode : 0,
          z: typeof inst.z === 'number' ? inst.z : (layer.indexOf('bg') === 0 ? 0 : -60),
          order: typeof inst.order === 'number' ? inst.order : 0,
          seq: ++this.layerSeq,
        };
        pendingAnims[layer] = applyTransformToLayer(efObj, inst, false);
        this.activeEffects[layer] = efObj;
        visualDirty = true;
      } else if (op === 'transform') {
        const layer = inst.layer || 'bg';
        const target = this._getLogicalLayer(layer);
        if (target) {
          const added = applyTransformToLayer(target, inst, false);
          if (added.length > 0) {
            pendingAnims[layer] = (pendingAnims[layer] || []).concat(added);
          }
          if (!transformDirty) transformDirty = {};
          transformDirty[layer] = true;
        }
      } else if (op === 'clear_effect') {
        if (inst.layer) {
          delete this.activeEffects[inst.layer];
          delete pendingAnims[inst.layer];
        } else {
          this.activeEffects = {};
          pendingAnims = {};
        }
        visualDirty = true;
      } else if (op === 'fg') {
        const slot = inst.slot || inst.char || '0';
        const x = typeof inst.x === 'number' ? inst.x : 236;
        const y = typeof inst.y === 'number' ? inst.y : 266;
        const zoom = typeof inst.zoom === 'number' ? inst.zoom : 100;
        const z = typeof inst.z === 'number' ? inst.z : 0;
        const opacity = typeof inst.opacity === 'number' ? inst.opacity : 1.0;
        const rotate = typeof inst.rotate === 'number' ? inst.rotate : 0.0;
        const link = inst.link || '';
        const clip = inst.clip || '';
        const clipMode = typeof inst.clipMode === 'number' ? inst.clipMode : 0;
        const fgObj = {
          slot, file: inst.file, x, y, zoom, z, opacity, rotate,
          blur: typeof inst.blur === 'number' ? inst.blur : 0,
          grayscale: !!inst.grayscale,
          gamma: Array.isArray(inst.gamma) ? inst.gamma : null,
          overcolor: Array.isArray(inst.overcolor) ? inst.overcolor : null,
          link, clip, clipMode,
        };
        this.activeFgs[slot] = fgObj;
        native.setFg(slot, inst.file, x, y, zoom, z, opacity, rotate);
        this._sendFgFilter(slot, fgObj);
        native.setFgClip(slot, link, clip, clipMode);
        if (Array.isArray(inst.anims) && inst.anims.length > 0) {
          for (let ai = 0; ai < inst.anims.length; ai++) {
            const a = inst.anims[ai];
            if (!a || !a.prop) continue;
            const type = a.type || 'move';
            native.addLayerAnim('fg:' + slot, a.prop,
              (typeof a.start === 'number' && !isNaN(a.start)) ? a.start : null,
              typeof a.end === 'number' ? a.end : 0,
              typeof a.time === 'number' ? a.time : 0,
              typeof a.delay === 'number' ? a.delay : 0,
              normalizeAccelForNative(a.accel),
              type,
              typeof a.amp === 'number' ? a.amp : 0,
              typeof a.cycle === 'number' ? a.cycle : 100);
          }
        }
        visualDirty = true;
      } else if (op === 'clear_fg') {
        if (inst.slot) {
          delete this.activeFgs[inst.slot];
          native.clearFg(inst.slot);
        } else {
          this.activeFgs = {};
          native.clearAllFg();
        }
        visualDirty = true;
      } else if (op === 'bgm') {
        this.currentBgm = {
          file: inst.file,
          loop: inst.loop !== false,
          vol: inst.volume != null ? inst.volume : 100,
        };
        native.playBgm(inst.file, this.currentBgm.loop, this.currentBgm.vol);
      } else if (op === 'stop_bgm') {
        this.currentBgm = null;
        native.stopBgm(typeof inst.fadeMs === 'number' ? inst.fadeMs : 0);
      } else if (op === 'voice') {
        this.pendingVoice = inst.file || null;
      } else if (op === 'se') {
        native.playSe(
          inst.file,
          !!inst.loop,
          inst.volume != null ? inst.volume : 100,
          inst.channel || 'se1'
        );
      } else if (op === 'stop_se') {
        native.stopSe(inst.channel || '');
      } else if (op === 'quake') {
        native.quake(typeof inst.ms === 'number' ? inst.ms : 400);
      } else if (op === 'wait') {
        const wms = typeof inst.ms === 'number' ? inst.ms : 0;
        const minWait = inst.fromEnv ? 400 : 800;
        if (wms >= minWait && (visualDirty || transformDirty)) {
          this._flushVisualChanges(visualDirty, transformDirty, pendingTrans, pendingTransMs, pendingAnims);
          this.pendingChoice = null;
          return {
            ok: true,
            type: 'wait',
            ended: false,
            ms: Math.min(wms, 3500),
          };
        }
      } else if (op === 'hide_ui' || op === 'clear_text') {
        // Non-blocking in VN tap mode
      } else if (op === 'set_flag') {
        const fr = execSetFlag(inst.expr, this.flags, this.sf);
        if (fr.changedSf && this.onSfChanged) {
          this.onSfChanged(this.sf);
        }
      } else if (op === 'jump_if') {
        if (evalCond(inst.cond, this.flags, this.sf)) {
          jumpHops++;
          if (jumpHops > 16) {
            return { ok: false, error: 'jump loop detected' };
          }
          if (inst.storage === 'title') {
            this.chapterEnded = true;
            return { ok: true, type: 'ending', ended: true, ending: inst.ending || '' };
          }
          const jr = this._jumpTo(inst.storage, inst.target);
          if (!jr.ok) return jr;
        }
      } else if (op === 'jump') {
        jumpHops++;
        if (jumpHops > 16) {
          return { ok: false, error: 'jump loop detected' };
        }
        if (inst.storage === 'title') {
          this.chapterEnded = true;
          return { ok: true, type: 'ending', ended: true, ending: inst.ending || '' };
        }
        const jr = this._jumpTo(inst.storage, inst.target);
        if (!jr.ok) return jr;
      } else if (op === 'choice') {
        this._flushVisualChanges(visualDirty, transformDirty, pendingTrans, pendingTransMs, pendingAnims);
        const opts = this._filterChoiceOptions(inst.options);
        this.pendingChoice = opts;
        return {
          ok: true,
          type: 'choice',
          ended: false,
          options: opts,
          index: curIdx,
        };
      } else if (op === 'movie') {
        // Do NOT call render() here; caller will call playMovie which closes Esmart1-win0
        return {
          ok: true,
          type: 'movie',
          ended: false,
          file: inst.file || '',
          id: inst.id || '',
          beforeWaitMs: inst.beforeWaitMs || 0,
        };
      } else if (op === 'text') {
        const voice = inst.voice || this.pendingVoice || null;
        this.pendingVoice = null;
        if (voice) {
          native.playVoice(voice);
          voicePlayed = voice;
        }
        this._flushVisualChanges(visualDirty, transformDirty, pendingTrans, pendingTransMs, pendingAnims);
        const node = this._buildDialogueNode(inst, curIdx, voicePlayed);
        this.currentDialogue = node;
        this.chapterEnded = false;
        this.pendingChoice = null;
        return { ok: true, type: 'text', ended: false, dialogue: node };
      }
    }

    this._flushVisualChanges(visualDirty, transformDirty, pendingTrans, pendingTransMs, pendingAnims);
    this.chapterEnded = true;
    return { ok: true, type: 'ending', ended: true, ending: '' };
  }

  chooseOption(opt) {
    if (!opt || opt.disabled) {
      return { ok: false, error: 'option disabled' };
    }
    this.pendingChoice = null;
    if (opt.flag) {
      const fr = execSetFlag(opt.flag, this.flags, this.sf);
      if (fr.changedSf && this.onSfChanged) {
        this.onSfChanged(this.sf);
      }
    }
    const jr = this._jumpTo(opt.storage || this.chapterId, opt.target || '*start');
    if (!jr.ok) return jr;
    return this.stepNext();
  }

  jumpToPosition(chapterId, index, dialogueId, flagsOverride) {
    const targetChapter = chapterId || FIRST_CHAPTER;
    const lr = this.loadChapter(targetChapter);
    if (!lr.ok) return lr;

    this.flags = (flagsOverride && typeof flagsOverride === 'object')
      ? { sen_flag: Number(flagsOverride.sen_flag) || 0 }
      : { sen_flag: 0 };

    const insts = this.instructions;
    let targetIdx = (typeof index === 'number' && index >= 0 && index < insts.length) ? index : -1;
    if (targetIdx < 0 && typeof dialogueId === 'number') {
      for (let i = 0; i < insts.length; i++) {
        if (insts[i].op === 'text' && insts[i].id === dialogueId) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx < 0) {
      return this.startChapter(targetChapter, '*start', false);
    }

    this._replayVisualStateUpTo(targetIdx);
    const inst = insts[targetIdx];
    if (inst.op === 'text') {
      const voice = inst.voice || this.pendingVoice || null;
      this.pendingVoice = null;
      if (voice) native.playVoice(voice);
      this.pc = targetIdx + 1;
      const node = this._buildDialogueNode(inst, targetIdx, voice);
      this.currentDialogue = node;
      this.chapterEnded = false;
      return { ok: true, type: 'text', ended: false, dialogue: node };
    }
    this.pc = targetIdx;
    return this.stepNext();
  }

  resumeVisual() {
    native.showPlane();
  }
}
