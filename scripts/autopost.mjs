// 自動發文：由 GitHub Actions 每 10 分鐘執行一次
// 讀 Google 試算表的排程，時間到就發到 Instagram／Threads，並把結果寫回試算表。
//
// 需要的 GitHub Secrets（Settings → Secrets and variables → Actions）：
//   AUTOPOST_SHEET_ID        試算表網址中 /d/ 和 /edit 之間那串
//   GOOGLE_SERVICE_ACCOUNT   Google 服務帳戶 .json（沒設就沿用 FIREBASE_SERVICE_ACCOUNT）
//   IG_ACCESS_TOKEN          Instagram 長效權杖（要發 IG 才需要）
//   THREADS_ACCESS_TOKEN     Threads 長效權杖（要發 Threads 才需要）
// 選填：AUTOPOST_SHEET_TAB（工作表名稱，預設「排程」）、DRY_RUN=1（只檢查不發文）
//
// ⚠️ 這個專案是公開的，GitHub Actions 的執行紀錄任何人都看得到：
//    紀錄裡只印列號和結果，不印文案、權杖或試算表內容。
import crypto from 'node:crypto';
import { HEADERS, STATUS, PLATFORM_NAME, colLetter, mapHeaders, planRow, guessKind, fmtTw } from './autopost-lib.mjs';

const env = process.env;
const DRY_RUN = env.DRY_RUN === '1';
const SHEET_ID = (env.AUTOPOST_SHEET_ID || '').trim();
const SHEET_TAB = (env.AUTOPOST_SHEET_TAB || '').trim() || '排程';
const IG_TOKEN = (env.IG_ACCESS_TOKEN || '').trim();
const THREADS_TOKEN = (env.THREADS_ACCESS_TOKEN || '').trim();
const IG_API = `https://graph.instagram.com/${env.IG_API_VERSION || 'v26.0'}`;
const THREADS_API = `https://graph.threads.net/${env.THREADS_API_VERSION || 'v1.0'}`;
const MAX_POSTS_PER_RUN = 5; // 一次最多發幾列，避免一口氣洗版

const fail = msg => { console.error('❌ ' + msg); process.exit(1); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- Google 試算表 ----------------
function loadServiceAccount() {
  const raw = env.GOOGLE_SERVICE_ACCOUNT || env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) fail('找不到 Google 服務帳戶：請新增 GOOGLE_SERVICE_ACCOUNT secret（或沿用已有的 FIREBASE_SERVICE_ACCOUNT）。');
  try { const sa = JSON.parse(raw); if (!sa.client_email || !sa.private_key) throw 0; return sa; }
  catch { fail('Google 服務帳戶的內容不是完整的 .json，請重新複製整個檔案內容（從第一個 { 到最後一個 }）。'); }
}

async function googleToken(sa) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) fail(`Google 登入失敗：${j.error_description || j.error || res.status}`);
  return j.access_token;
}

function sheetsClient(token) {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(SHEET_ID)}`;
  const call = async (path, init = {}) => {
    const res = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const m = (j.error && j.error.message) || res.status;
      if (res.status === 403 && /has not been used|is disabled/i.test(String(m))) fail('Google Sheets API 還沒啟用：請到 Google Cloud Console 的這個服務帳戶所在專案，啟用「Google Sheets API」。');
      if (res.status === 403) fail(`沒有權限讀這份試算表：請把試算表「共用」給服務帳戶的 email（在 .json 裡的 client_email），權限選「編輯者」。`);
      if (res.status === 404) fail('找不到試算表：請確認 AUTOPOST_SHEET_ID 是網址裡 /d/ 和 /edit 中間那一串。');
      if (res.status === 400 && /Unable to parse range/i.test(String(m))) fail(`找不到名為「${SHEET_TAB}」的工作表（下方分頁名稱），請改名或設定 AUTOPOST_SHEET_TAB。`);
      throw new Error(`Google 試算表錯誤：${m}`);
    }
    return j;
  };
  const range = r => encodeURIComponent(`'${SHEET_TAB.replace(/'/g, "''")}'!${r}`);
  return {
    async readAll() {
      const j = await call(`/values/${range('A1:ZZ')}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
      return j.values || [];
    },
    async write(cells) { // cells: [{ a1: 'F5', value: '已發布' }]
      if (!cells.length) return;
      await call('/values:batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: cells.map(c => ({ range: `'${SHEET_TAB.replace(/'/g, "''")}'!${c.a1}`, values: [[c.value]] })),
        }),
      });
    },
  };
}

