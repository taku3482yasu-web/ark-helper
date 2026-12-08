// アークナイツ攻略 wiki（https://arknights.wikiru.jp/）からステージと敵を読む。
// ゲームデータ（Kengxxiao/ArknightsGameData_YoStar）の日本版が 2025年11月で止まっているので、
// それ以降のイベント・メインストーリーのステージを wiki から足すため。
//
// - 読むページ: トップのメニューにある「イベントNNN_〜」（NNN が EVENT_FROM 以上）と「NN章/NN-x」（NN が CHAPTER_FROM 以上）
// - 前に読めたページは読み直さない（wiki に負担をかけないため）。新しいイベント・章と、前回読めなかったページだけ読む
// - 結果は data/wiki-stages.json に置き、scripts/update-stages.mjs がゲームデータのステージに足す

export const WIKI = 'https://arknights.wikiru.jp/';
const UA = { 'User-Agent': 'Mozilla/5.0 (ark-helper data update)' };
export const EVENT_FROM = 155;  // これより前のイベントはゲームデータに入っている
export const CHAPTER_FROM = 15; // 14章まではゲームデータに入っている
const REFRESH_NEWEST = 3;       // 一番新しいイベント 3 つと一番新しい章は、読み直す（wiki が後から埋まるため）
const REFRESH_DAYS = 3;         // 読み直すのは、前に読んでから 3 日たったとき
const WAIT_MS = 1500;           // 1ページごとに待つ時間

const text = (h) =>
  String(h).replace(/<br[^>]*>/g, '/').replace(/<[^>]+>/g, '')
    .replace(/&ensp;|&nbsp;|&emsp;|&thinsp;/g, ' ').replace(/&dagger;/g, '').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n))
    .replace(/\s+/g, ' ').trim();
const cellsOf = (row) => (row.match(/<t[hd][\s\S]*?<\/t[hd]>/g) || []).map(text);
const rowsOf = (table) => table.match(/<tr[\s\S]*?<\/tr>/g) || [];
const num = (s) => { const m = /[\d.]+/.exec(String(s || '').replace(/,/g, '')); return m ? Number(m[0]) : 0; };
export const enemyKey = (name) => 'wk_' + String(name).normalize('NFKC').replace(/\s+/g, '');

// 「消費理性」の表 → 理性・推奨レベル
function parseInfo(table) {
  const out = {};
  for (const row of rowsOf(table)) {
    const c = cellsOf(row);
    for (let i = 0; i < c.length - 1; i++) {
      if (/消費理性/.test(c[i])) out.ap = num(c[i + 1]);
      if (/推奨/.test(c[i])) out.danger = c[i + 1];
    }
  }
  return out;
}

// 「出現数」の表 → 敵の一覧
function parseEnemies(table) {
  const rows = rowsOf(table);
  const hi = rows.findIndex((r) => /出現数/.test(text(r)));
  if (hi < 0) return [];
  const head = cellsOf(rows[hi]);
  const col = (re) => head.findIndex((h) => re.test(h));
  const I = { name: col(/^名前/), count: col(/出現数/), hp: col(/^HP/), atk: col(/攻撃力/), def: col(/防御力/), res: col(/術耐性/), range: col(/攻撃\/?範囲/), tags: col(/タグ/) };
  if (I.name < 0 || I.count < 0) return [];
  const out = [];
  for (const row of rows.slice(hi + 1)) {
    const c = cellsOf(row);
    const name = c[I.name];
    if (!name || c.length < head.length - 1) continue;
    out.push({
      name,
      count: num(c[I.count]) || 1, // 「(3)」= 条件つきで出る数。数には入れる
      hp: num(c[I.hp]), atk: num(c[I.atk]), def: num(c[I.def]), res: num(c[I.res]),
      ranged: I.range >= 0 && !/^[-－ー―]?$/.test(c[I.range] || ''),
      tags: (c[I.tags] || '').split('/').map((t) => t.trim()).filter(Boolean),
    });
  }
  return out;
}

const CODE_RE = /^([A-Z0-9]{1,6}(?:-[A-Z0-9]{1,4}){1,3})\s*(.*)$/;

// ページ → ステージの一覧。見出しごとに「消費理性」と「出現数」の表がそろっている所をステージとみなす
// pageCode があれば（メインのステージページ）、見出しに番号がなくてもそのページのステージとして読む
export function parseStagePage(html, { pageCode = '' } = {}) {
  const body = html.slice(Math.max(0, html.indexOf('id="body"')));
  const parts = body.split(/(?=<h[2-4][^>]*>)/);
  const stages = [];
  const seen = new Set();
  for (const part of parts) {
    const head = /^<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/.exec(part);
    const tables = part.match(/<table[\s\S]*?<\/table>/g) || [];
    const infoT = tables.find((t) => /消費理性/.test(text(t)));
    const enemyT = tables.find((t) => /出現数/.test(text(t)));
    if (!infoT || !enemyT) continue;
    const h = head ? text(head[1]) : '';
    const m = CODE_RE.exec(h);
    const code = m ? m[1] : pageCode;
    if (!code || seen.has(code)) continue;
    const enemies = parseEnemies(enemyT);
    if (!enemies.length) continue;
    seen.add(code);
    stages.push({ code, name: m ? m[2].trim() : '', ...parseInfo(infoT), enemies });
  }
  return stages;
}

