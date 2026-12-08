// ステージ・敵データの変換と分析（ブラウザ・Node 共用）

// 役割の定義：ステージ分析で「必要な役割」として使う
export const ROLES = {
  air:    { label: '対空（狙撃）',        test: (o) => o.prof === 'SNIPER' },
  arts:   { label: '術ダメージ',          test: (o) => o.prof === 'CASTER' || /術/.test(o.subName) },
  phys:   { label: '物理アタッカー',      test: (o) => ['WARRIOR', 'SNIPER', 'PIONEER', 'SPECIAL'].includes(o.prof) && !/術/.test(o.subName) },
  aoe:    { label: '範囲攻撃',            test: (o) => o.tags.includes('範囲攻撃') },
  heal:   { label: '回復',                test: (o) => o.prof === 'MEDIC' || o.tags.includes('治療') },
  block:  { label: 'ブロック・耐久',      test: (o) => o.prof === 'TANK' || o.tags.includes('防御') },
  slow:   { label: '足止め（減速・牽制）', test: (o) => o.tags.includes('減速') || o.tags.includes('牽制') },
  shift:  { label: '強制移動（穴落とし）', test: (o) => o.tags.includes('強制移動') },
  burst:  { label: 'ボス用の高火力',      test: (o) => o.tags.includes('爆発力') || (o.rarity >= 6 && o.tags.includes('火力')) },
  debuff: { label: '弱化',                test: (o) => o.tags.includes('弱化') },
  cost:   { label: 'COST回復',            test: (o) => o.tags.includes('COST回復') },
  sp:     { label: 'SP補助',              test: () => false },
  detect: { label: '隠密対策',            test: () => false },   // 効果テキストから判定
  elem:   { label: '元素損傷の回復',      test: () => false },
  true:   { label: '真ダメージ',          test: () => false },
};

