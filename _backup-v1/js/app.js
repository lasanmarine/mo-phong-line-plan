/* ==========================================================================
   app.js — Điều khiển giao diện: thông số, chọn đường, bảng tọa độ,
   liên kết giữa bản vẽ 2D, mô hình 3D, phần lý thuyết và bài kiểm tra.
   ========================================================================== */
'use strict';
(function () {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('lines-plan.' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('lines-plan.' + k, JSON.stringify(v)); } catch (e) { /* bỏ qua */ } }
  };
  const inFrame = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  if (inFrame) $$('.local-only').forEach(e => { e.hidden = true; });

  const nf = (v, d = 2) => (v == null || isNaN(v)) ? '—' : v.toFixed(d).replace('.', ',');
  const FAM_NAME = { st: 'Sườn', wl: 'Đường nước', bt: 'Cắt dọc' };

  /* ---------------- trạng thái ---------------- */
  const S = {
    presetKey: 'fishing', P: null, model: null,
    fam: 'st', sel: null, point: null,
    opts2d: { showSt: true, showWl: true, showBt: true, grid: true, guides: true, labels: true },
    tab: 'split', unit: 'mm', playTimer: null
  };
  const saved = store.get('state');
  if (saved && saved.P && HullModel.PRESETS[saved.presetKey]) {
    S.presetKey = saved.presetKey;
    S.P = Object.assign({}, HullModel.PRESETS[saved.presetKey], saved.P);
  } else S.P = Object.assign({}, HullModel.PRESETS.fishing);

  /* ---------------- giao diện sáng / tối ---------------- */
  const savedTheme = store.get('theme');
  if (savedTheme) document.documentElement.setAttribute('data-theme', savedTheme);
  $('#theme-btn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') ||
      (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const nxt = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', nxt);
    store.set('theme', nxt);
    refreshColors();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshColors);
  function refreshColors() { sheet.draw(); quizSheet.draw(); if (S.model) view3d.setModel(S.model); }

  /* ---------------- thành phần chính ---------------- */
  const sheet = new LinesSheet($('#sheet'), {
    onSelect: sel => { stopPlay(); if (sel) { S.fam = sel.type; setSel(sel); } else setSel(null); },
    onHover: t => { $('#status').textContent = t || 'Nhấp vào một đường để chọn · lăn chuột để phóng to · kéo để di chuyển · nhấp đúp để xem toàn bộ'; },
    describe: sel => describe(sel)
  });
  const view3d = new Hull3D($('#view3d'));
  const quizSheet = new LinesSheet($('#quiz-sheet'), { noHover: true });

  /* ---------------- bảng thông số ---------------- */
  const preset = $('#preset');
  Object.entries(HullModel.PRESETS).forEach(([k, p]) => {
    const o = document.createElement('option'); o.value = k; o.textContent = p.name; preset.appendChild(o);
  });
  preset.value = S.presetKey;
  preset.addEventListener('change', () => {
    S.presetKey = preset.value;
    S.P = Object.assign({}, HullModel.PRESETS[S.presetKey]);
    S.point = null;
    syncInputs(); rebuild(true);
  });
  $('#reset-btn').addEventListener('click', () => {
    S.P = Object.assign({}, HullModel.PRESETS[S.presetKey]);
    S.point = null;
    syncInputs(); rebuild(true);
  });

  const params = $('#params');
  HullModel.SPEC.forEach((g, gi) => {
    const d = document.createElement('details');
    d.className = 'group'; d.open = gi !== 1 || window.innerWidth > 980;
    d.innerHTML = `<summary>${g.group}</summary>`;
    g.items.forEach(it => {
      const w = document.createElement('div');
      w.className = 'param';
      const id = 'p-' + it.k;
      w.innerHTML = `<label for="${id}">${it.label}${it.unit ? ' (' + it.unit + ')' : ''}</label>
        <input type="number" id="${id}" min="${it.min}" max="${it.max}" step="${it.step}">
        <input type="range" id="${id}-r" min="${it.min}" max="${it.max}" step="${it.step}" aria-label="${it.label}">
        ${it.hint ? `<span class="hint">${it.hint}</span>` : ''}`;
      d.appendChild(w);
      const num = w.querySelector('input[type=number]'), rng = w.querySelector('input[type=range]');
      const apply = v => {
        v = parseFloat(v); if (isNaN(v)) return;
        v = Math.min(it.max, Math.max(it.min, v));
        S.P[it.k] = v; num.value = v; rng.value = v;
        S.P.name = HullModel.PRESETS[S.presetKey].name + ' (đã chỉnh)';
        scheduleRebuild();
      };
      rng.addEventListener('input', () => apply(rng.value));
      num.addEventListener('change', () => apply(num.value));
    });
    if (gi === 2) {
      const c = document.createElement('label');
      c.className = 'check';
      c.innerHTML = '<input type="checkbox" id="p-halfSt"> Thêm sườn phụ ½, 1½, 8½, 9½';
      d.appendChild(c);
      c.querySelector('input').addEventListener('change', e => { S.P.halfSt = e.target.checked; scheduleRebuild(); });
    }
    params.appendChild(d);
  });
  function syncInputs() {
    HullModel.SPEC.forEach(g => g.items.forEach(it => {
      $('#p-' + it.k).value = S.P[it.k];
      $('#p-' + it.k + '-r').value = S.P[it.k];
    }));
    $('#p-halfSt').checked = !!S.P.halfSt;
    preset.value = S.presetKey;
  }

  let rbPending = false;
  function scheduleRebuild() {
    if (rbPending) return;
    rbPending = true;
    requestAnimationFrame(() => { rbPending = false; rebuild(false); });
  }

  /* ---------------- dựng lại mô hình ---------------- */
  function rebuild(resetView) {
    const prevSel = S.sel ? describeKey(S.sel) : null;
    S.model = HullModel.build(S.P);
    const m = S.model;
    // giữ lựa chọn theo "số hiệu" của đường nếu còn tồn tại
    if (prevSel) S.sel = findByKey(prevSel);
    if (!S.sel && !S._init) { S.sel = findByKey({ type: 'st', num: 3 }); S._init = true; }
    if (S.point) S.point = null;
    if (resetView) sheet.userMoved = false;
    sheet.setModel(m);
    view3d.setModel(m);
    if (resetView) view3d.fitView();
    renderHydro();
    renderTable();
    updateSelUI();
    $('#tb-dims').textContent = `${nf(m.L, 1)} × ${nf(m.B, 2)} × ${nf(m.T, 2)} m`;
    store.set('state', { presetKey: S.presetKey, P: S.P });
    if (quiz.cur && $('#page-quiz').hidden === false) quizSheet.setModel(m);
  }
  function describeKey(sel) {
    const m = S.model; if (!m) return null;
    const arr = sel.type === 'st' ? m.stations : sel.type === 'wl' ? m.wls : m.bts;
    const it = arr[sel.idx]; return it ? { type: sel.type, num: it.num } : null;
  }
  function findByKey(k) {
    const m = S.model;
    const arr = k.type === 'st' ? m.stations : k.type === 'wl' ? m.wls : m.bts;
    let i = arr.findIndex(e => e.num === k.num);
    if (i < 0) i = Math.min(arr.length - 1, Math.max(0, Math.round(arr.length / 2)));
    return { type: k.type, idx: i };
  }

  function renderHydro() {
    const h = S.model.hydro, m = S.model;
    const cells = [
      ['Thể tích chiếm nước V', nf(h.V, 1) + ' m³'], ['Lượng chiếm nước Δ', nf(h.disp, 1) + ' t'],
      ['Hệ số béo thể tích Cb', nf(h.Cb, 3)], ['Hệ số béo sườn giữa Cm', nf(h.Cm, 3)],
      ['Hệ số béo lăng trụ Cp', nf(h.Cp, 3)], ['Hệ số béo đường nước Cwp', nf(h.Cwp, 3)],
      ['Tâm nổi LCB (từ sườn giữa)', nf(h.lcbPct, 2) + ' %L'], ['Diện tích đường nước Awp', nf(h.Aw, 1) + ' m²'],
      ['Tâm nổi KB', nf(h.KB, 2) + ' m'], ['Bán kính tâm nghiêng BM', nf(h.BM, 2) + ' m'],
      ['Chiều cao tâm nghiêng KM', nf(h.KM, 2) + ' m'], ['Tỉ số L/B · B/T', nf(m.L / m.B, 2) + ' · ' + nf(m.B / m.T, 2)]
    ];
    $('#hydro').innerHTML = cells.map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('');
    $('#warnings').innerHTML = m.warnings.map(w => `<p class="warn">${w}</p>`).join('');
  }

  /* ---------------- chọn đường ---------------- */
  function describe(sel) {
    const m = S.model; if (!m || !sel) return '';
    if (sel.type === 'st') { const s = m.stations[sel.idx]; return `Sườn ${s.label} (x = ${nf(s.x)} m)`; }
    if (sel.type === 'wl') { const w = m.wls[sel.idx]; return `${w.label} (z = ${nf(w.z)} m)`; }
    const b = m.bts[sel.idx]; return `${b.label} (y = ${nf(b.c)} m)`;
  }
  function setSel(sel) {
    S.sel = sel;
    if (sel) S.fam = sel.type;
    updateSelUI();
  }
  function familyArr(f) { const m = S.model; return f === 'st' ? m.stations : f === 'wl' ? m.wls : m.bts; }
  function updateSelUI() {
    const m = S.model;
    $$('.seg [data-fam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.fam === S.fam)));
    const arr = familyArr(S.fam);
    const mem = $('#member');
    mem.innerHTML = arr.map((e, i) => {
      const t = S.fam === 'st' ? `Sườn ${e.label}` : e.label;
      return `<option value="${i}">${t}</option>`;
    }).join('');
    mem.value = S.sel && S.sel.type === S.fam ? S.sel.idx : '';
    $('#sel-info').innerHTML = selInfo();
    const st = { sel: S.sel, point: S.point, opts: S.opts2d };
    sheet.setState(st);
    view3d.setSelection(S.sel, S.point);
    highlightTable();
  }
  function selInfo() {
    const m = S.model, sel = S.sel;
    let html = '';
    if (!sel) html = 'Chưa chọn đường nào. Chọn họ đường và số hiệu ở bên trái, hoặc nhấp trực tiếp vào một đường trên bản vẽ 2D.';
    else if (sel.type === 'st') {
      const s = m.stations[sel.idx];
      const part = s.side === 'aft' ? 'phần đuôi (nửa trái hình chiếu cạnh)' : s.side === 'fwd' ? 'phần mũi (nửa phải hình chiếu cạnh)' : 'sườn giữa (vẽ ở cả hai nửa)';
      html = `<b>Sườn ${s.label}</b> là giao tuyến của vỏ tàu với mặt phẳng ngang thân <b>x = ${nf(s.x)} m</b>, thuộc ${part}. ` +
        `Hình dạng thật thấy trên <b>hình chiếu cạnh</b>; trên hình chiếu đứng và hình chiếu bằng nó chỉ là đoạn thẳng đứng.` +
        (S.opts2d.guides ? ' Các chấm cho thấy giao điểm với đường nước (dóng qua đường 45°) và với cắt dọc (dóng ngang).' : '');
    } else if (sel.type === 'wl') {
      const w = m.wls[sel.idx];
      html = `<b>${w.label === 'ĐNTK' ? 'Đường nước thiết kế ĐNTK' : 'Đường nước ' + w.label}</b> là giao tuyến của vỏ tàu với mặt phẳng nằm ngang <b>z = ${nf(w.z)} m</b> song song mặt phẳng cơ bản. ` +
        `Hình dạng thật thấy trên <b>hình chiếu bằng</b>; trên hình chiếu đứng và hình chiếu cạnh nó là đoạn thẳng nằm ngang.` +
        (S.opts2d.guides ? ' Đường dóng đứng nối giao điểm với cắt dọc giữa hình chiếu bằng và hình chiếu đứng.' : '');
    } else {
      const b = m.bts[sel.idx];
      html = `<b>Cắt dọc ${b.label}</b> là giao tuyến của vỏ tàu với mặt phẳng <b>y = ${nf(b.c)} m</b> song song mặt phẳng đối xứng. ` +
        `Hình dạng thật thấy trên <b>hình chiếu đứng</b>; trên hình chiếu bằng nó là đoạn thẳng nằm ngang, trên hình chiếu cạnh là đoạn thẳng đứng.`;
    }
    if (S.point) {
      const p = S.point;
      html += `<br><span class="tag">Điểm P</span> ${p.desc}: x = ${nf(p.x, 3)} m, y = ${nf(p.y, 3)} m, z = ${nf(p.z, 3)} m. ` +
        `P hiện ở (x, z) trên hình chiếu đứng, (x, y) trên hình chiếu bằng và (y, z) trên hình chiếu cạnh.`;
    }
    return html;
  }

  $$('.seg [data-fam]').forEach(b => b.addEventListener('click', () => {
    stopPlay();
    S.fam = b.dataset.fam;
    const arr = familyArr(S.fam);
    let idx = Math.floor(arr.length / 2);
    if (S.fam === 'st') idx = arr.findIndex(s => s.num === 3);
    if (S.fam === 'wl') idx = Math.max(0, arr.findIndex(w => w.isDWL) - 1);
    setSel({ type: S.fam, idx });
  }));
  $('#member').addEventListener('change', e => { stopPlay(); setSel({ type: S.fam, idx: +e.target.value }); });
  const step = d => {
    const arr = familyArr(S.fam);
    let i = S.sel && S.sel.type === S.fam ? S.sel.idx + d : 0;
    i = (i + arr.length) % arr.length;
    setSel({ type: S.fam, idx: i });
  };
  $('#prev-btn').addEventListener('click', () => { stopPlay(); step(-1); });
  $('#next-btn').addEventListener('click', () => { stopPlay(); step(1); });
  $('#clear-btn').addEventListener('click', () => { stopPlay(); S.point = null; setSel(null); });
  $('#play-btn').addEventListener('click', () => {
    if (S.playTimer) { stopPlay(); return; }
    $('#play-btn').setAttribute('aria-pressed', 'true');
    $('#play-btn').textContent = 'Dừng quét';
    S.playTimer = setInterval(() => step(1), 900);
  });
  function stopPlay() {
    if (!S.playTimer) return;
    clearInterval(S.playTimer); S.playTimer = null;
    $('#play-btn').setAttribute('aria-pressed', 'false');
    $('#play-btn').textContent = 'Quét lần lượt';
  }
  document.addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || S.tab === 'quiz' || S.tab === 'theory') return;
    if (e.key === 'ArrowRight') { stopPlay(); step(1); }
    if (e.key === 'ArrowLeft') { stopPlay(); step(-1); }
  });

  /* ---------------- lớp hiển thị 2D / 3D ---------------- */
  $$('[data-layer]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.layer;
    S.opts2d[k] = !S.opts2d[k];
    b.setAttribute('aria-pressed', String(S.opts2d[k]));
    updateSelUI();
  }));
  $$('[data-fit]').forEach(b => b.addEventListener('click', () => sheet.fit(b.dataset.fit)));
  $$('[data-view]').forEach(b => b.addEventListener('click', () => view3d.setView(b.dataset.view)));
  $$('[data-opt3]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.opt3, v = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(v));
    view3d.setOption(k, v);
  }));
  function setOpt3(k, v) {
    const b = $(`[data-opt3="${k}"]`); b.setAttribute('aria-pressed', String(v)); view3d.setOption(k, v);
  }
  // chế độ hiển thị 3D: vỏ tàu / chỉ đường / điểm tọa độ
  function setMode3(md) {
    if (!['hull', 'lines', 'points'].includes(md)) md = 'hull';
    $$('[data-mode3]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode3 === md)));
    ['transparent', 'paint', 'deck'].forEach(k => { $(`[data-opt3="${k}"]`).disabled = md !== 'hull'; });
    $('[data-opt3="lines"]').disabled = md === 'lines';
    $('.legend3d .pt-hint').hidden = md !== 'points';
    view3d.setOption('mode', md);
    store.set('mode3', md);
  }
  $$('[data-mode3]').forEach(b => b.addEventListener('click', () => setMode3(b.dataset.mode3)));
  view3d.onPick = p => { stopPlay(); pickCell(p.kind, p.r, p.c); };
  function setLayer(k, v) {
    S.opts2d[k] = v; $(`[data-layer="${k}"]`).setAttribute('aria-pressed', String(v));
  }
  $('#png-btn').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = $('#sheet').toDataURL('image/png');
    a.download = 'ban-ve-duong-hinh.png';
    a.click();
  });

  /* ---------------- bảng tọa độ ---------------- */
  $('#unit').addEventListener('change', e => { S.unit = e.target.value; renderTable(); });
  function val(v) {
    if (v == null) return '—';
    return S.unit === 'mm' ? String(Math.round(v * 1000)) : v.toFixed(3).replace('.', ',');
  }
  function renderTable() {
    const m = S.model, o = m.offsets, st = m.stations;
    const unit = S.unit === 'mm' ? 'mm' : 'm';
    let h = '<table class="offsets"><thead><tr><th class="rowh">Sườn</th>';
    st.forEach((s, i) => { h += `<th class="st-h" data-col="${i}">${s.label}</th>`; });
    h += '<th>Đầu đuôi x</th><th>Đầu mũi x</th></tr><tr><th class="rowh">x từ AP (m)</th>';
    st.forEach((s, i) => { h += `<th data-col="${i}"><span class="sub">${nf(s.x, 2)}</span></th>`; });
    h += '<th></th><th></th></tr></thead><tbody>';
    const ncol = st.length + 3;
    h += `<tr class="grp"><th colspan="${ncol}">Nửa chiều rộng (${unit}) · đo từ mặt phẳng đối xứng</th></tr>`;
    h += `<tr data-row="deck"><th class="rowh">Mép boong</th>` + st.map((s, i) => cell(o.deck[i], 'deck', 0, i)).join('') + '<td class="na">—</td><td class="na">—</td></tr>';
    for (let j = m.wls.length - 1; j >= 0; j--) {
      const w = m.wls[j], e = o.wlEnds[j];
      h += `<tr data-row="wl${j}"><th class="rowh wl-h">${w.label} <span class="sub">z = ${nf(w.z)} m</span></th>` +
        st.map((s, i) => cell(o.half[j][i], 'wl', j, i)).join('') +
        `<td>${nf(e.xa, 3)}</td><td>${nf(e.xf, 3)}</td></tr>`;
    }
    h += `<tr class="grp"><th colspan="${ncol}">Chiều cao (${unit}) · đo từ mặt phẳng cơ bản</th></tr>`;
    h += `<tr data-row="sheer"><th class="rowh">Mép boong</th>` + st.map((s, i) => cell(o.sheer[i], 'sheer', 0, i)).join('') + '<td class="na">—</td><td class="na">—</td></tr>';
    for (let k = m.bts.length - 1; k >= 0; k--) {
      const b = m.bts[k];
      h += `<tr data-row="bt${k}"><th class="rowh bt-h">${b.label} <span class="sub">y = ${nf(b.c)} m</span></th>` +
        st.map((s, i) => cell(o.bt[k][i], 'bt', k, i)).join('') + '<td class="na">—</td><td class="na">—</td></tr>';
    }
    h += `<tr data-row="keel"><th class="rowh">Đường sống</th>` + st.map((s, i) => cell(o.keel[i], 'keel', 0, i)).join('') + '<td class="na">—</td><td class="na">—</td></tr>';
    h += '</tbody></table>';
    h += `<p class="sub" style="margin:8px 0 0;font-size:12px;color:var(--muted)">“Đầu đuôi x” và “Đầu mũi x”: vị trí (m, tính từ AP) nơi đường nước kết thúc ở đuôi (transom hoặc sống đuôi) và ở mũi (sống mũi).</p>`;
    $('#offset-table').innerHTML = h;
    highlightTable();
  }
  function cell(v, kind, r, c) {
    if (v == null) return `<td class="na" data-col="${c}">—</td>`;
    return `<td class="cell" data-kind="${kind}" data-r="${r}" data-c="${c}" data-col="${c}" tabindex="0">${val(v)}</td>`;
  }
  $('#offset-table').addEventListener('click', e => {
    const td = e.target.closest('td.cell'); if (!td) return;
    pickCell(td.dataset.kind, +td.dataset.r, +td.dataset.c);
  });
  $('#offset-table').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const td = e.target.closest('td.cell'); if (!td) return;
    e.preventDefault(); pickCell(td.dataset.kind, +td.dataset.r, +td.dataset.c);
  });
  function pickCell(kind, r, c) {
    const m = S.model, s = m.stations[c], o = m.offsets;
    let p;
    if (kind === 'wl') p = { x: s.x, y: o.half[r][c], z: m.wls[r].z, desc: `giao của Sườn ${s.label} và ${m.wls[r].label}` };
    else if (kind === 'deck' || kind === 'sheer') p = { x: s.x, y: o.deck[c], z: o.sheer[c], desc: `mép boong tại Sườn ${s.label}` };
    else if (kind === 'bt') p = { x: s.x, y: m.bts[r].c, z: o.bt[r][c], desc: `giao của Sườn ${s.label} và ${m.bts[r].label}` };
    else p = { x: s.x, y: 0, z: o.keel[c], desc: `đường sống tại Sườn ${s.label}` };
    p.label = 'P'; p.kind = kind; p.r = r; p.c = c;
    S.point = p;
    if (kind === 'wl') { S.fam = 'wl'; S.sel = { type: 'wl', idx: r }; }
    else if (kind === 'bt') { S.fam = 'bt'; S.sel = { type: 'bt', idx: r }; }
    else { S.fam = 'st'; S.sel = { type: 'st', idx: c }; }
    updateSelUI();
  }
  function highlightTable() {
    const tb = $('#offset-table table'); if (!tb) return;
    tb.querySelectorAll('.hl, .on').forEach(e => e.classList.remove('hl', 'on'));
    const sel = S.sel;
    if (sel && sel.type === 'st') tb.querySelectorAll(`[data-col="${sel.idx}"]`).forEach(e => e.classList.add('hl'));
    if (sel && sel.type === 'wl') { const r = tb.querySelector(`tr[data-row="wl${sel.idx}"]`); r && r.classList.add('hl'); }
    if (sel && sel.type === 'bt') { const r = tb.querySelector(`tr[data-row="bt${sel.idx}"]`); r && r.classList.add('hl'); }
    if (S.point && S.point.kind) {
      const p = S.point;
      const td = tb.querySelector(`td.cell[data-kind="${p.kind}"][data-r="${p.r}"][data-c="${p.c}"]`);
      td && td.classList.add('on');
    }
  }
  function csv() {
    const m = S.model, o = m.offsets, st = m.stations;
    const f = v => v == null ? '' : (S.unit === 'mm' ? Math.round(v * 1000) : v.toFixed(4));
    const rows = [];
    rows.push(['Bảng tọa độ đường hình', m.P.name || '', `Lpp=${m.L}`, `B=${m.B}`, `T=${m.T}`, `D=${m.D}`, 'đơn vị=' + S.unit]);
    rows.push(['Sườn', ...st.map(s => s.label)]);
    rows.push(['x từ AP (m)', ...st.map(s => s.x.toFixed(3))]);
    rows.push(['NỬA CHIỀU RỘNG']);
    rows.push(['Mép boong', ...o.deck.map(f)]);
    for (let j = m.wls.length - 1; j >= 0; j--) rows.push([`${m.wls[j].label} (z=${m.wls[j].z.toFixed(3)})`, ...o.half[j].map(f)]);
    rows.push(['CHIỀU CAO']);
    rows.push(['Mép boong', ...o.sheer.map(f)]);
    for (let k = m.bts.length - 1; k >= 0; k--) rows.push([`${m.bts[k].label} (y=${m.bts[k].c.toFixed(3)})`, ...o.bt[k].map(f)]);
    rows.push(['Đường sống', ...o.keel.map(f)]);
    return rows.map(r => r.map(c => /[",;]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(',')).join('\n');
  }
  $('#copy-csv').addEventListener('click', () => {
    const t = csv(), b = $('#copy-csv');
    const done = ok => { b.textContent = ok ? 'Đã sao chép' : 'Không sao chép được'; setTimeout(() => { b.textContent = 'Sao chép CSV'; }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(() => done(true), () => done(false));
    else done(false);
  });
  $('#dl-csv').addEventListener('click', () => {
    const blob = new Blob(['﻿' + csv()], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'bang-toa-do-duong-hinh.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });

  /* ---------------- tab ---------------- */
  const HASH = { split: 'tong-quan', '2d': 'ban-ve-2d', '3d': 'mo-hinh-3d', table: 'bang-toa-do', theory: 'ly-thuyet', quiz: 'kiem-tra' };
  const UNHASH = Object.fromEntries(Object.entries(HASH).map(([a, b]) => [b, a]));
  function setTab(t, push = true) {
    S.tab = t;
    $('#main').dataset.tab = t;
    $$('.tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    const ws = $('#workspace');
    ws.hidden = (t === 'theory' || t === 'quiz');
    ws.dataset.layout = t === 'table' ? '2d' : (t === 'split' || t === '2d' || t === '3d') ? t : 'split';
    $('#selector').hidden = (t === 'theory' || t === 'quiz');
    $('#page-table').hidden = t !== 'table';
    $('#page-theory').hidden = t !== 'theory';
    $('#page-quiz').hidden = t !== 'quiz';
    if (t === 'quiz') { quizSheet.setModel(S.model); if (!quiz.cur) quiz.next(); else quiz.show(); }
    if (push && HASH[t]) { try { history.replaceState(null, '', '#' + HASH[t]); } catch (e) { location.hash = HASH[t]; } }
  }
  $$('.tabs [data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  window.addEventListener('hashchange', () => { const t = UNHASH[location.hash.slice(1)]; if (t && t !== S.tab) setTab(t, false); });

  /* ---------------- liên kết từ phần lý thuyết ---------------- */
  $$('[data-demo]').forEach(b => b.addEventListener('click', () => {
    const d = b.dataset.demo;
    stopPlay(); S.point = null;
    if (d === 'planes') { setTab('3d'); setOpt3('planes', true); view3d.setView('persp'); setSel(S.sel); }
    else if (d === 'st') { setTab('split'); setSel(findByKey({ type: 'st', num: 2 })); }
    else if (d === 'wl') { setTab('split'); setSel(findByKey({ type: 'wl', num: 2 })); }
    else if (d === 'bt') { setTab('split'); setSel(findByKey({ type: 'bt', num: 1 })); }
    else if (d === 'views') { setTab('split'); setSel(findByKey({ type: 'st', num: 8 })); view3d.setView('bow'); sheet.fit('body'); }
    else if (d === 'guides') { setTab('2d'); setLayer('guides', true); setLayer('grid', true); setSel(findByKey({ type: 'wl', num: 2 })); sheet.fit('all'); }
    else if (d === 'table') { setTab('table'); }
    else if (d === 'points') { setTab('3d'); setMode3('points'); view3d.setView('persp'); setSel(findByKey({ type: 'st', num: 3 })); }
  }));

  /* ======================================================================
     KIỂM TRA KIẾN THỨC
     ====================================================================== */
  const rnd = n => Math.floor(Math.random() * n);
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const BANK = [
    { q: 'Đường nước hiện hình dạng thật trên hình chiếu nào?', a: 'Hình chiếu bằng', w: ['Hình chiếu đứng', 'Hình chiếu cạnh', 'Cả ba hình chiếu'],
      e: 'Đường nước nằm trong mặt phẳng song song mặt phẳng cơ bản, nên khi nhìn từ trên xuống (hình chiếu bằng) ta thấy đúng hình dạng của nó.' },
    { q: 'Sườn lý thuyết hiện hình dạng thật trên hình chiếu nào?', a: 'Hình chiếu cạnh', w: ['Hình chiếu đứng', 'Hình chiếu bằng', 'Không hình chiếu nào'],
      e: 'Sườn nằm trong mặt phẳng ngang thân x = hằng số; nhìn dọc trục tàu (hình chiếu cạnh) sẽ thấy hình dạng thật.' },
    { q: 'Cắt dọc là giao tuyến của vỏ tàu với mặt phẳng nào?', a: 'Mặt phẳng song song mặt phẳng đối xứng', w: ['Mặt phẳng song song mặt phẳng cơ bản', 'Mặt phẳng song song mặt phẳng sườn giữa', 'Mặt phẳng nghiêng 45° qua đường tâm'],
      e: 'Cắt dọc (buttock) là y = hằng số, song song mặt phẳng đối xứng. Mặt phẳng nghiêng qua đường tâm cho ta đường chéo (diagonal).' },
    { q: 'Trong bảng tọa độ, nửa chiều rộng được đo từ đâu?', a: 'Từ mặt phẳng đối xứng (đường tâm)', w: ['Từ mặt phẳng cơ bản', 'Từ đường vuông góc đuôi AP', 'Từ mạn tàu vào trong'],
      e: 'Nửa chiều rộng y đo từ mặt phẳng đối xứng; chiều cao z đo từ mặt phẳng cơ bản; vị trí x đo từ AP.' },
    { q: 'Trên hình chiếu cạnh, nửa bên trái thường vẽ những gì?', a: 'Các sườn phần đuôi tàu', w: ['Các sườn phần mũi tàu', 'Mạn trái của tàu', 'Các đường nước'],
      e: 'Vì tàu đối xứng, hình chiếu cạnh tận dụng hai nửa: nửa trái cho sườn phần đuôi (S0–S5), nửa phải cho sườn phần mũi (S5–S10).' },
    { q: 'Vì sao hình chiếu bằng chỉ vẽ một nửa tàu?', a: 'Vì vỏ tàu đối xứng qua mặt phẳng dọc tâm', w: ['Vì nửa còn lại bị boong che khuất', 'Vì quy định khổ giấy', 'Vì nửa còn lại nằm dưới nước'],
      e: 'Vỏ tàu đối xứng nên chỉ cần biểu diễn một nửa; nửa kia suy ra bằng phép đối xứng.' },
    { q: 'Để kiểm tra giao điểm của một đường nước và một cắt dọc, ta so sánh tọa độ nào giữa hai hình chiếu nào?', a: 'Tọa độ x trên hình chiếu bằng và hình chiếu đứng', w: ['Tọa độ y trên hình chiếu bằng và hình chiếu cạnh', 'Tọa độ z trên hình chiếu đứng và hình chiếu cạnh', 'Tọa độ x trên hình chiếu cạnh và hình chiếu bằng'],
      e: 'Điểm giao có y = c (của cắt dọc) và z = độ cao đường nước; tọa độ x còn lại phải trùng nhau trên hình chiếu bằng và hình chiếu đứng, nên dóng bằng đường thẳng đứng.' },
    { q: 'Hệ số béo thể tích Cb là tỉ số giữa hai đại lượng nào?', a: 'Thể tích chiếm nước và tích L·B·T', w: ['Diện tích sườn giữa và tích B·T', 'Diện tích đường nước và tích L·B', 'Thể tích chiếm nước và tích Am·L'],
      e: 'Cb = V / (L·B·T). Còn Cm = Am/(B·T), Cwp = Awp/(L·B), Cp = V/(Am·L).' },
    { q: 'Vì sao thường thêm sườn phụ ½, 1½, 8½, 9½?', a: 'Vì hình dạng vỏ thay đổi nhanh ở hai đầu tàu', w: ['Vì đó là vị trí vách ngăn kín nước', 'Để tăng độ bền của tàu', 'Vì Lpp không chia hết cho 10'],
      e: 'Ở mũi và đuôi, độ cong vỏ thay đổi nhanh; sườn phụ giúp mô tả chính xác hơn và làm trơn đường hình dễ hơn.' },
    { q: 'Trên hình chiếu đứng, đường nước được thể hiện như thế nào?', a: 'Đoạn thẳng nằm ngang', w: ['Đường cong', 'Đoạn thẳng đứng', 'Không thấy được'],
      e: 'Mặt phẳng đường nước vuông góc với mặt phẳng hình chiếu đứng, nên chiếu lên đó thành đoạn thẳng nằm ngang (vết của mặt phẳng).' },
    { q: 'Mặt phẳng cơ bản là gì?', a: 'Mặt phẳng nằm ngang qua mép dưới ki tại sườn giữa', w: ['Mặt phẳng đường nước thiết kế', 'Mặt phẳng boong chính', 'Mặt phẳng dọc tâm tàu'],
      e: 'Mặt phẳng cơ bản là gốc đo chiều cao z; vết của nó trên hình chiếu đứng và cạnh là đường cơ bản (ĐCB).' },
    { q: 'Thợ phóng dạng dùng bảng tọa độ để làm gì trước tiên?', a: 'Đặt điểm và vẽ lại đường hình tỉ lệ 1:1 trên sàn phóng dạng', w: ['Tính lượng chiếm nước', 'Chọn máy chính', 'Tính sức bền dọc'],
      e: 'Từ bảng tọa độ, thợ phóng dạng vẽ lại đường hình tỉ lệ thật, làm trơn, rồi lấy dưỡng sườn và số liệu hạ liệu.' }
  ];

  const quiz = {
    score: 0, total: 0, cur: null, answered: false, bankOrder: shuffle(BANK.map((_, i) => i)), bankPos: 0,
    next() {
      const m = S.model;
      const kinds = ['identify', 'identify', 'index', 'point', 'cell', 'bank', 'bank'];
      const k = kinds[rnd(kinds.length)];
      this.cur = this['gen_' + k](m);
      this.answered = false;
      this.show();
    },
    gen_identify(m) {
      const fams = ['st', 'wl', 'bt'];
      const f = fams[rnd(3)];
      const arr = f === 'st' ? m.stations.filter(s => !s.half && s.num > 0 && s.num < 10) : f === 'wl' ? m.wls : m.bts;
      const item = arr[rnd(arr.length)];
      const full = f === 'st' ? m.stations : f === 'wl' ? m.wls : m.bts;
      const idx = full.indexOf(item);
      const names = { st: 'Sườn lý thuyết', wl: 'Đường nước', bt: 'Cắt dọc' };
      const truth = { st: 'hình chiếu cạnh', wl: 'hình chiếu bằng', bt: 'hình chiếu đứng' };
      return {
        q: 'Đường tô đậm màu cam (đường cong trên một hình chiếu, đoạn thẳng nét đứt trên hai hình chiếu còn lại) thuộc họ đường nào?',
        options: shuffle([
          { t: names.st, ok: f === 'st' }, { t: names.wl, ok: f === 'wl' }, { t: names.bt, ok: f === 'bt' },
          { t: 'Đường chéo', ok: false }
        ]),
        e: `Đó là ${names[f]} ${f === 'st' ? item.label : item.label}. Nó cong (hình dạng thật) trên ${truth[f]} và chỉ là đoạn thẳng trên hai hình chiếu còn lại.`,
        sheet: { sel: { type: f, idx }, point: null, opts: { mono: true, labels: false, grid: true, guides: false, titleBlock: false } }
      };
    },
    gen_index(m) {
      const cand = m.stations.filter(s => !s.half && s.num >= 1 && s.num <= 9);
      const item = cand[rnd(cand.length)];
      const idx = m.stations.indexOf(item);
      const wrong = shuffle(cand.filter(s => s !== item)).slice(0, 3);
      return {
        q: 'Trên hình chiếu cạnh, đường cong tô đậm là sườn số mấy? (Gợi ý: dóng sang hình chiếu đứng để đọc số sườn.)',
        options: shuffle([{ t: 'Sườn ' + item.label, ok: true }, ...wrong.map(s => ({ t: 'Sườn ' + s.label, ok: false }))]),
        e: `Đó là sườn ${item.label} tại x = ${nf(item.x)} m. Vết của nó trên hình chiếu đứng và hình chiếu bằng là đoạn thẳng đứng đi qua số ${item.label}. Sườn ${item.num < 5 ? 'thuộc phần đuôi nên vẽ ở nửa trái' : item.num > 5 ? 'thuộc phần mũi nên vẽ ở nửa phải' : 'giữa được vẽ ở cả hai nửa'} hình chiếu cạnh.`,
        sheet: { sel: { type: 'st', idx }, point: null, opts: { labels: true, grid: true, guides: false, titleBlock: false } }
      };
    },
    gen_point(m) {
      const cand = [];
      m.stations.forEach((s, i) => {
        if (s.half || s.num < 1 || s.num > 9) return;
        m.wls.forEach((w, j) => { const y = m.offsets.half[j][i]; if (y != null && y > 0.05) cand.push({ i, j, y }); });
      });
      const c = cand[rnd(cand.length)];
      const s = m.stations[c.i], w = m.wls[c.j];
      const alt = shuffle([
        `Sườn ${m.stations[Math.min(m.stations.length - 1, c.i + (s.half ? 1 : 1))].label} và ${w.label}`,
        `Sườn ${s.label} và ${m.wls[c.j > 0 ? c.j - 1 : c.j + 1].label}`,
        `Sườn ${m.stations[Math.max(0, c.i - 1)].label} và ${m.wls[c.j < m.wls.length - 1 ? c.j + 1 : c.j - 1].label}`,
        `Sườn ${s.label} và ${m.bts[0].label}`
      ]).filter(t => t !== `Sườn ${s.label} và ${w.label}`);
      return {
        q: 'Điểm P được đánh dấu trên cả ba hình chiếu. P là giao điểm của hai đường nào?',
        options: shuffle([{ t: `Sườn ${s.label} và ${w.label}`, ok: true }, ...[...new Set(alt)].slice(0, 3).map(t => ({ t, ok: false }))]),
        e: `P nằm trên sườn ${s.label} (x = ${nf(s.x)} m) và ${w.label} (z = ${nf(w.z)} m), với nửa chiều rộng y = ${Math.round(c.y * 1000)} mm. Trên hình chiếu đứng đọc được x và z, trên hình chiếu bằng đọc x và y, trên hình chiếu cạnh đọc y và z.`,
        sheet: { sel: null, point: { x: s.x, y: c.y, z: w.z, label: 'P' }, opts: { labels: true, grid: true, guides: true, titleBlock: false } }
      };
    },
    gen_cell(m) {
      const ints = m.stations.map((s, i) => ({ s, i })).filter(o => !o.s.half);
      const cand = [];
      ints.forEach(({ s, i }) => m.wls.forEach((w, j) => { if (m.offsets.half[j][i] != null && s.num > 0 && s.num < 10) cand.push({ i, j }); }));
      const c = cand[rnd(cand.length)];
      const s = m.stations[c.i], w = m.wls[c.j];
      let tbl = '<div class="wide"><table class="mini-table"><tr><th></th>' + ints.map(o => `<th>${o.s.label}</th>`).join('') + '</tr>';
      for (let j = m.wls.length - 1; j >= 0; j--) {
        tbl += `<tr><th>${m.wls[j].label}</th>` + ints.map(o => {
          const v = m.offsets.half[j][o.i];
          const on = o.i === c.i && j === c.j;
          return `<td${on ? ' style="background:var(--c-sel);color:#1a0d00;font-weight:700"' : ''}>${v == null ? '—' : Math.round(v * 1000)}</td>`;
        }).join('') + '</tr>';
      }
      tbl += '</table></div><p style="margin:4px 0 0;font-size:11.5px;color:var(--muted)">Trích bảng nửa chiều rộng (mm). Cột: số sườn; hàng: đường nước.</p>';
      return {
        q: `Ô được tô màu trong trích đoạn bảng tọa độ (giá trị ${Math.round(m.offsets.half[c.j][c.i] * 1000)}) cho biết điều gì?`,
        extra: tbl,
        options: shuffle([
          { t: `Nửa chiều rộng của ${w.label} tại sườn ${s.label}, đo từ mặt phẳng đối xứng`, ok: true },
          { t: `Chiều cao của ${w.label} tại sườn ${s.label}, đo từ mặt phẳng cơ bản`, ok: false },
          { t: `Toàn bộ chiều rộng tàu tại sườn ${s.label}`, ok: false },
          { t: `Khoảng cách từ AP đến sườn ${s.label}`, ok: false }
        ]),
        e: `Đúng là nửa chiều rộng. Điểm này nằm ở (x = ${nf(s.x)}, y = ${nf(m.offsets.half[c.j][c.i], 3)}, z = ${nf(w.z)}) m. Hình bên đã đánh dấu điểm đó trên ba hình chiếu. Chiều rộng toàn phần bằng hai lần giá trị trong bảng.`,
        sheet: { sel: null, point: null, opts: { labels: true, grid: true, guides: false, titleBlock: false } },
        reveal: { sel: { type: 'wl', idx: c.j }, point: { x: s.x, y: m.offsets.half[c.j][c.i], z: w.z, label: 'P' }, opts: { labels: true, grid: true, guides: true, titleBlock: false } }
      };
    },
    gen_bank() {
      const b = BANK[this.bankOrder[this.bankPos++ % BANK.length]];
      return {
        q: b.q,
        options: shuffle([{ t: b.a, ok: true }, ...b.w.map(t => ({ t, ok: false }))]),
        e: b.e,
        sheet: { sel: null, point: null, opts: { labels: true, grid: true, guides: false, titleBlock: false } }
      };
    },
    show() {
      const c = this.cur; if (!c) return;
      quizSheet.setModel(S.model);
      quizSheet.setState(this.answered && c.reveal ? c.reveal : c.sheet);
      const card = $('#quiz-card');
      card.innerHTML = `
        <div class="q-meta"><span>Câu ${this.total + (this.answered ? 0 : 1)}</span><span class="score">Đúng ${this.score} / ${this.total}</span></div>
        <h3>${c.q}</h3>
        ${c.extra || ''}
        <div class="opts">${c.options.map((o, i) => `<button type="button" data-i="${i}">${String.fromCharCode(65 + i)}. ${o.t}</button>`).join('')}</div>
        <div class="explain" id="q-exp" hidden></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" type="button" id="q-next">Câu tiếp theo</button>
        <button class="btn" type="button" id="q-reset">Làm lại từ đầu</button></div>`;
      card.querySelectorAll('.opts button').forEach(b => b.addEventListener('click', () => this.answer(+b.dataset.i)));
      $('#q-next').addEventListener('click', () => this.next());
      $('#q-reset').addEventListener('click', () => { this.score = 0; this.total = 0; this.next(); });
    },
    answer(i) {
      if (this.answered) return;
      const c = this.cur;
      this.answered = true; this.total++;
      const ok = c.options[i].ok;
      if (ok) this.score++;
      const btns = $$('#quiz-card .opts button');
      btns.forEach((b, k) => {
        b.disabled = true;
        if (c.options[k].ok) b.classList.add('right');
        else if (k === i) b.classList.add('wrong');
      });
      const exp = $('#q-exp');
      exp.hidden = false;
      exp.innerHTML = `<b style="color:var(${ok ? '--good' : '--bad'})">${ok ? 'Chính xác.' : 'Chưa đúng.'}</b> ${c.e}`;
      $('#quiz-card .score').textContent = `Đúng ${this.score} / ${this.total}`;
      if (c.reveal) quizSheet.setState(c.reveal);
      else if (c.sheet.opts.mono) quizSheet.setState({ ...c.sheet, opts: { ...c.sheet.opts, mono: false, labels: true } });
    }
  };

  /* ---------------- khởi động ---------------- */
  syncInputs();
  rebuild(true);
  setMode3(store.get('mode3') || 'hull');
  const t0 = UNHASH[location.hash.slice(1)] || store.get('tab') || 'split';
  setTab(t0, false);
  $$('.tabs [data-tab]').forEach(b => b.addEventListener('click', () => store.set('tab', b.dataset.tab)));
})();
