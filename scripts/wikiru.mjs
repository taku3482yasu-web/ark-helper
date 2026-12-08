// アークナイツ攻略 wiki（https://arknights.wikiru.jp/）の「キャラクター一覧」から
// 日本版のキャラ（名前・レア度・職業・職分・募集タグ）を読む。
// ゲームデータ（Kengxxiao/ArknightsGameData_YoStar）の更新が止まっても、新キャラを足せるようにするため。
import { PROFESSIONS } from '../js/transform.js';

export const WIKIRU_LIST = 'https://arknights.wikiru.jp/?%E3%82%AD%E3%83%A3%E3%83%A9%E3%82%AF%E3%82%BF%E3%83%BC%E4%B8%80%E8%A6%A7';

const PROF_ID = Object.fromEntries(Object.entries(PROFESSIONS).map(([k, v]) => [v, k]));
const text = (h) =>
  h.replace(/<br[^>]*>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&ensp;|&nbsp;|&emsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).trim();

// 見出し「★6キャラ」ごとに、その下の表を読む。「統合戦略・保全駐在限定キャラ」の表は除く
export function parseWikiruList(html) {
  const ops = [];
  const parts = html.split(/(<h[2-4][^>]*>[\s\S]*?<\/h[2-4]>)/);
  let rarity = 0;
  for (const part of parts) {
    if (/^<h[2-4]/.test(part)) {
      const h = text(part);
      const m = /★\s*(\d)\s*キャラ/.exec(h);
      rarity = m && !/限定/.test(h) ? Number(m[1]) : 0;
      continue;
    }
    if (!rarity) continue;
    for (const table of part.match(/<table[\s\S]*?<\/table>/g) || []) {
      const rows = table.match(/<tr[\s\S]*?<\/tr>/g) || [];
      const head = (rows[0]?.match(/<t[hd][\s\S]*?<\/t[hd]>/g) || []).map(text);
      const col = (name) => head.indexOf(name);
      const [iName, iProf, iSub, iTags] = [col('名前'), col('職業'), col('職分'), col('募集タグ')];
      if (iName < 0 || iProf < 0) continue;
      for (const row of rows.slice(1)) {
        const cells = (row.match(/<td[\s\S]*?<\/td>/g) || []).map(text);
        const name = cells[iName];
        const prof = PROF_ID[cells[iProf]];
        if (!name || !prof) continue;
        const tags = (cells[iTags] || '').split(/\s+/).filter(Boolean);
        const pos = tags.includes('近距離') ? '近距離' : '遠距離';
        ops.push({
          name, rarity, prof,
          subName: cells[iSub] || '',
          pos,
          tags: tags.filter((t) => t !== '近距離' && t !== '遠距離' && !/^(初期|エリート|上級エリート)$/.test(t)),
        });
      }
    }
  }
  return ops;
}

export async function fetchWikiruList() {
  const res = await fetch(WIKIRU_LIST, { headers: { 'User-Agent': 'Mozilla/5.0 (ark-helper data update)' } });
  if (!res.ok) throw new Error(`wikiru: HTTP ${res.status}`);
  const html = await res.text();
  const ops = parseWikiruList(html);
  // 読めた人数が少なすぎるときは、ページが変わったか、ブロックされた画面が返ってきたとみなす
  if (ops.length < 300) {
    const title = (/<title>([\s\S]*?)<\/title>/.exec(html) || [])[1] || '';
    throw new Error(`wikiru: ${ops.length}人しか読めませんでした（${html.length}文字・タイトル「${title.trim().slice(0, 60)}」）`);
  }
  return ops;
}

// 名前の表記ゆれ（全角・半角、空白）をそろえて比べる
export const nameKey = (s) => String(s || '').normalize('NFKC').replace(/[\s・･]/g, '').toLowerCase();

// レア度ごとの昇進ごとの最大レベル・スキル数（ゲームの決まり）
const LEVELS = { 6: [50, 80, 90], 5: [50, 70, 80], 4: [45, 60, 70], 3: [40, 55], 2: [30, 30], 1: [30] };
const SKILLS = { 6: 3, 5: 2, 4: 2, 3: 1, 2: 0, 1: 0 };

// ゲームデータにいないキャラを wiki から足す
export function mergeWikiru(data, wikiOps, oldOps = []) {
  const have = new Set(data.operators.map((o) => nameKey(o.name)));
  const subId = {};
  for (const o of data.operators) if (o.subName) subId[o.subName] = o.sub;
  // 前に wiki から足したキャラの id はそのまま使う（手持ちの記録が id で保存されているため）
  const oldId = Object.fromEntries(oldOps.filter((o) => o.src === 'wikiru').map((o) => [nameKey(o.name), o.id]));
  const added = [];
  const seen = new Set();
  for (const w of wikiOps) {
    const k = nameKey(w.name);
    if (have.has(k) || seen.has(k)) continue;
    seen.add(k);
    added.push({
      id: oldId[k] || 'wikiru_' + k,
      name: w.name,
      en: '',
      rarity: w.rarity,
      prof: w.prof,
      sub: subId[w.subName] || w.subName,
      subName: w.subName,
      pos: w.pos,
      tags: w.tags,
      maxLevels: LEVELS[w.rarity] || [30],
      skills: SKILLS[w.rarity] ?? 0,
      modules: [],
      src: 'wikiru',
    });
  }
  const operators = [...data.operators, ...added]
    .sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name, 'ja'));
  return { ...data, count: operators.length, operators, added };
}
