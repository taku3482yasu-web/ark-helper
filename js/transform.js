// ゲームデータ(character_table / uniequip_table)をアプリ用の軽いJSONに変換する
// ブラウザ(app.js)とNode(scripts/update-data.mjs)の両方から使う

import { fillText, detectRoles, phaseNum, parseMech } from './effects.js';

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

const frame = (d) => d && ({
  hp: d.maxHp || 0, atk: d.atk || 0, def: d.def || 0, res: d.magicResistance || 0, cost: d.cost || 0,
  block: d.blockCnt || 0, bat: d.baseAttackTime || 1, spd: d.attackSpeed || 100, rdp: d.respawnTime || 0,
});

const ATTR_TYPE = { MAX_HP: 'hp', ATK: 'atk', DEF: 'def', MAGIC_RESISTANCE: 'res', COST: 'cost', ATTACK_SPEED: 'aspd', RESPAWN_TIME: 'rdp' };
const POT_TEXT = [[/最大HP\+(\d+)/, 'hp'], [/攻撃力\+(\d+)/, 'atk'], [/防御力\+(\d+)/, 'def'], [/術耐性\+(\d+)/, 'res'],
  [/攻撃速度\+(\d+)/, 'aspd'], [/COST-(\d+)/, 'cost', -1], [/再配置時間-(\d+)/, 'rdp', -1]];

// 潜在の効果 → { text, atk:+25 ... }
function parsePot(p) {
  const out = { text: p.description || '' };
  for (const m of p.buff?.attributes?.attributeModifiers || []) {
    const k = ATTR_TYPE[m.attributeType];
    if (k) out[k] = (out[k] || 0) + m.value;
  }
  if (Object.keys(out).length === 1) {
    for (const [re, k, sign = 1] of POT_TEXT) { const m = re.exec(out.text); if (m) out[k] = sign * Number(m[1]); }
  }
  return out;
}

// モジュールの能力値上昇
const BB_ATTR = { atk: 'atk', max_hp: 'hp', def: 'def', magic_resistance: 'res', attack_speed: 'aspd', cost: 'cost', respawn_time: 'rdp', block_cnt: 'block' };
function bbStats(bb) {
  const o = {};
  for (const b of bb || []) { const k = BB_ATTR[String(b.key).toLowerCase()]; if (k && b.value) o[k] = b.value; }
  return o;
}

// スキルのレベルごとの強さ（Lv7を1.0とした比率）。blackboard の数値・SP・持続時間を比べる
const LOWER_IS_BETTER = /cost|cooldown|interval/i;
function levelScore(L, base) {
  const map = (bb) => Object.fromEntries((bb || []).map((b) => [String(b.key).toLowerCase(), b.value]));
  const bm = map(base.blackboard), lm = map(L.blackboard);
  const rs = [];
  for (const [k, b] of Object.entries(bm)) {
    const v = lm[k];
    if (typeof b !== 'number' || typeof v !== 'number' || !b || !v || b === v && Math.abs(b) === 1) continue;
    rs.push(LOWER_IS_BETTER.test(k) ? Math.abs(b) / Math.abs(v) : Math.abs(v) / Math.abs(b));
  }
  const bs = base.spData?.spCost, ls = L.spData?.spCost;
  if (bs && ls) rs.push(bs / ls);
  if (base.duration > 0 && L.duration > 0) rs.push(L.duration / base.duration);
  if (!rs.length) return 1;
  const avg = rs.reduce((a, x) => a + Math.min(3, Math.max(0.3, x)), 0) / rs.length;
  return Math.round(avg * 100) / 100;
}

// 計算に使う数値だけを残す（攻撃力%・倍率・攻撃速度・攻撃間隔・回数・防御/術耐性無視・防御%・HP%）
const CALC_KEY = /(^|@)(prob|atk|atk_scale|damage_scale|attack_speed|base_attack_time|times|def|max_hp|heal_scale|def_penetrate|def_penetrate_fixed|magic_resist_penetrate|magic_resist_penetrate_fixed|max_target|atk_to_hp_recovery_ratio|hp_recovery_per_sec|hp_recovery_per_sec_by_max_hp_ratio|cnt|max_cnt)$/;
function calcBB(bb) {
  const o = {};
  for (const b of bb || []) {
    const k = String(b.key).toLowerCase();
    if (typeof b.value === 'number' && CALC_KEY.test(k)) o[k] = b.value;
  }
  return Object.keys(o).length ? o : undefined;
}

