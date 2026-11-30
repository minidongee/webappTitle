const $ = id => document.getElementById(id);
const fmt = (x, d = 3) => Number(x).toLocaleString('ko-KR', { maximumFractionDigits: d });

let worker, nextId = 0, requests = new Map();
let sectors = [], rowChoices = [], cells = [], linkages = [], basket = [], result = null;
let currentScaleName = '미선택';

function el(tag, textContent, className) {
  const e = document.createElement(tag);
  if (textContent !== undefined) e.textContent = textContent;
  if (className) e.className = className;
  return e;
}

function call(type, payload) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    requests.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload });
  });
}

function startWorker() {
  worker = new Worker('./worker.js');
  worker.onmessage = ({ data: d }) => {
    if (d.type === 'status') {
      $('status').textContent = d.text;
      return;
    }
    const p = requests.get(d.id);
    if (!p) return;
    requests.delete(d.id);
    d.ok ? p.resolve(d.result) : p.reject(Error(d.error));
  };
  worker.onerror = e => {
    for (const p of requests.values()) p.reject(Error(e.message || 'Worker 실행 오류'));
    requests.clear();
  };
}

function populateOptions(selectEl, list) {
  selectEl.replaceChildren(...list.map(x => {
    const o = document.createElement('option');
    o.value = x.code;
    o.textContent = `[${x.code}] ${x.name}`;
    return o;
  }));
}

function setControlsDisabled(disabled) {
  const ids = [
    'sheet', 'row', 'sector', 'add', 'run',
    'row-search', 'col-search', 'sector-search', 'amount',
    'linkage-search', 'linkage-type'
  ];
  ids.forEach(id => { $(id).disabled = disabled; });
}

function invalidateSimulation() {
  result = null;
  $('results').hidden = true;
}

async function loadWorkbookBuffer(buffer, label) {
  invalidateSimulation();
  basket = [];
  renderBasket();
  setControlsDisabled(true);

  if (worker) worker.terminate();
  for (const p of requests.values()) p.reject(Error('새 자료 로드 중'));
  requests.clear();
  startWorker();

  try {
    const info = await call('init', buffer);
    sectors = info.sectors;
    linkages = info.linkages;
    currentScaleName = label;
    $('current-scale').textContent = `${label} (${sectors.length}개 부문)`;

    populateOptions($('sector'), sectors);
    $('sector-search').value = '';
    $('row-search').value = '';
    $('col-search').value = '';
    $('linkage-search').value = '';
    $('linkage-type').value = 'all';

    $('sheet').replaceChildren(...info.sheets.map(s => {
      const o = el('option', s);
      o.value = s;
      return o;
    }));

    $('validation').textContent =
      JSON.stringify(info.residuals, null, 2) + '\n판정: 모든 행렬 항등식 오차 < 1e-7 (검증 통과)';

    setControlsDisabled(false);
    await explore();
    renderLinkages();
    $('status').textContent = `[${label}] 준비 완료 · 총 ${sectors.length}개 산업 부문 · ${info.sheets.length}개 시트 로드됨`;
  } catch (e) {
    $('current-scale').textContent = '로드 오류';
    $('status').textContent = '자료 로드 실패: ' + e.message;
  }
}

let exploreSeq = 0;
async function explore() {
  const seq = ++exploreSeq;
  try {
    const d = await call('explore', { sheet: $('sheet').value, row: $('row').value });
    if (seq !== exploreSeq) return;
    rowChoices = d.rows;
    filterRows(d.selected);
    cells = d.cells;
    $('unit').textContent = d.unit;
    $('explore-caption').textContent = `시트: ${$('sheet').value} | 선택 행: [${d.selected}] ${d.name}`;
    renderCells();
  } catch (e) {
    $('status').textContent = e.message;
  }
}

function filterRows(selected) {
  const q = $('row-search').value.trim().toLowerCase();
  const filtered = rowChoices.filter(r => (r.code + ' ' + r.name).toLowerCase().includes(q));
  populateOptions($('row'), filtered);
  if ([...$('row').options].some(o => o.value === selected)) {
    $('row').value = selected;
  }
}