// トップのメニュー → 読むページの一覧
export function findPages(topHtml) {
  const events = new Map();
  const chapters = new Map();
  for (const [, raw] of topHtml.matchAll(/href="\.\/\?([^"#&]+)"/g)) {
    let page; try { page = decodeURIComponent(raw.replace(/\+/g, '%20')); } catch { continue; }
    const ev = /^イベント(\d+)_/.exec(page);
    if (ev && Number(ev[1]) >= EVENT_FROM) events.set(page, Number(ev[1]));
    if (/^イベントxx_/.test(page)) events.set(page, 9999);
    const ch = /^(\d+)章\/([A-Z]*\d+-\d+)$/.exec(page);
    if (ch && Number(ch[1]) >= CHAPTER_FROM) chapters.set(page, { chapter: Number(ch[1]), code: ch[2] });
  }
  return { events, chapters };
}

// 章の名前（「第十七章「〜」」）をトップのメニューから取る
function chapterNames(topHtml) {
  const out = {};
  for (const [, raw, label] of topHtml.matchAll(/href="\.\/\?(\d+%E7%AB%A0)"[^>]*>([^<]+)</g)) {
    const n = Number(decodeURIComponent(raw).replace('章', ''));
    if (!out[n]) out[n] = text(label);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getPage(page) {
  const res = await fetch(WIKI + '?' + encodeURIComponent(page), { headers: UA });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const title = (/<title>([\s\S]*?)<\/title>/.exec(html) || [])[1] || '';
  if (/Runtime error/i.test(title)) throw new Error('wiki のエラー画面');
  return html;
}

// old: 前回の data/wiki-stages.json。返り値も同じ形
export async function updateWikiStages(old, { log = console.log, maxPages = 200 } = {}) {
  const prev = old?.pages || {};
  const top = await getPage('FrontPage').catch(() => getPage(''));
  const { events, chapters } = findPages(top);
  if (!events.size && !chapters.size) throw new Error('トップのメニューからページを見つけられませんでした');
  const chName = chapterNames(top);

  const newestEvents = new Set([...events].filter(([, n]) => n < 9999).sort((a, b) => b[1] - a[1]).slice(0, REFRESH_NEWEST).map(([p]) => p));
  for (const [p, n] of events) if (n === 9999) newestEvents.add(p);
  const newestChapter = Math.max(0, ...[...chapters.values()].map((c) => c.chapter));

  const jobs = [
    ...[...events.keys()].map((page) => ({ page, zone: page.replace(/^イベント(\d+|xx)_/, ''), type: 'ACTIVITY', refresh: newestEvents.has(page) })),
    ...[...chapters].map(([page, c]) => ({ page, zone: chName[c.chapter] || `${c.chapter}章`, type: 'MAIN', pageCode: c.code, refresh: c.chapter === newestChapter })),
  ];
  const pages = {};
  let fetched = 0, failed = 0;
  for (const job of jobs) {
    const p = prev[job.page];
    const fresh = p && Date.now() - Date.parse(p.at) < REFRESH_DAYS * 86400e3;
    if (p && p.ok && (!job.refresh || fresh)) { pages[job.page] = p; continue; }
    if (fetched + failed >= maxPages) { if (p) pages[job.page] = p; continue; }
    await sleep(WAIT_MS);
    try {
      const html = await getPage(job.page);
      const stages = parseStagePage(html, { pageCode: job.pageCode }).map((s) => ({ ...s, zone: job.zone, type: job.type }));
      pages[job.page] = { ok: true, at: new Date().toISOString(), stages };
      fetched++;
    } catch (e) {
      failed++;
      log(`読めなかったページ: ${job.page}（${e.message}）`);
      pages[job.page] = p ? { ...p, ok: p.ok } : { ok: false, at: new Date().toISOString(), stages: [] };
    }
  }
  log(`wiki のページ: 読んだ ${fetched}・読めなかった ${failed}・前回のまま ${jobs.length - fetched - failed}`);
  return { updatedAt: new Date().toISOString(), pages };
}

// data/wiki-stages.json → アプリのステージ・敵の形。ゲームデータにある番号のステージは足さない
export function wikiToApp(wiki, gameStages, gameEnemies) {
  const haveCode = new Set(gameStages.map((s) => s.code));
  const byName = {};
  for (const e of Object.values(gameEnemies)) if (e.n && !byName[e.n]) byName[e.n] = e;
  const stages = [];
  const enemies = {};
  const seen = new Set();
  for (const page of Object.values(wiki?.pages || {})) {
    for (const s of page.stages || []) {
      const key = s.zone + '|' + s.code;
      if (haveCode.has(s.code) || seen.has(key)) continue;
      seen.add(key);
      const list = [];
      for (const e of s.enemies) {
        const id = enemyKey(e.name);
        const g = byName[e.name];
        enemies[id] = enemies[id] || {
          n: e.name,
          k: e.tags.includes('ボス') ? 'B' : e.tags.includes('エリート') ? 'E' : 'N',
          fly: g ? g.fly : e.tags.some((t) => /飛行|ドローン/.test(t)),
          hp: e.hp, atk: e.atk, def: e.def, res: e.res,
          mag: g ? g.mag : false,
          rng: e.ranged,
        };
        const same = list.find((x) => x[0] === id);
        if (same) same[1] += e.count; else list.push([id, e.count]);
      }
      stages.push({
        id: 'wk_' + (s.type === 'MAIN' ? '' : s.zone + '_') + s.code,
        code: s.code, name: s.name || '', zone: s.zone, type: s.type,
        danger: s.danger || '', ap: s.ap || 0, levelId: '', hole: false,
        enemies: list.sort((a, b) => b[1] - a[1]), src: 'wikiru',
      });
    }
  }
  return { stages, enemies };
}