// SPの溜まり方
const SP_TYPE = { 1: 'time', 2: 'attack', 4: 'hit', 8: 'passive', INCREASE_WITH_TIME: 'time', INCREASE_WHEN_ATTACK: 'attack', INCREASE_WHEN_TAKEN_DAMAGE: 'hit', ON_DEPLOY: 'passive' };
// 文章から攻撃対象数を読む（「最大3体」「同時に2体」、「周囲の敵全員」などは推定3体）
function targetsOf(text) {
  const m = /(?:最大|同時に|敵)\s*(\d+)\s*体/.exec(text || '');
  if (m) return { n: Number(m[1]) };
  if (/周囲の敵|範囲内の敵(全員|すべて)|敵全員|範囲ダメージ|貫通/.test(text || '')) return { n: 3, est: true };
  return null;
}
// スキル中のダメージ種別の変化
function dmgTypeOf(text) {
  if (/真ダメージ/.test(text || '')) return 'true';
  if (/術ダメージ(を与|に変|とな|で)/.test(text || '') && !/受ける術ダメージ/.test(text)) return 'arts';
  if (/物理ダメージ(を与|に変|とな|で)/.test(text || '')) return 'phys';
  return null;
}

const condOf = (x) => ({ e: phaseNum(x?.unlockCondition?.phase), lv: x?.unlockCondition?.level || 1, pot: x?.requiredPotentialRank || 0 });

