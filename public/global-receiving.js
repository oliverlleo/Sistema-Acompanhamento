import { logisticsInfo, logisticsLabel, logisticsToday, deadlinePatch, logisticsPatch, canLogistics } from './receiving-logistics.js?v=20261207-1';
import { getApps, getApp, initializeApp } from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js';
import { getDatabase, ref, onValue, get, update, push, set, runTransaction } from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-database.js';
import {
  allocation,
  purchaseCommitted,
  receivedPurchaseQty,
  quantityNumber,
  clamp,
  deriveStatus,
  summaryForMaterials
} from './material-flow.js?v=20260803-1648';

const firebaseConfig = {
  apiKey: 'AIzaSyDtfxhvronefOV9MoDj-GvUUiJ3TLfb8qc',
  authDomain: 'sistemsquared.firebaseapp.com',
  databaseURL: 'https://sistemsquared-default-rtdb.firebaseio.com',
  projectId: 'sistemsquared',
  storageBucket: 'sistemsquared.firebasestorage.app',
  messagingSenderId: '43452051582',
  appId: '1:43452051582:web:08a19296448eb66d0b282f'
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

let projects = {};
let materialsByProject = {};
let stopProjects = null;
let stopMaterials = null;
let active = false;
let renderQueued = false;
let filters = { search: '', supplier: 'todos', project: 'todos', status: 'todos', history: false };
let profileRole = ''; let stopProfile = null; const selected = new Set();

function currentRoute() {
  return location.hash.replace(/^#/, '') || 'dashboard';
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[character]);
}

function normalize(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

function formatQty(value) {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 }).format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return 'Sem data';
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? 'Sem data' : new Intl.DateTimeFormat('pt-BR').format(date);
}

function todayISO() {
  const date = new Date();
  return logisticsToday(date);
}

function deliveryStatus(date) {
  if (!date) return 'sem-data';
  const today = todayISO();
  if (date < today) return 'atrasado';
  if (date === today) return 'hoje';
  return 'programado';
}

function statusLabel(status) {
  return ({
    atrasado: 'Atrasado',
    hoje: 'Entrega hoje',
    programado: 'Programado',
    'sem-data': 'Sem previsão'
  })[status] || 'Programado';
}

function firstUseful(...values) {
  return values.find(value => value !== undefined && value !== null && String(value).trim() !== '');
}

function measureText(material = {}) {
  const explicit = firstUseful(material.dimensions, material.medidas, material.measurements);
  if (explicit) return String(explicit).trim();

  const details = material.sourceDetails || {};
  const width = firstUseful(material.width, material.largura, details.LARGURA, details.L);
  const height = firstUseful(material.height, material.altura, details.ALTURA, details.A, details.H);
  const length = firstUseful(material.length, material.comprimento, material.medida, details.COMPRIMENTO, details.MEDIDA);
  const parts = [width, height, length]
    .filter(value => value !== undefined && value !== null && String(value).trim() !== '')
    .map(value => String(value).trim());

  return parts.length ? parts.join(' × ') : '';
}

function directToPainting(material = {}) {
  return Boolean(
    material.paintingRequired
    && allocation(material).purchaseQty > 0
    && material.purchaseDeliveryDestination === 'pintura'
  );
}

function pendingRows() {
  const rows = [];

  Object.entries(materialsByProject || {}).forEach(([projectId, collection]) => {
    const project = projects[projectId] || {};
    Object.entries(collection || {}).forEach(([materialId, material]) => {
      const alloc = allocation(material);
      if (!(alloc.purchaseQty > 0) || !purchaseCommitted(material)) return;

      const received = receivedPurchaseQty(material);
      if (received >= alloc.purchaseQty - 0.000001) return;

      const supplier = String(material.supplier || '').trim() || 'Fornecedor não informado';
      const projectName = project.name || project.code || 'Obra sem nome';
      const projectCode = project.code || '';
      const logistics = logisticsInfo(material);
      const status = logistics.status;

      rows.push({
        projectId,
        materialId,
        project,
        material: { ...material, id: material.id || materialId, projectId },
        supplier,
        projectName,
        projectCode,
        purchaseQty: alloc.purchaseQty,
        receivedQty: received,
        pendingQty: Math.max(0, alloc.purchaseQty - received),
        status, logistics,
        direct: directToPainting(material)
      });
    });
  });

  const weight = { atrasado: 0, 'coleta-atrasada': 0, 'transporte-atrasado': 0, hoje: 1, 'coleta-sem-data': 2, 'sem-data': 2, coleta: 3, transporte: 4, reprogramado: 5, programado: 6 };
  return rows.sort((a, b) => {
    return weight[a.status] - weight[b.status]
      || String(a.logistics.date || '9999-99-99').localeCompare(String(b.logistics.date || '9999-99-99'))
      || a.supplier.localeCompare(b.supplier, 'pt-BR')
      || a.projectName.localeCompare(b.projectName, 'pt-BR')
      || String(a.material.description || '').localeCompare(String(b.material.description || ''), 'pt-BR');
  });
}