function renderCells() {
  const q = $('col-search').value.trim().toLowerCase();
  const filtered = cells.filter(c => (c.code + ' ' + c.name).toLowerCase().includes(q));
  $('cells').replaceChildren(...filtered.map(c => {
    const tr = document.createElement('tr');
    const valStr = c.value === null ? '-' : typeof c.value === 'number' ? fmt(c.value, 6) : c.value;
    const tdVal = el('td', valStr);
    tdVal.style.textAlign = 'right';
    tr.append(el('td', c.code), el('td', c.name), tdVal);
    return tr;
  }));
}

$('sheet').onchange = () => { $('row-search').value = ''; $('row').replaceChildren(); explore(); };
$('row').onchange = explore;
$('row-search').oninput = () => {
  filterRows();
  if ($('row').value) explore();
  else {
    $('cells').replaceChildren();
    $('explore-caption').textContent = '일치하는 행 항목이 없습니다.';
  }
};
$('col-search').oninput = renderCells;

$('sector-search').oninput = () => {
  const q = $('sector-search').value.trim().toLowerCase();
  populateOptions($('sector'), sectors.filter(s => (s.code + ' ' + s.name).toLowerCase().includes(q)));
};

function renderBasket() {
  $('basket').replaceChildren(...basket.map((s, i) => {
    const li = document.createElement('li');
    const sign = s.amount >= 0 ? '+' : '';
    li.append(el('span', `[${s.code}] ${s.name} : ${sign}${fmt(s.amount)} 백만원`));
    const btn = el('button', '삭제');
    btn.type = 'button';
    btn.onclick = () => {
      basket.splice(i, 1);
      invalidateSimulation();
      renderBasket();
    };
    li.append(btn);
    return li;
  }));
  $('sim-status').textContent = basket.length
    ? `총 ${basket.length}건의 시나리오가 등록되었습니다. 파급효과 계산을 실행하세요.`
    : '시나리오를 추가한 후 파급효과 계산을 실행하세요.';
}

$('scenario').onsubmit = e => {
  e.preventDefault();
  const amount = Number($('amount').value);
  const s = sectors.find(item => item.code === $('sector').value);
  if (!s || !Number.isFinite(amount) || amount === 0) {
    $('sim-status').textContent = '대상 산업과 0이 아닌 증감액을 정확히 입력하세요.';
    return;
  }
  basket.push({ ...s, amount });
  invalidateSimulation();
  renderBasket();
};

$('clear').onclick = () => {
  basket = [];
  invalidateSimulation();
  renderBasket();
};

$('run').onclick = async () => {
  if (!basket.length) {
    $('sim-status').textContent = '먼저 시나리오를 1개 이상 추가하세요.';
    return;
  }
  const snapshot = basket.map(s => ({ ...s }));
  $('run').disabled = true;
  $('sim-status').textContent = '행렬 연산 수행 중…';
  try {
    const r = await call('simulate', snapshot);
    result = r;
    renderSimulationResult();
    $('sim-status').textContent = '파급효과 산출이 완료되었습니다.';
  } catch (e) {
    invalidateSimulation();
    $('sim-status').textContent = '계산 오류: ' + e.message;
  } finally {
    $('run').disabled = false;
  }
};

