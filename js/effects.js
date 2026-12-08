// 効果テキスト（特性・素質・スキル・モジュール）の整形と役割キーワード判定
// ブラウザ・Node 共用

export const phaseNum = (p) => (typeof p === 'number' ? p : Number(String(p ?? '').replace(/\D/g, '')) || 0);

// "<@ba.vup>{atk:0%}</>" のような書式を、blackboard の数値で埋めた普通の文に直す
export function fillText(s, bb) {
  const m = {};
  (bb || []).forEach((b) => { if (b && b.key != null) m[String(b.key).toLowerCase()] = b.value; });
  return String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/\{(-?)([^}:]+)(?::([^}]+))?\}/g, (_, neg, k, fmt) => {
      let v = m[k.trim().toLowerCase()];
      if (v == null) return '?';
      if (neg) v = -v;
      if (fmt && fmt.includes('%')) return Math.round(v * 1000) / 10 + '%';
      return String(Math.round(v * 100) / 100);
    })
    .replace(/\\n|\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// [役割, 当てはまる言葉, 除外する言葉, 文中に必要な言葉]
const RULES = [
  ['heal',   /治療|(味方|ユニット|オペレーター).{0,20}HP.{0,10}回復/, /受けられない|受けない|できない|されない|治療効果.{0,6}(低下|減少)/],
  ['slow',   /減速|停止|凍結|気絶|足止め|束縛|浮遊|戦慄|睡眠|移動速度.{0,8}(低下|減少|-)/, /無効|免疫/, /敵/],
  ['shift',  /突き飛ば|引き寄せ|強制移動|吹き飛ば|押し出/, null, /敵/],
  ['aoe',    /周囲の敵|範囲内の敵(全員|すべて)|敵全員|最大\d+体|複数の敵|同時に\d+体|範囲ダメージ|マス以内の敵|貫通/],
  ['arts',   /術ダメージを与|術ダメージに|術ダメージとな|術ダメージで/, /受ける術ダメージ|術ダメージを受け|術ダメージ.{0,3}軽減/],
  ['air',    /飛行/, /できない/],
  ['debuff', /脆弱|(防御力|術耐性|攻撃力|攻撃速度).{0,10}(低下|減少|-\d)|弱化|侵蝕/, null, /敵/],
  ['burst',  /真ダメージ|攻撃力\+?(1[5-9]\d|[2-9]\d\d|\d{4})(\.\d)?%|最大HPの\d+(\.\d)?%.{0,4}ダメージ|即死/],
  ['cost',   /COST.{0,8}(回復|獲得|\+\d)/, /消費|COST-/],
  ['block',  /ブロック数(\+|が\d|増加)|被ダメージ.{0,8}(減少|軽減|-)|シールド|バリア|ダメージを無効/],
  ['sp',     /SP.{0,8}(回復|獲得|\+\d)/, /自身/],
  ['detect', /隠密.{0,12}(無効|解除|看破|攻撃できる|攻撃可能|見え)|真眼/],
  ['elem',   /元素損傷.{0,10}(回復|治療|減少)|元素治療/],
  ['true',   /真ダメージ/],
];

export function detectRoles(text) {
  const found = new Set();
  for (const sentence of String(text || '').split(/[。;；]/)) {
    for (const [role, re, ng, need] of RULES) {
      if (re.test(sentence) && !(ng && ng.test(sentence)) && !(need && !need.test(sentence))) found.add(role);
    }
  }
  return [...found];
}

// 効果が今の育成状態で解放されているか（state が null なら「最大まで育てた」とみなす）
export function unlocked(ef, state) {
  if (!state) return true;
  if (ef.mod) return state.elite === 2 && (state.mods?.[ef.mod] || 0) >= ef.modLv;
  if (ef.m) return state.elite === 2 && (state.skill || 1) >= 7 && (state.mastery?.[ef.skill - 1] || 0) >= ef.m;
  if (state.elite < (ef.e || 0)) return false;
  if (state.elite === (ef.e || 0) && state.level < (ef.lv || 1)) return false;
  if ((state.pot || 1) - 1 < (ef.pot || 0)) return false;
  return true;
}

export const lockText = (ef) => ef.m ? `S${ef.skill}特化${ef.m}` : ef.mod ? `モジュールLv${ef.modLv}`
  : [ef.e ? `昇進${ef.e}` : '', ef.lv > 1 ? `Lv${ef.lv}` : '', ef.pot ? `潜在${ef.pot + 1}` : ''].filter(Boolean).join(' ') || '最初から';

// 能力値の名前
export const ATTR = {
  hp: '最大HP', atk: '攻撃力', def: '防御力', res: '術耐性', aspd: '攻撃速度', cost: 'COST', block: 'ブロック', rdp: '再配置',
};

// 今の育成状態での実ステータス（state が null なら最大育成・信頼度100%）
export function effStats(op, state) {
  const idx = state ? state.elite : (op.stats?.length || 1) - 1;
  const ph = op.stats?.[idx];
  if (!ph?.lo) return null;
  const hi = ph.hi || ph.lo;
  const lv = state ? state.level : ph.max;
  const t = ph.max > 1 ? (lv - 1) / (ph.max - 1) : 1;
  const s = {};
  for (const k of Object.keys(ph.lo)) s[k] = ph.lo[k] + (hi[k] - ph.lo[k]) * t;
  const add = (o) => {
    for (const [k, v] of Object.entries(o || {})) {
      if (k === 'aspd') s.spd += v; else if (k in s) s[k] += v;
    }
  };
  // 信頼度（最大100%で上限）
  const tr = state ? Math.min(100, state.trust ?? 0) : 100;
  if (op.trust) { s.hp += (op.trust.hp || 0) * tr / 100; s.atk += (op.trust.atk || 0) * tr / 100; s.def += (op.trust.def || 0) * tr / 100; }
  const pot = state ? state.pot || 1 : (op.pot?.length || 0) + 1;
  (op.pot || []).slice(0, pot - 1).forEach(add);
  // モジュールは一度に1つしか装備できないので、一番レベルの高いものを装備しているとみなす
  let best = null;
  for (const m of op.modules || []) {
    const lv2 = state ? (state.elite === 2 ? state.mods?.[m.id] || 0 : 0) : m.stats?.length || 0;
    if (lv2 > 0 && (!best || lv2 > best.lv)) best = { m, lv: lv2 };
  }
  if (best) add(best.m.stats?.[best.lv - 1]);
  for (const k of ['hp', 'atk', 'def', 'res', 'cost', 'block', 'rdp']) s[k] = Math.round(s[k]);
  s.interval = s.bat * 100 / Math.max(10, s.spd);
  s.dps = s.atk / s.interval;
  s.mod = best ? `${best.m.type} Lv${best.lv}` : '';
  s.range = ph.range || null;
  return s;
}

// 同じ素質・スキル・モジュールの段階をまとめ、今効いている段階と次の強化を返す
export function groupEffects(effects, state) {
  const groups = new Map();
  for (const ef of effects || []) {
    const key = ef.src === 'talent' ? 't' + ef.ti : ef.src === 'skill' ? 's' + ef.skill : ef.src === 'module' ? 'm' + ef.mod : ef.src === 'skill' ? 's' + ef.skill : ef.src;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ef);
  }
  const rank = (e) => (e.m || 0) * 10000 + (e.modLv || 0) * 1000 + (e.e || 0) * 100 + (e.pot || 0) * 10 + (e.lv || 1) / 100;
  return [...groups.values()].map((list) => {
    list.sort((a, b) => rank(a) - rank(b));
    const on = list.filter((e) => unlocked(e, state));
    const active = on[on.length - 1] || null;
    const next = list.find((e) => !unlocked(e, state)) || null;
    return { active, next, all: list };
  });
}

