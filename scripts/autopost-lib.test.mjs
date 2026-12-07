// 執行：node --test scripts/autopost-lib.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTime, parsePlatforms, parseMedia, directUrl, guessKind, donePlatforms, mapHeaders, planRow, colLetter, validatePost } from './autopost-lib.mjs';

const tw = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 8 * 3600e3;

test('發文時間：各種寫法都當台灣時間', () => {
  assert.equal(parseTime('2026-12-08 21:30'), tw(2026, 12, 8, 21, 30));
  assert.equal(parseTime('2026/12/8 下午 9:30'), tw(2026, 12, 8, 21, 30));
  assert.equal(parseTime('2026/12/8 上午 12:05'), tw(2026, 12, 8, 0, 5));
  assert.equal(parseTime('2026/12/8 9:30:00 PM'), tw(2026, 12, 8, 21, 30));
  assert.equal(parseTime('2026年12月8日 21：30'), tw(2026, 12, 8, 21, 30));
  assert.equal(parseTime('2026-12-08T21:30'), tw(2026, 12, 8, 21, 30));
  assert.equal(parseTime('2026-12-08'), tw(2026, 12, 8));
  // 試算表日期序號 46364.895833… = 2026-12-08 21:30
  assert.equal(parseTime(46364 + 21.5 / 24), tw(2026, 12, 8, 21, 30));
  assert.equal(parseTime('明天晚上'), null);
  assert.equal(parseTime('2026-02-30 10:00'), null);
  assert.equal(parseTime('2026-12-08 25:00'), null);
  assert.equal(parseTime(''), null);
});

test('平台', () => {
  assert.deepEqual(parsePlatforms('IG'), ['ig']);
  assert.deepEqual(parsePlatforms('Threads'), ['threads']);
  assert.deepEqual(parsePlatforms('IG、Threads'), ['ig', 'threads']);
  assert.deepEqual(parsePlatforms('Instagram + threads'), ['ig', 'threads']);
  assert.deepEqual(parsePlatforms('都發'), ['ig', 'threads']);
  assert.deepEqual(parsePlatforms('FB'), []);
});

test('媒體網址：多個、雲端硬碟連結轉換', () => {
  assert.deepEqual(parseMedia(''), []);
  assert.deepEqual(parseMedia('https://a.com/1.jpg\nhttps://a.com/2.jpg, https://a.com/3.mp4'), ['https://a.com/1.jpg', 'https://a.com/2.jpg', 'https://a.com/3.mp4']);
  assert.equal(directUrl('https://drive.google.com/file/d/AbC_12-x/view?usp=sharing'), 'https://drive.google.com/uc?export=download&id=AbC_12-x');
  assert.equal(directUrl('https://drive.google.com/open?id=XYZ'), 'https://drive.google.com/uc?export=download&id=XYZ');
  assert.throws(() => parseMedia('a.com/1.jpg'), /http/);
});

test('圖片或影片', () => {
  assert.equal(guessKind('https://x/a', 'image/jpeg'), 'image');
  assert.equal(guessKind('https://x/a', 'video/mp4'), 'video');
  assert.equal(guessKind('https://x/a.MP4?x=1', 'application/octet-stream'), 'video');
  assert.equal(guessKind('https://x/a.jpg', ''), 'image');
  assert.equal(guessKind('https://x/a', 'application/octet-stream'), null);
});

test('結果欄：找出之前已成功的平台', () => {
  assert.deepEqual([...donePlatforms('IG：https://www.instagram.com/p/1\nThreads 失敗：權杖失效')], ['ig']);
  assert.deepEqual([...donePlatforms('')], []);
});

test('欄位對應', () => {
  const idx = mapHeaders(['發文時間', '平台', '文案', '媒體網址', '備註', '狀態', '結果']);
  assert.equal(colLetter(idx.status), 'F');
  assert.equal(colLetter(idx.result), 'G');
  assert.throws(() => mapHeaders(['發文時間', '文案']), /平台/);
  assert.equal(colLetter(26), 'AA');
});

test('平台規則', () => {
  assert.match(validatePost({ platforms: ['ig'], caption: 'hi', media: [] }).join(), /IG 一定要有/);
  assert.deepEqual(validatePost({ platforms: ['threads'], caption: 'hi', media: [] }), []);
  assert.match(validatePost({ platforms: ['threads'], caption: 'x'.repeat(501), media: [] }).join(), /500/);
});

test('每一列要不要發', () => {
  const idx = mapHeaders(['發文時間', '平台', '文案', '媒體網址', '狀態', '結果']);
  const now = tw(2026, 12, 8, 21, 35);
  const row = (o = {}) => [o.time ?? '2026-12-08 21:30', o.plat ?? 'IG、Threads', o.cap ?? '文案', o.media ?? 'https://a.com/1.jpg', o.status ?? '', o.result ?? ''];

  const p = planRow(row(), idx, now);
  assert.equal(p.action, 'post');
  assert.deepEqual(p.platforms, ['ig', 'threads']);

  assert.equal(planRow(row({ time: '2026-12-08 22:00' }), idx, now).action, 'wait');
  assert.equal(planRow(row({ status: '已發布' }), idx, now).action, 'skip');
  assert.equal(planRow(row({ status: '暫停' }), idx, now).action, 'skip');
  assert.equal(planRow(row({ status: '發布中' }), idx, now).action, 'skip');
  assert.equal(planRow(['', '', '', '', '', ''], idx, now).action, 'skip');
  assert.equal(planRow(row({ time: '2026-12-06 21:30' }), idx, now).action, 'error'); // 太舊
  assert.equal(planRow(row({ time: '下週' }), idx, now).action, 'error');
  assert.equal(planRow(row({ plat: 'FB' }), idx, now).action, 'error');
  assert.equal(planRow(row({ plat: 'IG', media: '' }), idx, now).action, 'error');
  // 之前 IG 成功、Threads 失敗 → 清空狀態重試時只發 Threads
  const retry = planRow(row({ result: 'IG：https://www.instagram.com/p/1\nThreads 失敗：x' }), idx, now);
  assert.deepEqual(retry.platforms, ['threads']);
  // 試算表少了後面的欄位（空白格不會回傳）也要能讀
  assert.equal(planRow(['2026-12-08 21:30', 'Threads', '只有文字'], idx, now).action, 'post');
});
