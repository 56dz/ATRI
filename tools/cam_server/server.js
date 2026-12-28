'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HTTP_PORT = Number(process.env.HTTP_PORT || 8780);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const PFX_PATH = path.join(__dirname, 'cert.pfx');
const PFX_PASS = process.env.PFX_PASS || 'atri-cam';
const CAPTURE_DIR = path.resolve(__dirname, '..', '..', 'raw_test', 'cam_captures');

fs.mkdirSync(CAPTURE_DIR, { recursive: true });

let seq = 0;
const INDEX_FILE = path.join(CAPTURE_DIR, 'latest.json');
if (fs.existsSync(INDEX_FILE)) {
  try {
    const prev = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    if (typeof prev.seq === 'number') seq = prev.seq;
  } catch (_) {}
}

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal && !ni.address.startsWith('169.254.')) {
        ips.push(ni.address);
      }
    }
  }
  return ips.length ? ips : ['127.0.0.1'];
}

function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function listCaptures() {
  const files = fs.readdirSync(CAPTURE_DIR)
    .filter((f) => /^cap_\d+.*\.jpg$/i.test(f))
    .sort()
    .reverse()
    .slice(0, 30);
  return files.map((f) => {
    const st = fs.statSync(path.join(CAPTURE_DIR, f));
    return {
      file: f,
      url: '/captures/' + encodeURIComponent(f),
      size: st.size,
      mtime: st.mtime.toISOString(),
    };
  });
}