// 昇進ごとに変わること（ステータス・範囲・COST・新スキル・素質の獲得/強化・モジュール解放）
export function eliteChanges(op) {
  const out = [];
  for (let e = 1; e < (op.stats?.length || 1); e++) {
    const a = op.stats[e - 1], b = op.stats[e];
    const items = [];
    if (a?.hi && b?.hi) {
      const d = (k) => Math.round(b.hi[k] - a.hi[k]);
      const st = [['hp', '最大HP'], ['atk', '攻撃力'], ['def', '防御力'], ['res', '術耐性']]
        .filter(([k]) => d(k)).map(([k, n]) => `${n}${d(k) > 0 ? '+' : ''}${d(k)}`);
      if (st.length) items.push(`最大レベル時 ${st.join(' ')}`);
      if (b.lo.cost !== a.lo.cost) items.push(`COST ${a.lo.cost}→${b.lo.cost}`);
      if (b.lo.block !== a.lo.block) items.push(`ブロック数 ${a.lo.block}→${b.lo.block}`);
    }
    if (a?.range && b?.range && (a.range.n !== b.range.n || a.range.reach !== b.range.reach)) {
      items.push(`攻撃範囲 ${a.range.n}→${b.range.n}マス`);
    }
    const efs = op.effects || [];
    efs.filter((x) => x.src === 'skill' && (x.e || 0) === e && !x.mod && !x.m).forEach((x) => items.push(`${x.name} を習得`));
    efs.filter((x) => x.src === 'talent' && (x.e || 0) === e).forEach((x) => {
      const before = efs.some((y) => y.src === 'talent' && y.ti === x.ti && (y.e || 0) < e);
      items.push(`素質「${x.name}」${before ? 'が強化' : 'を獲得'}`);
    });
    efs.filter((x) => x.src === 'trait' && (x.e || 0) === e).forEach(() => items.push('特性が変化'));
    if (e === 2 && op.modules?.length) items.push(`モジュール解放（${op.modules.map((m) => m.type).join('・')}）`);
    out.push({ e, items: [...new Set(items)] });   // 潜在違いの同じ素質などで同じ行が並ばないように
  }
  return out;
}