// ---------------- Meta（Instagram／Threads） ----------------
class MetaError extends Error {}

async function meta(base, path, { token, method = 'GET', params = {} }) {
  const url = new URL(base + path);
  const body = new URLSearchParams({ ...params, access_token: token });
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = method === 'GET'
        ? await fetch(`${url}?${body}`)
        : await fetch(url, { method, body });
    } catch (e) {
      if (attempt < 2) { await sleep(3000); continue; }
      throw new MetaError(`連不上 ${url.host}（${e.cause?.code || e.message}）`); // 不把含權杖的網址印出來
    }
    if (res.status >= 500 && attempt < 2) { await sleep(3000); continue; }
    break;
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) {
    const e = j.error || {};
    let msg = e.error_user_msg || e.message || `HTTP ${res.status}`;
    if (e.code === 190) msg = `權杖失效或過期，請重新產生權杖（${msg}）`;
    else if (e.code === 10 || e.code === 200) msg = `權限不足，請確認 App 有勾選發文權限（${msg}）`;
    else if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613) msg = `呼叫太頻繁，晚點再試（${msg}）`;
    throw new MetaError(msg);
  }
  return j;
}

/** 等媒體容器處理完（影片要比較久） */
async function waitReady(base, id, token, { field, label }) {
  const deadline = Date.now() + 10 * 60e3;
  for (let wait = 3000; ; wait = Math.min(wait * 1.5, 15000)) {
    const j = await meta(base, `/${id}`, { token, params: { fields: field === 'status' ? 'status,error_message' : 'status_code,status' } });
    const st = j[field];
    if (st === 'FINISHED' || st === 'PUBLISHED') return;
    if (st === 'ERROR' || st === 'EXPIRED') throw new MetaError(`${label}處理媒體失敗：${j.error_message || j.status || st}（常見原因：網址不是公開的、格式或尺寸不符）`);
    if (Date.now() > deadline) throw new MetaError(`${label}處理媒體超過 10 分鐘還沒好`);
    await sleep(wait);
  }
}

/** 先打開每個媒體網址，確認是公開的、判斷圖片或影片 */
async function inspectMedia(urls) {
  const out = [];
  for (const [i, url] of urls.entries()) {
    let ct = '';
    try {
      let res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
      if (res.status === 405 || res.status === 403) res = await fetch(url, { headers: { Range: 'bytes=0-0' }, redirect: 'follow' });
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
      ct = res.headers.get('content-type') || '';
      res.body?.cancel?.();
    } catch (e) {
      throw new MetaError(`第 ${i + 1} 個媒體網址打不開（${e.message}）`);
    }
    if (/text\/html/i.test(ct)) throw new MetaError(`第 ${i + 1} 個媒體網址打開是網頁不是檔案：雲端硬碟要設成「知道連結的任何人都能檢視」，其他網站請用圖片／影片本身的網址`);
    const kind = guessKind(url, ct);
    if (!kind) throw new MetaError(`第 ${i + 1} 個媒體網址看不出是圖片還是影片（${ct || '沒有檔案類型'}）`);
    out.push({ url, kind, contentType: ct.toLowerCase() });
  }
  return out;
}

const IG_USER = { id: null, username: null };
async function igUser() {
  if (!IG_USER.id) {
    const j = await meta(IG_API, '/me', { token: IG_TOKEN, params: { fields: 'user_id,username' } });
    IG_USER.id = j.user_id || j.id; IG_USER.username = j.username;
  }
  return IG_USER.id;
}

