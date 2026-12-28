// Cross-chapter save data, global flags/endings, and settings persistence
import * as native from './native.js';

export const SAVE_PATH = '/userdisk/atri/save.json';
export const GLOBAL_PATH = '/userdisk/atri/global.json';
export const SLOT_COUNT = 6;

export const DEFAULT_CONFIG = {
  bgmVol: 75,
  voiceVol: 100,
  seVol: 75,
  autoMs: 2500,
  textSpeed: 28,
};

export function createEmptyState() {
  const slots = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    slots.push(null);
  }
  return {
    version: 2,
    auto: null,
    slots,
    config: {
      bgmVol: DEFAULT_CONFIG.bgmVol,
      voiceVol: DEFAULT_CONFIG.voiceVol,
      seVol: DEFAULT_CONFIG.seVol,
      autoMs: DEFAULT_CONFIG.autoMs,
      textSpeed: DEFAULT_CONFIG.textSpeed,
    },
  };
}

export function createEmptyGlobal() {
  return {
    version: 1,
    sf: {
      allcflag: 0,
    },
    endings: {
      bad: false,
      happy: false,
      true: false,
    },
  };
}

export function formatTimeStamp(ts) {
  const d = new Date(ts || Date.now());
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function normalizeSlot(s) {
  if (!s || typeof s !== 'object') return null;
  if (typeof s.index !== 'number' && typeof s.dialogueId !== 'number') return null;
  const chapterId = s.chapterId || (s.chapter === 1 ? 'b101' : 'b999');
  const snippet = s.snippet || s.excerpt || '';
  const flagsObj = (s.flags && typeof s.flags === 'object') ? { sen_flag: Number(s.flags.sen_flag) || 0 } : { sen_flag: 0 };
  return {
    chapterId,
    chapterTitle: s.chapterTitle || chapterId,
    index: typeof s.index === 'number' ? s.index : -1,
    dialogueId: typeof s.dialogueId === 'number' ? s.dialogueId : 0,
    totalLines: typeof s.totalLines === 'number' ? s.totalLines : 0,
    flags: flagsObj,
    speaker: s.speaker || '旁白',
    snippet,
    time: s.time || '',
  };
}

export function loadSaveState() {
  const res = native.readText(SAVE_PATH);
  if (!res || !res.ok || !res.text) {
    return createEmptyState();
  }
  try {
    const parsed = JSON.parse(res.text);
    const st = createEmptyState();
    if (parsed && parsed.auto) {
      st.auto = normalizeSlot(parsed.auto);
    }
    if (parsed && Array.isArray(parsed.slots)) {
      for (let i = 0; i < SLOT_COUNT; i++) {
        st.slots[i] = normalizeSlot(parsed.slots[i]);
      }
    }
    if (parsed && parsed.config && typeof parsed.config === 'object') {
      const c = parsed.config;
      if (typeof c.bgmVol === 'number') st.config.bgmVol = c.bgmVol;
      if (typeof c.voiceVol === 'number') st.config.voiceVol = c.voiceVol;
      if (typeof c.seVol === 'number') st.config.seVol = c.seVol;
      if (typeof c.autoMs === 'number') st.config.autoMs = c.autoMs;
      if (typeof c.textSpeed === 'number') st.config.textSpeed = c.textSpeed;
    }
    return st;
  } catch (e) {
    return createEmptyState();
  }
}

export function persistSaveState(state) {
  try {
    const payload = JSON.stringify(state);
    return native.writeText(SAVE_PATH, payload);
  } catch (e) {
    return { ok: false, error: 'serialize failed' };
  }
}

export function makeSaveRecord(dialogue, chapterId, chapterTitle, totalLines, flags) {
  const raw = (dialogue && dialogue.cleanText) ? dialogue.cleanText.replace(/\n/g, ' ') : '';
  const snippet = raw.length > 26 ? raw.slice(0, 26) + '…' : raw;
  const f = (flags && typeof flags === 'object') ? { sen_flag: Number(flags.sen_flag) || 0 } : { sen_flag: 0 };
  return {
    chapterId: chapterId || 'b999',
    chapterTitle: chapterTitle || '',
    index: (dialogue && typeof dialogue.index === 'number') ? dialogue.index : 0,
    dialogueId: (dialogue && typeof dialogue.id === 'number') ? dialogue.id : 1,
    totalLines: totalLines || 0,
    flags: f,
    speaker: (dialogue && dialogue.speaker) ? dialogue.speaker : '旁白',
    snippet,
    time: formatTimeStamp(Date.now()),
  };
}

export function loadGlobalState() {
  const res = native.readText(GLOBAL_PATH);
  if (!res || !res.ok || !res.text) {
    return createEmptyGlobal();
  }
  try {
    const p = JSON.parse(res.text);
    const g = createEmptyGlobal();
    if (p && p.sf && typeof p.sf === 'object') {
      if (p.sf.allcflag != null) g.sf.allcflag = Number(p.sf.allcflag) || 0;
    }
    if (p && p.endings && typeof p.endings === 'object') {
      g.endings.bad = !!p.endings.bad;
      g.endings.happy = !!p.endings.happy;
      g.endings.true = !!p.endings.true;
    }
    return g;
  } catch (e) {
    return createEmptyGlobal();
  }
}

export function persistGlobalState(globalState) {
  try {
    const payload = JSON.stringify(globalState);
    return native.writeText(GLOBAL_PATH, payload);
  } catch (e) {
    return { ok: false, error: 'global serialize failed' };
  }
}

export function recordEnding(globalState, endingKey) {
  if (!globalState) return false;
  if (!globalState.endings) {
    globalState.endings = { bad: false, happy: false, true: false };
  }
  const key = String(endingKey || '').toLowerCase();
  if (key === 'happy' || key === 'bad' || key === 'true') {
    globalState.endings[key] = true;
    persistGlobalState(globalState);
    return true;
  }
  return false;
}

export function countEndings(globalState) {
  if (!globalState || !globalState.endings) return 0;
  let n = 0;
  if (globalState.endings.bad) n++;
  if (globalState.endings.happy) n++;
  if (globalState.endings.true) n++;
  return n;
}

export function isTrueEndUnlocked(globalState) {
  if (!globalState) return false;
  if (globalState.endings && globalState.endings.happy) return true;
  if (globalState.sf && Number(globalState.sf.allcflag) > 0) return true;
  return false;
}