// スキルの今の強さ（Lv7=100%）。state=null は特化3
export function skillStrength(op, i, state) {
  const sp = op.skillPow?.[i]; if (!sp?.sg || sp.sg.length < 2) return null;
  let idx;
  if (!state) idx = sp.sg.length - 1;
  else {
    const lv = Math.min(state.skill || 1, 7);
    const m = state.elite === 2 && lv >= 7 ? state.mastery?.[i] || 0 : 0;
    idx = m ? 6 + m : lv - 1;
  }
  idx = Math.min(idx, sp.sg.length - 1);
  const nextIdx = idx + 1 < sp.sg.length ? idx + 1 : null;
  return { now: sp.sg[idx], next: nextIdx != null ? sp.sg[nextIdx] : null, nextLabel: nextIdx == null ? '' : nextIdx <= 6 ? `Lv${nextIdx + 1}` : `特化${nextIdx - 6}`, label: idx <= 6 ? `Lv${idx + 1}` : `特化${idx - 6}` };
}

// ===== 素質・スキル込みのダメージ計算 =====
function newBuff() {
  return { atkPct: 0, scale: 1, healScale: 1, spd: 0, bat: 0, times: 1, defPct: 0, hpPct: 0, defPen: 0, defPenFix: 0, resPen: 0, resPenFix: 0,
    maxTarget: 0, steal: 0, regen: 0, regenPct: 0, cnt: 0 };
}
// 同じ意味のキー（"attack@atk_scale" と "atk_scale" など）は大きい方だけ使う
function applyBB(b, bb, f = 1, mech = null) {
  const p = mech?.prob ?? 1;            // 確率効果は期待値（読み込み済みの確率を使う）
  f *= p;
  const best = {};
  for (const [k, v] of Object.entries(bb || {})) {
    const base = k.split('@').pop();
    if (best[base] == null || Math.abs(v) > Math.abs(best[base])) best[base] = v;
  }
  const mul = (v) => 1 + (v - 1) * f;   // 倍率系はLvに応じて伸び分だけ縮める
  for (const [k, v] of Object.entries(best)) {
    if (k === 'atk' && Math.abs(v) < 20) b.atkPct += v * f;
    else if (k === 'damage_scale' && mech?.frag) continue;           // 脆弱は別に扱う
    else if ((k === 'atk_scale' || k === 'damage_scale') && v > 0) b.scale *= mul(v);
    else if (k === 'heal_scale' && v > 0) b.healScale *= mul(v);
    else if (k === 'attack_speed') b.spd += v * f;
    else if (k === 'base_attack_time') b.bat += v;
    else if (k === 'times' && v > 1 && v <= 10) b.times *= 1 + (Math.round(v) - 1) * p;
    else if (k === 'def' && Math.abs(v) < 5) b.defPct += v * f;
    else if (k === 'max_hp' && Math.abs(v) < 5) b.hpPct += v * f;
    else if (k === 'def_penetrate') b.defPen += v;
    else if (k === 'def_penetrate_fixed') b.defPenFix += v;
    else if (k === 'magic_resist_penetrate') b.resPen += v;
    else if (k === 'magic_resist_penetrate_fixed') b.resPenFix += v;
    else if (k === 'max_target' && v >= 1 && v <= 20) b.maxTarget = Math.max(b.maxTarget, Math.round(v));
    else if (k === 'atk_to_hp_recovery_ratio') b.steal += v;          // 与ダメージ（攻撃力）の割合で回復
    else if (k === 'hp_recovery_per_sec') b.regen += v;
    else if (k === 'hp_recovery_per_sec_by_max_hp_ratio') b.regenPct += v;
    else if ((k === 'cnt' || k === 'max_cnt') && v >= 1 && v <= 10) b.cnt = Math.max(b.cnt, Math.round(v));
  }
}

