import { buildOperators, PROFESSIONS, DATA_BASE } from './transform.js';
import { ROLES, analyzeStage, parseDanger, ABIL_LABEL } from './stages.js';
import { unlocked, lockText, effStats, groupEffects, eliteChanges, skillStrength, calcOp, skillUnlocked, mechText } from './effects.js';

// ===== 保存まわり =====
const KEY = {
  data: 'akh_data', roster: 'akh_roster', teams: 'akh_teams', stages: 'akh_stages',
  known: 'akh_known', newIds: 'akh_new', ui: 'akh_ui', notes: 'akh_stageNotes', edits: 'akh_opEdits', calc: 'akh_calc',
};
const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('保存できませんでした（容量不足？）'); } };

let DATA = null;          // { updatedAt, operators }
let OPS = [];
let OPMAP = {};
let ALL_TAGS = [];
let SUBS = [];            // [{id, name, prof}]
let roster = load(KEY.roster, {});   // { charId: {elite, level, pot, skill, mastery:[], mods:{}} }  ある = 所持
let teams = load(KEY.teams, []);
let stages = load(KEY.stages, []);
let newIds = load(KEY.newIds, []);
let ui = load(KEY.ui, { team: null, stage: 'p_air', prof: '' });
ui.recent = ui.recent || [];
let edits = load(KEY.edits, {});  // 自分で直したキャラのデータ { charId: {rarity, prof, subName, pos, tags, skills, modules} }
let bulk = null;                    // まとめて変更中なら選んだキャラの Set
let notes = load(KEY.notes, {});   // ゲームステージごとの攻略メモ { stageId: {memo, videos:[], rec:[]} }
// ダメージ計算の設定：全体（まとめて）＋キャラごとの上書き
//   talent: true/false、skill: 'none' | 'pref'（手持ちで決めた優先スキル）| 'smart'（優先スキル。ただし他のスキルの方が
//   ダメージが大きい・ステージに合うときはそちら）| 'best' | 1 | 2 | 3
//   mode: 'active'（スキル発動中）| 'avg'（SP回復込みの平均）、summon: 召喚物のダメージを含める
let calcCfg = load(KEY.calc, { all: { talent: true, skill: 'smart' }, per: {} });
calcCfg.all = { mode: 'avg', summon: true, ...calcCfg.all };
if (!calcCfg.v) { if (calcCfg.all.skill === 'none') calcCfg.all.skill = 'smart'; calcCfg.v = 2; }   // 優先スキルを入れたときの移行（前の初期値「使わない」だけ変える）
const saveCalc = () => save(KEY.calc, calcCfg);
const optFor = (id) => ({ ...calcCfg.all, ...(calcCfg.per[id] || {}) });
let STAGES = null;                  // data/stages.json（Actionsで生成）
let STAGEMAP = {};
let ENEMIES = {};
const analysisCache = {};

const PROF_KEYS = Object.keys(PROFESSIONS);
const COND_TYPES = { prof: '職業', sub: '職分', tag: 'タグ', pos: '位置', role: '役割' };

// どこでも使える汎用プリセット（コピーして自分用に編集できる）
const PRESET_STAGES = [
  { id: 'p_air', name: '飛行敵・ドローンが多い', memo: '狙撃は飛行敵を優先して狙える。足止めもあると安心。',
    conds: [{ type: 'prof', value: 'SNIPER' }, { type: 'tag', value: '減速' }], rec: [] },
  { id: 'p_armor', name: '高防御の敵が多い', memo: '術ダメージで防御を無視しやすい。',
    conds: [{ type: 'prof', value: 'CASTER' }, { type: 'tag', value: '火力' }, { type: 'tag', value: '弱化' }], rec: [] },
  { id: 'p_swarm', name: '敵の数が多い（物量）', memo: '範囲攻撃と、長く耐えるための回復・防御。',
    conds: [{ type: 'tag', value: '範囲攻撃' }, { type: 'tag', value: '防御' }, { type: 'tag', value: '治療' }], rec: [] },
  { id: 'p_boss', name: '強いボスがいる', memo: '短時間で大ダメージ＋弱体化。',
    conds: [{ type: 'tag', value: '爆発力' }, { type: 'tag', value: '弱化' }, { type: 'tag', value: '防御' }], rec: [] },
  { id: 'p_hole', name: '落とし穴（穴マス）がある', memo: '強制移動で穴に落とせると一気に楽になる。',
    conds: [{ type: 'tag', value: '強制移動' }], rec: [] },
  { id: 'p_fast', name: 'コストが厳しい・速攻', memo: '序盤のコスト確保と、出し入れできる高速再配置。',
    conds: [{ type: 'tag', value: 'COST回復' }, { type: 'tag', value: '高速再配置' }, { type: 'tag', value: '牽制' }], rec: [] },
];
const allStages = () => [...PRESET_STAGES, ...stages];
function findStage(id) {
  if (id && id.startsWith('g:')) return gameStage(id.slice(2));
  return allStages().find((s) => s.id === id);
}

// ゲームのステージを「条件セット」と同じ形にする（条件は敵構成から自動判定）
function stageAnalysis(sid) {
  if (!analysisCache[sid] && STAGEMAP[sid]) analysisCache[sid] = analyzeStage(STAGEMAP[sid], ENEMIES);
  return analysisCache[sid];
}
function gameStage(sid) {
  const s = STAGEMAP[sid]; if (!s) return null;
  const n = notes[sid] || {};
  return {
    id: 'g:' + sid, name: `${s.code} ${s.name}`.trim(), memo: n.memo || '',
    conds: stageAnalysis(sid)?.conds || [], rec: n.rec || [], danger: parseDanger(s.danger),
  };
}

// 推奨レベルと比べた育成度の表示
function meets(id, danger) {
  const r = roster[id]; if (!r || !danger) return null;
  return r.elite > danger.elite || (r.elite === danger.elite && r.level >= danger.level);
}
function trainBadge(id, danger) {
  const r = roster[id];
  if (!r) return '<span class="ng-text">未所持</span>';
  const txt = `昇${r.elite} Lv${r.level}`;
  const ok = meets(id, danger);
  if (ok === null) return `<span class="muted">${txt}</span>`;
  return ok ? `<span class="ok-text">${txt}</span>` : `<span class="warn-text">${txt}（育成不足）</span>`;
}

// 持っていないキャラに近い性能の手持ち（職分 > 職業 > タグ一致、育成度も加味）
function similarOwned(id, exclude = [], n = 3) {
  const t = OPMAP[id]; if (!t) return [];
  return OPS.filter((o) => owned(o.id) && o.id !== id && !exclude.includes(o.id))
    .map((o) => {
      let s = o.sub === t.sub ? 100 : o.prof === t.prof ? 40 : 0;
      s += o.tags.filter((x) => t.tags.includes(x)).length * 15;
      const tr = effectRoles(t, null); const orl = effectRoles(o, stateOf(o.id));
      s += [...tr].filter((x) => orl.has(x)).length * 20;   // 効果テキストの役割も比べる
      if (o.pos === t.pos) s += 10;
      const st = effStats(o, stateOf(o.id));
      return { o, s, score: s + Math.min(power(o.id), 3000) / 40 + (st ? st.dps / 40 : 0) };
    })
    .filter((x) => x.s >= 40)
    .sort((a, b) => b.score - a.score).slice(0, n).map((x) => x.o);
}

// ===== 小道具 =====
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9);
const stars = (r) => `<span class="star${r}">★${r}</span>`;
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 1800);
}
const owned = (id) => !!roster[id];
const isNew = (id) => newIds.includes(id);

function statText(id) {
  const r = roster[id]; if (!r) return '';
  const op = OPMAP[id];
  let s = `昇進${r.elite} Lv${r.level}`;
  const m = (r.mastery || []).filter((x) => x > 0);
  if (m.length) s += `<br>特化${(r.mastery || []).map((x) => x || '-').join('/')}`;
  const mods = Object.values(r.mods || {}).filter((x) => x > 0);
  if (mods.length) s += `<br>Mod${Math.max(...mods)}`;
  if (op && r.pot > 1) s += ` 潜${r.pot}`;
  if (r.pref) s += `<br><span class="pref">優先S${r.pref}</span>`;
  return s;
}

// 育成度スコア（候補の並び順に使う）
function power(id) {
  const op = OPMAP[id]; const r = roster[id];
  if (!op) return 0;
  if (!r) return op.rarity * 30;
  const mast = Math.max(0, ...(r.mastery || [0]));
  const mod = Math.max(0, ...Object.values(r.mods || {}));
  return r.elite * 1000 + r.level * 5 + op.rarity * 30 + mast * 20 + mod * 15;
}

// 効果テキストから読み取った役割のうち、育成状態で解放済みのもの（state=null は最大育成）
function effectRoles(op, state) {
  const set = new Set();
  for (const ef of op.effects || []) if (unlocked(ef, state)) ef.roles.forEach((r) => set.add(r));
  return set;
}
const stateOf = (id) => roster[id] || null;

// 役割に合わせた実ステータスでの評価（育成度・潜在・モジュール込み）
// ダメージの種類：回復役（攻撃しない）／術／物理
function dmgType(op) {
  if (op.prof === 'MEDIC') return 'heal';
  const t = (op.effects || []).find((e) => e.src === 'trait')?.text || '';
  if (/攻撃の代わりに/.test(t) && /回復/.test(t)) return 'heal';
  if (op.prof === 'CASTER' || /術/.test(op.subName) || /術ダメージ/.test(t)) return 'arts';
  return 'phys';
}
// 手持ちで決めた優先スキル（0始まり。決めていない・まだ覚えていないなら null）
function prefSkill(op, state) {
  const p = roster[op.id]?.pref;
  const n = op.skillPow?.length || op.skills || 0;
  if (!p || p > n || !skillUnlocked(op, p - 1, state)) return null;
  return p - 1;
}
const skillHasRole = (op, i, role, state) => !!role && (op.effects || []).some((e) => e.src === 'skill' && e.skill === i + 1 && e.roles.includes(role) && unlocked(e, state));
const SWITCH_RATE = 1.15;   // 「おまかせ」で優先スキルから切り替えるのは、15%以上強いとき
// 計算に使うスキルを選ぶ。evalFn(sk) → {v, r} | null（sk = -1 はスキルなし）。role はステージで求められる役割
function pickSkill(op, state, o, evalFn, role) {
  const n = op.skillPow?.length || 0;
  const open = [...Array(n).keys()].filter((i) => skillUnlocked(op, i, state));
  const pref = prefSkill(op, state);
  let cands;
  if (o.skill === 'none') cands = [-1];
  else if (typeof o.skill === 'number') cands = o.skill <= n && open.includes(o.skill - 1) ? [o.skill - 1] : [-1];
  else if (o.skill === 'pref' && pref != null) cands = [pref];
  else cands = open.length ? open : [-1];   // best・smart・優先スキル未設定の pref
  const res = cands.map((sk) => { const x = evalFn(sk); return x && { ...x, sk }; }).filter(Boolean);
  if (!res.length) return null;
  let best = res.reduce((a, b) => (b.v > a.v ? b : a));
  let why = '';
  if (o.skill === 'smart' && pref != null) {
    const pv = res.find((x) => x.sk === pref);
    const fitRole = res.filter((x) => skillHasRole(op, x.sk, role, state));
    if (pv && fitRole.length && !fitRole.includes(pv)) { best = fitRole.reduce((a, b) => (b.v > a.v ? b : a)); why = 'stage'; }
    else if (pv && (best === pv || best.v < pv.v * SWITCH_RATE)) best = pv;
    else if (pv) why = 'dmg';
  }
  return { ...best, pref, why };
}
// 選んだスキルの短い表示（S2★＝優先どおり、S3↻＝おまかせで切り替え）
function skillMark(d) {
  if (!d || d.sk == null || d.sk < 0) return '';
  return `S${d.sk + 1}${d.why ? '↻' : d.pref === d.sk ? '★' : ''}`;
}
const WHY_JA = { stage: 'ステージに合う', dmg: 'ダメージが大きい' };

// 敵1体に対する秒間ダメージ（素質・スキルの設定込み）。{dps, skill, sk, frag, …} を返す
function dpsInfo(id, enemy, state, role) {
  const op = OPMAP[id]; if (!op || !enemy) return null;
  const type = dmgType(op); if (type === 'heal') return null;
  // 近距離は飛行敵を攻撃できない（効果に「飛行」への攻撃がある場合を除く）
  if (enemy.fly && op.pos === '近距離' && !(op.effects || []).some((e) => e.roles.includes('air'))) return null;
  const s0 = state === undefined ? stateOf(id) : state;
  const o = optFor(id);
  const best = pickSkill(op, s0, o, (sk) => {
    const r = calcOp(op, s0, enemy, { talent: o.talent, skill: sk }, type);
    if (!r || r.dps == null) return null;
    let v = o.mode === 'avg' ? r.avg : r.dps;
    if (r.type === 'phys' && (enemy.ab || []).includes('dodge')) v *= 0.5;  // 物理回避はおおよそ半分
    if (o.summon) v += r.summonDps;
    return { v, r };
  }, role);
  return best && { dps: best.v, skill: best.r.skill?.name || '', sk: best.sk, pref: best.pref, why: best.why, frag: best.r.frag || 0,
    targets: best.r.targets, summon: o.summon && best.r.summonDps > 0 };
}
const dpsVs = (id, enemy, state, role) => dpsInfo(id, enemy, state, role)?.dps ?? null;
const dpsLabel = (id, enemy, role) => {
  const d = dpsInfo(id, enemy, undefined, role); if (!d) return '';
  return ` <span class="muted">秒間${Math.round(d.dps)}${d.skill ? '・' + esc(d.skill.split(' ')[0]) : ''}${d.why ? '↻' : ''}${d.targets > 1 ? `・${d.targets}体` : ''}${d.summon ? '・召喚込' : ''}</span>`;
};
// 秒間回復量（回復役）
function hpsInfo(id, state) {
  const op = OPMAP[id]; const o = optFor(id); const st0 = state === undefined ? stateOf(id) : state;
  return pickSkill(op, st0, o, (sk) => ({ v: calcOp(op, st0, null, { talent: o.talent, skill: sk }, 'heal')?.hps || 0 }), 'heal');
}
const hpsOf = (id) => hpsInfo(id)?.v || 0;