// 敵の能力テキスト → 能力の種類
const ABIL = [
  ['stealth', /隠密|透明|見えない/],
  ['dodge', /回避/],
  ['reflect', /反射|反撃/],
  ['elem', /元素|神経損傷|侵蝕損傷|灼燃損傷|凋亡損傷/],
  ['regen', /HP.{0,8}回復|自己回復|再生/],
  ['shield', /バリア|シールド|障壁/],
  ['silence', /沈黙/],
  ['summon', /召喚|分裂/],
];
export const ABIL_LABEL = {
  stealth: '隠密', dodge: '物理回避', reflect: '反射', elem: '元素損傷', regen: '自己回復', shield: 'バリア',
  silence: '沈黙', summon: '召喚・分裂', ccimmune: '足止め無効',
};
const strip = (t) => String(t || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

const mv = (x) => (x && typeof x === 'object' && 'm_value' in x ? x.m_value : x);

// enemy_database + enemy_handbook → { id: {n, k, fly, hp, atk, def, res, mag, rng} }
export function condenseEnemies(db, handbook) {
  const hb = handbook?.enemyData || handbook || {};
  const out = {};
  for (const e of db?.enemies || []) {
    const key = e.Key ?? e.key;
    const vals = e.Value ?? e.value ?? [];
    const base = (vals.find((v) => v.level === 0) || vals[0])?.enemyData;
    if (!key || !base) continue;
    const a = base.attributes || {};
    const h = hb[key] || {};
    const dmg = h.damageType || [];
    const abText = (h.abilityList || []).map((x) => strip(x.text)).filter(Boolean).join(' / ');
    const ab = ABIL.filter(([, re]) => re.test(abText)).map(([k]) => k);
    if (['stunImmune', 'frozenImmune', 'sleepImmune', 'levitateImmune'].some((k) => mv(a[k]) === true)) ab.push('ccimmune');
    out[key] = {
      n: mv(base.name) || h.name || key,
      k: { BOSS: 'B', ELITE: 'E' }[h.enemyLevel] || 'N',
      fly: mv(base.motion) === 'FLY',
      hp: mv(a.maxHp) || 0,
      atk: mv(a.atk) || 0,
      def: mv(a.def) || 0,
      res: mv(a.magicResistance) || 0,
      mag: dmg.includes('MAGIC'),
      rng: mv(base.applyWay) === 'RANGED',
      ab,
      abt: abText.slice(0, 120),
    };
  }
  return out;
}

// レベルファイル → 出現する敵と数、穴マスの有無
export function summarizeLevel(level) {
  const count = {};
  for (const w of level?.waves || []) {
    for (const f of w.fragments || []) {
      for (const a of f.actions || []) {
        if (a.actionType !== 'SPAWN' && a.actionType !== 0) continue;
        if (!String(a.key || '').startsWith('enemy_')) continue;
        count[a.key] = (count[a.key] || 0) + (a.count || 1);
      }
    }
  }
  // 敵の差し替え（overwrittenData の prefabKey）はそのまま元IDで扱う
  const tiles = level?.mapData?.tiles || [];
  const hole = tiles.some((t) => t.tileKey === 'tile_hole');
  return { hole, enemies: Object.entries(count).sort((a, b) => b[1] - a[1]) };
}

// 推奨レベル "昇進1 LV.40" などを {elite, level} に
export function parseDanger(s) {
  if (!s) return null;
  const e = /昇進\s*(\d)/.exec(s);
  const l = /(?:LV|Lv|lv)\.?\s*(\d+)/.exec(s) || /(\d{2,})\s*$/.exec(s);
  if (!e && !l) return null;
  return { elite: e ? Number(e[1]) : 0, level: l ? Number(l[1]) : 1 };
}

// ステージの敵構成から特徴と必要な役割を出す
export function analyzeStage(stage, enemyDb) {
  const list = (stage.enemies || []).map(([id, c]) => ({ id, c, ...(enemyDb[id] || { n: id }) }));
  const total = list.reduce((s, e) => s + e.c, 0);
  const sum = (fn) => list.filter(fn).reduce((s, e) => s + e.c, 0);
  const fly = sum((e) => e.fly);
  const highDef = list.filter((e) => e.def >= 700 || (e.k === 'B' && e.def >= 500));
  const highRes = list.filter((e) => e.res >= 50);
  const mag = sum((e) => e.mag);
  const rng = sum((e) => e.rng);
  const boss = list.filter((e) => e.k === 'B');

  const feats = [];
  const conds = [];
  // target：ダメージ計算で使う代表の敵
  const add = (value, reason, target) => {
    const c = conds.find((x) => x.value === value);
    if (!c) conds.push({ type: 'role', value, reason, target: target?.id });
    else if (!c.target && target) c.target = target.id;
  };
  const tough = (arr, k) => [...arr].sort((a, b) => (b[k] || 0) - (a[k] || 0))[0];
  const names = (arr) => arr.slice(0, 3).map((e) => e.n).join('、');
  const flyers = list.filter((e) => e.fly);
  const has = (k) => list.filter((e) => (e.ab || []).includes(k));
  if (fly) { feats.push(`飛行敵 ${fly}体`); add('air', `飛行敵が${fly}体`, tough(flyers, 'hp')); }
  if (highDef.length) { feats.push('高防御の敵'); add('arts', `高防御：${names(highDef)}`, tough(highDef, 'def')); }
  if (highRes.length) { feats.push('高術耐性の敵'); add('phys', `高術耐性：${names(highRes)}`, tough(highRes, 'res')); }
  if (boss.length) {
    feats.push(`ボス：${boss.map((e) => e.n).join('、')}`);
    add('burst', 'ボスを短時間で倒す', boss[0]); add('debuff', 'ボスを弱らせる');
  }
  if (total >= 50) { feats.push(`敵の数が多い（${total}体）`); add('aoe', `敵が合計${total}体`, list[0]); }
  // 敵の特殊能力
  const st = has('stealth'); if (st.length) { feats.push('隠密の敵'); add('detect', `隠密：${names(st)}（見えないと攻撃できない）`); add('aoe', '隠密の敵にも当たりやすい'); }
  const dg = has('dodge'); if (dg.length) { feats.push('物理回避の敵'); add('arts', `物理回避：${names(dg)}（術は回避されない）`, dg[0]); }
  const el = has('elem'); if (el.length) { feats.push('元素損傷'); add('elem', `元素損傷を与える：${names(el)}`); }
  const sh = [...has('shield'), ...has('regen')]; if (sh.length) { feats.push('バリア・自己回復の敵'); add('burst', `バリア・自己回復：${names(sh)}`, sh[0]); add('true', '防御や耐性を無視して削れる'); }
  const rf = has('reflect'); if (rf.length) { feats.push('反射ダメージの敵'); add('heal', `反射：${names(rf)}`); }
  if (has('silence').length) feats.push('オペレーターを沈黙させる敵');
  if (has('summon').length) feats.push('召喚・分裂する敵');
  if (has('ccimmune').length) feats.push('足止めが効きにくい敵');
  if (stage.hole) { feats.push('穴マスあり'); add('shift', '穴に落とせば一撃'); }
  if (total && mag / total >= 0.3) { feats.push('術攻撃の敵が多い'); add('heal', '術ダメージは重装でも防ぎにくい'); }
  if (total && rng / total >= 0.4) { feats.push('遠距離攻撃の敵が多い'); add('heal', '遠くから削られる'); }
  // 基本の役割
  add('cost', '序盤のコスト確保');
  add('block', '敵を止める');
  add('heal', '耐久');
  return { list, total, feats, conds };
}