export function skillUnlocked(op, i, state) {
  const ef = (op.effects || []).find((e) => e.src === 'skill' && e.skill === i + 1 && !e.m);
  return !ef || unlocked(ef, state);
}

// 今の育成状態で効いている素質（モジュールで強化された素質は強化版だけ）
function talentBBs(op, state) {
  const groups = groupEffects(op.effects, state);
  const mods = groups.filter((g) => g.active?.src === 'module' && (g.active.bb || g.active.mech)).map((g) => g.active);
  const out = mods.map((m) => ({ bb: m.bb, mech: m.mech, name: m.name }));
  for (const g of groups) {
    const a = g.active;
    if (a?.src !== 'talent' || !(a.bb || a.mech)) continue;
    if (mods.some((m) => m.name.endsWith(a.name))) continue;
    out.push({ bb: a.bb, mech: a.mech, name: a.name });
  }
  return out;
}

// 1回の攻撃のダメージ
function hitDmg(atk, scale, type, e, b) {
  let hit;
  if (type === 'true') hit = atk * scale;
  else if (type === 'arts') {
    const res = Math.max(0, (e.res || 0) * (1 - b.resPen) - b.resPenFix);
    hit = atk * scale * (1 - Math.min(100, res) / 100);
  } else {
    const def = Math.max(0, (e.def || 0) * (1 - b.defPen) - b.defPenFix);
    hit = atk * scale - def;
  }
  return Math.max(hit, atk * scale * 0.05);
}

// 召喚物のステータス（召喚者の昇進・レベルに合わせる）
function tokenStats(tok, state) {
  const idx = Math.min(state ? state.elite : 9, (tok.stats?.length || 1) - 1);
  const ph = tok.stats?.[idx]; if (!ph?.lo) return null;
  const hi = ph.hi || ph.lo;
  const lv = state ? Math.min(state.level, ph.max) : ph.max;
  const t = ph.max > 1 ? (lv - 1) / (ph.max - 1) : 1;
  const s = {};
  for (const k of Object.keys(ph.lo)) s[k] = ph.lo[k] + (hi[k] - ph.lo[k]) * t;
  s.interval = s.bat * 100 / Math.max(10, s.spd);
  return s;
}