async function postInstagram({ caption, media }) {
  if (!IG_TOKEN) throw new MetaError('沒有設定 IG_ACCESS_TOKEN');
  for (const [i, m] of media.entries()) {
    if (m.kind === 'image' && m.contentType && !/image\/jpe?g/.test(m.contentType)) throw new MetaError(`IG 圖片只接受 JPG，第 ${i + 1} 個是 ${m.contentType}`);
  }
  const uid = await igUser();
  const make = params => meta(IG_API, `/${uid}/media`, { token: IG_TOKEN, method: 'POST', params }).then(j => j.id);
  let creationId;
  if (media.length === 1) {
    const m = media[0];
    creationId = await make(m.kind === 'video'
      ? { media_type: 'REELS', video_url: m.url, caption }
      : { image_url: m.url, caption });
  } else {
    const children = [];
    for (const m of media) {
      const id = await make(m.kind === 'video'
        ? { media_type: 'VIDEO', video_url: m.url, is_carousel_item: 'true' }
        : { image_url: m.url, is_carousel_item: 'true' });
      await waitReady(IG_API, id, IG_TOKEN, { field: 'status_code', label: 'IG ' });
      children.push(id);
    }
    creationId = await make({ media_type: 'CAROUSEL', children: children.join(','), caption });
  }
  await waitReady(IG_API, creationId, IG_TOKEN, { field: 'status_code', label: 'IG ' });
  const { id } = await meta(IG_API, `/${uid}/media_publish`, { token: IG_TOKEN, method: 'POST', params: { creation_id: creationId } });
  const p = await meta(IG_API, `/${id}`, { token: IG_TOKEN, params: { fields: 'permalink' } }).catch(() => ({}));
  return p.permalink || `https://www.instagram.com/${IG_USER.username || ''}`;
}

async function postThreads({ caption, media }) {
  if (!THREADS_TOKEN) throw new MetaError('沒有設定 THREADS_ACCESS_TOKEN');
  const make = params => meta(THREADS_API, '/me/threads', { token: THREADS_TOKEN, method: 'POST', params }).then(j => j.id);
  const one = m => m.kind === 'video' ? { media_type: 'VIDEO', video_url: m.url } : { media_type: 'IMAGE', image_url: m.url };
  let creationId;
  if (!media.length) creationId = await make({ media_type: 'TEXT', text: caption });
  else if (media.length === 1) creationId = await make({ ...one(media[0]), text: caption });
  else {
    const children = [];
    for (const m of media) {
      const id = await make({ ...one(m), is_carousel_item: 'true' });
      await waitReady(THREADS_API, id, THREADS_TOKEN, { field: 'status', label: 'Threads ' });
      children.push(id);
    }
    creationId = await make({ media_type: 'CAROUSEL', children: children.join(','), text: caption });
  }
  await waitReady(THREADS_API, creationId, THREADS_TOKEN, { field: 'status', label: 'Threads ' });
  const { id } = await meta(THREADS_API, '/me/threads_publish', { token: THREADS_TOKEN, method: 'POST', params: { creation_id: creationId } });
  const p = await meta(THREADS_API, `/${id}`, { token: THREADS_TOKEN, params: { fields: 'permalink' } }).catch(() => ({}));
  return p.permalink || 'https://www.threads.net/';
}

const POSTERS = { ig: postInstagram, threads: postThreads };

// ---------------- 主程式 ----------------
if (!SHEET_ID) fail('還沒設定 AUTOPOST_SHEET_ID（試算表網址中 /d/ 和 /edit 之間那一串）。');

const sheet = sheetsClient(await googleToken(loadServiceAccount()));
const rows = await sheet.readAll();
if (!rows.length) fail(`工作表「${SHEET_TAB}」是空的，第一列要放標題：${Object.values(HEADERS).join('、')}`);
let idx;
try { idx = mapHeaders(rows[0]); } catch (e) { fail(e.message); }
const statusCol = colLetter(idx.status), resultCol = colLetter(idx.result);

