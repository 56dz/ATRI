// Safe wrapper around native libjsapi_atri.so v1.1.0 (module name: 'atri')
let cachedMod = null;
let loadAttempted = false;
let lastLoadErr = '';

function parseJson(raw) {
  if (raw == null) return { ok: false, error: 'empty response' };
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch (e) {
    return { ok: false, error: 'json parse error', raw: String(raw) };
  }
}

export async function loadNative() {
  if (cachedMod) return cachedMod;
  if (loadAttempted) return null;
  loadAttempted = true;
  try {
    const mod = await import('atri');
    const api = (mod && mod.default && typeof mod.default.init === 'function')
      ? mod.default
      : mod;
    if (api && typeof api.init === 'function') {
      cachedMod = api;
      lastLoadErr = '';
      return cachedMod;
    }
    lastLoadErr = 'invalid module exports';
  } catch (e) {
    lastLoadErr = e ? (e.message || String(e)) : 'import failed';
  }
  return null;
}

export function getNativeSync() {
  return cachedMod;
}

export function getNativeError() {
  return lastLoadErr;
}

function callSync(name, args) {
  const api = cachedMod;
  if (!api || typeof api[name] !== 'function') {
    return { ok: false, error: 'native unavailable: ' + name };
  }
  try {
    return parseJson(api[name].apply(api, args || []));
  } catch (e) {
    return { ok: false, error: e ? (e.message || String(e)) : 'call error' };
  }
}

export function init(sharedDir, chapterDir) {
  const sh = sharedDir || '/userdisk/atri/shared';
  const ch = chapterDir || '/userdisk/atri/chapters/b999';
  return callSync('init', [sh, ch]);
}

export function setChapterDir(chapterDir) {
  return callSync('setChapterDir', [chapterDir]);
}

export function stop() {
  return callSync('stop', []);
}

export function stopEngineSync() {
  if (cachedMod && typeof cachedMod.stop === 'function') {
    try {
      cachedMod.stop();
    } catch (e) {}
  }
}

export function status() {
  return callSync('status', []);
}

export function readText(relPath) {
  return callSync('readText', [relPath]);
}

export function writeText(relPath, content) {
  return callSync('writeText', [relPath, content]);
}

export function setBg(relPath, trans, transMs, opacity) {
  const t = trans || 'cut';
  const ms = typeof transMs === 'number' ? transMs : 0;
  const op = typeof opacity === 'number' ? opacity : 1.0;
  return callSync('setBg', [relPath, t, ms, op]);
}

export function clearBg() {
  return callSync('clearBg', []);
}

export function setEffect(layer, relPath, opacity) {
  const op = typeof opacity === 'number' ? opacity : 1.0;
  return callSync('setEffect', [layer, relPath, op]);
}

export function clearEffects() {
  return callSync('clearEffects', []);
}

export function setFg(slot, relPath, x, y, zoom, z, opacity, rotate) {
  return callSync('setFg', [
    slot, relPath, x, y, zoom, z,
    typeof opacity === 'number' ? opacity : 1.0,
    typeof rotate === 'number' ? rotate : 0.0,
  ]);
}

export function setFgFilter(slot, blur, grayscale, gammaR, gammaG, gammaB, ocA, ocR, ocG, ocB) {
  return callSync('setFgFilter', [
    slot,
    blur || 0,
    !!grayscale,
    typeof gammaR === 'number' ? gammaR : 1.0,
    typeof gammaG === 'number' ? gammaG : 1.0,
    typeof gammaB === 'number' ? gammaB : 1.0,
    ocA || 0,
    ocR || 0,
    ocG || 0,
    ocB || 0,
  ]);
}

export function setFgClip(slot, link, clipFile, clipMode) {
  return callSync('setFgClip', [slot, link || '', clipFile || '', clipMode || 0]);
}