// opt = { talent: bool, skill: -1(なし) | 0,1,2 }
// 戻り値: dps（スキル発動中）、avg（SP回復込みの平均）、targets（対象数）、total（対象数×dps）、
//         selfHeal（自己回復/秒）、summons（召喚物ごとの秒間ダメージ）、hps（回復役の秒間回復）
export function calcOp(op, state, enemy, opt, type) {
  const st = effStats(op, state); if (!st) return null;
  const e = enemy || { def: 0, res: 0 };
  const run = (skillIdx) => {
    const b = newBuff();
    const mechs = [];
    if (opt.talent) talentBBs(op, state).forEach((x) => { applyBB(b, x.bb, 1, x.mech); if (x.mech) mechs.push(x.mech); });
    let skill = null;
    const sp = skillIdx >= 0 ? op.skillPow?.[skillIdx] : null;
    if (sp?.bbs?.length) {
      const lv = state ? Math.min(state.skill || 1, 7) : 7;
      const m = state ? (state.elite === 2 && lv >= 7 ? state.mastery?.[skillIdx] || 0 : 0) : sp.bbs.length - 1;
      const idx = Math.min(m, sp.bbs.length - 1);
      const f = lv < 7 && sp.sg?.[lv - 1] ? sp.sg[lv - 1] : 1;
      const mc = sp.mech?.[idx] || null;
      applyBB(b, sp.bbs[idx], f, mc);
      if (mc) mechs.push(mc);
      skill = { name: sp.name, spt: sp.spt, dt: sp.dt, tg: sp.tg, tok: sp.tok, mech: mc, ...(sp.sp?.[idx] || {}) };
    }
    const t = type === 'heal' ? 'heal' : skill?.dt || type;      // スキル中だけ術/真ダメージになるもの
    const atk = st.atk * (1 + b.atkPct);
    const interval = Math.max(0.1, st.bat + b.bat) * 100 / Math.max(10, st.spd + b.spd);
    const hit = t === 'heal' ? 0 : hitDmg(atk, b.scale, t, e, b);
    const tg = b.maxTarget ? { n: b.maxTarget } : skill?.tg || op.tg || { n: 1 };
    // 読み込み済みの仕組みを計算：継続ダメージ・脆弱・元素損傷・弾数
    const res = (e.res || 0), def = (e.def || 0);
    const vs = (dmg, ty) => ty === 'true' ? dmg : ty === 'arts' ? dmg * (1 - Math.min(100, res) / 100) : Math.max(dmg - def, dmg * 0.05);
    let dot = 0, frag = 0, elem = null;
    for (const mc of mechs) {
      if (mc.dot) dot += vs(mc.dot.s ? atk * mc.dot.s : mc.dot.v || 0, mc.dot.t) * (mc.prob ?? 1);
      if (mc.frag) frag = Math.max(frag, mc.frag * (mc.prob ?? 1));   // 脆弱は重ならないので最大値
      if (mc.elem && (mc.elem.s || mc.elem.v)) {
        const per = (mc.elem.s ? atk * mc.elem.s : mc.elem.v) * (mc.prob ?? 1);
        const ps = per * b.times / interval;                         // 1秒あたりの蓄積
        const time = 1000 / Math.max(1, ps);                         // 蓄積1000で発動とみなす
        // 灼燃：発動時に術ダメージ7000（その後10秒は蓄積しない）
        const bd = mc.elem.kind === '灼燃' ? 7000 * (1 - Math.min(100, res) / 100) / (time + 10) : 0;
        elem = { kind: mc.elem.kind, ps, time, dps: bd };
      }
    }
    let dps = t === 'heal' ? null : (hit * b.times / interval + dot + (elem?.dps || 0)) * (1 + frag);
    if (skill && mechs.includes(skill.mech) && skill.mech?.ammo && !(skill.d > 0)) skill.d = skill.mech.ammo * interval; // 弾数×攻撃間隔
    const hp = st.hp * (1 + b.hpPct);
    const selfHeal = b.regen + b.regenPct * hp + (dps != null ? b.steal * atk * b.times / interval : 0);
    return { b, skill, t, atk, interval, hit, dps, tg, hp, selfHeal, dot, frag, elem, mechs,
      hps: atk * b.scale * b.healScale * b.times / interval };
  };
  const base = run(-1);
  const cur = opt.skill >= 0 ? run(opt.skill) : base;
  // SP回復込みの平均（自然回復は1秒1SP、攻撃回復は攻撃1回で1SP）
  let avg = cur.dps;
  const sk = cur.skill;
  if (sk && cur.dps != null && base.dps != null && sk.c > 0 && sk.spt !== 'hit' && sk.spt !== 'passive') {
    const charge = sk.spt === 'attack' ? sk.c * base.interval : sk.c;
    if (sk.d > 0) { const up = sk.d / (sk.d + charge); avg = base.dps * (1 - up) + cur.dps * up; }
    else avg = base.dps + Math.max(0, cur.hit * cur.b.times - base.hit) / charge;   // 次の攻撃強化型
  }
  // 召喚物
  const summons = [];
  for (const tok of op.tokens || []) {
    if (sk?.tok && tok.id !== sk.tok && (op.tokens || []).some((x) => x.id === sk.tok)) continue;
    const ts = tokenStats(tok, state); if (!ts) continue;
    const n = Math.max(1, cur.b.cnt || 1);
    const tdps = tok.type === 'heal' ? null : hitDmg(ts.atk, 1, tok.type, e, newBuff()) / ts.interval * n;
    summons.push({ name: tok.name, n, dps: tdps, atk: Math.round(ts.atk), hp: Math.round(ts.hp) });
  }
  return {
    atk: Math.round(cur.atk), interval: cur.interval, hit: cur.hit, skill: sk, type: cur.t,
    dps: cur.dps, avg, targets: cur.tg.n, est: !!cur.tg.est,
    total: cur.dps != null ? cur.dps * cur.tg.n : null,
    selfHeal: cur.selfHeal, summons, dot: cur.dot, frag: cur.frag, elem: cur.elem, mechs: cur.mechs,
    summonDps: summons.reduce((a, x) => a + (x.dps || 0), 0),
    hps: cur.hps,
    hp: Math.round(cur.hp), def: Math.round(st.def * (1 + cur.b.defPct)),
  };
}

