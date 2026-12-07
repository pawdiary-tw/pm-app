// 自動發文：不連網的小工具（讀試算表內容、判斷時間、整理平台與媒體網址）
// 這裡的函式都可以單獨測試：node --test scripts/autopost-lib.test.mjs

export const TZ_OFFSET_HOURS = 8; // 試算表上的時間一律當作台灣時間

// 試算表要有的欄位（第一列標題，順序不拘）
export const HEADERS = {
  time: '發文時間',
  platform: '平台',
  caption: '文案',
  media: '媒體網址',
  status: '狀態',
  result: '結果',
};

export const STATUS = {
  publishing: '發布中',
  done: '已發布',
  failed: '失敗',
  paused: '暫停',
};

/** 欄位編號（從 0 開始）→ A、B…Z、AA… */
export function colLetter(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** 找出每個欄位在第幾欄；缺欄位就丟錯，訊息直接給使用者看 */
export function mapHeaders(headerRow) {
  const clean = (headerRow || []).map(h => String(h ?? '').trim());
  const idx = {};
  const missing = [];
  for (const [key, name] of Object.entries(HEADERS)) {
    const i = clean.indexOf(name);
    if (i === -1) missing.push(name); else idx[key] = i;
  }
  if (missing.length) throw new Error(`試算表第一列缺少欄位：${missing.join('、')}（需要：${Object.values(HEADERS).join('、')}）`);
  return idx;
}

/**
 * 發文時間 → UTC 毫秒。
 * 可接受：試算表日期序號（數字）、「2026-12-08 21:30」、「2026/12/8 下午 9:30」、「2026/12/8 21:30:00」。
 * 只有日期沒有時間 → 當天 00:00。看不懂就回傳 null。
 */
export function parseTime(v, tzOffsetHours = TZ_OFFSET_HOURS) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    // Google 試算表日期序號：1899-12-30 起算的天數（試算表所在時區）
    return Math.round((v - 25569) * 86400000) - tzOffsetHours * 3600e3;
  }
  const s = String(v).trim()
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/：/g, ':');
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s*(?:\([^)]*\)|（[^）]*）))?(?:\s+|T)?(上午|下午|AM|PM|am|pm)?\s*(?:(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(上午|下午|AM|PM|am|pm)?$/);
  if (!m) return null;
  let [, y, mo, d, ap1, hh, mm, ss, ap2] = m;
  let h = hh === undefined ? 0 : Number(hh);
  const ap = (ap1 || ap2 || '').toLowerCase();
  if (hh === undefined && ap) return null;
  if (ap === '下午' || ap === 'pm') { if (h < 12) h += 12; }
  else if ((ap === '上午' || ap === 'am') && h === 12) h = 0;
  const Y = Number(y), M = Number(mo), D = Number(d), MI = Number(mm || 0), S = Number(ss || 0);
  if (M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || MI > 59 || S > 59) return null;
  const ms = Date.UTC(Y, M - 1, D, h, MI, S);
  if (new Date(ms).getUTCDate() !== D) return null; // 例如 2/30
  return ms - tzOffsetHours * 3600e3;
}