const MOBILE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>ATRI 词典笔摄像头取景器</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body {
    margin: 0; padding: 12px;
    background: #071426; color: #eaf6ff;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
  }
  .top {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    margin-bottom: 10px;
  }
  h1 { margin: 0; font-size: 16px; color: #8ce4ff; letter-spacing: 0.5px; }
  .badge {
    font-size: 12px; padding: 3px 8px; border-radius: 999px;
    background: rgba(86,197,234,0.18); border: 1px solid rgba(140,228,255,0.4);
    color: #8ce4ff;
  }
  .badge.ok { background: rgba(68,214,142,0.18); border-color: rgba(68,214,142,0.5); color: #7ef0b5; }
  .badge.err { background: rgba(255,99,132,0.18); border-color: rgba(255,99,132,0.5); color: #ff99ae; }
  .warn {
    display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 10px;
    background: rgba(242,201,125,0.14); border: 1px solid rgba(242,201,125,0.45);
    color: #f6dca3; font-size: 13px; line-height: 1.5;
  }
  .warn a { color: #8ce4ff; font-weight: 600; }
  .stage {
    position: relative; width: 100%; aspect-ratio: 16 / 9;
    background: #020810; border-radius: 12px; overflow: hidden;
    border: 1px solid rgba(86,197,234,0.35);
    margin-bottom: 10px;
  }
  video, #fallbackPreview {
    width: 100%; height: 100%; object-fit: cover; display: block;
  }
  #fallbackPreview { display: none; object-fit: contain; background: #020810; }
  .guide {
    position: absolute; inset: 18% 8%;
    border: 1.5px dashed rgba(140,228,255,0.65);
    border-radius: 8px; pointer-events: none;
    display: flex; align-items: flex-start; justify-content: center;
  }
  .guide span {
    margin-top: -10px; padding: 1px 8px; font-size: 11px;
    background: rgba(7,20,38,0.85); color: #8ce4ff; border-radius: 999px;
  }
  .controls {
    display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px;
  }
  button, .file-btn {
    appearance: none; border: 1px solid rgba(86,197,234,0.45);
    background: rgba(16,44,78,0.9); color: #eaf6ff;
    padding: 12px 10px; border-radius: 10px; font-size: 14px; font-weight: 600;
    text-align: center; cursor: pointer;
  }
  button.primary, .file-btn.primary {
    grid-column: span 2;
    background: linear-gradient(135deg, #1b8ec4, #0e5d94);
    border-color: #8ce4ff; font-size: 16px; padding: 14px;
  }
  button.active {
    background: linear-gradient(135deg, #c98a1f, #9a600e);
    border-color: #f2c97d; color: #fff8e7;
  }
  button:disabled { opacity: 0.45; }
  .row {
    display: flex; gap: 8px; align-items: center; margin-bottom: 10px;
  }
  input[type="text"] {
    flex: 1; padding: 10px 12px; border-radius: 10px;
    border: 1px solid rgba(86,197,234,0.35); background: #0a1f3a; color: #eaf6ff;
    font-size: 14px; outline: none;
  }
  select {
    padding: 10px 8px; border-radius: 10px;
    border: 1px solid rgba(86,197,234,0.35); background: #0a1f3a; color: #eaf6ff;
    font-size: 13px;
  }
  .last {
    display: flex; gap: 10px; align-items: center;
    padding: 10px; border-radius: 10px;
    background: rgba(12,32,58,0.85); border: 1px solid rgba(86,197,234,0.25);
    font-size: 12px; color: #b8ddf5;
  }
  .last img {
    width: 112px; height: 63px; object-fit: cover; border-radius: 6px;
    background: #020810; border: 1px solid rgba(140,228,255,0.3);
  }
  .hint { font-size: 12px; color: #8cb4d0; margin-top: 8px; line-height: 1.5; }
  #fileInput { display: none; }
</style>
</head>
<body>
  <div class="top">
    <h1>ATRI 词典笔实机取景器</h1>
    <span id="status" class="badge">初始化中</span>
  </div>

  <div id="httpWarn" class="warn"></div>

  <div class="stage">
    <video id="video" autoplay playsinline muted></video>
    <img id="fallbackPreview" alt="预览" />
    <div id="guide" class="guide"><span>对齐词典笔屏幕</span></div>
  </div>

  <div class="row">
    <input id="note" type="text" placeholder="场景备注（可选，例如 b101 #360）" />
    <select id="intervalSel" title="自动抓拍间隔">
      <option value="1500">1.5秒</option>
      <option value="2500" selected>2.5秒</option>
      <option value="4000">4秒</option>
      <option value="6000">6秒</option>
    </select>
  </div>

  <div class="controls">
    <button id="btnSnap" class="primary">立即抓拍上传</button>
    <button id="btnAuto">开始自动连拍</button>
    <button id="btnFlip">切换摄像头</button>
    <label for="fileInput" class="file-btn">系统相机拍照上传</label>
    <button id="btnGuide">辅助框：开</button>
  </div>
  <input id="fileInput" type="file" accept="image/*" capture="environment" />

  <div class="last">
    <img id="lastThumb" alt="" />
    <div id="lastInfo">尚未上传抓拍</div>
  </div>
  <div class="hint">
    电脑端查看实时画面：<a href="/viewer" style="color:#8ce4ff">/viewer</a>。
    已上传的照片会保存为最新帧 <code>latest.jpg</code>，AI 可直接读取排查。
  </div>

<script>
const video = document.getElementById('video');
const fallbackPreview = document.getElementById('fallbackPreview');
const statusEl = document.getElementById('status');
const httpWarn = document.getElementById('httpWarn');
const btnSnap = document.getElementById('btnSnap');
const btnAuto = document.getElementById('btnAuto');
const btnFlip = document.getElementById('btnFlip');
const btnGuide = document.getElementById('btnGuide');
const guide = document.getElementById('guide');
const noteEl = document.getElementById('note');
const intervalSel = document.getElementById('intervalSel');
const fileInput = document.getElementById('fileInput');
const lastThumb = document.getElementById('lastThumb');
const lastInfo = document.getElementById('lastInfo');

let stream = null;
let facingMode = 'environment';
let autoTimer = null;
let uploading = false;
let guideOn = true;
const canvas = document.createElement('canvas');

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = 'badge' + (cls ? ' ' + cls : '');
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const httpsUrl = 'https://' + location.hostname + ':${HTTPS_PORT}/';
    httpWarn.style.display = 'block';
    httpWarn.innerHTML = '当前页面不是 HTTPS，手机浏览器限制了实时摄像头。请点这里打开：<a href="' + httpsUrl + '">' + httpsUrl + '</a>（提示证书不受信任时点“高级→继续前往”即可），或者直接点下方“系统相机拍照上传”。';
    setStatus('仅拍照模式', '');
    btnSnap.disabled = true;
    btnAuto.disabled = true;
    btnFlip.disabled = true;
    return;
  }
  try {
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
    }
    setStatus('开启摄像头...', '');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      }
    });
    video.srcObject = stream;
    video.style.display = 'block';
    fallbackPreview.style.display = 'none';
    await video.play();
    setStatus('实时取景中', 'ok');
    btnSnap.disabled = false;
    btnAuto.disabled = false;
    btnFlip.disabled = false;
  } catch (err) {
    setStatus('摄像头失败', 'err');
    httpWarn.style.display = 'block';
    httpWarn.textContent = '无法打开实时摄像头：' + (err && err.message ? err.message : err) + '。可检查权限，或使用“系统相机拍照上传”。';
  }
}