function fit(id, c) {
  const op = OPMAP[id]; const st = effStats(op, stateOf(id));
  let v = power(id) / 10;
  if (!st) return v;
  const role = c?.type === 'role' ? c.value : null;
  const tgt = c?.target && ENEMIES[c.target];
  const d = tgt ? dpsVs(id, tgt, undefined, role) : null;
  if (role === 'block' || (!role && op.prof === 'TANK')) v += st.hp / 10 + st.def + st.res * 5;
  else if (['cost', 'slow', 'shift', 'sp', 'detect', 'elem'].includes(role)) v += st.dps / 3 + st.hp / 30;
  else if (role === 'heal') v += hpsOf(id) * 2;               // 秒間回復量
  else if (d != null) v += d * 1.5 * (role === 'aoe' ? Math.min(5, dpsInfo(id, tgt, undefined, role)?.targets || 1) : 1); // 代表の敵に通るダメージ（範囲は対象数倍）
  else v += st.dps;
  // スキルLv・特化で強くなる分：その役割を持つスキルの中で一番強いもの（なければ全スキル）
  const r = stateOf(id);
  v *= skillFactor(op, r, role);
  if (st.range && role !== 'block') v += st.range.n * 4;
  return v;
}
function skillFactor(op, r, role) {
  const n = op.skillPow?.length || 0;
  if (!n) { const lv = r ? r.skill || 1 : 7; const m = r ? Math.max(0, ...(r.mastery || [0])) : 3; return 1 + 0.03 * (lv - 7) + 0.05 * m; }
  const usable = [];
  for (let i = 0; i < n; i++) {
    const ef = (op.effects || []).find((e) => e.src === 'skill' && e.skill === i + 1 && !e.m);
    if (ef && !unlocked(ef, r)) continue;             // まだ覚えていないスキルは除外
    const st = skillStrength(op, i, r); if (!st) continue;
    const hasRole = role && (op.effects || []).some((e) => e.src === 'skill' && e.skill === i + 1 && e.roles.includes(role) && unlocked(e, r));
    usable.push({ v: st.now, hasRole });
  }
  const pool = usable.some((x) => x.hasRole) ? usable.filter((x) => x.hasRole) : usable;
  return pool.length ? Math.max(...pool.map((x) => x.v)) : 1;
}
const byFit = (c) => (a, b) => fit(b.id, c) - fit(a.id, c);

// 今は条件を満たさないが、育てれば満たす手持ち
function growable(c, exclude = []) {
  return OPS.filter((o) => owned(o.id) && !exclude.includes(o.id) && !matchCond(o, c) && matchCond(o, c, null))
    .map((o) => {
      const ef = (o.effects || []).find((e) => c.type === 'role' && e.roles.includes(c.value) && !unlocked(e, stateOf(o.id)));
      return { o, need: ef ? `${ef.name}：${lockText(ef)}` : '育成' };
    }).sort((a, b) => b.o.rarity - a.o.rarity).slice(0, 4);
}
const growHtml = (c, ex) => {
  const g = growable(c, ex);
  return g.length ? `<div class="small muted">育てれば対応：${g.map((x) => `${esc(x.o.name)}（${esc(x.need)}）`).join('、')}</div>` : '';
};

function matchCond(op, c, state) {
  if (!op) return false;
  if (state === undefined) state = stateOf(op.id);
  if (c.type === 'prof') return op.prof === c.value;
  if (c.type === 'sub') return op.sub === c.value;
  if (c.type === 'tag') return op.tags.includes(c.value);
  if (c.type === 'pos') return op.pos === c.value;
  if (c.type === 'role') return !!ROLES[c.value]?.test(op) || effectRoles(op, state).has(c.value);
  return false;
}
function condLabel(c) {
  if (c.type === 'role') return ROLES[c.value]?.label || c.value;
  if (c.type === 'prof') return PROFESSIONS[c.value] || c.value;
  if (c.type === 'sub') return SUBS.find((s) => s.id === c.value)?.name || c.value;
  return c.value;
}

// ===== データ読み込み =====
async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

async function loadData(force = false) {
  const cached = load(KEY.data, null);
  let data = null;
  try {
    data = await fetchJson('data/operators.json'); // GitHub Actions が毎日更新
  } catch {
    const fresh = cached && Date.now() - (cached.fetchedAt || 0) < 24 * 3600e3;
    if (fresh && !force) data = cached;
    else {
      try {
        $('#dataInfo').textContent = 'ゲームデータを取得中…';
        const [ct, ue, sk, be, rg] = await Promise.all([
          fetchJson(DATA_BASE + 'character_table.json'),
          fetchJson(DATA_BASE + 'uniequip_table.json').catch(() => ({})),
          fetchJson(DATA_BASE + 'skill_table.json').catch(() => ({})),
          fetchJson(DATA_BASE + 'battle_equip_table.json').catch(() => ({})),
          fetchJson(DATA_BASE + 'range_table.json').catch(() => ({})),
        ]);
        data = buildOperators(ct, ue, sk, be, rg);
      } catch { data = cached; }
    }
  }
  if (!data) {
    $('#dataInfo').textContent = 'データを取得できませんでした';
    $('#rosterList').innerHTML = '<li class="empty-msg">キャラデータを読み込めませんでした。<br>通信状態を確認して、設定タブから再取得してください。</li>';
    return;
  }
  data.fetchedAt = data.fetchedAt || Date.now();
  try { localStorage.setItem(KEY.data, JSON.stringify(data)); } catch { /* 容量オーバー時はキャッシュしない */ }
  setData(data);
}

// レア度ごとの昇進ごとの最大レベル・スキル数（ゲームの決まり）
const LEVELS = { 6: [50, 80, 90], 5: [50, 70, 80], 4: [45, 60, 70], 3: [40, 55], 2: [30, 30], 1: [30] };
const SKILLS = { 6: 3, 5: 2, 4: 2, 3: 1, 2: 0, 1: 0 };

// 元のデータに、自分で直した分を重ねる
function applyEdit(o, subIds) {
  const e = edits[o.id];
  if (!e) return o;
  const r = { ...o, ...e, edited: true };
  if (e.rarity && e.rarity !== o.rarity) r.maxLevels = LEVELS[e.rarity] || o.maxLevels;
  if (e.skills == null && e.rarity && e.rarity !== o.rarity) r.skills = SKILLS[e.rarity] ?? o.skills;
  if (e.subName && e.subName !== o.subName) r.sub = subIds[e.subName] || e.subName;
  // 直したモジュールにも、元のデータの能力値上昇（stats）を引き継ぐ
  if (e.modules) r.modules = e.modules.map((m) => ({ ...(o.modules || []).find((x) => x.id === m.id), ...m }));
  return r;
}

function setData(data) {
  const subIds = {};
  data.operators.forEach((o) => { if (o.subName && !subIds[o.subName]) subIds[o.subName] = o.sub; });
  DATA = data; OPS = data.operators.map((o) => applyEdit(o, subIds)); OPMAP = Object.fromEntries(OPS.map((o) => [o.id, o]));
  ALL_TAGS = [...new Set(OPS.flatMap((o) => o.tags))].sort((a, b) => a.localeCompare(b, 'ja'));
  const subMap = new Map();
  OPS.forEach((o) => { if (o.sub && !subMap.has(o.sub)) subMap.set(o.sub, { id: o.sub, name: o.subName, prof: o.prof }); });
  SUBS = [...subMap.values()].sort((a, b) => PROF_KEYS.indexOf(a.prof) - PROF_KEYS.indexOf(b.prof) || a.name.localeCompare(b.name, 'ja'));

  // 新キャラ検出（初回は全員を既知として扱う）
  const known = load(KEY.known, null);
  const ids = OPS.map((o) => o.id);
  if (known) {
    const k = new Set(known);
    const added = ids.filter((id) => !k.has(id));
    if (added.length) newIds = [...new Set([...newIds, ...added])];
  }
  newIds = newIds.filter((id) => OPMAP[id]);
  save(KEY.known, ids); save(KEY.newIds, newIds);

  const d = new Date(data.updatedAt);
  $('#dataInfo').textContent = `${OPS.length}人`;
  $('#dataDetail').textContent = `収録 ${OPS.length}人 / データ更新 ${d.toLocaleString('ja-JP')}`;
  renderBanner(); renderAll();
}

function renderBanner() {
  const b = $('#newBanner');
  if (!newIds.length) { b.hidden = true; return; }
  const names = newIds.slice(0, 4).map((id) => OPMAP[id]?.name).filter(Boolean).join('、');
  b.innerHTML = `<span>新キャラ ${newIds.length}人：${esc(names)}${newIds.length > 4 ? ' ほか' : ''}</span>
    <button class="btn small ghost" id="showNew">見る</button>`;
  b.hidden = false;
  $('#showNew').onclick = () => { $('#ownFilter').value = 'new'; switchTab('roster'); renderRoster(); };
}

// ===== タブ =====
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  window.scrollTo(0, 0);
  if (name === 'team') renderTeam();
  if (name === 'stage') { renderStage(); applyStageMode(); }
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));

function renderAll() { renderProfChips(); renderRoster(); renderTeam(); renderStage(); }

// ===== 手持ち =====
function renderProfChips() {
  const box = $('#profFilter');
  box.innerHTML = [['', 'すべて'], ...PROF_KEYS.map((k) => [k, PROFESSIONS[k]])]
    .map(([k, n]) => `<span class="chip ${ui.prof === k ? 'on' : ''}" data-p="${k}">${n}</span>`).join('');
  box.querySelectorAll('.chip').forEach((c) => (c.onclick = () => {
    ui.prof = c.dataset.p; save(KEY.ui, ui); renderProfChips(); renderRoster();
  }));
}

function opRow(op, { check = true } = {}) {
  const own = owned(op.id);
  const box = bulk && check
    ? `<input type="checkbox" class="check pick" ${bulk.has(op.id) ? 'checked' : ''} aria-label="選ぶ">`
    : check ? `<input type="checkbox" class="check" ${own ? 'checked' : ''} aria-label="所持">` : '';
  return `<li class="op r${op.rarity} ${own ? '' : 'not'} ${bulk?.has(op.id) ? 'picked' : ''}" data-id="${op.id}">
    ${box}
    <div class="main">
      <div class="name">${esc(op.name)}${isNew(op.id) ? '<span class="new">NEW</span>' : ''}${op.edited ? '<span class="edited">直した</span>' : ''}</div>
      <div class="sub">${stars(op.rarity)} ${PROFESSIONS[op.prof]}・${esc(op.subName)} ／ ${op.tags.map(esc).join(' ')}</div>
    </div>
    <div class="stat">${statText(op.id)}</div>
  </li>`;
}

function renderRoster() {
  if (!OPS.length) return;
  const q = $('#rosterSearch').value.trim().toLowerCase();
  const of = $('#ownFilter').value;
  const rf = Number($('#rarityFilter').value);
  const list = OPS.filter((o) =>
    (!ui.prof || o.prof === ui.prof) &&
    (!rf || o.rarity === rf) &&
    (of === 'all' || (of === 'own' && owned(o.id)) || (of === 'not' && !owned(o.id)) || (of === 'new' && isNew(o.id))) &&
    (!q || o.name.toLowerCase().includes(q) || o.en.toLowerCase().includes(q) || o.subName.includes(q) || o.tags.some((t) => t.includes(q))));

  const ownN = OPS.filter((o) => owned(o.id)).length;
  $('#ownCount').textContent = `所持 ${ownN}/${OPS.length}`;
  const ul = $('#rosterList');
  ul.innerHTML = list.length ? list.map((o) => opRow(o)).join('') : '<li class="empty-msg">該当なし</li>';
  rosterShown = list.map((o) => o.id);
  renderBulkBar();
  if ($('#growBox').open) renderGrowth();
}
let rosterShown = [];

