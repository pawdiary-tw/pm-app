// 自動發文：每週更新一次 Instagram／Threads 權杖
// Meta 的長效權杖 60 天沒更新就會過期，這裡每週換一次新的，再存回 GitHub Secrets。
//
// 存回 Secrets 需要 AUTOPOST_GH_TOKEN：一個只對 pm-app 有「Secrets：讀寫」權限的 GitHub 權杖
// （fine-grained personal access token）。沒設的話只會檢查權杖是否還有效。
//
// ⚠️ 執行紀錄是公開的：新權杖一律先遮罩，只透過標準輸入交給 gh，不會印出來。
import { spawnSync } from 'node:child_process';

const env = process.env;
const REPO = env.GITHUB_REPOSITORY;
const CAN_SAVE = Boolean(env.AUTOPOST_GH_TOKEN && REPO);

const TARGETS = [
  { name: 'IG', secret: 'IG_ACCESS_TOKEN', token: env.IG_ACCESS_TOKEN, url: 'https://graph.instagram.com/refresh_access_token', grant: 'ig_refresh_token' },
  { name: 'Threads', secret: 'THREADS_ACCESS_TOKEN', token: env.THREADS_ACCESS_TOKEN, url: 'https://graph.threads.net/refresh_access_token', grant: 'th_refresh_token' },
];

let problems = 0;
for (const t of TARGETS) {
  const token = (t.token || '').trim();
  if (!token) { console.log(`${t.name}：沒有設定 ${t.secret}，略過`); continue; }
  let j = {};
  try {
    const res = await fetch(`${t.url}?${new URLSearchParams({ grant_type: t.grant, access_token: token })}`);
    j = await res.json().catch(() => ({}));
    if (!res.ok || j.error || !j.access_token) throw new Error((j.error && j.error.message) || `HTTP ${res.status}`);
  } catch (e) {
    problems++;
    console.log(`${t.name}：❌ 更新失敗：${e.message}`);
    console.log(`   → 權杖可能已經過期，請照 AUTOPOST.md 重新產生一個，貼到 GitHub Secrets 的 ${t.secret}`);
    continue;
  }
  const fresh = j.access_token;
  console.log(`::add-mask::${fresh}`);
  const days = Math.round((Number(j.expires_in) || 0) / 86400);
  if (!CAN_SAVE) {
    console.log(`${t.name}：權杖有效（新權杖 ${days} 天後到期）。⚠️ 沒有設定 AUTOPOST_GH_TOKEN，無法自動存回，舊權杖仍會在原本的到期日失效`);
    problems++;
    continue;
  }
  if (fresh === token) { console.log(`${t.name}：✅ 已延長效期（${days} 天後到期）`); continue; }
  const r = spawnSync('gh', ['secret', 'set', t.secret, '--repo', REPO], {
    input: fresh,
    env: { ...env, GH_TOKEN: env.AUTOPOST_GH_TOKEN },
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    problems++;
    console.log(`${t.name}：❌ 新權杖存不回 GitHub Secrets（${(r.stderr || '').trim().split('\n')[0]}）→ 請確認 AUTOPOST_GH_TOKEN 有 pm-app 的「Secrets：Read and write」權限`);
    continue;
  }
  console.log(`${t.name}：✅ 已換成新權杖（${days} 天後到期）`);
}
if (problems) process.exit(1);