if (DRY_RUN) {
  console.log('🔎 檢查模式：只檢查，不會發文也不會改試算表');
  for (const [name, token, base, path, fields] of [
    ['IG', IG_TOKEN, IG_API, '/me', 'user_id,username'],
    ['Threads', THREADS_TOKEN, THREADS_API, '/me', 'id,username'],
  ]) {
    if (!token) { console.log(`${name}：沒有設定權杖`); continue; }
    try { const j = await meta(base, path, { token, params: { fields } }); console.log(`${name}：權杖有效（@${j.username}）`); }
    catch (e) { console.log(`${name}：❌ ${e.message}`); }
  }
}

const now = Date.now();
const due = [];
let waiting = 0, nextAt = Infinity, problems = 0;
const errorCells = [];
for (let r = 1; r < rows.length; r++) {
  const row = rows[r], line = r + 1;
  const plan = planRow(row, idx, now);
  if (plan.action === 'wait') { waiting++; nextAt = Math.min(nextAt, plan.at); continue; }
  if (plan.action === 'skip') continue;
  if (plan.action === 'error') {
    problems++;
    console.log(`第 ${line} 列：❌ ${plan.reason}`);
    errorCells.push({ a1: `${statusCol}${line}`, value: STATUS.failed }, { a1: `${resultCol}${line}`, value: plan.reason });
    continue;
  }
  due.push({ line, prevResult: String(row[idx.result] ?? ''), ...plan });
}
if (!DRY_RUN) await sheet.write(errorCells);

console.log(`到時間要發 ${due.length} 列、還沒到時間 ${waiting} 列${waiting ? `（最近一篇 ${fmtTw(nextAt)}）` : ''}`);

for (const post of due.slice(0, MAX_POSTS_PER_RUN)) {
  const names = post.platforms.map(p => PLATFORM_NAME[p]).join('、');
  if (DRY_RUN) {
    try { await inspectMedia(post.media); console.log(`第 ${post.line} 列：會發到 ${names}（媒體 ${post.media.length} 個，檢查通過）`); }
    catch (e) { problems++; console.log(`第 ${post.line} 列：❌ ${e.message}`); }
    continue;
  }
  // 先標「發布中」，避免同時有兩次執行重複發同一篇
  await sheet.write([{ a1: `${statusCol}${post.line}`, value: STATUS.publishing }]);
  const lines = post.prevResult.split('\n').filter(l => /^(IG|Threads)：https?:\/\//.test(l)); // 保留之前已成功的連結
  let ok = true;
  let media;
  try { media = await inspectMedia(post.media); }
  catch (e) { ok = false; lines.push(`媒體有問題：${e.message}`); }
  if (ok) {
    for (const p of post.platforms) {
      try {
        const link = await POSTERS[p]({ caption: post.caption, media });
        lines.push(`${PLATFORM_NAME[p]}：${link}`);
        console.log(`第 ${post.line} 列：✅ ${PLATFORM_NAME[p]} 已發布`);
      } catch (e) {
        if (!(e instanceof MetaError)) console.error(e);
        ok = false;
        lines.push(`${PLATFORM_NAME[p]} 失敗：${e.message}`);
        console.log(`第 ${post.line} 列：❌ ${PLATFORM_NAME[p]} 失敗：${e.message}`);
      }
    }
  }
  if (!ok) problems++;
  lines.push(`（${fmtTw(Date.now())} 執行）`);
  await sheet.write([
    { a1: `${statusCol}${post.line}`, value: ok ? STATUS.done : STATUS.failed },
    { a1: `${resultCol}${post.line}`, value: lines.join('\n') },
  ]);
}
if (due.length > MAX_POSTS_PER_RUN) console.log(`還有 ${due.length - MAX_POSTS_PER_RUN} 列留到下一次執行`);

// 有失敗就讓這次執行顯示紅燈，GitHub 會寄信通知
if (problems) { console.log(`有 ${problems} 列發文失敗，詳細原因寫在試算表的「結果」欄`); process.exit(1); }
console.log('完成');
