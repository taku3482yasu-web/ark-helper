// GitHub Actions から毎日実行: 日本版の最新データを取得して data/operators.json を更新する
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { buildOperators, DATA_BASE } from '../js/transform.js';

async function getJson(name) {
  const res = await fetch(DATA_BASE + name + '.json');
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.json();
}

// キャラ本体 + モジュール一覧 + スキル説明 + モジュール効果（後ろ3つは取れなくても続行）
const [charTable, uniequip, skills, battleEquip, ranges] = await Promise.all([
  getJson('character_table'),
  getJson('uniequip_table').catch(() => ({})),
  getJson('skill_table').catch(() => ({})),
  getJson('battle_equip_table').catch(() => ({})),
  getJson('range_table').catch(() => ({})),
]);

const data = buildOperators(charTable, uniequip, skills, battleEquip, ranges);
const noEffect = data.operators.filter((o) => !o.effects.some((e) => e.src === 'skill') && o.skills).length;
if (noEffect) console.log(`スキル説明が取れなかったキャラ: ${noEffect}人`);
const out = new URL('../data/operators.json', import.meta.url);
await mkdir(new URL('../data/', import.meta.url), { recursive: true });

// 中身が同じなら日時だけの更新コミットを作らない
try {
  const old = JSON.parse(await readFile(out, 'utf8'));
  if (JSON.stringify(old.operators) === JSON.stringify(data.operators)) {
    console.log('変更なし');
    process.exit(0);
  }
  const oldIds = new Set(old.operators.map((o) => o.id));
  const added = data.operators.filter((o) => !oldIds.has(o.id)).map((o) => o.name);
  if (added.length) console.log('新キャラ:', added.join('、'));
} catch { /* 初回 */ }

await writeFile(out, JSON.stringify(data));
console.log(`更新: ${data.count}人`);
