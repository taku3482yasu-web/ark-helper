import { buildOperators, PROFESSIONS, DATA_BASE } from './transform.js';
import { ROLES, analyzeStage, parseDanger } from './stages.js';

// ===== 保存まわり =====
const KEY = {
  data: 'akh_data', roster: 'akh_roster', teams: 'akh_teams', stages: 'akh_stages',
  known: 'akh_known', newIds: 'akh_new', ui: 'akh_ui', notes: 'akh_stageNotes', edits: 'akh_opEdits',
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
      if (o.pos === t.pos) s += 10;
      return { o, s, score: s + Math.min(power(o.id), 3000) / 40 };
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

function matchCond(op, c) {
  if (!op) return false;
  if (c.type === 'prof') return op.prof === c.value;
  if (c.type === 'sub') return op.sub === c.value;
  if (c.type === 'tag') return op.tags.includes(c.value);
  if (c.type === 'pos') return op.pos === c.value;
  if (c.type === 'role') return !!ROLES[c.value]?.test(op);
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
        const [ct, ue] = await Promise.all([
          fetchJson(DATA_BASE + 'character_table.json'),
          fetchJson(DATA_BASE + 'uniequip_table.json').catch(() => ({})),
        ]);
        data = buildOperators(ct, ue);
      } catch { data = cached; }
    }
  }
  if (!data) {
    $('#dataInfo').textContent = 'データを取得できませんでした';
    $('#rosterList').innerHTML = '<li class="empty-msg">キャラデータを読み込めませんでした。<br>通信状態を確認して、設定タブから再取得してください。</li>';
    return;
  }
  data.fetchedAt = data.fetchedAt || Date.now();
  save(KEY.data, data);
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
  return { elite: 0, level: 1, pot: 1, skill: 1, mastery: Array(op?.skills || 0).fill(0), mods: {} };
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
    for (const [k, v] of Object.entries(next)) {
      const same = JSON.stringify(v) === JSON.stringify(base[k]);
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
      <div class="field"><label>潜在</label>${seg('pot', 1, 6, r.pot)}</div>`;
    if (op.skills) {
      html += `<div class="field"><label>スキルレベル</label>${seg('skill', 1, 7, r.skill)}</div>`;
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
      else if (name === 'skill') e.skill = v;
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

function renderTeam() {
  if (!OPS.length) return;
  const t = currentTeam();
  $('#teamSelect').innerHTML = teams.map((x) => `<option value="${x.id}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  $('#teamStage').innerHTML = stageOptions(t.stage, true);

  $('#slots').innerHTML = t.slots.map((id, i) => {
    const op = OPMAP[id];
    if (!op) return `<div class="slot empty" data-i="${i}">＋ ${i + 1}</div>`;
    const r = roster[id];
    return `<div class="slot r${op.rarity}" data-i="${i}"><b>${esc(op.name)}</b>
      <span class="muted">${PROFESSIONS[op.prof]}・${esc(op.subName)}</span><br>
      <span class="small">${r ? `昇進${r.elite} Lv${r.level}` : '<span class="ng-text">未所持</span>'}</span></div>`;
  }).join('');
  $('#slots').querySelectorAll('.slot').forEach((s) => (s.onclick = () => {
    const i = Number(s.dataset.i);
    openPicker(`${i + 1}枠目に入れるキャラ`, (id) => {
      if (id && t.slots.includes(id)) t.slots[t.slots.indexOf(id)] = null; // 重複は移動扱い
      t.slots[i] = id; save(KEY.teams, teams); closeSheet(); renderTeam();
    }, { allowRemove: !!t.slots[i] });
  }));

  renderAnalysis(t);
}

