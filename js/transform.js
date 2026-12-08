// ゲームデータ(character_table / uniequip_table)をアプリ用の軽いJSONに変換する
// ブラウザ(app.js)とNode(scripts/update-data.mjs)の両方から使う

export const PROFESSIONS = {
  PIONEER: '先鋒',
  WARRIOR: '前衛',
  TANK: '重装',
  SNIPER: '狙撃',
  CASTER: '術師',
  MEDIC: '医療',
  SUPPORT: '補助',
  SPECIAL: '特殊',
};

export const DATA_BASE =
  'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData_YoStar/main/ja_JP/gamedata/excel/';

function rarityNum(r) {
  if (typeof r === 'number') return r + 1; // 旧形式: 0〜5
  const m = /TIER_(\d)/.exec(r || '');     // 新形式: "TIER_6"
  return m ? Number(m[1]) : 1;
}

export function buildOperators(charTable, uniequipTable) {
  const ue = uniequipTable || {};
  const subNames = {};
  for (const [id, v] of Object.entries(ue.subProfDict || {})) {
    subNames[id] = v.subProfessionName || id;
  }

  const ops = [];
  for (const [id, c] of Object.entries(charTable || {})) {
    if (!id.startsWith('char_')) continue;
    if (!PROFESSIONS[c.profession]) continue; // トークン・装置を除外
    if (c.isNotObtainable) continue;          // 入手不可(アーミヤ別形態など)

    const modules = (ue.charEquip?.[id] || [])
      .map((eid) => ue.equipDict?.[eid])
      .filter((e) => e && e.type !== 'INITIAL' && e.typeIcon !== 'original')
      .map((e) => ({
        id: e.uniEquipId,
        name: e.uniEquipName,
        type: [e.typeName1, e.typeName2].filter(Boolean).join('-'),
      }));

    const phases = c.phases || [];
    ops.push({
      id,
      name: c.name,
      en: c.appellation || '',
      rarity: rarityNum(c.rarity),
      prof: c.profession,
      sub: c.subProfessionId || '',
      subName: subNames[c.subProfessionId] || c.subProfessionId || '',
      pos: c.position === 'MELEE' ? '近距離' : '遠距離',
      tags: Array.isArray(c.tagList) ? c.tagList : [],
      maxLevels: phases.map((p) => p.maxLevel || 1),
      skills: (c.skills || []).length,
      modules,
    });
  }

  ops.sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name, 'ja'));
  return { updatedAt: new Date().toISOString(), count: ops.length, operators: ops };
}