function filteredRows(allRows) {
  const search = normalize(filters.search);
  return allRows.filter(row => {
    const material = row.material;
    const haystack = normalize([
      row.supplier,
      row.projectName,
      row.projectCode,
      row.project.client,
      material.orderNumber,
      material.code,
      material.description,
      material.category,
      material.color,
      measureText(material)
    ].filter(Boolean).join(' '));

    return (!search || haystack.includes(search))
      && (filters.supplier === 'todos' || row.supplier === filters.supplier)
      && (filters.project === 'todos' || row.projectId === filters.project)
      && (filters.status === 'todos' || (filters.status === 'ativos' ? row.logistics.overdue : filters.status === 'coleta' ? ['coleta','coleta-sem-data'].includes(row.status) : row.status === filters.status)) && (!filters.history || row.logistics.history);
  });
}

function supplierOptions(rows) {
  return [...new Set(rows.map(row => row.supplier))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function projectOptions(rows) {
  const map = new Map();
  rows.forEach(row => {
    map.set(row.projectId, row.projectCode ? `${row.projectCode} - ${row.projectName}` : row.projectName);
  });
  return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
}

function toast(message, type = 'success') {
  const host = $('#toastHost');
  if (!host) return;
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.textContent = message;
  host.appendChild(element);
  setTimeout(() => element.remove(), 3600);
}

function ensureStyle() {
  if ($('#globalReceivingStyle')) return;
  const style = document.createElement('style');
  style.id = 'globalReceivingStyle';
  style.textContent = `
    .gr-shell{display:grid;gap:17px}
    .gr-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;padding:22px 24px;border-radius:20px;background:linear-gradient(135deg,#0f172a,#164e63);color:#fff;box-shadow:0 14px 30px rgba(15,23,42,.13)}
    .gr-hero h2{margin:6px 0 5px;color:#fff;font-size:25px}.gr-hero p{margin:0;color:rgba(255,255,255,.68);font-size:13px}.gr-eyebrow{font-size:10px;font-weight:800;letter-spacing:.09em;color:#a5f3fc}
    .gr-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.gr-kpi{padding:16px;background:#fff;border:1px solid var(--border);border-radius:16px;box-shadow:0 5px 16px rgba(15,23,42,.035)}.gr-kpi span{display:block;color:#64748b;font-size:11px;font-weight:700}.gr-kpi strong{display:block;margin-top:6px;color:#0f172a;font-size:23px}.gr-kpi small{display:block;margin-top:4px;color:#94a3b8;font-size:10px}.gr-kpi.danger strong{color:#b91c1c}
    .gr-filters{display:grid;grid-template-columns:minmax(250px,1.5fr) repeat(3,minmax(170px,.7fr));gap:10px;padding:13px;background:#fff;border:1px solid var(--border);border-radius:16px}.gr-filters input,.gr-filters select{width:100%;height:42px;border:1px solid #d8e0e8;border-radius:11px;background:#f8fafc;padding:0 12px;font:inherit;color:#0f172a;outline:none}.gr-filters input:focus,.gr-filters select:focus{background:#fff;border-color:#0f766e;box-shadow:0 0 0 3px rgba(15,118,110,.1)}
    .gr-table-card{background:#fff;border:1px solid var(--border);border-radius:18px;overflow:hidden;box-shadow:0 5px 16px rgba(15,23,42,.035)}.gr-table-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 17px;border-bottom:1px solid var(--border)}.gr-table-head h3{margin:0;color:#0f172a;font-size:16px}.gr-table-head span{color:#64748b;font-size:11px;font-weight:700}.gr-table-wrap{overflow:auto}.gr-table{width:100%;min-width:1160px;border-collapse:collapse}.gr-table th{padding:12px 14px;background:#f8fafc;color:#64748b;font-size:10px;text-transform:uppercase;letter-spacing:.045em;text-align:left;white-space:nowrap;border-bottom:1px solid var(--border)}.gr-table td{padding:13px 14px;border-bottom:1px solid #edf1f4;vertical-align:middle;color:#334155;font-size:12px}.gr-table tr:last-child td{border-bottom:0}.gr-table tr:hover td{background:#fbfdfd}
    .gr-logistics-toolbar,.gr-logistics-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.gr-logistics-toolbar{padding:8px 0}.gr-logistics-actions{min-width:170px}.gr-kpi[data-gr-filter]{cursor:pointer}.gr-reprogramado{background:#dbeafe;color:#1d4ed8}.gr-coleta,.gr-coleta-sem-data{background:#fef3c7;color:#92400e}.gr-transporte{background:#ede9fe;color:#6d28d9}.gr-coleta-atrasada,.gr-transporte-atrasado{background:#fee2e2;color:#b91c1c}.gr-history-list{max-height:240px;overflow:auto;padding:8px;list-style:none}.gr-history-list li{padding:8px 0;border-bottom:1px solid #e2e8f0}
    .gr-main{display:block;max-width:310px;color:#0f172a;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gr-sub{display:block;margin-top:4px;color:#64748b;font-size:10px}.gr-project{min-width:170px}.gr-qty{min-width:165px}.gr-qty strong{display:block;color:#0f172a;font-size:12px}.gr-track{height:5px;margin-top:7px;border-radius:999px;background:#e8eef3;overflow:hidden}.gr-track i{display:block;height:100%;border-radius:inherit;background:#0f766e}.gr-pill{display:inline-flex;padding:5px 8px;border-radius:999px;font-size:10px;font-weight:800;white-space:nowrap}.gr-atrasado{background:#fee2e2;color:#b91c1c}.gr-hoje{background:#cffafe;color:#155e75}.gr-programado{background:#dcfce7;color:#166534}.gr-sem-data{background:#f1f5f9;color:#475569}.gr-direct{display:block;margin-top:5px;color:#7e22ce;font-size:10px;font-weight:700}.gr-empty{padding:38px;text-align:center;color:#64748b}.gr-empty strong{display:block;margin-bottom:5px;color:#0f172a;font-size:16px}
    @media(max-width:1050px){.gr-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.gr-filters{grid-template-columns:1fr 1fr}}
    @media(max-width:650px){.gr-hero{align-items:flex-start;flex-direction:column}.gr-kpis,.gr-filters{grid-template-columns:1fr}.gr-table-head{align-items:flex-start;flex-direction:column}}
  `;
  document.head.appendChild(style);
}

function setTopbarMode(enabled) {
  const projectWrap = $('.project-select-wrap');
  if (!projectWrap) return;
  if (enabled) {
    if (!projectWrap.dataset.globalReceivingHidden) {
      projectWrap.dataset.globalReceivingHidden = '1';
      projectWrap.dataset.previousDisplay = projectWrap.style.display || '';
    }
    projectWrap.style.display = 'none';
  } else if (projectWrap.dataset.globalReceivingHidden) {
    projectWrap.style.display = projectWrap.dataset.previousDisplay || '';
    delete projectWrap.dataset.globalReceivingHidden;
    delete projectWrap.dataset.previousDisplay;
  }
}

function renderRow(row) {
  const material = row.material;
  const receivedPercent = row.purchaseQty > 0 ? clamp((row.receivedQty / row.purchaseQty) * 100, 0, 100) : 0;
  const projectLabel = row.projectCode ? `${row.projectCode} - ${row.projectName}` : row.projectName;
  const measure = measureText(material);

  return `<tr>
    <td class="gr-project"><span class="gr-main" title="${escapeHtml(projectLabel)}">${escapeHtml(projectLabel)}</span><span class="gr-sub">${escapeHtml(row.project.client || row.project.address || 'Cliente/local não informado')}</span></td>
    <td><span class="gr-main" title="${escapeHtml(material.description || 'Sem descrição')}">${escapeHtml(material.description || 'Sem descrição')}</span><span class="gr-sub">${escapeHtml([material.code, material.category, measure].filter(Boolean).join(' · ') || 'Sem código')}</span></td>
    <td><span class="gr-main">${escapeHtml(row.supplier)}</span><span class="gr-sub">${escapeHtml(material.orderNumber ? `Pedido ${material.orderNumber}` : 'Pedido não informado')}</span></td>
    <td class="gr-qty"><strong>${formatQty(row.receivedQty)} / ${formatQty(row.purchaseQty)} ${escapeHtml(material.unit || 'un')}</strong><div class="gr-track"><i style="width:${receivedPercent}%"></i></div><span class="gr-sub">Falta receber: ${formatQty(row.pendingQty)} ${escapeHtml(material.unit || 'un')}</span></td>
    <td>${formatDate(row.logistics.date)}${row.logistics.mode === 'coleta' ? '<span class="gr-sub">Previsão de coleta</span>' : ''}${row.logistics.original && row.logistics.original !== row.logistics.date ? `<span class="gr-sub">Original: ${formatDate(row.logistics.original)}</span>` : ''}${row.direct ? '<span class="gr-direct">Entrega direta na pintura</span>' : ''}</td>
    <td><span class="gr-pill gr-${row.status}">${logisticsLabel(row.status)}</span>${row.logistics.history ? '<span class="gr-sub">Histórico de atraso</span>' : ''}${material.nextFollowUpDate ? `<span class="gr-sub">Cobrar: ${formatDate(material.nextFollowUpDate)}</span>` : ''}${material.pickupResponsible && row.logistics.mode === 'coleta' ? `<span class="gr-sub">${escapeHtml(material.pickupResponsible)}</span>` : ''}</td>
    <td><div class="gr-logistics-actions">${['gerente','compras','almoxarifado'].includes(profileRole) ? `<label class="gr-sub"><input type="checkbox" data-logistics-select="${escapeHtml(row.projectId)}:${escapeHtml(row.materialId)}" ${selected.has(row.projectId+':'+row.materialId)?'checked':''}/> Selecionar</label>` : ''}<button type="button" class="btn btn-ghost btn-sm" data-logistics-open="${escapeHtml(row.projectId)}:${escapeHtml(row.materialId)}">${['gerente','compras','almoxarifado'].includes(profileRole)?'Atualizar prazo / situação':'Histórico'}</button><button type="button" class="btn btn-secondary btn-sm" data-global-receive="${escapeHtml(row.projectId)}:${escapeHtml(row.materialId)}">${row.direct ? 'Confirmar na pintura' : 'Confirmar chegada'}</button></div></td>
  </tr>`;
}

function render() {
  renderQueued = false;
  if (!active || currentRoute() !== 'recebimento') return;

  ensureStyle();
  setTopbarMode(true);

  const view = $('#view');
  if (!view) return;

  const allRows = pendingRows();
  const activeKeys=new Set(allRows.map(r=>r.projectId+':'+r.materialId));for(const key of selected)if(!activeKeys.has(key))selected.delete(key);
  const rows = filteredRows(allRows);
  const suppliers = supplierOptions(allRows);
  const works = projectOptions(allRows);
  const overdue = allRows.filter(row => row.logistics.overdue).length;
  const today = allRows.filter(row => row.status === 'hoje').length;
  const noDate = allRows.filter(row => row.status === 'sem-data').length;

  $('#pageTitle').textContent = 'Recebimento';
  $('#pageSubtitle').textContent = 'Entregas pendentes de todos os fornecedores e todas as obras';
  $$('.nav-item').forEach(item => item.classList.toggle('active', item.dataset.route === 'recebimento'));

  view.innerHTML = `<div id="globalReceivingRoot" class="gr-shell">
    <section class="gr-hero"><div><span class="gr-eyebrow">VISÃO GLOBAL DE ENTREGAS</span><h2>Recebimentos de todas as obras</h2><p>Filtre por fornecedor e veja, em uma única fila, tudo o que ainda precisa chegar e para qual obra.</p></div></section>
    <section class="gr-kpis">
      <article class="gr-kpi"><span>Itens aguardando</span><strong>${allRows.length}</strong><small>em todas as obras</small></article>
      <article class="gr-kpi"><span>Fornecedores</span><strong>${suppliers.length}</strong><small>com entrega pendente</small></article>
      <article class="gr-kpi danger" data-gr-filter="ativos" tabindex="0" role="button"><span>Atrasos ativos</span><strong>${overdue}</strong><small>exigem ação agora</small></article>
      <article class="gr-kpi" data-gr-filter="reprogramado" tabindex="0" role="button"><span>Reprogramados</span><strong>${allRows.filter(r=>r.status==='reprogramado').length}</strong><small>novo prazo vigente</small></article>
      <article class="gr-kpi" data-gr-filter="coleta" tabindex="0" role="button"><span>Aguardando coleta</span><strong>${allRows.filter(r=>r.logistics.mode==='coleta'&&!r.logistics.overdue).length}</strong><small>inclui coleta a programar</small></article>
      <article class="gr-kpi" data-gr-filter="transporte" tabindex="0" role="button"><span>Em transporte</span><strong>${allRows.filter(r=>r.status==='transporte').length}</strong><small>em trânsito</small></article>
      <article class="gr-kpi" data-gr-filter="hoje" tabindex="0" role="button"><span>Entrega hoje</span><strong>${today}</strong><small>previsão de chegada hoje</small></article><article class="gr-kpi" data-gr-filter="sem-data" tabindex="0" role="button"><span>Sem previsão</span><strong>${noDate}</strong><small>sem data de chegada</small></article>
    </section>
    <section class="gr-filters">
      <input id="globalReceivingSearch" type="search" autocomplete="off" placeholder="Buscar obra, material, fornecedor ou pedido" value="${escapeHtml(filters.search)}" />
      <select id="globalReceivingSupplier"><option value="todos">Todos os fornecedores</option>${suppliers.map(supplier => `<option value="${escapeHtml(supplier)}" ${filters.supplier === supplier ? 'selected' : ''}>${escapeHtml(supplier)}</option>`).join('')}</select>
      <select id="globalReceivingProject"><option value="todos">Todas as obras</option>${works.map(([id, label]) => `<option value="${escapeHtml(id)}" ${filters.project === id ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>
      <select id="globalReceivingStatus"><option value="todos">Todas as situações</option>${["ativos","atrasado","reprogramado","coleta","coleta-sem-data","coleta-atrasada","transporte","transporte-atrasado","hoje","programado","sem-data"].map(s=>`<option value="${s}" ${filters.status===s?"selected":""}>${s==="ativos"?"Atrasos ativos":logisticsLabel(s)}</option>`).join("")}</select>
    </section>
    <section class="gr-logistics-toolbar"><label><input type="checkbox" id="grHistory" ${filters.history?"checked":""}/> Possui histórico de atraso</label>${["gerente","compras","almoxarifado"].includes(profileRole)?`<button type="button" class="btn btn-ghost btn-sm" id="grSelectVisible">Selecionar resultados visíveis</button><button type="button" class="btn btn-ghost btn-sm" id="grSelectOrder">Selecionar mesmo pedido</button><button type="button" class="btn btn-ghost btn-sm" id="grClearSelected">Limpar seleção</button><button type="button" class="btn btn-primary btn-sm" id="grBatch" ${selected.size?"":"disabled"}>Atualizar selecionados (${selected.size})</button>`:""}</section>
    <section class="gr-table-card">
      <header class="gr-table-head"><h3>Fila de recebimentos</h3><span>${rows.length} de ${allRows.length} item${allRows.length === 1 ? '' : 's'}</span></header>
      ${rows.length ? `<div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Obra</th><th>Material</th><th>Fornecedor / pedido</th><th>Quantidade recebida</th><th>Previsão</th><th>Situação</th><th>Ação</th></tr></thead><tbody>${rows.map(renderRow).join('')}</tbody></table></div>` : '<div class="gr-empty"><strong>Nenhum recebimento encontrado</strong>Ajuste os filtros ou registre novas compras com previsão de entrega.</div>'}
    </section>
  </div>`;

  bindControls(view);
}

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => setTimeout(render, 0));
}

function bindControls(root) {
  $('#grHistory',root)?.addEventListener('change', e=>{filters.history=e.target.checked;queueRender()});
  $$('[data-gr-filter]',root).forEach(el=>{const act=()=>{filters.status=filters.status===el.dataset.grFilter?'todos':el.dataset.grFilter;queueRender()};el.addEventListener('click',act);el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();act()}})});
  $$('[data-logistics-select]',root).forEach(el=>el.addEventListener('change',()=>{if(el.checked)selected.add(el.dataset.logisticsSelect);else selected.delete(el.dataset.logisticsSelect);const b=$('#grBatch',root);if(b){b.disabled=!selected.size;b.textContent='Atualizar selecionados ('+selected.size+')'}}));
  $('#grSelectVisible',root)?.addEventListener('click',()=>{$$('tr:not([hidden]) [data-logistics-select]',root).forEach(e=>selected.add(e.dataset.logisticsSelect));queueRender()});
  $('#grSelectOrder',root)?.addEventListener('click',()=>{if(selected.size!==1){toast('Selecione um material do pedido primeiro.','error');return}const first=pendingRows().find(r=>selected.has(r.projectId+':'+r.materialId));if(!first?.material.orderNumber){toast('O material não possui número de pedido.','error');return}pendingRows().filter(r=>r.supplier===first.supplier&&r.material.orderNumber===first.material.orderNumber).forEach(r=>selected.add(r.projectId+':'+r.materialId));queueRender()});
  $('#grClearSelected',root)?.addEventListener('click',()=>{selected.clear();queueRender()});
  $('#grBatch',root)?.addEventListener('click',()=>openLogistics([...selected]));
  $('#globalReceivingSearch', root)?.addEventListener('input', event => {
    filters.search = event.target.value;
    const position = event.target.selectionStart;
    queueRender();
    setTimeout(() => {
      const input = $('#globalReceivingSearch');
      input?.focus();
      input?.setSelectionRange(position, position);
    }, 0);
  });
  $('#globalReceivingSupplier', root)?.addEventListener('change', event => {
    filters.supplier = event.target.value;
    queueRender();
  });
  $('#globalReceivingProject', root)?.addEventListener('change', event => {
    filters.project = event.target.value;
    queueRender();
  });
  $('#globalReceivingStatus', root)?.addEventListener('change', event => {
    filters.status = event.target.value;
    queueRender();
  });
  $$('[data-global-receive]', root).forEach(button => button.addEventListener('click', () => {
    const separator = button.dataset.globalReceive.indexOf(':');
    const projectId = button.dataset.globalReceive.slice(0, separator);
    const materialId = button.dataset.globalReceive.slice(separator + 1);
    const material = materialsByProject[projectId]?.[materialId];
    if (!material || profileRole==='supervisor') return;
    if (directToPainting(material)) openDirectModal(projectId, materialId, material);
    else openReceiveModal(projectId, materialId, material);
  }));
}

function closeModal() {
  const root = $('#modalRoot');
  if (root) root.innerHTML = '';
}

async function recalculateProject(projectId) {
  const snapshot = await get(ref(db, `materials/${projectId}`));
  await set(ref(db, `projectSummaries/${projectId}`), summaryForMaterials(snapshot.val() || {}));
}

function bindModalClose(root) {
  $$('[data-global-receive-close]', root).forEach(button => button.addEventListener('click', closeModal));
  $('[data-global-receive-backdrop]', root)?.addEventListener('click', event => {
    if (event.target === event.currentTarget && !$('#grSaveLogistics')?.disabled) closeModal();
  });
}


const logisticsActionNames={reprogramar:'Reprogramar recebimento',coleta:'Aguardando coleta',transporte:'Em transporte',cobranca:'Registrar cobrança',historico:'Consultar histórico'};
function historyHtml(m){
 const info=logisticsInfo(m);
 const entries=Object.values(m.deliveryEtaHistory||{}).sort((a,b)=>Number(b.createdAt)-Number(a.createdAt));
 return '<p>Primeiro prazo conhecido: <strong>'+formatDate(info.original)+'</strong> · Previsão de chegada: <strong>'+formatDate(m.deliveryEta)+'</strong></p><ul class="gr-history-list">'+(entries.length?entries.map(e=>'<li><strong>'+escapeHtml(logisticsActionNames[e.type]||e.type||'Atualização')+'</strong> · '+escapeHtml(new Date(e.createdAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}))+'<br>'+formatDate(e.previousDate)+' → '+formatDate(e.newDate)+(e.missed?' · Prazo vencido':'')+'<br>'+escapeHtml(e.reason||'')+(e.responsible?' · '+escapeHtml(e.responsible):'')+'<br><small>'+escapeHtml(e.userName||e.userId||'')+'</small></li>').join(''):'<li>Nenhuma alteração registrada.</li>')+'</ul>';
}
function openLogistics(keys){
 const root=$('#modalRoot'); if(!root||!keys.length)return;
 const items=keys.map(key=>{const [projectId,materialId]=key.split(':');return {projectId,materialId,material:materialsByProject[projectId]?.[materialId]}}).filter(r=>r.material);
 if(!items.length)return;
 const single=items.length===1?items[0].material:null;
 const pending=items.every(r=>purchaseCommitted(r.material)&&receivedPurchaseQty(r.material)<allocation(r.material).purchaseQty-0.000001);
 const actions=Object.keys(logisticsActionNames).filter(a=>a==='historico'?!!single:pending&&canLogistics(profileRole,a));
 if(!actions.length)return;
 root.innerHTML='<div class="modal-backdrop" data-global-receive-backdrop><section class="modal modal-sm" role="dialog" aria-modal="true"><header class="modal-head"><div><h2>Prazo e situação logística</h2><p>'+escapeHtml(single?single.description:items.length+' materiais selecionados')+'</p></div><button class="icon-btn modal-close" data-global-receive-close>×</button></header><div class="modal-body"><form id="grLogisticsForm" class="form-grid"><label class="field full"><span>Ação</span><select name="action">'+actions.map(a=>'<option value="'+a+'">'+logisticsActionNames[a]+'</option>').join('')+'</select></label><div id="grLogisticsFields" class="full"></div></form></div><footer class="modal-foot"><button class="btn btn-ghost" data-global-receive-close>Fechar</button><button class="btn btn-primary" id="grSaveLogistics" type="button">Salvar atualização</button></footer></section></div>';
 bindModalClose(root);
 const form=$('#grLogisticsForm',root), button=$('#grSaveLogistics',root), fields=$('#grLogisticsFields',root);
 function draw(){const a=form.elements.action.value;button.hidden=a==='historico';if(a==='historico'){fields.innerHTML=historyHtml(single);return}const date=a==='coleta'?single?.pickupEta:a==='cobranca'?single?.nextFollowUpDate:single?.deliveryEta;fields.innerHTML=(single?'<p>Prazo original conhecido: '+formatDate(logisticsInfo(single).original)+' · Chegada: '+formatDate(single.deliveryEta)+'</p>':'')+'<label class="field"><span>'+(a==='coleta'?'Previsão de coleta (opcional)':a==='cobranca'?'Próxima cobrança':'Nova previsão de chegada')+'</span><input name="date" type="date" min="'+logisticsToday()+'" '+(a==='coleta'?'':'required')+' value="'+escapeHtml(date&&date>=logisticsToday()?date:'')+'"></label>'+(a==='coleta'?'<label class="field"><span>Responsável pela coleta</span><input name="responsible" value="'+escapeHtml(single?.pickupResponsible||'')+'"></label>':'')+'<label class="field"><span>Motivo / observação</span><textarea name="reason" required rows="3"></textarea></label>'}
 form.elements.action.addEventListener('change',draw);draw();
 let saving=false;
 button.addEventListener('click',async()=>{
  if(saving||!form.reportValidity())return;
  const data=Object.fromEntries(new FormData(form).entries());const user=auth.currentUser;
  if(!user||!canLogistics(profileRole,data.action)||data.action==='historico')return;
  saving=true;button.disabled=true;button.textContent='Salvando…';$$('[data-global-receive-close]',root).forEach(b=>b.disabled=true);
  const successful=[],failed=[],projectsChanged=new Set();
  for(const row of items){
   try{
    const base='materials/'+row.projectId+'/'+row.materialId;
    const key=push(ref(db,base+'/deliveryEtaHistory')).key;const timestamp=Date.now();
    const latest=(await get(ref(db,base))).val();if(!latest)throw Error('Material removido.');
    logisticsPatch(latest,data.action,data,user.uid,key,timestamp);
    const result=await runTransaction(ref(db,base),current=>{
     if(!current||!purchaseCommitted(current)||receivedPurchaseQty(current)>=allocation(current).purchaseQty-0.000001)return;
     const patch=logisticsPatch(current,data.action,data,user.uid,key,timestamp);
     patch.deliveryEtaHistory[key].userName=user.email||user.uid;
     const merged={...current,...patch,updatedAt:timestamp,updatedBy:user.uid};merged.status=deriveStatus(merged);return merged;
    },{applyLocally:false});
    if(!result.committed)throw Error('Material já recebido ou não disponível.');
    successful.push(row.materialId);selected.delete(row.projectId+':'+row.materialId);projectsChanged.add(row.projectId);
    try{await set(push(ref(db,'activities/'+row.projectId)),{type:'logistica_'+data.action,message:logisticsActionNames[data.action]+': '+row.material.description+' · '+(data.date||'sem data')+' · '+data.reason,materialId:row.materialId,userId:user.uid,userName:user.email||'Usuário',createdAt:timestamp})}catch(e){console.error('Histórico está salvo no material; falha no registro de atividade',e)}
   }catch(e){failed.push((row.material.description||row.materialId)+': '+e.message)}
  }
  for(const projectId of projectsChanged){try{await recalculateProject(projectId)}catch(e){failed.push('Resumo da obra: '+e.message)}}
  saving=false;closeModal();queueRender();toast(successful.length+' material(is) atualizado(s).'+(failed.length?' Falhas: '+failed.join('; '):''),failed.length?'error':'success');
 });
}
document.addEventListener('click',event=>{const button=event.target.closest?.('[data-logistics-open]');if(button){event.preventDefault();openLogistics([button.dataset.logisticsOpen])}});

function openReceiveModal(projectId, materialId, material) {
  const alloc = allocation(material);
  const previous = receivedPurchaseQty(material);
  const project = projects[projectId] || {};
  const root = $('#modalRoot');
  if (!root) return;

  root.innerHTML = `<div class="modal-backdrop" data-global-receive-backdrop><section class="modal modal-sm" role="dialog" aria-modal="true" aria-label="Confirmar recebimento">
    <header class="modal-head"><div><h2>Confirmar chegada</h2><p>${escapeHtml(project.name || project.code || 'Obra')} · ${escapeHtml(material.description || 'Material')}</p></div><button type="button" class="icon-btn modal-close" data-global-receive-close>×</button></header>
    <div class="modal-body"><form id="globalReceiveForm" class="form-grid">
      <label class="field"><span>Quantidade total recebida</span><input name="qtyReceived" type="number" step="0.001" min="${previous}" max="${alloc.purchaseQty}" value="${Math.max(previous, alloc.purchaseQty)}" required /></label>
      <label class="field"><span>Data do recebimento</span><input name="receivedDate" type="date" value="${escapeHtml(material.receivedDate || todayISO())}" required /></label>
      <label class="field full"><span>Observação / divergência</span><textarea name="receiptNotes">${escapeHtml(material.receiptNotes || '')}</textarea></label>
    </form></div>
    <footer class="modal-foot"><button type="button" class="btn btn-ghost" data-global-receive-close>Cancelar</button><button id="saveGlobalReceive" type="button" class="btn btn-primary">Confirmar chegada</button></footer>
  </section></div>`;

  bindModalClose(root);
  $('#saveGlobalReceive', root)?.addEventListener('click', async event => {
    const form = $('#globalReceiveForm', root);
    if (!form?.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form).entries());
    const quantity = quantityNumber(material, data.qtyReceived);

    if (quantity < previous - 0.000001) {
      toast(`A quantidade total não pode diminuir. O valor atual é ${formatQty(previous)} ${material.unit || 'un'}.`, 'error');
      return;
    }
    if (quantity > alloc.purchaseQty + 0.000001) {
      toast(`A quantidade recebida não pode ultrapassar ${formatQty(alloc.purchaseQty)} ${material.unit || 'un'}.`, 'error');
      return;
    }

    const button = event.currentTarget;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = 'Salvando...';

    try {
      const timestamp = Date.now();
      const merged = {
        ...material,
        qtyReceived: quantity,
        receivedDate: data.receivedDate,
        receiptNotes: data.receiptNotes || ''
      };
      const base = `materials/${projectId}/${materialId}`;
      await update(ref(db), {
        [`${base}/qtyReceived`]: quantity,
        [`${base}/receivedDate`]: data.receivedDate,
        [`${base}/receiptNotes`]: data.receiptNotes || '',
        [`${base}/status`]: deriveStatus(merged),
        [`${base}/updatedAt`]: timestamp,
        [`${base}/updatedBy`]: auth.currentUser?.uid || ''
      });

      const activity = push(ref(db, `activities/${projectId}`));
      await set(activity, {
        type: 'receive',
        message: `Recebimento atualizado: ${material.description || 'Material'} · ${formatQty(quantity)} ${material.unit || 'un'}`,
        materialId,
        userId: auth.currentUser?.uid || '',
        userName: auth.currentUser?.email || 'Usuário',
        createdAt: timestamp
      });
      await recalculateProject(projectId);
      closeModal();
      toast('Recebimento atualizado.');
    } catch (error) {
      console.error('Falha ao confirmar recebimento global:', error);
      toast(error?.message || 'Não foi possível confirmar o recebimento.', 'error');
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  });
}

function openDirectModal(projectId, materialId, material) {
  const alloc = allocation(material);
  const previousDirect = clamp(quantityNumber(material, material.directPaintingDeliveredQty), 0, alloc.purchaseQty);
  const project = projects[projectId] || {};
  const root = $('#modalRoot');
  if (!root) return;

  root.innerHTML = `<div class="modal-backdrop" data-global-receive-backdrop><section class="modal modal-sm" role="dialog" aria-modal="true" aria-label="Confirmar entrega direta na pintura">
    <header class="modal-head"><div><h2>Confirmar entrega na pintura</h2><p>${escapeHtml(project.name || project.code || 'Obra')} · ${escapeHtml(material.description || 'Material')}</p></div><button type="button" class="icon-btn modal-close" data-global-receive-close>×</button></header>
    <div class="modal-body"><form id="globalDirectReceiveForm" class="form-grid">
      <label class="field"><span>Quantidade total entregue na pintura</span><input name="directPaintingDeliveredQty" type="number" step="0.001" min="${previousDirect}" max="${alloc.purchaseQty}" value="${Math.max(previousDirect, alloc.purchaseQty)}" required /></label>
      <label class="field"><span>Data da entrega</span><input name="directPaintingDeliveredDate" type="date" value="${escapeHtml(material.directPaintingDeliveredDate || todayISO())}" required /></label>
      <label class="field"><span>Empresa de pintura</span><input name="paintingSupplier" value="${escapeHtml(material.paintingSupplier || '')}" required /></label>
      <label class="field"><span>Previsão de retorno</span><input name="paintingEta" type="date" value="${escapeHtml(material.paintingEta || '')}" required /></label>
      <label class="field full"><span>Observações da entrega</span><textarea name="directPaintingNotes">${escapeHtml(material.directPaintingNotes || '')}</textarea></label>
      <div class="import-note full">A entrega será registrada na obra correta e seguirá diretamente para a etapa de pintura.</div>
    </form></div>
    <footer class="modal-foot"><button type="button" class="btn btn-ghost" data-global-receive-close>Cancelar</button><button id="saveGlobalDirectReceive" type="button" class="btn btn-primary">Confirmar entrega</button></footer>
  </section></div>`;

  bindModalClose(root);
  $('#saveGlobalDirectReceive', root)?.addEventListener('click', async event => {
    const form = $('#globalDirectReceiveForm', root);
    if (!form?.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form).entries());
    const quantity = quantityNumber(material, data.directPaintingDeliveredQty);

    if (quantity < previousDirect - 0.000001) {
      toast(`A quantidade total não pode diminuir. O valor atual é ${formatQty(previousDirect)} ${material.unit || 'un'}.`, 'error');
      return;
    }
    if (quantity > alloc.purchaseQty + 0.000001) {
      toast(`A entrega direta não pode ultrapassar ${formatQty(alloc.purchaseQty)} ${material.unit || 'un'}.`, 'error');
      return;
    }

    const button = event.currentTarget;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = 'Salvando...';

    try {
      const internalPaintingSent = Math.max(0, quantityNumber(material, material.paintingSentQty) - previousDirect);
      const paintingSentQty = clamp(internalPaintingSent + quantity, 0, alloc.required);
      const merged = {
        ...material,
        purchaseDeliveryDestination: 'pintura',
        directPaintingDeliveredQty: quantity,
        directPaintingDeliveredDate: data.directPaintingDeliveredDate,
        directPaintingNotes: data.directPaintingNotes || '',
        paintingSupplier: data.paintingSupplier,
        paintingEta: data.paintingEta,
        qtyReceived: quantity,
        paintingSentQty
      };
      const timestamp = Date.now();
      const base = `materials/${projectId}/${materialId}`;
      await update(ref(db), {
        [`${base}/purchaseDeliveryDestination`]: 'pintura',
        [`${base}/directPaintingDeliveredQty`]: quantity,
        [`${base}/directPaintingDeliveredDate`]: data.directPaintingDeliveredDate,
        [`${base}/directPaintingNotes`]: data.directPaintingNotes || '',
        [`${base}/paintingSupplier`]: data.paintingSupplier,
        [`${base}/paintingEta`]: data.paintingEta,
        [`${base}/qtyReceived`]: quantity,
        [`${base}/paintingSentQty`]: paintingSentQty,
        [`${base}/status`]: deriveStatus(merged),
        [`${base}/updatedAt`]: timestamp,
        [`${base}/updatedBy`]: auth.currentUser?.uid || ''
      });

      const activity = push(ref(db, `activities/${projectId}`));
      await set(activity, {
        type: 'entrega_direta_pintura',
        message: `Entrega direta na pintura registrada: ${material.description || 'Material'} · ${formatQty(quantity)} ${material.unit || 'un'}`,
        materialId,
        userId: auth.currentUser?.uid || '',
        userName: auth.currentUser?.email || 'Usuário',
        createdAt: timestamp
      });
      await recalculateProject(projectId);
      closeModal();
      toast('Entrega direta na pintura registrada.');
    } catch (error) {
      console.error('Falha ao confirmar entrega direta global:', error);
      toast(error?.message || 'Não foi possível registrar a entrega direta.', 'error');
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  });
}

function activate() {
  active = currentRoute() === 'recebimento';
  if (active) queueRender();
  else {
    setTopbarMode(false);
    if ($('#modalRoot [data-global-receive-backdrop]') && !$('#grLogisticsForm')) closeModal();
  }
}

onAuthStateChanged(auth, user => {
  stopProjects?.();
  stopMaterials?.();
  stopProfile?.();profileRole='';selected.clear();
  stopProjects = null;
  stopMaterials = null;
  projects = {};
  materialsByProject = {};

  if (!user) {
    active = false;
    setTopbarMode(false);
    closeModal();
    return;
  }

  stopProfile=onValue(ref(db,'users/'+user.uid),snapshot=>{profileRole=snapshot.val()?.role||'';queueRender()});
  stopProjects = onValue(ref(db, 'projects'), snapshot => {
    projects = snapshot.val() || {};
    queueRender();
  }, error => console.error('Falha ao carregar obras do recebimento global:', error));

  stopMaterials = onValue(ref(db, 'materials'), snapshot => {
    materialsByProject = snapshot.val() || {};
    queueRender();
  }, error => console.error('Falha ao carregar materiais do recebimento global:', error));

  activate();
});

document.addEventListener('click', event => {
  const routeButton = event.target.closest?.('[data-route]');
  if (!routeButton) return;
  setTimeout(activate, 50);
  setTimeout(activate, 220);
}, true);

window.addEventListener('hashchange', activate);

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('#grSaveLogistics')?.disabled) closeModal();
});

const view = $('#view');
if (view) {
  new MutationObserver(() => {
    if (active && currentRoute() === 'recebimento' && !$('#globalReceivingRoot')) queueRender();
  }).observe(view, { childList: true });
}

activate();