function renderAnalysis(t) {
  const members = t.slots.filter(Boolean).map((id) => OPMAP[id]).filter(Boolean);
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
  let html = `<div class="card"><h3>職業（${members.length}/12人）</h3><div class="bars">${PROF_KEYS.map((k) =>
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
  if (st) html += stageCheckCard(st, members, t);

  html += autoFillBtn(t);
  box.innerHTML = html;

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
      .sort((a, b) => power(b.id) - power(a.id)).slice(0, 6);
    html += `<div class="cond"><div class="head"><span>${COND_TYPES[c.type]}：${esc(condLabel(c))}</span>
      ${inTeam.length ? `<span class="ok-text">OK（${inTeam.map((m) => esc(m.name)).join('、')}）</span>` : '<span class="ng-text">足りない</span>'}</div>
      ${c.reason ? `<div class="reason">${esc(c.reason)}</div>` : ''}
      ${!inTeam.length ? (cands.length
        ? `<div class="small muted">手持ちの候補（タップで追加）</div><div class="cands">${cands.map((o) => `<span class="cand add r${o.rarity}" data-id="${o.id}">${esc(o.name)}</span>`).join('')}</div>`
        : '<div class="small ng-text">手持ちに該当キャラがいません</div>') : ''}</div>`;
  });
  return html + '</div>';
}

function autoFillBtn(t) {
  return t.slots.includes(null) ? '<button class="btn ghost" id="autoFill">空き枠をおまかせで埋める</button><p class="hint">ステージ条件 → 足りない職業 → 育成度の高い順に入れます</p>' : '';
}
function bindAutoFill(t) {
  const b = $('#autoFill'); if (!b) return;
  b.onclick = () => {
    const put = (id) => { const i = t.slots.indexOf(null); if (i >= 0 && id && !t.slots.includes(id)) t.slots[i] = id; };
    const best = (fn) => OPS.filter((o) => owned(o.id) && !t.slots.includes(o.id) && fn(o)).sort((a, b) => power(b.id) - power(a.id))[0]?.id;
    const st = findStage(t.stage);
    st?.rec?.forEach((id) => put(owned(id) ? id : similarOwned(id, t.slots.filter(Boolean), 1)[0]?.id));
    st?.conds.forEach((c) => {
      if (!t.slots.some((id) => matchCond(OPMAP[id], c))) put(best((o) => matchCond(o, c)));
    });
    PROF_KEYS.forEach((k) => { if (!t.slots.some((id) => OPMAP[id]?.prof === k)) put(best((o) => o.prof === k)); });
    while (t.slots.includes(null)) { const id = best(() => true); if (!id) break; put(id); }
    save(KEY.teams, teams); renderTeam();
  };
}

$('#teamSelect').onchange = (e) => { ui.team = e.target.value; save(KEY.ui, ui); renderTeam(); };
$('#teamStage').onchange = (e) => { currentTeam().stage = e.target.value; save(KEY.teams, teams); renderTeam(); };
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
    const mine = all.filter((o) => owned(o.id)).sort((a, b) => power(b.id) - power(a.id));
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
  } catch { STAGES = []; }
  renderGameStages(); renderTeam();
}

const TYPE_LABEL = { MAIN: 'メイン', SUB: 'サブ', ACTIVITY: 'イベント', SPECIAL_STORY: '特別', CAMPAIGN: '殲滅', DAILY: '物資' };

function renderGameStages() {
  if (STAGES === null) { $('#gsResults').innerHTML = '<li class="muted">読み込み中…</li>'; return; }
  if (!STAGES.length) {
    $('#gsResults').innerHTML = '';
    $('#gsView').innerHTML = '<p class="empty-msg">ステージデータがまだありません。<br>GitHubのActionsタブで「キャラデータ自動更新」をRun workflowすると使えるようになります。</p>';
    return;
  }
  const q = $('#gsSearch').value.trim().toLowerCase();
  const list = q
    ? STAGES.filter((s) => s.code.toLowerCase().includes(q) || s.name.includes(q) || String(s.zone).includes(q)).slice(0, 40)
    : ui.recent.map((id) => STAGEMAP[id]).filter(Boolean);
  $('#gsResults').innerHTML = (!q && list.length ? '<li class="muted" style="cursor:default;background:none">最近見たステージ</li>' : '') +
    list.map((s) => `<li data-id="${s.id}" class="${s.id === ui.gstage ? 'on' : ''}"><b>${esc(s.code)}</b>${esc(s.name)}
      <div class="muted">${TYPE_LABEL[s.type] || ''}・${esc(s.zone)}${s.danger ? '・推奨 ' + esc(s.danger) : ''}</div></li>`).join('') +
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
    <p class="small muted">${TYPE_LABEL[s.type] || ''}・${esc(s.zone)}${s.ap ? `・理性${s.ap}` : ''}<br>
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

  // 必要な役割
  html += `<div class="card"><h3>必要な役割（敵の構成から自動判定）</h3>`;
  (an?.conds || []).forEach((c) => {
    const mine = OPS.filter((o) => owned(o.id) && matchCond(o, c)).sort((a, b) => power(b.id) - power(a.id));
    html += `<div class="cond"><div class="head"><span>${esc(condLabel(c))}</span>
      <span class="${mine.length ? 'ok-text' : 'ng-text'}">${mine.length ? `所持 ${mine.length}人` : '持っていない'}</span></div>
      <div class="reason">${esc(c.reason)}</div>
      ${mine.length ? `<div class="cands">${mine.slice(0, 6).map((o) => `<span class="cand r${o.rarity}">${esc(o.name)} ${trainBadge(o.id, dg)}</span>`).join('')}</div>`
        : `<div class="small muted">例：${OPS.filter((o) => matchCond(o, c)).slice(0, 5).map((o) => esc(o.name)).join('、')}</div>`}</div>`;
  });
  if (!s.enemies) html += '<p class="small muted">このステージの敵データは取得できませんでした（基本の役割のみ表示）</p>';
  html += '</div>';

  // 敵一覧
  if (an?.list.length) {
    html += `<div class="card"><details><summary>出現する敵（${an.total}体）</summary>${an.list.map((e) => `<div class="enemy">
      <span>${esc(e.n)} ×${e.c}</span><span class="badges">
      ${e.k === 'B' ? '<span class="bd boss">ボス</span>' : e.k === 'E' ? '<span class="bd boss">エリート</span>' : ''}
      ${e.fly ? '<span class="bd fly">飛行</span>' : ''}${e.def >= 700 ? `<span class="bd def">防御${e.def}</span>` : ''}
      ${e.res >= 50 ? `<span class="bd res">術耐性${e.res}</span>` : ''}${e.mag ? '<span class="bd res">術攻撃</span>' : ''}${e.rng ? '<span class="bd">遠距離</span>' : ''}</span></div>`).join('')}</details></div>`;
  }

  html += `<div class="card"><h3>メモ</h3><textarea id="stageMemo" placeholder="配置のコツ、動画のポイントなど">${esc(n.memo)}</textarea></div>
    <button class="btn" id="gsToTeam">このステージで編成する</button>`;
  $('#gsView').innerHTML = html;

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
