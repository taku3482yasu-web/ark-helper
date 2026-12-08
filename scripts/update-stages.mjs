// GitHub Actions から実行: ステージ一覧と敵データを作る
//   data/stages.json  … ステージごとの敵構成・推奨レベル
//   data/enemies.json … 敵の能力（飛行・防御・術耐性など）
// レベルファイルは数が多いので、前回取得済みのステージは再取得しない
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { condenseEnemies, summarizeLevel } from '../js/stages.js';
import { updateWikiStages, wikiToApp } from './wikiru-stages.mjs';

const BASE = 'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData_YoStar/main/ja_JP/gamedata/';
const TYPES = new Set(['MAIN', 'ACTIVITY', 'SUB', 'DAILY', 'CAMPAIGN', 'SPECIAL_STORY']);

async function getJson(path) {
  const res = await fetch(BASE + path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}
const dataDir = new URL('../data/', import.meta.url);
await mkdir(dataDir, { recursive: true });
const readOld = async (name) => { try { return JSON.parse(await readFile(new URL(name, dataDir), 'utf8')); } catch { return null; } };

// 敵
const [db, hb] = await Promise.all([
  getJson('levels/enemydata/enemy_database.json'),
  getJson('excel/enemy_handbook_table.json').catch(() => ({})),
]);
const enemies = condenseEnemies(db, hb);

// ステージ
const [st, zt] = await Promise.all([getJson('excel/stage_table.json'), getJson('excel/zone_table.json').catch(() => ({}))]);
const zones = zt.zones || {};
const old = await readOld('stages.json');
const oldMap = new Map((old?.stages || []).filter((s) => s.src !== 'wikiru').map((s) => [s.id, s]));

const targets = Object.values(st.stages || {}).filter((s) =>
  s.levelId && TYPES.has(s.stageType) && !s.isStoryOnly && !s.stageId.includes('#f#') && !s.stageId.startsWith('tr_'));

const out = [];
const queue = [...targets];
let fetched = 0;
async function worker() {
  while (queue.length) {
    const s = queue.shift();
    const z = zones[s.zoneId] || {};
    const base = {
      id: s.stageId, code: s.code, name: s.name || '', zone: z.zoneNameSecond || z.zoneNameFirst || s.zoneId,
      type: s.stageType, danger: s.dangerLevel || '', ap: s.apCost || 0, levelId: s.levelId,
    };
    const prev = oldMap.get(s.stageId);
    if (prev && prev.levelId === s.levelId && prev.enemies) { out.push({ ...prev, ...base }); continue; }
    try {
      const level = await getJson('levels/' + s.levelId.toLowerCase() + '.json');
      out.push({ ...base, ...summarizeLevel(level) }); fetched++;
    } catch { out.push({ ...base, enemies: null, hole: false }); }
  }
}
await Promise.all(Array.from({ length: 12 }, worker));

const order = { MAIN: 0, SUB: 1, ACTIVITY: 2, SPECIAL_STORY: 3, CAMPAIGN: 4, DAILY: 5 };

// ゲームデータの更新が止まっているので、攻略 wiki（arknights.wikiru.jp）から新しいステージを足す
const oldWiki = await readOld('wiki-stages.json');
let wiki = oldWiki;
try {
  wiki = await updateWikiStages(oldWiki);
  await writeFile(new URL('wiki-stages.json', dataDir), JSON.stringify(wiki));
} catch (e) {
  console.warn('wiki を読めませんでした（前回の分を使います）:', e.message);
}
const fromWiki = wikiToApp(wiki, out, enemies);
out.push(...fromWiki.stages);
Object.assign(enemies, fromWiki.enemies);
console.log(`wiki から: ステージ ${fromWiki.stages.length}・敵 ${Object.keys(fromWiki.enemies).length}種`);
await writeFile(new URL('enemies.json', dataDir), JSON.stringify(enemies));
console.log(`敵: ${Object.keys(enemies).length}種`);

out.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9) || a.id.localeCompare(b.id, 'en', { numeric: true }));
if (old && JSON.stringify(old.stages) === JSON.stringify(out)) { console.log('ステージ変更なし'); process.exit(0); }
await writeFile(new URL('stages.json', dataDir), JSON.stringify({ updatedAt: new Date().toISOString(), stages: out }));
console.log(`ステージ: ${out.length}（新規取得 ${fetched}）`);