async function uploadDataUrl(dataUrl, width, height) {
  if (uploading) return;
  uploading = true;
  setStatus('上传中...', '');
  try {
    const resp = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image: dataUrl,
        note: noteEl.value.trim(),
        width,
        height,
      })
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || ('HTTP ' + resp.status));
    lastThumb.src = data.url + '?t=' + Date.now();
    lastInfo.innerHTML = '已上传 <b>#' + data.seq + '</b>（' + Math.round(data.size / 1024) + ' KB）<br>'
      + (data.note ? '备注：' + data.note.replace(/</g, '&lt;') + '<br>' : '')
      + new Date(data.timestamp).toLocaleTimeString();
    setStatus('已上传 #' + data.seq, 'ok');
  } catch (err) {
    setStatus('上传失败', 'err');
    lastInfo.textContent = '上传失败：' + (err && err.message ? err.message : err);
  } finally {
    uploading = false;
  }
}

function captureAndUpload() {
  if (!video.videoWidth || !video.videoHeight) return;
  const maxW = 1600;
  let w = video.videoWidth;
  let h = video.videoHeight;
  if (w > maxW) {
    h = Math.round(h * (maxW / w));
    w = maxW;
  }
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, w, h);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  uploadDataUrl(dataUrl, w, h);
}

btnSnap.addEventListener('click', captureAndUpload);

btnAuto.addEventListener('click', () => {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
    btnAuto.textContent = '开始自动连拍';
    btnAuto.classList.remove('active');
    return;
  }
  captureAndUpload();
  autoTimer = setInterval(captureAndUpload, Number(intervalSel.value || 2500));
  btnAuto.textContent = '停止自动连拍';
  btnAuto.classList.add('active');
});

intervalSel.addEventListener('change', () => {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = setInterval(captureAndUpload, Number(intervalSel.value || 2500));
  }
});

btnFlip.addEventListener('click', () => {
  facingMode = facingMode === 'environment' ? 'user' : 'environment';
  startCamera();
});

btnGuide.addEventListener('click', () => {
  guideOn = !guideOn;
  guide.style.display = guideOn ? 'flex' : 'none';
  btnGuide.textContent = '辅助框：' + (guideOn ? '开' : '关');
});

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxW = 1600;
      let w = img.naturalWidth;
      let h = img.naturalHeight;
      if (w > maxW) {
        h = Math.round(h * (maxW / w));
        w = maxW;
      }
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      fallbackPreview.src = dataUrl;
      fallbackPreview.style.display = 'block';
      if (!stream) video.style.display = 'none';
      uploadDataUrl(dataUrl, w, h);
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
  fileInput.value = '';
});

startCamera();
</script>
</body>
</html>`;

const VIEWER_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>ATRI 词典笔实时监看</title>
<style>
  body { margin: 0; padding: 16px; background: #071426; color: #eaf6ff; font-family: "Segoe UI", "PingFang SC", sans-serif; }
  h1 { margin: 0 0 8px; font-size: 18px; color: #8ce4ff; }
  .meta { font-size: 13px; color: #b8ddf5; margin-bottom: 12px; }
  .main img { max-width: 100%; max-height: 70vh; border-radius: 10px; border: 1px solid rgba(86,197,234,0.4); background: #020810; }
  .grid { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .grid a img { width: 160px; height: 90px; object-fit: cover; border-radius: 6px; border: 1px solid rgba(86,197,234,0.25); }
</style>
</head>
<body>
  <h1>ATRI 词典笔实时监看</h1>
  <div id="meta" class="meta">等待手机上传...</div>
  <div class="main"><img id="latest" alt="最新画面" /></div>
  <div id="grid" class="grid"></div>
<script>
let lastSeq = -1;
async function poll() {
  try {
    const r = await fetch('/api/latest', { cache: 'no-store' });
    const d = await r.json();
    if (d && d.ok && d.seq !== lastSeq) {
      lastSeq = d.seq;
      document.getElementById('latest').src = d.url + '?t=' + Date.now();
      document.getElementById('meta').textContent = '最新 #' + d.seq + ' | ' + d.file + ' | ' + Math.round(d.size / 1024) + ' KB | ' + (d.note || '无备注') + ' | ' + new Date(d.timestamp).toLocaleTimeString();
      const lr = await fetch('/api/list', { cache: 'no-store' });
      const ld = await lr.json();
      const grid = document.getElementById('grid');
      grid.innerHTML = (ld.items || []).map(it => '<a href="' + it.url + '" target="_blank"><img src="' + it.url + '" title="' + it.file + '"/></a>').join('');
    }
  } catch (_) {}
}
poll();
setInterval(poll, 1200);
</script>
</body>
</html>`;