// ===== まとめて変更 =====
$('#bulkBtn').onclick = () => { bulk = bulk ? null : new Set(); $('#bulkBtn').classList.toggle('on', !!bulk); renderRoster(); };
function renderBulkBar() {
  const bar = $('#bulkBar');
  bar.hidden = !bulk;
  $('#bulkBtn').textContent = bulk ? 'まとめて変更をやめる' : 'まとめて変更';
  $('.roster-hint').textContent = bulk
    ? '変えたいキャラをタップして選び、下のボタンを押してください（持っていないキャラは「持っている」になります）'
    : '左の□で所持チェック、名前をタップで昇進・スキルなどを編集';
  if (bulk) $('#bulkCount').textContent = `${bulk.size}人を選択中`;
  bar.querySelectorAll('[data-bulk]').forEach((b) => (b.disabled = !bulk?.size));
}
$('#bulkBar').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || !bulk) return;
  if (b.id === 'bulkAll') { rosterShown.forEach((id) => bulk.add(id)); renderRoster(); return; }
  if (b.id === 'bulkNone') { bulk.clear(); renderRoster(); return; }
  const act = b.dataset.bulk; if (!act || !bulk.size) return;
  for (const id of bulk) {
    const op = OPMAP[id]; if (!op) continue;
    const r = roster[id] = roster[id] || defaultEntry(op);
    const maxE = op.maxLevels.length - 1;
    if (act === 'allmax') { r.elite = maxE; r.level = op.maxLevels[maxE] || 1; if (op.skills) r.skill = 7; }
    else if (act === 'e1' || act === 'e2') { r.elite = Math.min(Number(act[1]), maxE); r.level = Math.min(r.level, op.maxLevels[r.elite] || 1); }
    else if (act === 'lvmax') r.level = op.maxLevels[r.elite] || 1;
    else if (act === 'skill7') { if (op.skills) r.skill = r.elite >= 1 ? 7 : 4; }
    seen(id);
  }
  save(KEY.roster, roster);
  toast(`${bulk.size}人を変更しました`);
  renderRoster();
});

$('#rosterList').addEventListener('click', (e) => {
  const li = e.target.closest('.op'); if (!li) return;
  const id = li.dataset.id;
  if (bulk) {
    if (bulk.has(id)) bulk.delete(id); else bulk.add(id);
    renderRoster(); return;
  }
  if (e.target.classList.contains('check')) {
    if (e.target.checked) roster[id] = defaultEntry(OPMAP[id]);
    else if (confirmRemove(id)) delete roster[id];
    else { e.target.checked = true; return; }
    seen(id); save(KEY.roster, roster); renderRoster();
  } else openOpEditor(id);
});
['#rosterSearch', '#ownFilter', '#rarityFilter'].forEach((s) => $(s).addEventListener('input', renderRoster));

// 「持っていない」にすると育成の記録（昇進・レベルなど）が消えるので、消していいか聞く
function confirmRemove(id) {
  const op = OPMAP[id]; const r = roster[id];
  if (!r) return true;
  return confirm(`${op?.name || ''} を「持っていない」にしますか？
昇進${r.elite}・Lv${r.level} などの記録が消えます。`);
}

function defaultEntry(op) {
  return { elite: 0, level: 1, pot: 1, skill: 1, mastery: Array(op?.skills || 0).fill(0), mods: {}, trust: 0 };
}
function seen(id) {
  if (!isNew(id)) return;
  newIds = newIds.filter((x) => x !== id); save(KEY.newIds, newIds); renderBanner();
}