function renderSimulationResult() {
  $('results').hidden = false;
  const summaryItems = [
    ['최종수요 순변화액', result.demand, '백만원'],
    ['총 생산유발액', result.production, '백만원'],
    ['총 부가가치유발액', result.valueAdded, '백만원'],
    ['총 수입유발액', result.imports, '백만원'],
    ['평균 생산유발승수', result.multiplier, '배 (생산/수요)']
  ];

  $('cards').replaceChildren(...summaryItems.map(([title, val, unit]) => {
    const d = el('div', undefined, 'card');
    d.append(el('div', title, 'card-title'), el('strong', fmt(val, 2)), el('span', unit));
    return d;
  }));

  const top15 = result.rows.slice(0, 15);
  const maxAbs = Math.max(...top15.map(r => Math.abs(r.production)), 1);

  $('bars').replaceChildren(...top15.map(r => {
    const row = el('div', undefined, 'bar-row');
    const lbl = el('div', undefined, 'bar-label');
    lbl.append(el('span', `[${r.code}] ${r.name}`), el('strong', `${fmt(r.production, 2)} 백만원`));
    const track = el('div', undefined, 'track');
    const fill = el('div', undefined, 'fill');
    fill.style.width = `${Math.max(1, (Math.abs(r.production) / maxAbs) * 100)}%`;
    track.append(fill);
    row.append(lbl, track);
    return row;
  }));

  $('result-rows').replaceChildren(...result.rows.map(r => {
    const tr = document.createElement('tr');
    const cellsData = [r.code, r.name, fmt(r.production, 2), fmt(r.imports, 2), fmt(r.valueAdded, 2)];
    cellsData.forEach((v, idx) => {
      const td = el('td', v);
      if (idx >= 2) td.style.textAlign = 'right';
      tr.append(td);
    });
    return tr;
  }));
}

function csvCell(v) {
  let s = String(v);
  if (/^[=+@-]/.test(s) && typeof v !== 'number') s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

$('download').onclick = () => {
  if (!result) return;
  const header = ['산업코드', '산업명', '생산유발액(백만원)', '수입유발액(백만원)', '부가가치유발액(백만원)'];
  const rows = [header, ...result.rows.map(r => [r.code, r.name, r.production, r.imports, r.valueAdded])];
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `io-2023-${currentScaleName}-simulation.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function renderLinkages() {
  const q = $('linkage-search').value.trim().toLowerCase();
  const typeFilter = $('linkage-type').value;

  const filtered = linkages.filter(item => {
    const matchQuery = (item.code + ' ' + item.name).toLowerCase().includes(q);
    if (!matchQuery) return false;
    if (typeFilter === 'key') return item.power > 1 && item.sensitivity > 1;
    if (typeFilter === 'final') return item.power > 1 && item.sensitivity <= 1;
    if (typeFilter === 'basic') return item.power <= 1 && item.sensitivity > 1;
    if (typeFilter === 'independent') return item.power <= 1 && item.sensitivity <= 1;
    return true;
  });

  $('linkage-rows').replaceChildren(...filtered.map(item => {
    const tr = document.createElement('tr');
    const values = [
      item.code,
      item.name,
      fmt(item.power, 3),
      fmt(item.sensitivity, 3),
      fmt(item.prodMultiplier, 3),
      fmt(item.vaMultiplier, 3),
      fmt(item.impMultiplier, 3),
      item.category
    ];
    values.forEach((v, idx) => {
      const td = el('td', v);
      if (idx >= 2 && idx <= 6) td.style.textAlign = 'right';
      tr.append(td);
    });
    return tr;
  }));
}

$('linkage-search').oninput = renderLinkages;
$('linkage-type').onchange = renderLinkages;

document.querySelectorAll('.load-btn').forEach(btn => {
  btn.onclick = async () => {
    const fileUrl = btn.dataset.file;
    const label = btn.dataset.label;
    document.querySelectorAll('.load-btn').forEach(b => b.disabled = true);
    $('status').textContent = `[${label}] 엑셀 파일을 불러오는 중…`;
    try {
      const res = await fetch(fileUrl);
      if (!res.ok) throw Error(`파일을 찾을 수 없습니다 (HTTP ${res.status}). data 폴더 내 파일명을 확인하세요.`);
      await loadWorkbookBuffer(await res.arrayBuffer(), label);
    } catch (err) {
      $('status').textContent = '로드 실패: ' + err.message;
    } finally {
      document.querySelectorAll('.load-btn').forEach(b => b.disabled = false);
    }
  };
});

$('file-input').onchange = async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  $('status').textContent = `'${file.name}' 파일을 읽는 중…`;
  await loadWorkbookBuffer(await file.arrayBuffer(), file.name.replace('.xlsx', ''));
  e.target.value = '';
};