// ===== 効果の事前読み込み =====
// データ作成時に1回だけ実行し、確率・威力・回数などを構造化して保存する。計算はこの結果だけを使う。
//   prob : 発動確率（0〜1）→ 数値効果を期待値にする
//   dot  : 継続ダメージ { s: 攻撃力の倍率 or v: 固定値, t: 'phys'|'arts'|'true' }
//   elem : 元素損傷 { kind, s: 攻撃力の倍率 or v: 固定値 }（1回の攻撃ごとに蓄積）
//   ammo : 弾数・回数（スキルの持続を「回数×攻撃間隔」で計算）
//   frag : 脆弱（敵の被ダメージ増加の割合、味方全員に効く）
const num = (s) => Number(String(s).replace(/[^\d.]/g, ''));
const TYPE_OF = { 物理: 'phys', 術: 'arts', 真: 'true' };
export function parseMech(text, bb) {
  const t = String(text || '');
  const m = {};
  const bbs = Object.entries(bb || {});
  // 確率：数値（〜prob）を優先し、なければ文章の「○%の確率」
  const pk = bbs.find(([k, v]) => /(^|@|_)prob$/.test(k) && v > 0 && v < 1);
  const pt = /(\d+(?:\.\d+)?)\s*%の確率/.exec(t);
  if (pk) m.prob = pk[1]; else if (pt) m.prob = num(pt[1]) / 100;
  // 継続ダメージ
  const d = /毎秒(攻撃力の)?\s*(\d+(?:\.\d+)?)\s*(%)?\s*の?(物理|術|真)ダメージ/.exec(t);
  if (d) m.dot = d[1] || d[3] ? { s: num(d[2]) / 100, t: TYPE_OF[d[4]] } : { v: num(d[2]), t: TYPE_OF[d[4]] };
  // 元素損傷
  const e1 = /攻撃力の\s*(\d+(?:\.\d+)?)\s*%の(灼燃|凋亡|神経|侵蝕)損傷/.exec(t);
  const e2 = /(灼燃|凋亡|神経|侵蝕)損傷.{0,12}?(\d+(?:\.\d+)?)(?!\s*%|\s*秒)/.exec(t);
  if (e1) m.elem = { kind: e1[2], s: num(e1[1]) / 100 };
  else if (e2) m.elem = { kind: e2[1], v: num(e2[2]) };
  else if (/(灼燃|凋亡|神経|侵蝕)損傷/.test(t)) m.elem = { kind: /(灼燃|凋亡|神経|侵蝕)/.exec(t)[1] };
  // 弾数・回数
  const a = /(?:弾薬|残弾|攻撃回数|使用回数)\s*(\d+)|(\d+)\s*回(?:攻撃|使用)(?:すると|後|で|まで)/.exec(t);
  if (a) m.ammo = num(a[1] || a[2]);
  // 脆弱
  const f = /(\d+(?:\.\d+)?)\s*%の脆弱/.exec(t);
  if (f) m.frag = num(f[1]) / 100;
  else if (/脆弱/.test(t)) {
    const fk = bbs.find(([k, v]) => /damage_scale$/.test(k) && v > 1 && v < 3);
    if (fk) m.frag = Math.round((fk[1] - 1) * 100) / 100;
  }
  return Object.keys(m).length ? m : undefined;
}

// 読み込み結果を短い日本語にする（画面表示用）
export function mechText(m) {
  if (!m) return '';
  const out = [];
  if (m.prob) out.push(`確率${Math.round(m.prob * 100)}%（期待値で計算）`);
  if (m.dot) out.push(`継続ダメージ 毎秒${m.dot.s ? `攻撃力の${Math.round(m.dot.s * 100)}%` : m.dot.v}（${{ phys: '物理', arts: '術', true: '真' }[m.dot.t]}）`);
  if (m.elem) out.push(`${m.elem.kind}損傷${m.elem.s ? ` 攻撃力の${Math.round(m.elem.s * 100)}%` : m.elem.v ? ` ${m.elem.v}` : ''}/回`);
  if (m.ammo) out.push(`${m.ammo}回`);
  if (m.frag) out.push(`脆弱+${Math.round(m.frag * 100)}%（味方全員）`);
  return out.join('・');
}