export function setEffectClip(layer, link, clipFile, clipMode) {
  return callSync('setEffectClip', [layer, link || '', clipFile || '', clipMode || 0]);
}

export function clearFg(slot) {
  return callSync('clearFg', [slot]);
}

export function clearAllFg() {
  return callSync('clearAllFg', []);
}

export function setBgTransform(x, y, zoomX, zoomY, opacity, rotate) {
  return callSync('setBgTransform', [
    x == null ? null : x,
    y == null ? null : y,
    zoomX == null ? null : zoomX,
    zoomY == null ? null : zoomY,
    opacity == null ? null : opacity,
    rotate == null ? null : rotate,
  ]);
}

export function setEffectTransform(layer, x, y, zoomX, zoomY, opacity, rotate) {
  return callSync('setEffectTransform', [
    layer,
    x == null ? null : x,
    y == null ? null : y,
    zoomX == null ? null : zoomX,
    zoomY == null ? null : zoomY,
    opacity == null ? null : opacity,
    rotate == null ? null : rotate,
  ]);
}

export function setBgFilter(blur, grayscale, gammaR, gammaG, gammaB, ocA, ocR, ocG, ocB) {
  return callSync('setBgFilter', [
    blur || 0,
    !!grayscale,
    typeof gammaR === 'number' ? gammaR : 1.0,
    typeof gammaG === 'number' ? gammaG : 1.0,
    typeof gammaB === 'number' ? gammaB : 1.0,
    ocA || 0,
    ocR || 0,
    ocG || 0,
    ocB || 0,
  ]);
}

export function setEffectFilter(layer, blur, grayscale, gammaR, gammaG, gammaB, ocA, ocR, ocG, ocB) {
  return callSync('setEffectFilter', [
    layer,
    blur || 0,
    !!grayscale,
    typeof gammaR === 'number' ? gammaR : 1.0,
    typeof gammaG === 'number' ? gammaG : 1.0,
    typeof gammaB === 'number' ? gammaB : 1.0,
    ocA || 0,
    ocR || 0,
    ocG || 0,
    ocB || 0,
  ]);
}

export function addLayerAnim(layer, prop, startVal, endVal, durMs, delayMs, accel, type, amp, cycleMs) {
  return callSync('addLayerAnim', [
    layer,
    prop,
    startVal == null ? null : startVal,
    endVal == null ? 0 : endVal,
    durMs || 0,
    delayMs || 0,
    accel == null ? 'const' : String(accel),
    type || 'move',
    amp || 0,
    cycleMs || 100,
  ]);
}

export function clearLayerAnims(layer) {
  return callSync('clearLayerAnims', [layer == null ? '' : layer]);
}

export function render() {
  return callSync('render', []);
}

export function quake(ms) {
  return callSync('quake', [ms || 400]);
}

export function hidePlane() {
  return callSync('hidePlane', []);
}

export function showPlane() {
  return callSync('showPlane', []);
}

export function playBgm(relPath, loop, vol) {
  return callSync('playBgm', [relPath, loop !== false, vol != null ? vol : 100]);
}

export function stopBgm(fadeMs) {
  return callSync('stopBgm', [fadeMs || 0]);
}

export function playVoice(relPath) {
  return callSync('playVoice', [relPath]);
}

export function stopVoice() {
  return callSync('stopVoice', []);
}

export function playSe(relPath, loop, vol, channel) {
  return callSync('playSe', [relPath, !!loop, vol != null ? vol : 100, channel || 'se1']);
}

export function stopSe(channel) {
  return callSync('stopSe', [channel || '']);
}

export function setVolume(bgmVol, voiceVol, seVol) {
  return callSync('setVolume', [bgmVol, voiceVol, seVol]);
}

export function playMovie(relPath) {
  return callSync('playMovie', [relPath]);
}

export function stopMovie() {
  return callSync('stopMovie', []);
}

export function movieStatus() {
  return callSync('movieStatus', []);
}