async function handleRequest(req, res) {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const p = urlObj.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    const body = Buffer.from(MOBILE_HTML, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
    return;
  }

  if (req.method === 'GET' && p === '/viewer') {
    const body = Buffer.from(VIEWER_HTML, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
    return;
  }

  if (req.method === 'GET' && p === '/api/latest') {
    if (!fs.existsSync(INDEX_FILE)) {
      sendJson(res, 200, { ok: false, message: 'No capture yet' });
      return;
    }
    const data = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    sendJson(res, 200, Object.assign({ ok: true }, data));
    return;
  }

  if (req.method === 'GET' && p === '/api/list') {
    sendJson(res, 200, { ok: true, items: listCaptures() });
    return;
  }

  if (req.method === 'GET' && p.startsWith('/captures/')) {
    const file = path.basename(decodeURIComponent(p.slice('/captures/'.length)));
    const full = path.join(CAPTURE_DIR, file);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const buf = fs.readFileSync(full);
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
    });
    res.end(buf);
    return;
  }

  if (req.method === 'POST' && p === '/api/upload') {
    try {
      const ct = String(req.headers['content-type'] || '');
      const raw = await readBody(req, 15 * 1024 * 1024);
      let imgBuf = null;
      let note = '';
      let width = 0;
      let height = 0;

      if (ct.includes('application/json')) {
        const obj = JSON.parse(raw.toString('utf8'));
        const dataUrl = String(obj.image || '');
        const m = dataUrl.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
        if (!m) {
          sendJson(res, 400, { ok: false, error: 'Invalid base64 image' });
          return;
        }
        imgBuf = Buffer.from(m[1], 'base64');
        note = String(obj.note || '').slice(0, 120);
        width = Number(obj.width || 0);
        height = Number(obj.height || 0);
      } else {
        imgBuf = raw;
      }

      if (!imgBuf || imgBuf.length < 100) {
        sendJson(res, 400, { ok: false, error: 'Empty image' });
        return;
      }

      seq += 1;
      const now = new Date();
      const pad = (n, len = 2) => String(n).padStart(len, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const fileName = `cap_${pad(seq, 4)}_${stamp}.jpg`;
      const fullPath = path.join(CAPTURE_DIR, fileName);
      const latestPath = path.join(CAPTURE_DIR, 'latest.jpg');

      fs.writeFileSync(fullPath, imgBuf);
      fs.writeFileSync(latestPath, imgBuf);

      // Auto-prune old captures to keep disk usage small (keep latest 15)
      try {
        const allCaps = fs.readdirSync(CAPTURE_DIR)
          .filter((f) => /^cap_\d+.*\.jpg$/i.test(f))
          .sort();
        const MAX_KEEP = 15;
        while (allCaps.length > MAX_KEEP) {
          const old = allCaps.shift();
          try { fs.unlinkSync(path.join(CAPTURE_DIR, old)); } catch (_) {}
        }
      } catch (_) {}

      const meta = {
        seq,
        file: fileName,
        path: fullPath,
        latestPath,
        url: '/captures/' + fileName,
        size: imgBuf.length,
        width,
        height,
        note,
        timestamp: now.toISOString(),
      };
      fs.writeFileSync(INDEX_FILE, JSON.stringify(meta, null, 2), 'utf8');
      console.log(`[UPLOAD] #${seq} -> ${fileName} (${Math.round(imgBuf.length / 1024)} KB) ${note}`);
      sendJson(res, 200, Object.assign({ ok: true }, meta));
    } catch (err) {
      console.error('[UPLOAD ERR]', err);
      sendJson(res, 500, { ok: false, error: String(err.message || err) });
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

const ips = getLanIps();
const httpServer = http.createServer(handleRequest);
httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
  console.log(`HTTP  ready: http://${ips[0]}:${HTTP_PORT}/`);
  console.log(`Viewer URL : http://127.0.0.1:${HTTP_PORT}/viewer`);
  console.log(`Save dir   : ${CAPTURE_DIR}`);
});

if (fs.existsSync(PFX_PATH)) {
  try {
    const pfx = fs.readFileSync(PFX_PATH);
    const httpsServer = https.createServer({ pfx, passphrase: PFX_PASS }, handleRequest);
    httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log(`HTTPS ready: https://${ips[0]}:${HTTPS_PORT}/  (推荐手机访问，支持实时摄像头)`);
    });
  } catch (err) {
    console.warn('HTTPS failed to start:', err.message);
  }
} else {
  console.warn(`No cert.pfx found at ${PFX_PATH}; HTTPS disabled.`);
}