/** UTC 毫秒 → 台灣時間字串（給紀錄看） */
export function fmtTw(ms, tzOffsetHours = TZ_OFFSET_HOURS) {
  return new Date(ms + tzOffsetHours * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
}

/** 「IG、Threads」「ig+threads」「兩個都發」→ ['ig','threads'] */
export function parsePlatforms(v) {
  const s = String(v ?? '').toLowerCase();
  const out = [];
  if (/全部|都發|兩個|both|all/.test(s)) return ['ig', 'threads'];
  if (/ig|instagram/.test(s)) out.push('ig');
  if (/threads|脆/.test(s)) out.push('threads');
  return out;
}

/** 把 Google 雲端硬碟的分享連結轉成可直接下載的網址；其他網址不動 */
export function directUrl(url) {
  const u = url.trim();
  let m = u.match(/^https?:\/\/drive\.google\.com\/file\/d\/([\w-]+)/);
  if (!m) m = u.match(/^https?:\/\/drive\.google\.com\/(?:open|uc)\?(?:.*&)?id=([\w-]+)/);
  if (m) return `https://drive.google.com/uc?export=download&id=${m[1]}`;
  return u;
}

/** 媒體網址欄：一格可放多個網址（換行、逗號或空白分隔），多個就是輪播 */
export function parseMedia(v) {
  return String(v ?? '')
    .split(/[\s,，、]+/)
    .map(x => x.trim())
    .filter(Boolean)
    .map(x => {
      if (!/^https?:\/\//i.test(x)) throw new Error(`媒體網址看不懂：「${x.slice(0, 40)}」（要以 http:// 或 https:// 開頭）`);
      return directUrl(x);
    });
}

const VIDEO_EXT = /\.(mp4|mov|m4v)(?:$|[?#])/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic)(?:$|[?#])/i;

/** 從 Content-Type 或副檔名判斷是圖片還是影片 */
export function guessKind(url, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.startsWith('video/')) return 'video';
  if (ct.startsWith('image/')) return 'image';
  if (VIDEO_EXT.test(url)) return 'video';
  if (IMAGE_EXT.test(url)) return 'image';
  return null;
}

/**
 * 「結果」欄裡已經成功的平台（之前發一半失敗、重試時跳過已發的）。
 * 成功的那行長這樣：「IG：https://www.instagram.com/p/xxx」
 */
export function donePlatforms(result) {
  const done = new Set();
  for (const line of String(result ?? '').split('\n')) {
    if (/^IG：https?:\/\//.test(line)) done.add('ig');
    if (/^Threads：https?:\/\//.test(line)) done.add('threads');
  }
  return done;
}

export const PLATFORM_NAME = { ig: 'IG', threads: 'Threads' };

/** 每個平台的規則；發文前先檢查，免得做到一半才失敗 */
export function validatePost({ platforms, caption, media }) {
  const errs = [];
  if (platforms.includes('ig')) {
    if (!media.length) errs.push('IG 一定要有圖片或影片');
    if (media.length > 10) errs.push('IG 輪播最多 10 張');
    if ([...caption].length > 2200) errs.push('IG 文案最多 2200 字');
    if ((caption.match(/#[^\s#]+/g) || []).length > 30) errs.push('IG 主題標籤最多 30 個');
  }
  if (platforms.includes('threads')) {
    if (!caption.trim() && !media.length) errs.push('Threads 文案和媒體不能都空白');
    if (media.length > 20) errs.push('Threads 輪播最多 20 個');
    if ([...caption].length > 500) errs.push('Threads 文案最多 500 字');
  }
  return errs;
}

/**
 * 決定這一列現在要不要發。
 * 回傳 { action: 'skip' | 'wait' | 'post' | 'error', reason, ... }
 */
export function planRow(row, idx, now, { maxLateHours = 24 } = {}) {
  const get = k => row[idx[k]] ?? '';
  const status = String(get('status')).trim();
  const timeRaw = get('time');
  const caption = String(get('caption') ?? '');
  const mediaRaw = get('media');
  const platformRaw = get('platform');

  if (!String(timeRaw).trim() && !caption.trim() && !String(mediaRaw).trim()) return { action: 'skip', reason: '空白列' };
  if (status === STATUS.done) return { action: 'skip', reason: '已發布' };
  if (status === STATUS.paused) return { action: 'skip', reason: '暫停' };
  if (status === STATUS.publishing) return { action: 'skip', reason: '發布中（上次可能中斷，請到平台確認後清空狀態再重試）' };
  if (status === STATUS.failed) return { action: 'skip', reason: '失敗（修正後把狀態清空就會重試）' };
  if (status) return { action: 'skip', reason: `狀態是「${status}」` };

  const at = parseTime(timeRaw);
  if (at === null) return { action: 'error', reason: `發文時間看不懂：「${String(timeRaw).slice(0, 30)}」，請寫成 2026-12-08 21:30` };
  if (at > now) return { action: 'wait', at };
  if (now - at > maxLateHours * 3600e3) return { action: 'error', reason: `超過預定時間 ${maxLateHours} 小時還沒發（${fmtTw(at)}），為避免發出過期內容已略過；要發的話請改發文時間` };

  const platforms = parsePlatforms(platformRaw);
  if (!platforms.length) return { action: 'error', reason: `平台看不懂：「${String(platformRaw).slice(0, 20)}」，請填 IG、Threads 或 IG、Threads` };
  let media;
  try { media = parseMedia(mediaRaw); } catch (e) { return { action: 'error', reason: e.message }; }
  const errs = validatePost({ platforms, caption, media });
  if (errs.length) return { action: 'error', reason: errs.join('；') };

  const already = donePlatforms(get('result'));
  const todo = platforms.filter(p => !already.has(p));
  if (!todo.length) return { action: 'skip', reason: '所有平台都已發過' };
  return { action: 'post', at, platforms: todo, caption, media };
}