// ===== キャラのデータを直す =====
function openDataEditor(id) {
  const base = DATA.operators.find((o) => o.id === id); const op = OPMAP[id];
  if (!base || !op) return;
  const subNames = [...new Set(DATA.operators.map((o) => o.subName).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  const tagList = [...new Set([...ALL_TAGS, ...op.tags])];
  const modRow = (m = {}) => `<div class="mod-row"><input type="text" class="mod-type" placeholder="種類（X・Y など）" value="${esc(m.type || '')}">
    <input type="text" class="mod-name" placeholder="モジュール名" value="${esc(m.name || '')}"><button class="btn small ghost danger" data-delmod>×</button></div>`;
  const pick = (name, items, cur) => `<div class="seg" data-pick="${name}">${items.map(([v, l]) =>
    `<button data-v="${esc(v)}" class="${String(v) === String(cur) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
  const html = `<p class="small muted">このキャラのデータを自分で直せます。直した内容はこの端末に保存され、毎日のデータ更新で消えることはありません。</p>
    <div class="field"><label>レア度</label>${pick('rarity', [6, 5, 4, 3, 2, 1].map((r) => [r, '★' + r]), op.rarity)}</div>
    <div class="field"><label>職業</label>${pick('prof', PROF_KEYS.map((k) => [k, PROFESSIONS[k]]), op.prof)}</div>
    <div class="field"><label>職分</label><input type="text" id="deSub" list="deSubList" value="${esc(op.subName)}">
      <datalist id="deSubList">${subNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></div>
    <div class="field"><label>位置</label>${pick('pos', [['近距離', '近距離'], ['遠距離', '遠距離']], op.pos)}</div>
    <div class="field"><label>スキルの数</label>${pick('skills', [0, 1, 2, 3].map((n) => [n, n + '個']), op.skills)}</div>
    <div class="field"><label>タグ（タップで付け外し）</label>
      <div class="tag-pick">${tagList.map((t) => `<span class="chip ${op.tags.includes(t) ? 'on' : ''}" data-tag="${esc(t)}">${esc(t)}</span>`).join('')}</div>
      <div class="row"><input type="text" id="deNewTag" placeholder="新しいタグ" style="flex:1"><button class="btn small ghost" id="deAddTag">足す</button></div></div>
    <div class="field"><label>モジュール</label><div id="deMods">${op.modules.map(modRow).join('')}</div>
      <button class="btn small ghost" id="deAddMod">＋モジュールを足す</button></div>
    <div class="row">
      <button class="btn" id="deSave">保存</button>
      <button class="btn ghost" id="deBack">やめる</button>
      ${edits[id] ? '<button class="btn ghost danger" id="deReset">元のデータに戻す</button>' : ''}
    </div>`;
  openSheet(op.name + ' のデータ', html);
  const box = $('#sheetContent');
  box.querySelectorAll('[data-pick] button').forEach((b) => (b.onclick = () => {
    b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  const bindTag = (c) => (c.onclick = () => c.classList.toggle('on'));
  box.querySelectorAll('[data-tag]').forEach(bindTag);
  $('#deAddTag').onclick = () => {
    const t = $('#deNewTag').value.trim(); if (!t) return;
    let c = [...box.querySelectorAll('[data-tag]')].find((x) => x.dataset.tag === t);
    if (!c) { box.querySelector('.tag-pick').insertAdjacentHTML('beforeend', `<span class="chip" data-tag="${esc(t)}">${esc(t)}</span>`); c = box.querySelector('.tag-pick').lastElementChild; bindTag(c); }
    c.classList.add('on'); $('#deNewTag').value = '';
  };
  $('#deMods').onclick = (e) => { if (e.target.hasAttribute('data-delmod')) e.target.closest('.mod-row').remove(); };
  $('#deAddMod').onclick = () => $('#deMods').insertAdjacentHTML('beforeend', modRow());
  $('#deBack').onclick = () => openOpEditor(id);
  if ($('#deReset')) $('#deReset').onclick = () => {
    if (!confirm('自分で直したデータを消して、元のデータに戻しますか？')) return;
    delete edits[id]; finishEdit(id, '元のデータに戻しました');
  };
  $('#deSave').onclick = () => {
    const val = (name) => box.querySelector(`[data-pick="${name}"] button.on`)?.dataset.v;
    const next = {
      rarity: Number(val('rarity')), prof: val('prof'), subName: $('#deSub').value.trim(), pos: val('pos'),
      skills: Number(val('skills')),
      tags: [...box.querySelectorAll('[data-tag].on')].map((c) => c.dataset.tag),
      modules: [...box.querySelectorAll('.mod-row')].map((r, i) => ({
        id: base.modules[i]?.id || 'my_' + id + '_' + i,
        type: r.querySelector('.mod-type').value.trim(), name: r.querySelector('.mod-name').value.trim(),
      })).filter((m) => m.name || m.type),
    };
    // 元と同じところは保存しない（元のデータが更新されたらそちらが使われるように）
    const diff = {};
    const modKey = (ms) => JSON.stringify((ms || []).map((m) => [m.id, m.type, m.name]));
    for (const [k, v] of Object.entries(next)) {
      const same = k === 'modules' ? modKey(v) === modKey(base.modules) : JSON.stringify(v) === JSON.stringify(base[k]);
      if (!same) diff[k] = v;
    }
    if (diff.modules) diff.modules = next.modules;
    if (Object.keys(diff).length) edits[id] = diff; else delete edits[id];
    finishEdit(id, '保存しました');
  };
}
function finishEdit(id, msg) {
  save(KEY.edits, edits);
  setData(DATA);
  // レア度を変えたときなど、育成の記録が範囲をこえないようにそろえる
  const op = OPMAP[id]; const r = roster[id];
  if (op && r) {
    r.elite = Math.min(r.elite, op.maxLevels.length - 1);
    r.level = Math.min(r.level, op.maxLevels[r.elite] || 1);
    r.mastery = Array.from({ length: op.skills }, (_, i) => r.mastery?.[i] || 0);
    if (!op.skills) r.skill = 1;
    const modIds = new Set(op.modules.map((m) => m.id));
    r.mods = Object.fromEntries(Object.entries(r.mods || {}).filter(([k]) => modIds.has(k)));
    save(KEY.roster, roster);
  }
  renderAll(); openOpEditor(id); toast(msg);
}
// ===== 育成のおすすめ =====
function interestStages() {
  const ids = new Set([...ui.recent.map((x) => 'g:' + x), ...teams.map((t) => t.stage).filter(Boolean), ...stages.map((x) => x.id)]);
  return [...ids].map(findStage).filter(Boolean);
}
// 1段階先の育成（昇進・最大Lv・スキルLv7・特化・モジュール）
function nextSteps(op, r) {
  const out = [];
  const maxE = op.maxLevels.length - 1;
  if (r.elite < maxE) out.push({ label: `昇進${r.elite + 1}`, st: { ...r, elite: r.elite + 1, level: 1 } });
  else if (r.level < op.maxLevels[maxE]) out.push({ label: `Lv${op.maxLevels[maxE]}`, st: { ...r, level: op.maxLevels[maxE] } });
  if (op.skills && r.skill < 7 && r.elite >= 1) out.push({ label: 'スキルLv7', st: { ...r, skill: 7 } });
  if (r.elite === 2 && r.skill >= 7) {
    for (let i = 0; i < op.skills; i++) {
      const m = r.mastery?.[i] || 0;
      if (m < 3) { const ms = [...(r.mastery || [])]; ms[i] = m + 1; out.push({ label: `S${i + 1}特化${m + 1}`, st: { ...r, mastery: ms } }); }
    }
  }
  if (r.elite === 2) {
    for (const md of op.modules) {
      const cur = r.mods?.[md.id] || 0;
      if (cur < 3) out.push({ label: `モジュール${md.type} Lv${cur + 1}`, st: { ...r, mods: { ...(r.mods || {}), [md.id]: cur + 1 } } });
    }
  }
  return out;
}
function renderGrowth() {
  const box = $('#growList');
  const sts = interestStages();
  if (!sts.length) { box.innerHTML = '<p class="muted small">ステージを見たり、編成にステージを設定すると表示されます</p>'; return; }
  const mine = OPS.filter((o) => owned(o.id));
  const gains = new Map();
  const addGain = (op, step, stage, what) => {
    const k = op.id + '|' + step.label;
    if (!gains.has(k)) gains.set(k, { op, label: step.label, stages: new Set(), what: new Set() });
    const g = gains.get(k); g.stages.add(stage.name); g.what.add(what);
  };
  for (const stg of sts) {
    for (const c of stg.conds) {
      if (mine.some((o) => matchCond(o, c))) continue;          // もう誰かが満たしている
      for (const o of mine) for (const step of nextSteps(o, roster[o.id])) {
        if (matchCond(o, c, step.st)) addGain(o, step, stg, condLabel(c));
      }
    }
    // 推奨レベル未満の攻略キャラ
    if (stg.danger) for (const id of stg.rec || []) {
      const r = roster[id]; if (!r || meets(id, stg.danger) !== false) continue;
      const step = r.elite < stg.danger.elite ? { label: `昇進${r.elite + 1}`, st: null } : { label: `Lv${stg.danger.level}`, st: null };
      addGain(OPMAP[id], step, stg, '推奨レベル到達');
    }
  }
  const list = [...gains.values()].sort((a, b) => b.stages.size - a.stages.size || b.what.size - a.what.size || b.op.rarity - a.op.rarity).slice(0, 10);
  box.innerHTML = list.length ? list.map((g) => `<div class="rec"><b>${esc(g.op.name)}</b> → <span class="warn-text">${esc(g.label)}</span>
      <div class="small">埋まる役割：${[...g.what].map(esc).join('・')}</div>
      <div class="small muted">${g.stages.size}ステージ：${[...g.stages].slice(0, 4).map(esc).join('、')}${g.stages.size > 4 ? ' ほか' : ''}</div></div>`).join('')
    : '<p class="ok-text small">対象のステージで足りない役割はありません（または1段階の育成では埋まりません）</p>';
}
$('#growBox').addEventListener('toggle', (e) => { if (e.target.open) renderGrowth(); });

// ===== 下から出るシート =====
function openSheet(title, html) {
  $('#sheetTitle').textContent = title; $('#sheetContent').innerHTML = html; $('#sheet').hidden = false;
}
function closeSheet() { $('#sheet').hidden = true; }
$('#sheet').addEventListener('click', (e) => { if (e.target.hasAttribute('data-close')) closeSheet(); });

const seg = (name, from, to, cur, label = (v) => v) =>
  `<div class="seg" data-seg="${name}">${Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .map((v) => `<button data-v="${v}" class="${v === cur ? 'on' : ''}">${label(v)}</button>`).join('')}</div>`;

function openOpEditor(id) {
  const op = OPMAP[id]; if (!op) return;
  seen(id);
  const r = roster[id];
  const maxElite = op.maxLevels.length - 1;
  let html = `<p class="muted small">${stars(op.rarity)} ${PROFESSIONS[op.prof]}・${esc(op.subName)}（${op.pos}）<br>タグ：${op.tags.map(esc).join('、') || 'なし'}</p>
    <div class="field"><label>所持</label>${seg('own', 0, 1, r ? 1 : 0, (v) => (v ? '持っている' : '持っていない'))}</div>`;
  if (r) {
    const maxLv = op.maxLevels[r.elite] || 1;
    const skillTxt = op.skills ? '・スキル' : '';
    const allMax = r.elite === maxElite && r.level === (op.maxLevels[maxElite] || 1) && (!op.skills || r.skill === 7);
    html += `<button class="all-max" data-allmax ${allMax ? 'disabled' : ''}>${allMax ? `昇進・レベル${skillTxt}は最大です`
      : `昇進${maxElite}・Lv${op.maxLevels[maxElite] || 1}${op.skills ? '・スキルLv7' : ''} にする（まとめて MAX）`}</button>
      <div class="field"><label>昇進</label>${seg('elite', 0, maxElite, r.elite, (v) => '昇進' + v)}</div>
      <div class="field"><label>レベル：<b id="lvVal">${r.level}</b> / ${maxLv}</label>
        <div class="lv-btns">
          <button data-lv="-10">−10</button><button data-lv="-1">−1</button>
          <button data-lv="1">＋1</button><button data-lv="10">＋10</button>
          <button data-lv="max" class="lv-max">Lv MAX</button>
        </div>
        <input type="range" id="lvRange" min="1" max="${maxLv}" value="${r.level}" aria-label="レベル"></div>
      <div class="field"><label>潜在</label>${seg('pot', 1, 6, r.pot)}</div>
      <div class="field"><label>信頼度（ステータス上昇は100%で上限）</label>${seg('trust', 0, 8, Math.round((r.trust ?? 0) / 25), (v) => v * 25 + '%')}</div>`;
    if (op.skills) {
      html += `<div class="field"><label>スキルレベル</label>${seg('skill', 1, 7, r.skill)}</div>
        <div class="field"><label>優先するスキル（ダメージ計算・おまかせ編成で使う）</label><div class="seg" data-seg="pref">
          <button data-v="0" class="${r.pref ? '' : 'on'}">決めない</button>${[...Array(op.skills).keys()].map((i) =>
            `<button data-v="${i + 1}" class="${r.pref === i + 1 ? 'on' : ''}">S${i + 1}${op.skillPow?.[i]?.name ? ' ' + esc(op.skillPow[i].name.split(' ')[0]) : ''}${skillUnlocked(op, i, r) ? '' : '🔒'}</button>`).join('')}</div>
          <p class="hint">🔒のスキルを選んだときは、覚えるまで他のスキルで計算します</p></div>`;
      if (r.elite === 2 && r.skill === 7) {
        for (let i = 0; i < op.skills; i++) {
          html += `<div class="field"><label>S${i + 1} 特化</label>${seg('m' + i, 0, 3, r.mastery?.[i] || 0, (v) => (v ? '特化' + v : 'なし'))}</div>`;
        }
      } else html += '<p class="hint">特化は「昇進2・スキルLv7」で設定できます</p>';
    }
    if (op.modules.length) {
      op.modules.forEach((m) => {
        html += `<div class="field"><label>モジュール ${esc(m.type)}「${esc(m.name)}」</label>${seg('mod_' + m.id, 0, 3, r.mods?.[m.id] || 0, (v) => (v ? 'Lv' + v : 'なし'))}</div>`;
      });
      if (r.elite < 2) html += '<p class="hint">モジュールは昇進2から解放されます</p>';
    }
  }
  html += `<div class="data-edit"><button class="btn small ghost" data-editdata>キャラのデータを直す（レア度・職分・タグ・モジュール）</button>
    ${op.edited ? '<span class="small muted">自分で直したデータを使っています</span>' : ''}</div>`;
  html += opCalcHtml(op, r || null);
  html += opDetailHtml(op, r || null);
  openSheet(op.name, html);

  const box = $('#sheetContent');
  box.querySelector('[data-editdata]').onclick = () => openDataEditor(id);
  box.querySelectorAll('[data-seg] button').forEach((b) => (b.onclick = () => {
    const name = b.parentElement.dataset.seg; const v = Number(b.dataset.v);
    if (name === 'own') {
      if (v) roster[id] = roster[id] || defaultEntry(op);
      else if (confirmRemove(id)) delete roster[id];
      else return;
    }
    else {
      const e = roster[id];
      if (name === 'elite') { e.elite = v; e.level = Math.min(e.level, op.maxLevels[v] || 1); }
      else if (name === 'pot') e.pot = v;
      else if (name === 'trust') e.trust = v * 25;
      else if (name === 'skill') e.skill = v;
      else if (name === 'pref') { if (v) e.pref = v; else delete e.pref; }
      else if (name[0] === 'm' && name[1] !== 'o') { e.mastery = e.mastery || []; e.mastery[Number(name.slice(1))] = v; }
      else if (name.startsWith('mod_')) { e.mods = e.mods || {}; e.mods[name.slice(4)] = v; }
    }
    save(KEY.roster, roster); openOpEditor(id); renderRoster();
  }));
  const am = box.querySelector('[data-allmax]');
  if (am) am.onclick = () => {
    const e = roster[id];
    e.elite = maxElite; e.level = op.maxLevels[maxElite] || 1;
    if (op.skills) e.skill = 7;
    save(KEY.roster, roster); openOpEditor(id); renderRoster(); toast(`昇進・レベル${op.skills ? '・スキル' : ''}を最大にしました`);
  };
  box.querySelectorAll('[data-opcalc] button').forEach((b) => (b.onclick = () => {
    const k = b.parentElement.dataset.opcalc; const v = b.dataset.v;
    const per = { ...(calcCfg.per[id] || {}) };
    if (v === 'auto') delete per[k];
    else per[k] = k === 'talent' ? v === '1' : /^\d$/.test(v) ? Number(v) : v;
    if (Object.keys(per).length) calcCfg.per[id] = per; else delete calcCfg.per[id];
    saveCalc(); openOpEditor(id);
  }));
  const lv = $('#lvRange');
  if (lv) {
    const setLv = (n) => {
      const max = Number(lv.max);
      roster[id].level = Math.max(1, Math.min(max, n));
      lv.value = roster[id].level; $('#lvVal').textContent = roster[id].level;
      save(KEY.roster, roster); renderRoster();
    };
    lv.oninput = () => { $('#lvVal').textContent = lv.value; };
    lv.onchange = () => setLv(Number(lv.value));
    box.querySelectorAll('[data-lv]').forEach((b) => (b.onclick = () => {
      const d = b.dataset.lv;
      setLv(d === 'max' ? Number(lv.max) : roster[id].level + Number(d));
    }));
  }
}

// 今のスキルLv・特化での読み込み結果
function currentSkillMech(op, i, state) {
  const sp = op.skillPow?.[i]; if (!sp?.mech) return null;
  const m = state ? (state.elite === 2 && (state.skill || 1) >= 7 ? state.mastery?.[i] || 0 : 0) : sp.mech.length - 1;
  return sp.mech[Math.min(m, sp.mech.length - 1)];
}

// キャラごとの素質・スキル計算
function opCalcHtml(op, state) {
  if (!op.stats) return '';   // wiki から足したキャラは数値データがない（下の opDetailHtml で説明）
  const type = dmgType(op);
  const per = calcCfg.per[op.id] || {};
  const o = optFor(op.id);
  const n = op.skillPow?.length || 0;
  const isOn = (k, v) => v === 'auto' ? per[k] === undefined : k === 'talent' ? per[k] === (v === '1') : per[k] === v;
  const btn = (k, v, label) => `<button data-v="${v}" class="${isOn(k, v) ? 'on' : ''}">${label}</button>`;
  let html = `<h3>素質・スキル込みの計算</h3>
    <div class="row"><span class="small muted">素質</span><div class="seg" data-opcalc="talent">
      ${btn('talent', 'auto', '全体設定')}${btn('talent', '1', '使う')}${btn('talent', '0', '使わない')}</div></div>
    <div class="row"><span class="small muted">スキル</span><div class="seg" data-opcalc="skill">
      ${btn('skill', 'auto', '全体設定')}${btn('skill', 'smart', '優先＋おまかせ')}${btn('skill', 'none', 'なし')}${[...Array(n).keys()].map((i) =>
        skillUnlocked(op, i, state) ? btn('skill', i + 1, `S${i + 1}`) : `<button disabled class="muted">S${i + 1}🔒</button>`).join('')}${btn('skill', 'best', '一番強い')}</div></div>`;
  // スキルなし／各スキル使用時の比較表
  const rows = [[-1, 'スキルなし'], ...[...Array(n).keys()].filter((i) => skillUnlocked(op, i, state)).map((i) => [i, op.skillPow[i]?.name || `S${i + 1}`])];
  const enemies = type === 'arts' ? [[{ res: 0 }, '術耐性0'], [{ res: 30 }, '術耐性30'], [{ res: 60 }, '術耐性60']]
    : [[{ def: 0 }, '防御0'], [{ def: 500 }, '防御500'], [{ def: 1000 }, '防御1000']];
  const TYPE_JA = { phys: '物理', arts: '術', true: '真ダメージ', heal: '回復' };
  const val = (r) => (o.mode === 'avg' ? r.avg : r.dps);
  html += `<table class="calc"><tr><th></th>${type === 'heal' ? '<th>攻撃力</th><th>秒間回復</th>' : enemies.map(([, l]) => `<th>${l}</th>`).join('')}</tr>`;
  let summonRows = [];
  for (const [sk, name] of rows) {
    const opt = { talent: o.talent, skill: sk };
    const rs = enemies.map(([e]) => calcOp(op, state, e, opt, type));
    const r0 = rs[1]; if (!r0) continue;
    const notes = [];
    if (r0.skill?.c) notes.push(`SP${r0.skill.c}${r0.skill.d > 0 ? `・${r0.skill.d}秒` : '・即時'}${{ attack: '（攻撃回復）', hit: '（被撃回復）', passive: '' }[r0.skill.spt] || ''}`);
    if (r0.type !== type) notes.push(`${TYPE_JA[r0.type]}に変化`);
    if (sk >= 0 && r0.avg != null && r0.dps != null) notes.push(`発動中${Math.round(r0.dps)}／平均${Math.round(r0.avg)}`);
    if (r0.targets > 1) notes.push(`対象${r0.targets}体${r0.est ? '（推定）' : ''}→合計${Math.round(val(r0) * r0.targets)}`);
    if (r0.selfHeal > 0.5) notes.push(`自己回復${Math.round(r0.selfHeal)}/秒`);
    if (r0.dot > 0.5) notes.push(`継続ダメージ+${Math.round(r0.dot)}/秒`);
    if (r0.elem) notes.push(`${r0.elem.kind}損傷 蓄積${Math.round(r0.elem.ps)}/秒${r0.elem.ps > 0 ? `・発動まで約${r0.elem.time.toFixed(1)}秒` : ''}${r0.elem.dps ? `（爆発分+${Math.round(r0.elem.dps)}/秒）` : ''}`);
    if (r0.frag) notes.push(`脆弱+${Math.round(r0.frag * 100)}%込み（味方全員に効果）`);
    if (sk >= 0 && r0.skill?.mech?.ammo) notes.push(`${r0.skill.mech.ammo}回で終了→持続約${(r0.skill.d || 0).toFixed(1)}秒`);
    if (sk >= 0 && r0.skill?.mech?.prob) notes.push(`確率${Math.round(r0.skill.mech.prob * 100)}%は期待値`);
    const cells = type === 'heal' ? `<td>${r0.atk}</td><td>${Math.round(r0.hps)}</td>`
      : rs.map((r) => `<td>${Math.round(val(r))}</td>`).join('');
    html += `<tr><th>${esc(name)}${notes.length ? `<div class="muted">${notes.map(esc).join('<br>')}</div>` : ''}</th>${cells}</tr>`;
    if (r0.summons.length && (sk === -1 || r0.skill?.tok)) {
      r0.summons.forEach((sm, j) => summonRows.push(`<tr class="summon"><th>召喚：${esc(sm.name)}${sm.n > 1 ? `×${sm.n}` : ''}
        <div class="muted">${sk >= 0 ? esc(name.split(' ')[0]) + '使用時・' : ''}攻撃${sm.atk} HP${sm.hp}</div></th>${type === 'heal'
        ? '<td colspan="2">—</td>' : rs.map((r) => `<td>${r.summons[j]?.dps != null ? Math.round(r.summons[j].dps) : '—'}</td>`).join('')}</tr>`));
    }
  }
  html += summonRows.join('') + `</table>
  <p class="hint">${o.mode === 'avg' ? 'スキルの数値は「SPが溜まる時間を含めた平均」です（全体設定で発動中に切替）。' : 'スキルの数値は発動中の値です。'}${type === 'heal' ? '回復量は攻撃力×倍率÷攻撃間隔。' : ''}素質は今の育成で解放済みのものだけ${o.talent ? '入れています' : '（今はOFF）'}。条件付きの効果（「HPが50%以下の時」など）も常に発動として計算します。</p>`;
  return html;
}

// 実ステータスと効果（どの役割として判定したか）の表示
const SRC_LABEL = { trait: '特性', talent: '素質', skill: 'スキル', module: 'モジュール' };
function opDetailHtml(op, state) {
  let html = '';
  const st = effStats(op, state);
  if (st) {
    html += `<h3>${state ? '今の実ステータス' : '最大育成時のステータス'}</h3>
      <div class="stats">
        <span>HP<b>${st.hp}</b></span><span>攻撃<b>${st.atk}</b></span><span>防御<b>${st.def}</b></span>
        <span>術耐性<b>${st.res}</b></span><span>COST<b>${st.cost}</b></span><span>ブロック<b>${st.block}</b></span>
        <span>攻撃間隔<b>${st.interval.toFixed(2)}秒</b></span><span>再配置<b>${st.rdp}秒</b></span>
        ${st.range ? `<span>攻撃範囲<b>${st.range.n}マス</b></span>` : ''}
      </div>
      <p class="hint">${state ? `昇進・レベル・潜在・信頼度${state.trust ?? 0}%` : '昇進2最大・潜在6・信頼度100%'}${st.mod ? `・モジュール（${esc(st.mod)}）` : ''}込み。</p>`;
  }
  if (op.pot?.some((p) => p.text)) {
    html += `<details><summary class="small">潜在の効果</summary>${op.pot.map((p, i) =>
      `<div class="small ${state && (state.pot || 1) >= i + 2 ? 'ok-text' : 'muted'}">潜在${i + 2}：${esc(p.text)}</div>`).join('')}</details>`;
  }
  const ec = eliteChanges(op);
  if (ec.some((x) => x.items.length)) {
    html += `<h3>昇進で変わること</h3>${ec.map((x) => {
      const done = !state || state.elite >= x.e;
      return `<div class="effect ${done ? '' : 'locked'}"><b>昇進${x.e}</b>
        <span class="small ${done ? 'ok-text' : 'muted'}">${state ? (done ? '達成' : '🔒未達成') : ''}</span>
        <div class="small">${x.items.map(esc).join('<br>') || '変化なし'}</div></div>`;
    }).join('')}`;
  }
  const groups = groupEffects(op.effects, state);
  if (groups.length) {
    html += `<h3>効果と役割の判定</h3>${groups.map(({ active, next, all }) => {
      const show = active || all[0];
      const on = !!active;
      let h = `<div class="effect ${on ? '' : 'locked'}">
        <div><span class="bd">${SRC_LABEL[show.src] || ''}</span> <b>${esc(show.name)}</b>
          <span class="small ${on ? 'ok-text' : 'muted'}">${on ? '解放済み' + (show.modLv ? `（Lv${show.modLv}）` : '') : '🔒' + esc(lockText(show))}</span></div>
        ${show.roles.length ? `<div class="badges">${show.roles.map((r) => `<span class="bd role">${esc(ROLES[r]?.label || r)}</span>`).join('')}</div>` : ''}
        <div class="small muted">${esc(show.text)}</div>`;
      const mt = show.src === 'skill' ? mechText(currentSkillMech(op, show.skill - 1, state)) : mechText(show.mech);
      if (mt) h += `<div class="small mech">読み取り：${esc(mt)}</div>`;
      if (show.src === 'skill') {
        const ss = skillStrength(op, show.skill - 1, state);
        if (ss) h += `<div class="small">強さ（Lv7＝100%）：<b>${Math.round(ss.now * 100)}%</b>（${ss.label}）${ss.next != null
          ? `　<span class="muted">→ ${ss.nextLabel}で${Math.round(ss.next * 100)}%</span>` : ''}</div>`;
      }
      if (on && next && state) {
        const newRoles = next.roles.filter((r) => !show.roles.includes(r));
        h += `<div class="next small"><span class="warn-text">▲強化（🔒${esc(lockText(next))}）</span>
          ${newRoles.length ? `<span class="muted">役割追加：${newRoles.map((r) => esc(ROLES[r]?.label || r)).join('・')}</span>` : ''}
          <div class="muted">${esc(next.text)}</div></div>`;
      }
      return h + '</div>';
    }).join('')}`;
  } else {
    html += op.src === 'wikiru'
      ? '<p class="hint">このキャラはゲームデータにまだ入っていないため、攻略 wiki から名前・職業・職分・タグだけを取り込んでいます。ステータス・素質・スキルの計算はできず、役割はタグと職分で判定します（ゲームデータに入ると自動で詳しく表示されます）。</p>'
      : '<p class="hint">効果データがまだありません（Actionsでデータを更新すると表示されます）</p>';
  }
  return html;
}

// キャラ選択シート
function openPicker(title, onPick, { ownedOnly = true, allowRemove = false, exclude = [] } = {}) {
  let onlyOwn = ownedOnly;
  const draw = () => {
    const q = ($('#pickQ')?.value || '').trim().toLowerCase();
    const list = OPS.filter((o) => (!onlyOwn || owned(o.id)) && !exclude.includes(o.id) &&
      (!q || o.name.toLowerCase().includes(q) || o.en.toLowerCase().includes(q) || o.subName.includes(q) ||
        PROFESSIONS[o.prof].includes(q) || o.tags.some((t) => t.includes(q))))
      .sort((a, b) => power(b.id) - power(a.id)).slice(0, 150);
    $('#pickList').innerHTML = list.map((o) => opRow(o, { check: false })).join('') || '<li class="empty-msg">該当なし</li>';
  };
  openSheet(title, `
    <input type="search" id="pickQ" placeholder="名前・職業・職分・タグで検索">
    <div class="row">
      <label class="small"><input type="checkbox" id="pickOwn" ${onlyOwn ? 'checked' : ''}> 所持キャラだけ</label>
      ${allowRemove ? '<button class="btn small ghost danger" id="pickRemove">この枠を空ける</button>' : ''}
    </div>
    <ul class="oplist" id="pickList"></ul>`);
  draw();
  $('#pickQ').oninput = draw;
  $('#pickOwn').onchange = (e) => { onlyOwn = e.target.checked; draw(); };
  if (allowRemove) $('#pickRemove').onclick = () => onPick(null);
  $('#pickList').onclick = (e) => { const li = e.target.closest('.op'); if (li) onPick(li.dataset.id); };
}

// ===== 編成 =====
function currentTeam() {
  if (!teams.length) { teams.push({ id: uid(), name: '編成1', slots: Array(12).fill(null), stage: '' }); save(KEY.teams, teams); }
  let t = teams.find((x) => x.id === ui.team);
  if (!t) { t = teams[0]; ui.team = t.id; save(KEY.ui, ui); }
  return t;
}

function stageOptions(selected, withNone) {
  const recent = withNone ? ui.recent.filter((sid) => STAGEMAP[sid]) : [];
  if (withNone && selected?.startsWith('g:') && !recent.includes(selected.slice(2)) && STAGEMAP[selected.slice(2)]) recent.unshift(selected.slice(2));
  return (withNone ? `<option value="">ステージ指定なし</option>` : '') +
    (recent.length ? `<optgroup label="最近見たゲームのステージ">${recent.map((sid) => {
      const s = STAGEMAP[sid]; const v = 'g:' + sid;
      return `<option value="${v}" ${v === selected ? 'selected' : ''}>${esc(s.code)} ${esc(s.name)}</option>`;
    }).join('')}</optgroup>` : '') +
    `<optgroup label="汎用プリセット">${PRESET_STAGES.map((s) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</optgroup>` +
    (stages.length ? `<optgroup label="自分のステージ">${stages.map((s) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</optgroup>` : '');
}

// 編成の計算に使う敵（ステージの代表の敵。なければ目安の敵）と、その敵に求められる役割
const DEFAULT_ENEMY = { n: '防御500・術耐性30の敵', def: 500, res: 30 };
function stageTarget(st) {
  const c = st?.conds?.find((x) => x.target && ENEMIES[x.target] && x.value === 'burst') || st?.conds?.find((x) => x.target && ENEMIES[x.target]);
  return { enemy: c ? ENEMIES[c.target] : DEFAULT_ENEMY, role: c?.value };
}
// 編成の中でそのキャラが使うスキル（計算設定・優先スキル・ステージから）
function teamSkill(id, t) {
  const op = OPMAP[id]; if (!op) return null;
  const state = id === t.support ? null : stateOf(id);
  if (dmgType(op) === 'heal') return hpsInfo(id, state);
  const { enemy, role } = stageTarget(findStage(t.stage));
  return dpsInfo(id, enemy, state, role);
}

let teamUndo = null;          // おまかせで組み直す前の編成 { id, slots }
let stageChanged = null;      // ステージを変えたばかりの編成の id（組み直すか聞く）
function renderTeam() {
  if (!OPS.length) return;
  const t = currentTeam();
  $('#teamSelect').innerHTML = teams.map((x) => `<option value="${x.id}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  $('#teamStage').innerHTML = stageOptions(t.stage, true);

  // 計算・スキルの設定（編成を組む前に決められるよう、枠の上に置く）
  const empty = !t.slots.some(Boolean);
  const open = ui.teamCalcOpen ?? empty;
  const a = calcCfg.all;
  const skName = { smart: '優先＋おまかせ', pref: '優先スキル', best: '一番強い', none: 'スキルなし' }[a.skill] || `S${a.skill}`;
  $('#teamCalc').innerHTML = `<details class="teamcalc" ${open ? 'open' : ''}><summary>計算・スキルの設定 <span class="muted small">（スキル：${skName}・素質${a.talent ? 'ON' : 'OFF'}・${a.mode === 'avg' ? '平均' : '発動中'}）</span></summary>
    ${calcBarHtml()}<p class="hint">ここでの設定で、おまかせ編成の選び方と下のダメージ計算が変わります。優先スキルは「手持ち」でキャラをタップして決めます。</p></details>`;
  $('#teamCalc details').ontoggle = (e) => { ui.teamCalcOpen = e.target.open; save(KEY.ui, ui); };
  bindCalcBar(() => renderTeam(), $('#teamCalc'));

  $('#slots').innerHTML = t.slots.map((id, i) => {
    const op = OPMAP[id];
    if (!op) return `<div class="slot empty" data-i="${i}">＋ ${i + 1}</div>`;
    const r = roster[id];
    const d = teamSkill(id, t); const mk = skillMark(d);
    return `<div class="slot r${op.rarity}" data-i="${i}"><b>${esc(op.name)}</b>
      <span class="muted">${PROFESSIONS[op.prof]}・${esc(op.subName)}</span><br>
      <span class="small">${r ? `昇進${r.elite} Lv${r.level}` : '<span class="ng-text">未所持</span>'}${mk ? ` <span class="skmark" title="${d.why ? WHY_JA[d.why] + 'のでおまかせで切り替え' : d.pref === d.sk ? '優先スキル' : ''}">${mk}</span>` : ''}</span></div>`;
  }).join('');
  const sup = OPMAP[t.support];
  $('#slots').innerHTML += sup
    ? `<div class="slot support r${sup.rarity}" data-i="s"><span class="small warn-text">サポート</span><b>${esc(sup.name)}</b>
       <span class="muted">${PROFESSIONS[sup.prof]}・${esc(sup.subName)}</span></div>`
    : '<div class="slot empty support" data-i="s">＋ サポート</div>';
  $('#slots').querySelectorAll('.slot').forEach((s) => (s.onclick = () => {
    if (s.dataset.i === 's') {
      openPicker('フレンドのサポートユニット（最大育成として計算）', (id) => {
        t.support = id; save(KEY.teams, teams); closeSheet(); renderTeam();
      }, { ownedOnly: false, allowRemove: !!t.support, exclude: t.slots.filter(Boolean) });
      return;
    }
    const i = Number(s.dataset.i);
    openPicker(`${i + 1}枠目に入れるキャラ`, (id) => {
      if (id && t.slots.includes(id)) t.slots[t.slots.indexOf(id)] = null; // 重複は移動扱い
      t.slots[i] = id; save(KEY.teams, teams); closeSheet(); renderTeam();
    }, { allowRemove: !!t.slots[i] });
  }));

  renderAnalysis(t);
}

function renderAnalysis(t) {
  const members = [...t.slots.filter(Boolean), t.support].filter(Boolean).map((id) => OPMAP[id]).filter(Boolean);
  const box = $('#analysis');
  if (!members.length) {
    box.innerHTML = '<p class="empty-msg">枠をタップしてキャラを入れると、足りない役職や役割を表示します</p>' + autoFillBtn(t);
    bindAutoFill(t); return;
  }

  // 職業
  const profCount = Object.fromEntries(PROF_KEYS.map((k) => [k, 0]));
  members.forEach((m) => profCount[m.prof]++);
  const missingProf = PROF_KEYS.filter((k) => !profCount[k]);
  const maxC = Math.max(1, ...Object.values(profCount));
  // COST（サポートは最大育成として計算）
  const costOf = (m) => effStats(m, m.id === t.support ? null : stateOf(m.id))?.cost || 0;
  const costs = members.map(costOf);
  const total = costs.reduce((a, b) => a + b, 0);
  const cheap = members.filter((m) => costOf(m) <= 12).length;
  const costHtml = `<p class="small">COST合計 <b>${total}</b>（平均${(total / members.length).toFixed(1)}）／低コスト（12以下）${cheap}人
    ${!members.some((m) => matchCond(m, { type: 'role', value: 'cost' })) && total / members.length > 15 ? '<br><span class="warn-text">⚠ 重めの編成なのにCOST回復役がいません</span>' : ''}</p>`;
  let html = `<div class="card"><h3>職業（${members.length}/${t.support ? 13 : 12}人${t.support ? '・サポート込み' : ''}）</h3>${costHtml}<div class="bars">${PROF_KEYS.map((k) =>
    `<span>${PROFESSIONS[k]}</span><div class="bar ${profCount[k] ? '' : 'zero'}"><i style="width:${profCount[k] / maxC * 100}%"></i></div><span>${profCount[k]}</span>`).join('')}</div>
    ${missingProf.length ? `<p class="ng-text small">足りない職業：${missingProf.map((k) => PROFESSIONS[k]).join('・')}</p>` : '<p class="ok-text small">8職業すべて入っています</p>'}</div>`;

  // 基本チェック
  const has = (fn) => members.some(fn);
  const warns = [];
  if (!has((m) => m.tags.includes('COST回復'))) warns.push('COST回復役がいません（序盤のコストが苦しくなりがち）');
  if (!has((m) => m.prof === 'MEDIC' || m.tags.includes('治療'))) warns.push('回復役（医療・治療タグ）がいません');
  if (!has((m) => m.prof === 'TANK' || m.tags.includes('防御'))) warns.push('ブロックして耐える役（重装・防御タグ）がいません');
  if (!has((m) => m.pos === '遠距離' && ['SNIPER', 'CASTER'].includes(m.prof))) warns.push('遠距離アタッカー（狙撃・術師）がいません');
  if (!has((m) => m.prof === 'SNIPER')) warns.push('対空できる狙撃がいません（飛行敵に注意）');
  if (!has((m) => m.prof === 'CASTER')) warns.push('術ダメージ役がいません（高防御の敵に注意）');
  html += `<div class="card"><h3>基本チェック</h3>${warns.length
    ? warns.map((w) => `<p class="warn-text small">⚠ ${w}</p>`).join('')
    : '<p class="ok-text small">基本の役割はそろっています</p>'}</div>`;

  // 職分
  const subCount = {};
  members.forEach((m) => { subCount[m.subName] = (subCount[m.subName] || 0) + 1; });
  html += `<div class="card"><h3>職分</h3><div class="tagcloud">${Object.entries(subCount)
    .map(([n, c]) => `<span class="tag ok">${esc(n)}${c > 1 ? '×' + c : ''}</span>`).join('')}</div></div>`;

  // 役割タグ
  const tagSet = new Set(members.flatMap((m) => m.tags));
  html += `<div class="card"><h3>役割タグ</h3><div class="tagcloud">${ALL_TAGS
    .map((tg) => `<span class="tag ${tagSet.has(tg) ? 'ok' : 'ng'}">${esc(tg)}</span>`).join('')}</div>
    <p class="hint">緑＝編成にいる／赤＝いない</p></div>`;

  // ステージ
  const st = findStage(t.stage);
  html += teamDamageCard(members, st, t);
  if (st) html += stageCheckCard(st, members, t);

  html += autoFillBtn(t);
  box.innerHTML = stageChangedHtml(t) + html;

  box.querySelectorAll('.cand.add').forEach((c) => (c.onclick = () => {
    const i = t.slots.indexOf(null);
    if (i < 0) return toast('空き枠がありません');
    t.slots[i] = c.dataset.id; save(KEY.teams, teams); renderTeam(); toast(OPMAP[c.dataset.id].name + ' を追加');
  }));
  bindAutoFill(t);
}

function stageCheckCard(st, members, t) {
  const ids = members.map((m) => m.id);
  const dg = st.danger;
  let html = `<div class="card"><h3>ステージ「${esc(st.name)}」</h3>`;
  if (dg) {
    const low = members.filter((m) => meets(m.id, dg) === false);
    html += `<p class="small">推奨：昇進${dg.elite} Lv${dg.level}　${low.length
      ? `<span class="warn-text">育成不足：${low.map((m) => esc(m.name)).join('、')}</span>` : '<span class="ok-text">全員クリア</span>'}</p>`;
  }
  if (st.rec?.length) {
    html += `<div class="cond"><div class="head"><span>攻略で使われたキャラ</span></div>${st.rec.map((id) => {
      const o = OPMAP[id]; if (!o) return '';
      if (ids.includes(id)) return `<div class="small">✓ ${esc(o.name)} <span class="ok-text">編成中</span></div>`;
      if (owned(id)) return `<div class="small">${esc(o.name)} ${trainBadge(id, dg)} <span class="cand add r${o.rarity}" data-id="${id}">追加</span></div>`;
      const alt = similarOwned(id, ids);
      const inT = similarOwned(id, [], 3).filter((a) => ids.includes(a.id));
      if (!alt.length && inT.length) return `<div class="small">${esc(o.name)} <span class="ng-text">未所持</span> → 代わりの${inT.map((a) => esc(a.name)).join('、')}が<span class="ok-text">編成中</span></div>`;
      return `<div class="small">${esc(o.name)} <span class="ng-text">未所持</span>${alt.length
        ? ` → 代わり：<span class="cands" style="display:inline-flex">${alt.map((a) => `<span class="cand add r${a.rarity}" data-id="${a.id}">${esc(a.name)}</span>`).join('')}</span>` : ''}</div>`;
    }).join('')}</div>`;
  }
  st.conds.forEach((c) => {
    const inTeam = members.filter((m) => matchCond(m, c));
    const cands = OPS.filter((o) => owned(o.id) && !ids.includes(o.id) && matchCond(o, c))
      .sort(byFit(c)).slice(0, 6);
    html += `<div class="cond"><div class="head"><span>${COND_TYPES[c.type]}：${esc(condLabel(c))}</span>
      ${inTeam.length ? `<span class="ok-text">OK（${inTeam.map((m) => esc(m.name)).join('、')}）</span>` : '<span class="ng-text">足りない</span>'}</div>
      ${c.reason ? `<div class="reason">${esc(c.reason)}</div>` : ''}
      ${!inTeam.length ? (cands.length
        ? `<div class="small muted">手持ちの候補（タップで追加）</div><div class="cands">${cands.map((o) => `<span class="cand add r${o.rarity}" data-id="${o.id}">${esc(o.name)}</span>`).join('')}</div>`
        : '<div class="small ng-text">手持ちに該当キャラがいません</div>' + growHtml(c, ids)) : ''}</div>`;
  });
  return html + '</div>';
}

// 編成全体の秒間ダメージ（脆弱は重ならないので編成内の最大値を全員に掛ける）
function teamDamageCard(members, st, t) {
  const { enemy, role } = stageTarget(st);
  const rows = members.map((m) => {
    const state = m.id === t.support ? null : stateOf(m.id);
    const d = dpsInfo(m.id, enemy, state, role);
    // その人の結果から脆弱分を外しておく（あとで編成の最大値を全員に掛ける）
    const frag = d?.frag || 0;
    return { m, v: d ? d.dps / (1 + frag) : 0, frag, skill: d?.skill || '', why: d?.why };
  }).filter((x) => x.v > 0 || x.frag > 0);
  if (!rows.length) return '';
  const frag = Math.max(0, ...rows.map((x) => x.frag));
  const total = rows.reduce((a, x) => a + x.v, 0) * (1 + frag);
  rows.sort((a, b) => b.v - a.v);
  return `<div class="card"><h3>編成の合計秒間ダメージ</h3>
    <p class="small">対象：${esc(enemy.n)}（防御${enemy.def}・術耐性${enemy.res}）</p>
    <p><b style="font-size:1.3rem">${Math.round(total)}</b> <span class="small muted">/秒${frag ? `（脆弱+${Math.round(frag * 100)}%を全員に適用）` : ''}</span></p>
    ${enemy.hp ? `<p class="small muted">全員で攻撃した場合、約${(enemy.hp / Math.max(1, total)).toFixed(1)}秒で倒せる計算（HP${enemy.hp}）</p>` : ''}
    <div class="small">${rows.slice(0, 6).map((x) => `${esc(x.m.name)} ${Math.round(x.v * (1 + frag))}${x.skill ? `（${esc(x.skill.split(' ')[0])}${x.why ? '↻' : ''}）` : ''}`).join('、')}</div>
    <p class="hint">上の計算設定（素質・スキル・平均/発動中・召喚物）どおり。全員が同じ敵を同時に攻撃した場合の目安です。★＝優先スキル、↻＝ステージに合う・ダメージが大きいのでおまかせで切り替えたスキル。</p></div>`;
}

function autoFillBtn(t) {
  const hasEmpty = t.slots.includes(null); const hasAny = t.slots.some(Boolean);
  const undo = teamUndo?.id === t.id;
  return `<div class="autofill">${hasEmpty ? '<button class="btn ghost" id="autoFill">空き枠をおまかせで埋める</button>' : ''}
    ${hasAny ? '<button class="btn ghost" id="autoRebuild">おまかせで組み直す（空きがなくても入れ替え）</button>' : ''}
    ${undo ? '<button class="btn small ghost" id="autoUndo">組み直す前に戻す</button>' : ''}</div>
    <p class="hint">ステージ条件 → 足りない職業 → 育成度の高い順に入れます（上の計算設定・優先スキルで強さを比べます）。組み直しても編成は消えず、メンバーだけ入れ替わります</p>`;
}
const stageChangedHtml = (t) => stageChanged === t.id && t.slots.some(Boolean)
  ? `<div class="card notice"><b>ステージを変えました</b><p class="small">今のメンバーのまま使うか、新しいステージに合わせておまかせで組み直せます。</p>
      <div class="row"><button class="btn" data-rebuild>おまかせで組み直す</button><button class="btn ghost" data-keep>このまま使う</button></div></div>` : '';
// おまかせ編成。fresh = true なら今のメンバーを外してから組む（サポートはそのまま）
function autoBuild(t, fresh) {
  if (fresh) { teamUndo = { id: t.id, slots: [...t.slots] }; t.slots = Array(t.slots.length || 12).fill(null); }
  const put = (id) => { const i = t.slots.indexOf(null); if (i >= 0 && id && !t.slots.includes(id) && id !== t.support) t.slots[i] = id; };
  const best = (fn, c) => OPS.filter((o) => owned(o.id) && !t.slots.includes(o.id) && o.id !== t.support && fn(o)).sort(byFit(c))[0]?.id;
  const st = findStage(t.stage);
  st?.rec?.forEach((id) => put(owned(id) ? id : similarOwned(id, t.slots.filter(Boolean), 1)[0]?.id));
  st?.conds.forEach((c) => {
    if (!t.slots.some((id) => matchCond(OPMAP[id], c))) put(best((o) => matchCond(o, c), c));
  });
  PROF_KEYS.forEach((k) => { if (!t.slots.some((id) => OPMAP[id]?.prof === k)) put(best((o) => o.prof === k)); });
  for (let guard = 0; guard < 12 && t.slots.includes(null); guard++) { const id = best(() => true); if (!id) break; put(id); }
  stageChanged = null;
  save(KEY.teams, teams); renderTeam();
  if (fresh) {
    const before = new Set(teamUndo.slots.filter(Boolean));
    const n = t.slots.filter((id) => id && !before.has(id)).length;
    toast(n ? `${n}人を入れ替えました` : '今のメンバーが一番合っています');
  }
}
function bindAutoFill(t) {
  const on = (sel, fn) => { const b = $('#analysis').querySelector(sel); if (b) b.onclick = fn; };
  on('#autoFill', () => autoBuild(t, false));
  on('#autoRebuild', () => autoBuild(t, true));
  on('[data-rebuild]', () => autoBuild(t, true));
  on('[data-keep]', () => { stageChanged = null; renderTeam(); });
  on('#autoUndo', () => { t.slots = teamUndo.slots; teamUndo = null; save(KEY.teams, teams); renderTeam(); toast('元に戻しました'); });
}

$('#teamSelect').onchange = (e) => { ui.team = e.target.value; save(KEY.ui, ui); renderTeam(); };
$('#teamStage').onchange = (e) => { const t = currentTeam(); t.stage = e.target.value; stageChanged = t.id; save(KEY.teams, teams); renderTeam(); };
$('#teamNew').onclick = () => {
  const t = { id: uid(), name: `編成${teams.length + 1}`, slots: Array(12).fill(null), stage: '' };
  teams.push(t); ui.team = t.id; save(KEY.teams, teams); save(KEY.ui, ui); renderTeam();
};
$('#teamRename').onclick = () => {
  const t = currentTeam(); const n = prompt('編成の名前', t.name);
  if (n) { t.name = n.trim() || t.name; save(KEY.teams, teams); renderTeam(); }
};
$('#teamDelete').onclick = () => {
  const t = currentTeam();
  if (!confirm(`「${t.name}」を削除しますか？`)) return;
  teams = teams.filter((x) => x !== t); ui.team = null; save(KEY.teams, teams); renderTeam();
};

// ===== ステージ =====
function renderStage() {
  if (!OPS.length) return;
  if (!findStage(ui.stage)) ui.stage = PRESET_STAGES[0].id;
  $('#stageSelect').innerHTML = stageOptions(ui.stage, false);
  const st = findStage(ui.stage);
  const preset = st.id.startsWith('p_');
  $('#stageEdit').textContent = preset ? 'コピーして編集' : '編集';

  let html = st.memo ? `<p class="small">${esc(st.memo)}</p>` : '';
  html += '<div class="card"><h3>条件ごとの手持ちキャラ</h3>';
  if (!st.conds.length) html += '<p class="muted small">条件がありません。「編集」から追加できます。</p>';
  st.conds.forEach((c) => {
    const all = OPS.filter((o) => matchCond(o, c));
    const mine = all.filter((o) => owned(o.id)).sort(byFit(c));
    const notMine = all.filter((o) => !owned(o.id)).sort((a, b) => b.rarity - a.rarity).slice(0, 6);
    html += `<div class="cond"><div class="head"><span>${COND_TYPES[c.type]}：${esc(condLabel(c))}</span>
      <span class="${mine.length ? 'ok-text' : 'ng-text'}">${mine.length ? `所持 ${mine.length}人` : '持っていない'}</span></div>
      ${mine.length ? `<div class="cands">${mine.slice(0, 10).map((o) => {
        const r = roster[o.id]; return `<span class="cand r${o.rarity}">${esc(o.name)} <span class="muted">昇${r.elite}</span></span>`;
      }).join('')}${mine.length > 10 ? `<span class="muted small">ほか${mine.length - 10}人</span>` : ''}</div>`
      : notMine.length ? `<div class="small muted">未所持の該当キャラ：${notMine.map((o) => esc(o.name)).join('、')}</div>` : ''}</div>`;
  });
  html += '</div>';

  if (st.rec?.length) {
    html += `<div class="card"><h3>おすすめキャラ</h3><div class="cands">${st.rec.map((id) => {
      const o = OPMAP[id]; if (!o) return '';
      if (owned(id)) return `<span class="cand r${o.rarity}">${esc(o.name)} <span class="ok-text">✓所持</span></span>`;
      const alt = similarOwned(id);
      return `<span class="cand r${o.rarity}">${esc(o.name)} <span class="ng-text">未所持</span>${alt.length ? ` → 代わり：${alt.map((a) => esc(a.name)).join('、')}` : ''}</span>`;
    }).join('')}</div></div>`;
  }
  html += '<button class="btn" id="stageToTeam">このステージで新しく編成する</button>';
  if (!preset) html += '<button class="btn ghost danger" id="stageDelete">このステージを削除</button>';
  $('#stageView').innerHTML = html;

  $('#stageToTeam').onclick = () => {
    const t = { id: uid(), name: st.name, slots: Array(12).fill(null), stage: st.id };
    teams.push(t); ui.team = t.id; save(KEY.teams, teams); save(KEY.ui, ui); switchTab('team');
  };
  const del = $('#stageDelete');
  if (del) del.onclick = () => {
    if (!confirm(`「${st.name}」を削除しますか？`)) return;
    stages = stages.filter((s) => s.id !== st.id); ui.stage = PRESET_STAGES[0].id;
    save(KEY.stages, stages); save(KEY.ui, ui); renderStage();
  };
}
$('#stageSelect').onchange = (e) => { ui.stage = e.target.value; save(KEY.ui, ui); renderStage(); };
$('#stageNew').onclick = () => openStageEditor({ id: '', name: '', memo: '', conds: [], rec: [] });
$('#stageEdit').onclick = () => {
  const st = findStage(ui.stage);
  const draft = structuredClone(st);
  if (st.id.startsWith('p_')) { draft.id = ''; draft.name = st.name + '（コピー）'; }
  openStageEditor(draft);
};

function openStageEditor(draft) {
  const valueOptions = (type) => {
    if (type === 'prof') return PROF_KEYS.map((k) => `<option value="${k}">${PROFESSIONS[k]}</option>`).join('');
    if (type === 'sub') return SUBS.map((s) => `<option value="${s.id}">${PROFESSIONS[s.prof]}／${esc(s.name)}</option>`).join('');
    if (type === 'tag') return ALL_TAGS.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    return ['近距離', '遠距離'].map((p) => `<option>${p}</option>`).join('');
  };
  openSheet(draft.id ? 'ステージを編集' : '新しいステージ', `
    <div class="field"><label>名前（例：危機契約○○、統合戦略の○○）</label><input type="text" id="stName" value="${esc(draft.name)}"></div>
    <div class="field"><label>メモ</label><textarea id="stMemo">${esc(draft.memo)}</textarea></div>
    <div class="field"><label>必要な条件</label>
      <div class="tagcloud" id="stConds">${draft.conds.map((c, i) => `<span class="tag ok" data-i="${i}">${COND_TYPES[c.type]}：${esc(condLabel(c))} ✕</span>`).join('') || '<span class="muted small">まだありません</span>'}</div>
      <div class="row"><select id="stType">${Object.entries(COND_TYPES).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select>
        <select id="stValue" style="flex:1">${valueOptions('prof')}</select>
        <button class="btn small" id="stAddCond">追加</button></div></div>
    <div class="field"><label>おすすめキャラ（攻略で活躍するキャラを登録）</label>
      <div class="tagcloud" id="stRec">${draft.rec.map((id, i) => OPMAP[id] ? `<span class="tag" data-i="${i}">${esc(OPMAP[id].name)} ✕</span>` : '').join('') || '<span class="muted small">まだありません</span>'}</div>
      <button class="btn small ghost" id="stAddRec">＋キャラを追加</button></div>
    <button class="btn" id="stSave">保存</button>`);

  const sync = () => { draft.name = $('#stName').value; draft.memo = $('#stMemo').value; };
  $('#stType').onchange = (e) => { $('#stValue').innerHTML = valueOptions(e.target.value); };
  $('#stAddCond').onclick = () => {
    sync();
    const c = { type: $('#stType').value, value: $('#stValue').value };
    if (!draft.conds.some((x) => x.type === c.type && x.value === c.value)) draft.conds.push(c);
    openStageEditor(draft);
  };
  $('#stConds').onclick = (e) => { const i = e.target.dataset.i; if (i != null) { sync(); draft.conds.splice(i, 1); openStageEditor(draft); } };
  $('#stRec').onclick = (e) => { const i = e.target.dataset.i; if (i != null) { sync(); draft.rec.splice(i, 1); openStageEditor(draft); } };
  $('#stAddRec').onclick = () => {
    sync();
    openPicker('おすすめキャラを追加', (id) => { if (id) draft.rec.push(id); openStageEditor(draft); },
      { ownedOnly: false, exclude: draft.rec });
  };
  $('#stSave').onclick = () => {
    sync();
    if (!draft.name.trim()) return toast('名前を入れてください');
    if (draft.id) stages = stages.map((s) => (s.id === draft.id ? draft : s));
    else { draft.id = 's_' + uid(); stages.push(draft); }
    ui.stage = draft.id; save(KEY.stages, stages); save(KEY.ui, ui);
    closeSheet(); renderStage(); toast('保存しました');
  };
}

// ===== ゲームのステージ =====
document.querySelectorAll('#stageMode button').forEach((b) => (b.onclick = () => {
  ui.stageMode = b.dataset.mode; save(KEY.ui, ui); applyStageMode();
}));
function applyStageMode() {
  const game = (ui.stageMode || 'game') === 'game';
  document.querySelectorAll('#stageMode button').forEach((b) => b.classList.toggle('on', (b.dataset.mode === 'game') === game));
  $('#stageGame').hidden = !game; $('#stageCustom').hidden = game;
  if (game) renderGameStages();
}

async function loadStages() {
  try {
    const [s, e] = await Promise.all([fetchJson('data/stages.json'), fetchJson('data/enemies.json')]);
    STAGES = s.stages; ENEMIES = e;
    STAGEMAP = Object.fromEntries(STAGES.map((x) => [x.id, x]));
    // ストーリー（easy_）・アドバース（tough_）で敵データが取れなかったステージは、同じ番号の通常ステージの敵構成を使う
    for (const x of STAGES) {
      const m = /^(easy|tough)_(.+)$/.exec(x.id);
      const base = m && STAGEMAP['main_' + m[2]];
      if (!x.enemies && base?.enemies) Object.assign(x, { enemies: base.enemies, hole: base.hole, borrowed: base.code });
    }
  } catch { STAGES = []; }
  renderGameStages(); renderTeam();
}

const TYPE_LABEL = { MAIN: 'メイン', SUB: 'サブ', ACTIVITY: 'イベント', SPECIAL_STORY: '特別', CAMPAIGN: '殲滅', DAILY: '物資' };
const MODE_LABEL = { easy: 'ストーリー', tough: 'アドバース' };
const modeOf = (s) => MODE_LABEL[s.id.split('_')[0]] || '';
const typeText = (s) => (TYPE_LABEL[s.type] || '') + (modeOf(s) ? `（${modeOf(s)}）` : '');
// 検索の並び：番号が完全に一致 → 番号の先頭が一致 → それ以外。同じなら通常 → ストーリー・アドバース
function stageScore(s, q) {
  const c = s.code.toLowerCase();
  const hit = c === q ? 0 : c.startsWith(q) ? 1 : c.includes(q) ? 2 : 3;
  return hit * 2 + (modeOf(s) ? 1 : 0);
}

function renderGameStages() {
  if (STAGES === null) { $('#gsResults').innerHTML = '<li class="muted">読み込み中…</li>'; return; }
  if (!STAGES.length) {
    $('#gsResults').innerHTML = '';
    $('#gsView').innerHTML = '<p class="empty-msg">ステージデータがまだありません。<br>GitHubのActionsタブで「キャラデータ自動更新」をRun workflowすると使えるようになります。</p>';
    return;
  }
  const q = $('#gsSearch').value.trim().toLowerCase();
  const list = q
    ? STAGES.filter((s) => s.code.toLowerCase().includes(q) || s.name.includes(q) || String(s.zone).includes(q))
      .map((s, i) => [stageScore(s, q), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]).slice(0, 40)
    : ui.recent.map((id) => STAGEMAP[id]).filter(Boolean);
  $('#gsResults').innerHTML = (!q && list.length ? '<li class="muted" style="cursor:default;background:none">最近見たステージ</li>' : '') +
    list.map((s) => `<li data-id="${s.id}" class="${s.id === ui.gstage ? 'on' : ''}"><b>${esc(s.code)}</b>${esc(s.name)}
      <div class="muted">${typeText(s)}・${esc(s.zone)}${s.danger ? '・推奨 ' + esc(s.danger) : ''}</div></li>`).join('') +
    (q && !list.length ? '<li class="muted">見つかりません</li>' : '');
  if (ui.gstage && STAGEMAP[ui.gstage]) renderGameStage(ui.gstage);
  else $('#gsView').innerHTML = q ? '' : '<p class="empty-msg">ステージ番号や名前で検索してください</p>';
}
$('#gsSearch').addEventListener('input', renderGameStages);
$('#gsResults').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]'); if (!li) return;
  ui.gstage = li.dataset.id;
  ui.recent = [li.dataset.id, ...ui.recent.filter((x) => x !== li.dataset.id)].slice(0, 10);
  save(KEY.ui, ui); $('#gsSearch').value = ''; renderGameStages();
  $('#gsView').scrollIntoView({ behavior: 'smooth' });
});

function noteOf(sid) { return (notes[sid] = notes[sid] || { memo: '', videos: [], rec: [] }); }
function saveNotes() { save(KEY.notes, notes); }

function renderGameStage(sid) {
  const s = STAGEMAP[sid]; const an = stageAnalysis(sid); const n = noteOf(sid);
  const dg = parseDanger(s.danger);
  const q = encodeURIComponent(`アークナイツ ${s.code} ${s.name}`);
  let html = `<div class="stage-head"><h2>${esc(s.code)} ${esc(s.name)}</h2>
    <p class="small muted">${typeText(s)}・${esc(s.zone)}${s.ap ? `・理性${s.ap}` : ''}<br>
    ${s.borrowed ? `<span class="warn-text">敵の構成は通常の ${esc(s.borrowed)} のものです（${modeOf(s)}は敵の強さが違います）</span><br>` : ''}
    推奨：${dg ? `<b>昇進${dg.elite} Lv${dg.level}</b>` : esc(s.danger || '不明')}</p>
    ${an?.feats.length ? `<div class="tagcloud">${an.feats.map((f) => `<span class="tag">${esc(f)}</span>`).join('')}</div>` : ''}</div>`;

  // 攻略動画
  html += `<div class="card"><h3>攻略動画・攻略情報</h3><div class="links">
      <a href="https://www.youtube.com/results?search_query=${q}+%E6%94%BB%E7%95%A5" target="_blank" rel="noopener">▶ YouTubeで攻略動画を探す</a>
      <a href="https://www.youtube.com/results?search_query=${q}+%E4%BD%8E%E3%83%AC%E3%82%A2" target="_blank" rel="noopener">▶ 低レア攻略を探す</a></div>
    ${n.videos.map((v, i) => `<div class="small"><a href="${esc(v)}" target="_blank" rel="noopener">参考動画${i + 1}</a> <button class="btn small ghost danger" data-delvideo="${i}">削除</button></div>`).join('')}
    <div class="row"><input type="text" id="videoUrl" placeholder="参考にした動画のURLを保存" style="flex:1"><button class="btn small" id="addVideo">保存</button></div></div>`;

  // 攻略で使われたキャラ
  html += `<div class="card"><h3>攻略で使われたキャラ</h3>`;
  if (!n.rec.length) html += '<p class="muted small">動画で使われていたキャラを登録すると、手持ちにいるか・いなければ代わりのキャラを表示します。</p>';
  html += n.rec.map((id, i) => {
    const o = OPMAP[id]; if (!o) return '';
    let line = `<div class="rec"><div><b>${esc(o.name)}</b> ${stars(o.rarity)} <span class="muted small">${esc(o.subName)}</span>　${trainBadge(id, dg)}
      <button class="btn small ghost" data-delrec="${i}" style="float:right">✕</button></div>`;
    if (!owned(id)) {
      const alt = similarOwned(id);
      line += `<div class="alt">代わり：${alt.length ? alt.map((a) => `${esc(a.name)}（${esc(a.subName)}・${trainBadge(a.id, dg)}）`).join('、') : '近い性能の手持ちがいません'}</div>`;
    } else if (meets(id, dg) === false) line += '<div class="alt warn-text">推奨レベルまで育てると安定します</div>';
    return line + '</div>';
  }).join('');
  html += `<button class="btn small ghost" id="addRec">＋キャラを追加</button>
    <details><summary class="small">名前でまとめて入力</summary>
      <textarea id="bulkNames" placeholder="例：エクシア、シャイニング、サリア（改行や読点で区切る）"></textarea>
      <button class="btn small" id="bulkAdd">まとめて追加</button></details></div>`;

  html += calcBarHtml();
  // 必要な役割
  html += `<div class="card"><h3>必要な役割（敵の構成から自動判定）</h3>`;
  (an?.conds || []).forEach((c) => {
    const mine = OPS.filter((o) => owned(o.id) && matchCond(o, c)).sort(byFit(c));
    html += `<div class="cond"><div class="head"><span>${esc(condLabel(c))}</span>
      <span class="${mine.length ? 'ok-text' : 'ng-text'}">${mine.length ? `所持 ${mine.length}人` : '持っていない'}</span></div>
      <div class="reason">${esc(c.reason)}</div>
      ${c.target && ENEMIES[c.target] ? `<div class="reason">ダメージは「${esc(ENEMIES[c.target].n)}」（防御${ENEMIES[c.target].def}・術耐性${ENEMIES[c.target].res}）への秒間ダメージ（素質・スキルは上の計算設定どおり。↻＝ステージに合うので優先スキルから切り替え）</div>` : ''}
      ${mine.length ? `<div class="cands">${mine.slice(0, 6).map((o) => {
        const lab = c.target ? dpsLabel(o.id, ENEMIES[c.target], c.value) : c.value === 'heal' ? ` <span class="muted">回復${Math.round(hpsOf(o.id))}/秒</span>` : '';
        return `<span class="cand r${o.rarity}">${esc(o.name)} ${trainBadge(o.id, dg)}${lab}</span>`;
      }).join('')}</div>`
        : `<div class="small muted">例：${OPS.filter((o) => matchCond(o, c, null)).slice(0, 5).map((o) => esc(o.name)).join('、')}</div>`}
      ${growHtml(c, mine.map((o) => o.id))}</div>`;
  });
  if (!s.enemies) html += '<p class="small muted">このステージの敵データは取得できませんでした（基本の役割のみ表示）</p>';
  html += '</div>';

  // 敵一覧
  if (an?.list.length) {
    html += `<div class="card"><details><summary>出現する敵（${an.total}体）</summary>${an.list.map((e) => `<div class="enemy">
      <span>${esc(e.n)} ×${e.c}</span><span class="badges">
      ${e.k === 'B' ? '<span class="bd boss">ボス</span>' : e.k === 'E' ? '<span class="bd boss">エリート</span>' : ''}
      ${e.fly ? '<span class="bd fly">飛行</span>' : ''}${e.def >= 700 ? `<span class="bd def">防御${e.def}</span>` : ''}
      ${e.res >= 50 ? `<span class="bd res">術耐性${e.res}</span>` : ''}${e.mag ? '<span class="bd res">術攻撃</span>' : ''}${e.rng ? '<span class="bd">遠距離</span>' : ''}
      ${(e.ab || []).map((a) => `<span class="bd boss">${esc(ABIL_LABEL[a] || a)}</span>`).join('')}</span></div>
      ${e.abt ? `<div class="reason">${esc(e.abt)}</div>` : ''}${bestVs(e)}`).join('')}</details></div>`;
  }

  html += `<div class="card"><h3>メモ</h3><textarea id="stageMemo" placeholder="配置のコツ、動画のポイントなど">${esc(n.memo)}</textarea></div>
    <button class="btn" id="gsToTeam">このステージで編成する</button>`;
  $('#gsView').innerHTML = html;
  bindCalcBar(() => renderGameStage(sid), $('#gsView'));

  const re = () => { saveNotes(); renderGameStage(sid); };
  $('#addVideo').onclick = () => {
    const v = $('#videoUrl').value.trim();
    if (!/^https?:\/\//.test(v)) return toast('URLを入れてください');
    n.videos.push(v); re();
  };
  $('#gsView').querySelectorAll('[data-delvideo]').forEach((b) => (b.onclick = () => { n.videos.splice(b.dataset.delvideo, 1); re(); }));
  $('#gsView').querySelectorAll('[data-delrec]').forEach((b) => (b.onclick = () => { n.rec.splice(b.dataset.delrec, 1); re(); }));
  $('#addRec').onclick = () => openPicker('攻略で使われたキャラ', (id) => { if (id) n.rec.push(id); closeSheet(); re(); }, { ownedOnly: false, exclude: n.rec });
  $('#bulkAdd').onclick = () => {
    const { found, missing } = matchNames($('#bulkNames').value);
    found.forEach((id) => { if (!n.rec.includes(id)) n.rec.push(id); });
    re(); toast(missing.length ? `見つからない名前：${missing.join('、')}` : `${found.length}人追加しました`);
  };
  $('#stageMemo').onchange = (e) => { n.memo = e.target.value; saveNotes(); };
  $('#gsToTeam').onclick = () => {
    const t = { id: uid(), name: `${s.code} ${s.name}`, slots: Array(12).fill(null), stage: 'g:' + sid };
    teams.push(t); ui.team = t.id; save(KEY.teams, teams); save(KEY.ui, ui); switchTab('team');
  };
}

// その敵に一番ダメージを出せる手持ち
function bestVs(e) {
  const list = OPS.filter((o) => owned(o.id)).map((o) => ({ o, d: dpsInfo(o.id, e) })).filter((x) => x.d)
    .sort((a, b) => b.d.dps - a.d.dps).slice(0, 3);
  if (!list.length) return '';
  const hp = e.hp ? `（HP${e.hp}）` : '';
  return `<div class="small muted">よく通る手持ち${hp}：${list.map((x) => `${esc(x.o.name)} 秒間${Math.round(x.d.dps)}${x.d.skill ? '（' + esc(x.d.skill.split(' ')[0]) + '）' : ''}`).join('、')}</div>`;
}

// まとめての計算設定バー（全員に適用。キャラごとの設定は編集画面で上書き）
function calcBarHtml() {
  const a = calcCfg.all;
  const sk = [['smart', '優先＋おまかせ'], ['pref', '優先スキル'], ['best', '一番強い'], ['none', '使わない'], [1, 'S1'], [2, 'S2'], [3, 'S3']];
  const skHint = { smart: '手持ちで決めた優先スキルで計算。ほかのスキルの方がステージの役割に合う・ダメージが15%以上大きいときはそちら（↻）。決めていないキャラは一番強いスキル',
    pref: '手持ちで決めた優先スキルで計算（決めていないキャラは一番強いスキル）', best: '覚えているスキルの中で一番強いもの', none: 'スキルを使わない通常攻撃だけ' }[a.skill] || '全員そのスキル番号で計算（ないキャラは通常攻撃）';
  const nPer = Object.keys(calcCfg.per).length;
  return `<div class="card calcbar"><div class="small"><b>ダメージ計算（全員まとめて）</b></div>
    <div class="row"><span class="small muted">素質</span><div class="seg" data-calc="talent">
      <button data-v="1" class="${a.talent ? 'on' : ''}">ON</button><button data-v="0" class="${a.talent ? '' : 'on'}">OFF</button></div></div>
    <div class="row"><span class="small muted">スキル</span><div class="seg" data-calc="skill">${sk.map(([v, l]) =>
      `<button data-v="${v}" class="${a.skill === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <p class="hint">${skHint}</p>
    <div class="row"><span class="small muted">数値</span><div class="seg" data-calc="mode">
      <button data-v="avg" class="${a.mode === 'avg' ? 'on' : ''}">SP込みの平均</button><button data-v="active" class="${a.mode === 'active' ? 'on' : ''}">スキル発動中</button></div></div>
    <div class="row"><span class="small muted">召喚物</span><div class="seg" data-calc="summon">
      <button data-v="1" class="${a.summon ? 'on' : ''}">含める</button><button data-v="0" class="${a.summon ? '' : 'on'}">含めない</button></div></div>
    ${nPer ? `<p class="hint">個別設定しているキャラ：${nPer}人 <button class="btn small ghost" data-calc-reset>個別設定を解除</button></p>` : ''}</div>`;
}
function bindCalcBar(rerender, root = document) {
  root.querySelectorAll('[data-calc] button').forEach((b) => (b.onclick = () => {
    const k = b.parentElement.dataset.calc; const v = b.dataset.v;
    calcCfg.all[k] = k === 'talent' || k === 'summon' ? v === '1' : /^\d$/.test(v) ? Number(v) : v;
    saveCalc(); rerender();
  }));
  const r = root.querySelector('[data-calc-reset]');
  if (r) r.onclick = () => { calcCfg.per = {}; saveCalc(); rerender(); };
}

// 名前のリスト → キャラID（表記ゆれを少し吸収）
function matchNames(text) {
  const norm = (s) => s.toLowerCase().replace(/[\s・･\-ー]/g, '')
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  const found = []; const missing = [];
  text.split(/[、,，\n\/／]+/).map((x) => x.trim()).filter(Boolean).forEach((w) => {
    const k = norm(w);
    let hit = OPS.find((o) => norm(o.name) === k || norm(o.en) === k);
    if (!hit) { const c = OPS.filter((o) => norm(o.name).includes(k)); if (c.length === 1) hit = c[0]; }
    if (hit) found.push(hit.id); else missing.push(w);
  });
  return { found, missing };
}

// ===== 設定 =====
$('#reloadData').onclick = async () => { toast('取得中…'); await loadData(true); toast('更新しました'); };
$('#trustAll').onclick = () => {
  if (!confirm('所持キャラ全員の信頼度を200%にしますか？')) return;
  Object.values(roster).forEach((r) => (r.trust = 200)); save(KEY.roster, roster); renderAll(); toast('信頼度を200%にしました');
};
$('#clearNew').onclick = () => { newIds = []; save(KEY.newIds, newIds); renderBanner(); renderRoster(); toast('NEW表示を消しました'); };

const backup = () => JSON.stringify({ app: 'ark-helper', version: 3, exportedAt: new Date().toISOString(), roster, teams, stages, notes, edits });
$('#exportBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([backup()], { type: 'application/json' }));
  a.download = `ark-helper-${new Date().toISOString().slice(0, 10)}.json`; a.click();
};
$('#copyBtn').onclick = async () => {
  try { await navigator.clipboard.writeText(backup()); toast('コピーしました'); }
  catch { $('#importText').value = backup(); toast('下の欄に出したのでコピーしてください'); }
};
function importData(text) {
  try {
    const d = JSON.parse(text);
    if (d.app !== 'ark-helper') throw new Error();
    if (!confirm('今のデータを上書きして読み込みますか？')) return;
    roster = d.roster || {}; teams = d.teams || []; stages = d.stages || []; notes = d.notes || {}; edits = d.edits || {};
    save(KEY.roster, roster); save(KEY.teams, teams); save(KEY.stages, stages); saveNotes(); save(KEY.edits, edits);
    if (DATA) setData(DATA);
    renderAll(); toast('読み込みました');
  } catch { toast('読み込めないデータです'); }
}
$('#importFile').onchange = async (e) => { const f = e.target.files[0]; if (f) importData(await f.text()); e.target.value = ''; };
$('#importTextBtn').onclick = () => importData($('#importText').value);
$('#resetBtn').onclick = () => {
  if (!confirm('手持ち・編成・ステージ・自分で直したキャラのデータをすべて消します。よろしいですか？')) return;
  roster = {}; teams = []; stages = []; notes = {}; edits = {};
  save(KEY.roster, roster); save(KEY.teams, teams); save(KEY.stages, stages); saveNotes(); save(KEY.edits, edits);
  if (DATA) setData(DATA);
  renderAll(); toast('消去しました');
};

// ===== 起動 =====
const cached = load(KEY.data, null);
if (cached) setData(cached); // まずキャッシュで即表示
applyStageMode();
loadData().then(loadStages);