export function buildOperators(charTable, uniequipTable, skillTable, battleEquipTable, rangeTable) {
  const rt = rangeTable || {};
  // 攻撃範囲 → マス数と前方への届く距離
  const rangeOf = (rid) => {
    const g = rt[rid]?.grids; if (!g) return null;
    return { n: g.length, reach: Math.max(0, ...g.map((x) => x.col)) };
  };
  const ue = uniequipTable || {};
  const sk = skillTable || {};
  const be = battleEquipTable || {};
  const subNames = {};
  for (const [id, v] of Object.entries(ue.subProfDict || {})) {
    subNames[id] = v.subProfessionName || id;
  }

  // 召喚物（トークン）：召喚者の昇進・レベルに合わせたステータスを持つ
  const tokenOf = (tid) => {
    const t = charTable?.[tid]; if (!t) return null;
    const text = fillText(t.description, t.trait?.candidates?.[0]?.blackboard);
    return {
      id: tid, name: t.name || tid,
      type: /術ダメージ/.test(text) ? 'arts' : /真ダメージ/.test(text) ? 'true' : /HP.{0,6}回復|治療/.test(text) && !/ダメージ/.test(text) ? 'heal' : 'phys',
      fly: t.position === 'NONE' ? false : undefined,
      text: text.slice(0, 100),
      stats: (t.phases || []).map((p) => { const kf = p.attributesKeyFrames || []; return { max: p.maxLevel || 1, lo: frame(kf[0]?.data), hi: frame(kf[kf.length - 1]?.data) }; }),
    };
  };

  const ops = [];
  for (const [id, c] of Object.entries(charTable || {})) {
    if (!id.startsWith('char_')) continue;
    if (!PROFESSIONS[c.profession]) continue; // トークン・装置を除外
    if (c.isNotObtainable) continue;          // 入手不可(アーミヤ別形態など)

    // 効果テキスト（特性・素質・スキル・モジュール）
    const effects = [];
    const seen = new Set();
    const push = (src, name, raw, bb, cond) => {
      const text = fillText(raw, bb);
      const key = src + text + (cond.mod || '') + (cond.modLv || '') + (cond.e || 0);
      if (!text || seen.has(key)) return;
      seen.add(key);
      const ef = { src, name, text: text.slice(0, 180), roles: detectRoles(text) };
      if (src === 'talent' || src === 'module') {
        const cb = calcBB(bb); if (cb) ef.bb = cb;
        const mc = parseMech(text, cb); if (mc) ef.mech = mc;     // 事前読み込み
      }
      for (const k of ['e', 'lv', 'pot', 'mod', 'modLv', 'skill', 'ti', 'm']) if (cond[k] != null && cond[k] !== 0) ef[k] = cond[k];
      if (cond.ti === 0) ef.ti = 0;
      if (ef.lv === 1) delete ef.lv;
      effects.push(ef);
    };
    const traitCands = c.trait?.candidates || [];
    push('trait', '特性', c.description, traitCands[0]?.blackboard, {});
    traitCands.forEach((t) => t.overrideDescripton && push('trait', '特性', t.overrideDescripton, t.blackboard, condOf(t)));
    (c.talents || []).forEach((t, i) => (t?.candidates || []).forEach((x) => {
      if (!x.isHideTalent) push('talent', x.name || `第${i + 1}素質`, x.description, x.blackboard, { ...condOf(x), ti: i });
    }));
    const skillPow = [];
    (c.skills || []).forEach((s, i) => {
      const lv = sk[s.skillId]?.levels; if (!lv?.length) { skillPow.push(null); return; }
      const base = lv[Math.min(6, lv.length - 1)];          // スキルLv7
      const e = phaseNum(s.unlockCond?.phase);
      const name = `S${i + 1} ${base.name || ''}`.trim();
      push('skill', name, base.description, base.blackboard, { e, lv: s.unlockCond?.level || 1, skill: i + 1 });
      // 特化で効果の中身が変わる場合は、特化段階の効果として別に持つ（役割が増える時だけ）
      let prevRoles = new Set(detectRoles(fillText(base.description, base.blackboard)));
      for (let m = 1; m <= 3 && 6 + m < lv.length; m++) {
        const L = lv[6 + m]; const text = fillText(L.description, L.blackboard);
        const roles = detectRoles(text);
        if (roles.some((r) => !prevRoles.has(r))) {
          push('skill', `${name} 特化${m}`, L.description, L.blackboard, { e: 2, skill: i + 1, m });
          roles.forEach((r) => prevRoles.add(r));
        }
      }
      const topText = fillText(lv[lv.length - 1].description, lv[lv.length - 1].blackboard);
      const tg = targetsOf(topText);
      const st0 = lv[6]?.spData?.spType ?? base.spData?.spType;
      skillPow.push({
        name,
        spt: SP_TYPE[st0] || 'time',
        dt: dmgTypeOf(topText) || undefined,
        tg: tg || undefined,
        tok: s.overrideTokenKey || undefined,
        sg: lv.map((L) => levelScore(L, base)),                      // [Lv1..Lv7, 特化1..3] の強さ
        bbs: lv.slice(6).map((L) => calcBB(L.blackboard) || {}),     // [Lv7, 特化1, 特化2, 特化3] の数値
        mech: lv.slice(6).map((L) => parseMech(fillText(L.description, L.blackboard), calcBB(L.blackboard)) || null), // 事前読み込み
        sp: lv.slice(6).map((L) => ({ c: L.spData?.spCost || 0, i: L.spData?.initSp || 0, d: L.duration || 0 })),
      });
    });

    const modules = (ue.charEquip?.[id] || [])
      .map((eid) => ue.equipDict?.[eid])
      .filter((e) => e && e.type !== 'INITIAL' && e.typeIcon !== 'original')
      .map((e) => {
        const mod = {
          id: e.uniEquipId,
          name: e.uniEquipName,
          type: [e.typeName1, e.typeName2].filter(Boolean).join('-'),
          stats: [],
        };
        (be[e.uniEquipId]?.phases || []).forEach((ph, pi) => {
          mod.stats.push(bbStats(ph.attributeBlackboard));
          for (const part of ph.parts || []) {
            for (const x of part.overrideTraitDataBundle?.candidates || []) {
              push('module', `${mod.type} 特性`, x.additionalDescription || x.overrideDescripton, x.blackboard, { mod: mod.id, modLv: pi + 1 });
            }
            for (const x of part.addOrOverrideTalentDataBundle?.candidates || []) {
              push('module', `${mod.type} ${x.name || '素質'}`, x.upgradeDescription || x.description, x.blackboard, { mod: mod.id, modLv: pi + 1 });
            }
          }
        });
        return mod;
      });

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
      stats: phases.map((p) => {
        const kf = p.attributesKeyFrames || [];
        return { max: p.maxLevel || 1, lo: frame(kf[0]?.data), hi: frame(kf[kf.length - 1]?.data), range: rangeOf(p.rangeId) };
      }),
      pot: (c.potentialRanks || []).map(parsePot),
      trust: (() => { const f = c.favorKeyFrames?.[c.favorKeyFrames.length - 1]?.data; return f ? { hp: f.maxHp || 0, atk: f.atk || 0, def: f.def || 0 } : null; })(),
      effects,
      skillPow,
      tg: targetsOf(c.description ? fillText(c.description, c.trait?.candidates?.[0]?.blackboard) : '') || undefined,
      tokens: [...new Set([...Object.keys(c.displayTokenDict || {}), ...(c.skills || []).map((x) => x.overrideTokenKey).filter(Boolean)])]
        .map(tokenOf).filter(Boolean),
    });
  }

  ops.sort((a, b) => b.rarity - a.rarity || a.name.localeCompare(b.name, 'ja'));
  return { updatedAt: new Date().toISOString(), count: ops.length, operators: ops };
}
