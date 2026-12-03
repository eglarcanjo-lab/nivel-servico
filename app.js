'use strict';
/* =========================================================================
   Nível de Serviço — app pessoal offline
   Módulos: Hoje (iniciar dia) · Agenda · Visitas/checklist · Pendências e
   planos de ação · Promotores · Base de clientes · Cadastros
   Dados ficam só no aparelho (IndexedDB). Backup em JSON, exportação em CSV.
   ========================================================================= */

const APP_VERSION = '42';

/* ---------- utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const normCod = (c) => { const s = String(c ?? '').trim(); return /^\d+$/.test(s) ? String(parseInt(s, 10)) : s; };

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const dow = (s) => { const g = parse(s).getDay(); return g === 0 ? 7 : g; }; // 1=Seg … 7=Dom
const monday = (s) => addDays(s, 1 - dow(s));
const today = () => iso(new Date());
const weeksBetween = (a, b) => Math.round((parse(monday(b)) - parse(monday(a))) / (7 * 864e5));
const fmtBR = (s) => { if (!s) return ''; const d = parse(s); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const mesAno = (s) => parse(s).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const hm = (isoTs) => { if (!isoTs) return ''; const d = new Date(isoTs); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const pctTxt = (p) => (p == null ? '—' : `${Math.round(p * 100)}%`);

const DIAS = ['', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const DIA_VDE = ['', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM'];
const DIAS_SEMANA = [1, 2, 3, 4, 5, 6];
const TURNOS = { M: 'Manhã', T: 'Tarde', D: 'Dia todo' };
const TURNO_ORD = { M: 0, D: 1, T: 2 };
const TIPOS = { RN: 'Rota com RN', PROM: 'Rota com Promotor', IND: 'Rota independente', INT: 'Interno' };
const TIPO_CURTO = { RN: 'RN', PROM: 'PROM', IND: 'IND', INT: 'INT' };
const STATUS = { plan: 'Planejado', ok: 'Realizado', nao: 'Não realizado', reag: 'Reagendado' };
const STATUS_ICO = { plan: 'Planejado', ok: '✓ Feito', nao: '✗ Não', reag: '↻ Reag.' };
const PERIODOS = { 1: 'Semanal', 2: 'Quinzenal', 4: 'Mensal (a cada 4 sem.)' };
const RESP = ['Sim', 'Não', 'N/A'];

/* ---------- banco local (IndexedDB) ---------- */
const STORES = ['colaboradores', 'pdvs', 'agenda', 'config', 'clientes', 'pdvInfo', 'visitas', 'pendencias', 'planos', 'fotos', 'materiais', 'notas'];
const MEM_STORES = STORES.filter((s) => s !== 'config' && s !== 'fotos'); // ficam em memória
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('nivel-servico', 3);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of STORES) {
        if (d.objectStoreNames.contains(s)) continue;
        const os = d.createObjectStore(s, { keyPath: 'id' });
        if (s === 'fotos') os.createIndex('visitaId', 'visitaId');
      }
    };
    r.onsuccess = () => {
      // se outra aba (versão nova do app) precisar do banco, esta solta e recarrega
      r.result.onversionchange = () => { r.result.close(); location.reload(); };
      res(r.result);
    };
    r.onerror = () => rej(r.error);
    r.onblocked = () => {
      const v = document.querySelector('#view');
      if (v) v.innerHTML = '<div class="empty">O app está aberto em outra aba ou janela.<br>Feche as outras e esta continua sozinha.</div>';
    };
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const dbAll = (s) => tx(s, 'readonly', (os) => os.getAll());
const dbGet = (s, id) => tx(s, 'readonly', (os) => os.get(id));
const dbPut = (s, o) => tx(s, 'readwrite', (os) => os.put(o));
const dbPutMany = (s, arr) => tx(s, 'readwrite', (os) => { for (const o of arr) os.put(o); });
const dbDel = (s, id) => tx(s, 'readwrite', (os) => os.delete(id));
const dbClear = (s) => tx(s, 'readwrite', (os) => os.clear());

/* ---------- estado em memória ---------- */
const S = { config: null };
for (const s of MEM_STORES) S[s] = [];

async function save(store, obj) {
  obj.atualizado = new Date().toISOString();
  const arr = S[store];
  const i = arr.findIndex((x) => x.id === obj.id);
  if (i >= 0) arr[i] = obj; else arr.push(obj);
  await dbPut(store, obj);
  if (typeof agendarSync === 'function') agendarSync();
}
async function remove(store, id) {
  S[store] = S[store].filter((x) => x.id !== id);
  await dbDel(store, id);
  // guarda a exclusão para a sincronização entre aparelhos
  if (S.config) { S.config.excluidos = [...(S.config.excluidos || []), { s: store, id, em: new Date().toISOString() }].slice(-1000); await saveConfig(); }
  if (typeof agendarSync === 'function') agendarSync();
}
async function saveConfig() { await dbPut('config', S.config); }

const DEFAULT_CFG = {
  focos: ['Execução de PDV', 'Cobertura / Positivação', 'Pendências', 'Ativação de clientes', 'Merchandising / Ponto extra', 'Ruptura / Abastecimento', 'Possível CT', 'Treinamento do colaborador'],
  motivos: ['Reunião de Nível de Serviço', 'Relatórios / KPIs', 'Tratativa de pendências', 'Reunião com gerente', 'Treinamento', 'Administrativo'],
  checkRN: ['Menu NAB', 'Menu Cerveja', 'Cartazete', 'Cartão Preço', 'Bandô', 'Faixa'],
  checkPROM: ['Abastecimento de Gôndola', 'Precificação', 'FIFO / Validade', 'Limpeza de Geladeira', 'Ponto Extra', 'Planograma', 'Sem Ruptura'],
  tiposCT: ['Comodato', 'Acordo Comercial', 'Bonificação', 'Material de PDV', 'Visibilidade / Espaço', 'Outro'],
  minExec: 100,   // % mínimo para visita RN/independente contar como "Executado"
  minRota: 10,    // RN ROTA (setor 104 em diante): rota válida com AO MENOS N PDVs no dia
  minOff: 5,      // RN OFF (setores 101 a 103): rota válida com AO MENOS N PDVs no dia
  minProm: 1,     // promotor: dia conta com ao menos N PDVs
  metaProspect: 8, // KPI 12: meta de % conversão prospect no trimestre
  metaConect: 60,  // KPI 14: meta mensal de % coolers conectados
  metaNCV: 70,     // KPI 3: meta mensal de % novos cadastros visitados
  conectDesde: '2025-09-01', // freezers em comodato a partir desta emissão têm conectividade
  npsDims: ['Visita do RN', 'Disponibilidade de Produtos', 'Qualidade na Entrega'],
  materiais: ['Porta-cervejas', 'Porta-guardanapos', 'Avental', 'Cervegela', 'Bandô', 'Cardápio', 'Cartazete', 'Menu', 'Faixa', 'Jogo de mesa', 'Ombrelone', 'Brinde'],
};
const cfg = () => S.config;
/* RN ROTA x RN OFF: automático pelo setor (101–103 = OFF), ou definido no cadastro do RN */
const modalidade = (c) => c?.modalidade || (c?.setor && Number(c.setor) > 0 && Number(c.setor) <= 103 ? 'OFF' : 'ROTA');
const minDoColab = (c) => (c?.tipo === 'PROM' ? Number(cfg().minProm) || 1 : (modalidade(c) === 'OFF' ? Number(cfg().minOff) : Number(cfg().minRota)) || 0);

async function load() {
  db = await openDB();
  for (const s of MEM_STORES) S[s] = await dbAll(s);
  const conf = (await dbAll('config')).find((c) => c.id === 'main');
  if (!conf) {
    S.config = Object.assign({ id: 'main', ultimoBackup: null, criado: new Date().toISOString() }, structuredClone(DEFAULT_CFG));
    await saveConfig();
    let o = 0;
    // Nomes genéricos de propósito: o código é público. Renomeie em Cadastros.
    for (let i = 1; i <= 10; i++) await save('colaboradores', { id: uid(), nome: `RN ${pad(i)}`, tipo: 'RN', ativo: true, ordem: o++ });
    for (let i = 1; i <= 2; i++) await save('colaboradores', { id: uid(), nome: `Promotor ${pad(i)}`, tipo: 'PROM', ativo: true, ordem: o++ });
  } else {
    S.config = Object.assign(structuredClone(DEFAULT_CFG), conf); // completa campos novos
  }
  buildIndex();
}

/* ---------- consultas ---------- */
const colabs = (tipo, incluirInativos = false) =>
  S.colaboradores.filter((c) => c.tipo === tipo && (incluirInativos || c.ativo !== false))
    .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0) || a.nome.localeCompare(b.nome));
const colab = (id) => S.colaboradores.find((c) => c.id === id);
const colabNome = (id) => colab(id)?.nome || '(removido)';

let CLI = new Map(), CLI_IDX = [];
function buildIndex() {
  CLI = new Map(S.clientes.map((c) => [c.id, c]));
  CLI_IDX = S.clientes.map((c) => [norm(`${c.id} ${c.fantasia} ${c.razao} ${c.bairro} ${c.cidade}`), c]);
}
const cliente = (cod) => CLI.get(normCod(cod));
const nomeCli = (c) => (c?.fantasia || c?.razao || '').trim();
const geo = (cod) => S.pdvInfo.find((x) => x.id === normCod(cod) && x.lat != null);
function buscaClientes(q, max = 40) {
  const t = norm(q).split(' ').filter(Boolean);
  if (!t.length) return [];
  const out = [];
  for (const [s, c] of CLI_IDX) { if (t.every((w) => s.includes(w))) { out.push(c); if (out.length >= max) break; } }
  return out;
}

/* Roteiro do promotor: quais PDVs ele visita numa data */
function pdvsDoDia(promId, data) {
  const d = dow(data);
  return S.pdvs.filter((p) => {
    if (p.promotorId !== promId || p.ativo === false || !p.dias?.includes(d)) return false;
    const n = Number(p.cadaSemanas) || 1;
    if (n === 1) return true;
    const ini = p.inicio || data;
    if (data < monday(ini)) return false;
    return ((weeksBetween(ini, data) % n) + n) % n === 0;
  }).sort((a, b) => a.nome.localeCompare(b.nome));
}

const visitasDe = (agendaId) => S.visitas.filter((v) => v.agendaId === agendaId).sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));
const checklist = (tipo) => (tipo === 'PROM' ? cfg().checkPROM : cfg().checkRN);
function execPct(itens) {
  if (!itens?.some((i) => i.r)) return null;
  const aplic = itens.filter((i) => i.r !== 'N/A').length;
  if (!aplic) return null;
  return itens.filter((i) => i.r === 'Sim').length / aplic;
}
const minExecDe = (tipo) => (tipo === 'PROM' ? 1 : (Number(cfg().minExec) || 100) / 100);
const isExec = (v) => { const p = execPct(v.itens); return p != null && p >= minExecDe(v.tipo) - 1e-9; };
const pendAbertas = (cod) => S.pendencias.filter((p) => p.codigo === normCod(cod) && !p.resolvida);
const whoEntry = (a) => (a.tipo === 'INT' ? (a.motivo || 'Interno') : a.tipo === 'IND' ? 'Rota independente' : colabNome(a.colabId));

/* ---------- estado da interface ---------- */
const ui = Object.assign({ promId: null, promTab: 'agenda', pendTab: 'pend', pendFiltro: 'abertas' }, (() => {
  try { return JSON.parse(localStorage.getItem('ns-ui') || '{}'); } catch { return {}; }
})());
Object.assign(ui, { week: monday(today()), busca: '', pendBusca: '', baseBusca: '', cliBusca: '' });
const saveUI = () => { try { localStorage.setItem('ns-ui', JSON.stringify({ promId: ui.promId, promTab: ui.promTab, pendTab: ui.pendTab, pendFiltro: ui.pendFiltro, relMode: ui.relMode })); } catch {} };

/* ---------- feedback ---------- */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2400);
}

/* ---------- diálogo genérico ---------- */
const dlg = $('#dlg'), dform = $('#dlgform');
let dlgHandlers = {};
function openDialog(html, handlers = {}) {
  dform.innerHTML = html;
  dlgHandlers = handlers;
  if (!dlg.open) dlg.showModal();
  dform.scrollTop = 0; dlg.scrollTop = 0;
  handlers.onOpen?.(dform);
  const first = dform.querySelector('[autofocus]');
  if (first && matchMedia('(min-width: 600px)').matches) first.focus();
}
function closeDialog() {
  if (!dlg.open) return;
  const h = dlgHandlers; dlgHandlers = {};
  dlg.close(); dform.innerHTML = '';
  h.onClose?.();
}
dform.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (dlgHandlers.onSubmit) {
    const ok = await dlgHandlers.onSubmit(dform);
    if (ok !== false) { closeDialog(); render(); }
  }
});
dform.addEventListener('change', (e) => dlgHandlers.onChange?.(dform, e));
dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(); });
dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDialog(); });

const viewer = $('#viewer');
viewer.addEventListener('click', () => viewer.close());
function showPhoto(src) { $('#viewer img').src = src; viewer.showModal(); }

const radios = (name, map, val) =>
  Object.entries(map).map(([k, v]) => `<label><input type="radio" name="${name}" value="${esc(k)}" ${String(val) === String(k) ? 'checked' : ''}><span>${esc(v)}</span></label>`).join('');
const radiosList = (name, list, val) => radios(name, Object.fromEntries(list.map((x) => [x, x])), val);
const daysPicker = (sel = []) =>
  `<div class="chips">${DIAS_SEMANA.map((d) => `<label><input type="checkbox" name="dias" value="${d}" ${sel.includes(d) ? 'checked' : ''}><span>${DIAS[d]}</span></label>`).join('')}</div>`;
const options = (list, val, placeholder) =>
  (placeholder ? `<option value="">${esc(placeholder)}</option>` : '') +
  list.map((o) => `<option value="${esc(o.v)}" ${String(o.v) === String(val) ? 'selected' : ''}>${esc(o.t)}</option>`).join('');
const pctClass = (p, tipo) => (p == null ? '' : p >= minExecDe(tipo) - 1e-9 ? 'good' : p >= 0.5 ? 'mid' : 'bad');

/* =========================================================================
   HOJE — iniciar o dia
   ========================================================================= */
function viewHoje() {
  const d = today();
  const ents = S.agenda.filter((a) => a.data === d).sort((a, b) => TURNO_ORD[a.turno] - TURNO_ORD[b.turno]);
  const pend = S.pendencias.filter((p) => !p.resolvida).length;
  const atras = S.planos.filter((p) => !p.feito && p.prazo && p.prazo < d).length;
  const turnoAgora = new Date().getHours() < 12 ? 'M' : 'T';
  const offHoje = folgas().filter((f) => f.data === d);
  return `<div class="hoje-head"><div><h1>${DIAS[dow(d)]}, ${fmtBR(d)}</h1><small>${mesAno(d)}</small></div></div>
    ${offHoje.map((f) => `<div class="folga-tag ${f.para ? 'pessoa' : ''}" style="margin-bottom:12px">${TIPOS_FOLGA[f.tipo]?.split(' ')[0] || '📅'} ${esc(f.desc)} · ${f.para ? esc(colabNome(f.para)) + ' não trabalha hoje' : 'dia não trabalhado'}</div>`).join('')}
    <div class="stats">
      <a class="stat" href="#/pendencias"><b>${pend}</b><span>pendência(s) aberta(s)</span></a>
      <a class="stat ${atras ? 'warn' : ''}" href="#/pendencias" data-act="pend-tab" data-tab="planos"><b>${atras}</b><span>plano(s) de ação atrasado(s)</span></a>
    </div>
    ${avisosHtml()}
    ${(() => { const ph = prospHoje(); if (!ph.length) return ''; const rns = [...new Set(ph.map(rnProsp))];
      return `<details class="prosp-hoje-d" ${ui.prospHojeOpen ? 'open' : ''}><summary class="prosp-hoje"><b>🎯 ${ph.length} prospect(s) hoje</b><span>${esc(rns.join(', '))} · KPI 12 Conversão Prospect</span><span class="go">Ver ▾</span></summary>
        <div class="prosp-hoje-lista">${[...ph].sort((a, b) => rnProsp(a).localeCompare(rnProsp(b)) || a.nome.localeCompare(b.nome)).map(prospCard).join('')}
        <a class="sm-link" href="#/clientes" data-act="spo-hoje">Abrir no SPO ▶</a></div></details>`; })()}
    <h2 class="sec">Compromissos de hoje</h2>
    ${ents.length ? `<div class="bigs">${ents.map(bigCard).join('')}</div>` : '<div class="empty">Nada na agenda para hoje.</div>'}
    <div class="ctas">
      <button class="primary" data-act="new-entry" data-date="${d}" data-turno="${turnoAgora}" data-tipo="IND" data-go="1">▶ Rota independente agora</button>
      <button data-act="new-entry" data-date="${d}" data-turno="${turnoAgora}" data-go="1">+ Outro compromisso hoje</button>
    </div>`;
}

function bigCard(a) {
  const vs = visitasDe(a.id);
  const foco = [...(a.focos || []), a.focoTxt].filter(Boolean).join(' · ');
  const estado = a.fim ? `Encerrado ${hm(a.inicio)}–${hm(a.fim)}` : a.inicio ? `Em andamento desde ${hm(a.inicio)}` : STATUS[a.status];
  const btn = a.fim ? 'Ver' : a.inicio ? 'Continuar ▶' : 'Iniciar ▶';
  const extra = a.tipo === 'INT' ? `${S.planos.filter((p) => p.agendaId === a.id).length} plano(s) de ação` : `${vs.length} PDV(s) visitado(s) · ${vs.filter(isExec).length} executado(s)`;
  return `<a class="big t-${a.tipo}" href="#/dia/${a.id}">
    <span class="l1"><span class="badge">${TIPO_CURTO[a.tipo]}</span><b>${esc(whoEntry(a))}</b><small>${TURNOS[a.turno]}</small></span>
    ${foco ? `<span class="foco">🎯 ${esc(foco)}</span>` : ''}
    <span class="l3"><small>${estado} · ${extra}</small><span class="go">${btn}</span></span>
  </a>`;
}

/* =========================================================================
   EXECUÇÃO DO COMPROMISSO (#/dia/<id>)
   ========================================================================= */
function viewDia(id) {
  const a = S.agenda.find((x) => x.id === id);
  if (!a) return '<div class="empty">Compromisso não encontrado. <a href="#/hoje">Voltar</a></div>';
  const foco = [...(a.focos || []), a.focoTxt].filter(Boolean).join(' · ');
  const det = a.tipo === 'INT' ? a.motivoTxt : a.rota;
  return `<a class="back" href="#/hoje">‹ Hoje</a>
    <section class="exec-head t-${a.tipo}">
      <div class="l1"><span class="badge">${TIPO_CURTO[a.tipo]}</span><h1>${esc(whoEntry(a))}</h1></div>
      <small>${DIAS[dow(a.data)]} ${fmtBR(a.data)} · ${TURNOS[a.turno]}${det ? ' · ' + esc(det) : ''}</small>
      ${foco ? `<div class="foco">🎯 <b>Foco:</b> ${esc(foco)}</div>` : '<div class="foco muted">Sem foco definido</div>'}
      <div class="exec-actions">
        ${a.fim ? `<span class="pill done">Encerrado ${hm(a.inicio)}–${hm(a.fim)}</span><button class="sm ghost" data-act="entry-reopen" data-id="${a.id}">Reabrir</button>`
          : a.inicio ? `<span class="pill plan">Iniciado às ${hm(a.inicio)}</span><button class="primary" data-act="entry-end" data-id="${a.id}">Encerrar</button>`
          : `<button class="primary" data-act="entry-start" data-id="${a.id}">▶ Iniciar</button>`}
        <button class="sm ghost" data-act="edit-entry" data-id="${a.id}">Editar</button>
      </div>
    </section>
    ${a.tipo === 'INT' ? intSection(a) : routeSection(a)}`;
}

function routeSection(a) {
  const vs = visitasDe(a.id);
  const ex = vs.filter(isExec).length;
  const pend = S.pendencias.filter((p) => p.agendaId === a.id);
  const ct = vs.filter((v) => v.possivelCT === 'Sim').length;
  const cRN = colab(a.colabId), min = minDoColab(cRN);
  const doDia = a.tipo === 'RN' ? S.visitas.filter((v) => v.data === a.data && v.colabId === a.colabId && v.tipo === 'RN').length : vs.length;
  const meta = a.tipo === 'RN' ? `<small class="${doDia >= min ? 'okc' : ''}">${doDia >= min ? '✓ rota válida' : `RN ${modalidade(cRN)}: mín. ${min} PDVs`}</small>` : '';
  return `<div class="kpis">
      <div class="kpi"><b>${vs.length}</b><span>PDVs visitados</span>${meta}</div>
      <div class="kpi"><b>${ex}</b><span>Executados</span><small>${vs.length ? pctTxt(ex / vs.length) : '—'}</small></div>
      <div class="kpi"><b>${pend.filter((p) => !p.resolvida).length}</b><span>Pendências abertas</span><small>${pend.length} lançada(s)</small></div>
      <div class="kpi"><b>${(() => { const m = vs.map(npsMedia).filter((x) => x != null); return m.length ? (m.reduce((a, b) => a + b, 0) / m.length).toFixed(1) : '—'; })()}</b><span>NPS médio (1–5)</span><small>${vs.filter((v) => npsMedia(v) != null).length} respondido(s) · ${ct} possível CT</small></div>
    </div>
    ${a.tipo === 'RN' && a.colabId ? essHtml(a.colabId, a.data, false, a.id) : ''}
    <button class="primary wide" data-act="visita-add" data-agenda="${a.id}">+ Registrar PDV visitado</button>
    ${vs.length ? `<div class="vlist">${vs.map(visitCard).join('')}</div>` : '<div class="empty">Nenhum PDV registrado ainda.</div>'}`;
}

function visitCard(v) {
  const p = execPct(v.itens);
  const np = S.pendencias.filter((x) => x.visitaId === v.id).length;
  return `<button class="vcard" data-act="visita-edit" data-id="${v.id}">
    <span class="main"><b>${esc(v.nome)}</b><small>${esc(v.codigo)}${v.hora ? ' · ' + esc(v.hora) : ''}${v.possivelCT === 'Sim' ? ' · CT' : ''}</small></span>
    <span class="icons">${v.fotos?.length ? `📷${v.fotos.length}` : ''} ${np ? `⚠️${np}` : ''} ${geo(v.codigo) ? '📍' : ''}</span>
    ${npsMedia(v) != null ? `<span class="pct ${npsClass(npsMedia(v))}" title="NPS médio">★${npsMedia(v).toFixed(1)}</span>` : ''}
    <span class="pct ${pctClass(p, v.tipo)}">${pctTxt(p)}</span>
  </button>`;
}

function intSection(a) {
  const planos = S.planos.filter((p) => p.agendaId === a.id).sort(planoSort);
  return `<section class="card">
      <h3>Notas / ata</h3>
      <textarea rows="6" data-entry-field="notas" data-id="${a.id}" placeholder="O que foi tratado…">${esc(a.notas)}</textarea>
      <span class="hint">Salva automaticamente.</span>
    </section>
    <section class="card">
      <h3>Planos de ação</h3>
      <div class="addplano">
        <input id="pa-acao" placeholder="O que fazer">
        <input id="pa-resp" placeholder="Responsável">
        <label class="pa-ent">Data de entrega<input id="pa-prazo" type="date" required></label>
        <button data-act="plano-add" data-agenda="${a.id}">Adicionar</button>
      </div>
      ${planos.length ? `<div class="checks">${planos.map(planoItem).join('')}</div>` : '<span class="hint">Nenhum plano de ação ainda.</span>'}
    </section>`;
}

const planoSort = (a, b) => (a.feito - b.feito) || (a.prazo || '9').localeCompare(b.prazo || '9');
/* Plano de ação: o atraso é medido pela data de entrega (campo "prazo") */
const diasEntre = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
function prazoTxt(p) {
  if (!p.prazo) return { txt: 'sem data de entrega', cls: '' };
  if (p.feito) {
    const fim = p.feitoEm || today(), atraso = diasEntre(p.prazo, fim);
    return atraso > 0 ? { txt: `concluído ${fmtBR(fim)} · ${atraso} dia(s) de atraso`, cls: 'late' } : { txt: `concluído ${fmtBR(fim)} · no prazo`, cls: 'okc' };
  }
  const d = diasEntre(today(), p.prazo);
  if (d < 0) return { txt: `atrasado há ${-d} dia(s) · entrega era ${fmtBR(p.prazo)}`, cls: 'late' };
  if (d === 0) return { txt: 'entrega hoje', cls: 'warnc' };
  return { txt: `entrega ${fmtBR(p.prazo)} · falta(m) ${d} dia(s)`, cls: '' };
}
const noPrazo = (p) => p.feito && p.prazo && (p.feitoEm || today()) <= p.prazo;

function planoItem(p) {
  return `<div class="check ${p.feito ? 'done' : ''}">
    <input type="checkbox" data-plano="${p.id}" ${p.feito ? 'checked' : ''} aria-label="Concluído">
    <span class="txt tap" data-act="plano-abrir" data-id="${p.id}" role="button" tabindex="0"><b>${esc(p.acao)}</b><small>${p.codigo ? `<a href="#" data-act="pdv-detail" data-cod="${esc(p.codigo)}">${esc(p.nomePdv || p.codigo)}</a> · ` : ''}${p.resp ? esc(p.resp) + ' · ' : ''}${(() => { const x = prazoTxt(p); return `<span class="${x.cls}">${x.txt}</span>`; })()}${p.origem ? ' · ' + esc(p.origem) : ''}</small></span>
    <button type="button" class="icon sm danger" data-act="plano-del" data-id="${p.id}" aria-label="Excluir">×</button>
  </div>`;
}

/* ----- escolher PDV para a visita ----- */
function sugestoes(a) {
  if (a.tipo === 'RN') {
    const c = colab(a.colabId);
    if (!c?.setor) return { titulo: 'Dica: defina o Setor VDE deste RN em Cadastros para ver os PDVs dele aqui.', list: [] };
    const dia = DIA_VDE[dow(a.data)];
    const doSetor = S.clientes.filter((x) => x.setor === c.setor);
    const doDia = doSetor.filter((x) => (x.diaVisita || '').includes(dia));
    return doDia.length ? { titulo: `Setor ${c.setor} · visita de ${dia} (${doDia.length})`, list: doDia } : { titulo: `Setor ${c.setor} (${doSetor.length})`, list: doSetor };
  }
  if (a.tipo === 'PROM') {
    const ps = pdvsDoDia(a.colabId, a.data).map((p) => cliente(p.codigo) || { id: normCod(p.codigo) || p.id, fantasia: p.nome, bairro: p.bairro });
    return { titulo: `Roteiro do promotor (${ps.length})`, list: ps };
  }
  const cods = [...new Set(S.pendencias.filter((p) => !p.resolvida).map((p) => p.codigo))];
  const list = cods.map((c) => cliente(c) || { id: c, fantasia: S.pendencias.find((p) => p.codigo === c)?.nomePdv });
  return { titulo: `PDVs com pendência aberta (${list.length})`, list };
}

function openPicker(a) {
  const feitos = new Set(visitasDe(a.id).map((v) => v.codigo));
  const sug = sugestoes(a);
  const item = (c) => {
    const np = pendAbertas(c.id).length;
    return `<button type="button" class="item ${feitos.has(c.id) ? 'off' : ''}" data-act="pick" data-cod="${esc(c.id)}">
      <span class="main"><b>${esc(nomeCli(c) || c.id)}</b><small>${esc(c.id)}${c.bairro ? ' · ' + esc(c.bairro) : ''}${c.cidade ? ' · ' + esc(c.cidade) : ''}${c.diaVisita ? ' · ' + esc(c.diaVisita) : ''}</small></span>
      <span class="icons">${feitos.has(c.id) ? '✓' : ''}${np ? ` ⚠️${np}` : ''}${geo(c.id) ? ' 📍' : ''}</span></button>`;
  };
  const lista = (q) => {
    if (!q.trim()) {
      return `<p class="hint">${esc(sug.titulo)}</p>${sug.list.length ? `<div class="list">${sug.list.slice(0, 200).map(item).join('')}</div>` : ''}`;
    }
    const r = buscaClientes(q);
    return (r.length ? `<div class="list">${r.map(item).join('')}</div>` : `<p class="hint">Nenhum cliente ativo encontrado${S.clientes.length ? '' : ' (a base de clientes ainda não foi importada — veja Cadastros)'}.</p>`)
      + `<button type="button" class="sm" data-act="pick-manual">+ Usar "${esc(q.trim())}" como PDV fora da base</button>`;
  };
  openDialog(`<h2>Registrar PDV visitado</h2>
    <input type="search" id="pk-q" placeholder="Código, nome, bairro ou cidade" autocomplete="off" autofocus>
    <div id="pk-list">${lista('')}</div>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Fechar</button></div>`, {
    onOpen(f) { $('#pk-q', f).addEventListener('input', (e) => { $('#pk-list', f).innerHTML = lista(e.target.value); }); },
    onSubmit() { return false; },
    actions: {
      pick: (b) => criarVisita(a, b.dataset.cod),
      'pick-manual': () => {
        const nome = $('#pk-q').value.trim();
        const cod = prompt('Código do PDV (deixe em branco se não souber):', '') ?? null;
        if (cod === null) return;
        criarVisita(a, normCod(cod) || `SEM-${uid().slice(-5).toUpperCase()}`, nome);
      },
    },
    onClose: render,
  });
}

async function criarVisita(a, cod, nomeManual) {
  cod = normCod(cod);
  const ja = visitasDe(a.id).find((v) => v.codigo === cod);
  if (ja) { openVisita(ja.id); return; }
  const c = cliente(cod);
  const promPdv = S.pdvs.find((p) => normCod(p.codigo) === cod);
  const v = {
    id: uid(), agendaId: a.id, data: a.data, tipo: a.tipo, colabId: a.colabId || '',
    codigo: cod, nome: nomeManual || nomeCli(c) || promPdv?.nome || cod, hora: nowHM(),
    itens: checklist(a.tipo).map((n) => ({ n, r: '' })), aderido: '', possivelCT: '', tipoCT: '', obs: '', fotos: [],
    criado: new Date().toISOString(),
  };
  await save('visitas', v);
  if (!a.inicio) { a.inicio = new Date().toISOString(); await save('agenda', a); }
  openVisita(v.id);
}

/* ----- formulário da visita (salva sozinho) ----- */
function geoBlock(cod) {
  const g = geo(cod);
  if (!g) return `<button type="button" class="geo-btn" data-act="geo-save" data-cod="${esc(cod)}">📍 Marcar minha localização atual como local deste PDV</button>`;
  const ll = `${g.lat},${g.lng}`;
  return `<div class="geo ok"><span>📍 Local salvo em ${new Date(g.geoEm).toLocaleDateString('pt-BR')} <small>(±${Math.round(g.acc || 0)} m)</small><br><code>${ll}</code></span>
    <span class="geo-links"><a href="https://www.google.com/maps/search/?api=1&query=${ll}" target="_blank" rel="noopener">Ver no mapa</a>
    <a href="https://www.google.com/maps/dir/?api=1&destination=${ll}" target="_blank" rel="noopener">Como chegar</a>
    <button type="button" class="sm ghost" data-act="geo-copy" data-ll="${ll}">Copiar</button>
    <button type="button" class="sm ghost" data-act="geo-save" data-cod="${esc(cod)}">Atualizar</button></span></div>`;
}

function pendBlock(cod, visita) {
  const all = S.pendencias.filter((p) => p.codigo === normCod(cod)).sort((a, b) => a.resolvida - b.resolvida || (b.criada || '').localeCompare(a.criada || ''));
  const abertas = all.filter((p) => !p.resolvida), resolv = all.filter((p) => p.resolvida);
  return `${abertas.length ? `<div class="checks">${abertas.map(pendItem).join('')}</div>` : '<span class="hint">Nenhuma pendência aberta neste PDV.</span>'}
    ${resolv.length ? `<details><summary class="hint">${resolv.length} resolvida(s)</summary><div class="checks">${resolv.map(pendItem).join('')}</div></details>` : ''}
    ${visita ? `<div class="addrow"><input id="pend-new" placeholder="Nova pendência deste PDV…" enterkeyhint="done"><button type="button" data-act="pend-add">Adicionar</button></div>` : ''}`;
}

function pendItem(p, comPdv) {
  const nf = (p.fotos?.length || 0) + (p.fotosRes?.length || 0);
  return `<div class="check ${p.resolvida ? 'done' : ''}">
    <input type="checkbox" data-pend="${p.id}" ${p.resolvida ? 'checked' : ''} aria-label="Resolvida">
    <span class="txt tap" data-act="pend-abrir" data-id="${p.id}" role="button" tabindex="0"><b>${esc(p.descricao)}</b><small>${comPdv === true ? (p.codigo ? `<a href="#" data-act="pdv-detail" data-cod="${esc(p.codigo)}">${esc(p.nomePdv || p.codigo)} · ${esc(p.codigo)}</a> · ` : 'Geral · ') : ''}aberta ${fmtBR(p.criada)}${p.colabId ? ' · ' + esc(colabNome(p.colabId)) : ''}${p.resolvida ? ` · resolvida ${fmtBR(p.resolvidaEm)}${p.solucao ? ' — ' + esc(p.solucao) : ''}` : ''}${nf ? ` · 📷${nf}` : ''}</small></span>
    <button type="button" class="icon sm danger" data-act="pend-del" data-id="${p.id}" aria-label="Excluir pendência">×</button>
  </div>`;
}

const VTABS = { exec: 'Execução', nps: 'NPS', cad: 'Cadastro', mat: 'Material', pend: 'Pendências e fotos' };
const npsMedia = (v) => { const xs = Object.values(v?.nps || {}).filter((n) => n >= 1); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
const npsClass = (m) => (m == null ? '' : m >= 4 ? 'good' : m >= 3 ? 'mid' : 'bad');
const pdvInfo = (cod) => S.pdvInfo.find((x) => x.id === normCod(cod));

/* dia de visita do VDE (RN) e próxima visita, da base de clientes */
/* próxima visita do VDE: a data da base, ou (se já passou) a próxima pelos dias da semana do VDE */
function proxVdeISO(cod) {
  const c = cod ? cliente(cod) : null; if (!c) return '9999';
  const m = (c.proxVisita || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const base = m ? `${m[3]}-${m[2]}-${m[1]}` : '';
  if (base && base >= today()) return base;
  const dias = (c.diaVisita || '').split('/').map((d) => DIA_VDE.indexOf(d.trim())).filter((n) => n > 0);
  for (let i = 0; i < 14 && dias.length; i++) { const d = addDays(today(), i); if (dias.includes(dow(d))) return d; }
  return base || '9999';
}
function vdeDias(cod) { const c = cod ? cliente(cod) : null; return c?.diaVisita ? c.diaVisita.split('/').filter(Boolean).join('/') : ''; }
/* etiqueta curta para listas do promotor; destaca quando o VDE visita no mesmo dia */
function vdeTag(cod, data) {
  const dias = vdeDias(cod); if (!dias) return '';
  const junto = data && dias.split('/').includes(DIA_VDE[dow(data)]);
  return `<span class="vde ${junto ? 'junto' : ''}" title="${junto ? 'VDE visita no mesmo dia' : 'Dia de visita do VDE'}">🚚 VDE ${esc(dias)}${junto ? ' · mesmo dia' : ''}</span>`;
}
function vdeTxt(cod) {
  const c = cod ? cliente(cod) : null;
  if (!c || !c.diaVisita) return '';
  const dias = c.diaVisita.split('/').filter(Boolean).join('/'), prox = proxVdeISO(cod);
  return `🚚 VDE ${dias}${prox !== '9999' ? ' · próx. ' + (prox === today() ? 'hoje' : fmtBR(prox)) : ''}`;
}
function matItem(m, comPdv) {
  const vde = comPdv === true && m.codigo && !m.entregue ? vdeTxt(m.codigo) : '';
  return `<div class="check ${m.entregue ? 'done' : ''}">
    <input type="checkbox" data-mat="${m.id}" ${m.entregue ? 'checked' : ''} aria-label="Entregue">
    <span class="txt tap" data-act="mat-abrir" data-id="${m.id}" role="button" tabindex="0"><b>${esc(m.qtd > 1 ? `${m.qtd}× ` : '')}${esc(m.item)}</b><small>${comPdv === true ? (m.codigo ? `<a href="#" data-act="pdv-detail" data-cod="${esc(m.codigo)}">${esc(m.nomePdv || m.codigo)} · ${esc(m.codigo)}</a> · ` : 'Geral · ') : ''}${m.entregue ? `entregue ${fmtBR(m.entregueEm)}` : `pendente desde ${fmtBR(m.data)}`}${m.obs ? ' · ' + esc(m.obs) : ''}</small>${vde ? `<small class="vde">${esc(vde)}</small>` : ''}</span>
    <button type="button" class="icon sm danger" data-act="mat-del" data-id="${m.id}" aria-label="Excluir">×</button>
  </div>`;
}

function openVisita(id) {
  const v = S.visitas.find((x) => x.id === id);
  if (!v) return;
  v.nps = v.nps || {};
  const c = cliente(v.codigo);
  const tipos = cfg().tiposCT, dims = cfg().npsDims;
  const info = () => pdvInfo(v.codigo) || {};
  const tab = VTABS[ui.vtab] ? ui.vtab : 'exec';
  const matBlock = () => {
    const ms = S.materiais.filter((m) => m.codigo === v.codigo).sort((a, b) => a.entregue - b.entregue || (b.data || '').localeCompare(a.data || ''));
    return ms.length ? `<div class="checks">${ms.map(matItem).join('')}</div>` : '<span class="hint">Nenhum material lançado para este PDV.</span>';
  };
  const planBlock = () => {
    const ps = S.planos.filter((p) => p.visitaId === v.id).sort(planoSort);
    return ps.length ? `<div class="checks">${ps.map(planoItem).join('')}</div>` : '';
  };
  const i0 = info();
  const html = `<div class="vhead"><h2>${esc(v.nome)}</h2>
      <small>${esc(v.codigo)}${c ? ` · ${esc(c.bairro)} · ${esc(c.cidade)} · ${esc(c.categoria)}` : ''}${v.hora ? ' · ' + esc(v.hora) : ''} · ${esc(TIPOS[v.tipo])}</small>
      ${aFazerHtml(v.codigo, v.data)}
      ${/^SEM-/i.test(v.codigo) ? `<div class="banner" style="margin:6px 0 0">Registrado sem código.<button type="button" class="sm" data-act="relink">Informar código</button></div>` : ''}</div>
    <div class="vtabs" role="tablist">${Object.entries(VTABS).map(([k, t]) => `<button type="button" role="tab" class="${k === tab ? 'on' : ''}" data-act="vtab" data-t="${k}">${t}<span class="dot" id="dot-${k}"></span></button>`).join('')}</div>

    <section class="vtab" data-t="exec" ${tab === 'exec' ? '' : 'hidden'}>
      <div id="v-geo">${geoBlock(v.codigo)}</div>
      <fieldset class="ckset"><legend>Execução ${v.tipo === 'PROM' ? '(promotor)' : '(RN)'} <b id="v-pct" class="pct"></b></legend>
        <div class="ck-tools"><button type="button" class="sm" data-act="all-sim">Tudo Sim</button></div>
        ${v.itens.map((it, i) => `<div class="ck"><span>${esc(it.n)}</span><div class="seg3">${RESP.map((r) => `<label><input type="radio" name="it${i}" value="${r}" ${it.r === r ? 'checked' : ''}><span>${r}</span></label>`).join('')}</div></div>`).join('')}
      </fieldset>
      ${v.tipo !== 'PROM' ? `<fieldset class="ckset"><legend>Check list geral</legend>
        <div class="ck"><span>PDV aderido</span><div class="seg3">${radiosList('aderido', ['Sim', 'Não'], v.aderido)}</div></div>
        <div class="ck"><span>Possível CT</span><div class="seg3">${radiosList('possivelCT', ['Sim', 'Não'], v.possivelCT)}</div></div>
        <label id="v-tipoct" ${v.possivelCT === 'Sim' ? '' : 'hidden'}>Tipo de CT<select name="tipoCT">${options(tipos.map((t) => ({ v: t, t })), v.tipoCT, 'Escolha…')}</select></label>
      </fieldset>` : ''}
    </section>

    <section class="vtab" data-t="nps" ${tab === 'nps' ? '' : 'hidden'}>
      <p class="hint" style="margin:0">Satisfação do cliente de 1 (muito insatisfeito) a 5 (muito satisfeito). <b id="v-nps" class="pct"></b></p>
      ${dims.map((d, i) => `<div class="nps-row"><span>${esc(d)}</span><div class="nps5">${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="nps${i}" value="${n}" ${Number(v.nps[d]) === n ? 'checked' : ''}><span class="n${n}">${n}</span></label>`).join('')}</div></div>`).join('')}
      <label>Observação do NPS<textarea name="npsObs" rows="3" placeholder="O que o cliente falou…">${esc(v.npsObs)}</textarea></label>
      <fieldset class="ckset"><legend>Plano de ação</legend>
        <div id="v-planos">${planBlock()}</div>
        <div class="addrow"><input id="nps-plano" placeholder="Ação para melhorar a satisfação…"><label class="pa-ent" style="max-width:170px">Data de entrega<input id="nps-prazo" type="date" required></label><button type="button" data-act="nps-plano-add">Adicionar</button></div>
      </fieldset>
    </section>

    <section class="vtab" data-t="cad" ${tab === 'cad' ? '' : 'hidden'}>
      <p class="hint" style="margin:0">Dados para ajuste de cadastro. Ficam salvos no PDV e aparecem no relatório.</p>
      ${c ? `<div class="kv"><span class="muted">Telefone na base</span><span>${esc(c.telefone) || '—'}</span><span class="muted">Endereço na base</span><span>${esc([c.endereco, c.complemento, c.bairro, c.cidade].filter(Boolean).join(' · '))}</span></div>` : ''}
      <label>Telefone atualizado<input name="cad_tel" type="tel" inputmode="tel" value="${esc(i0.telefone)}" placeholder="(83) 9 0000-0000"></label>
      <label>Coordenadas (latitude, longitude)<span class="ll-row"><input name="cad_ll" inputmode="decimal" value="${esc(llTxt(i0))}" placeholder="-7.2604, -34.9071 (cole do Google Maps)"><button type="button" class="sm" data-act="cad-gps">📍 Minha localização</button></span></label>
      <label>Melhor horário de entrega<input name="cad_hora" value="${esc(i0.horarioEntrega)}" placeholder="Ex.: 8h às 11h / depois das 14h"></label>
      <label>Observação do cadastro<textarea name="cad_obs" rows="3" placeholder="Ponto de referência, responsável, ajuste de endereço…">${esc(i0.obsCadastro)}</textarea></label>
      <label style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" name="cad_feito" ${i0.ajusteFeito ? 'checked' : ''}> Ajuste já feito no sistema</label>
    </section>

    <section class="vtab" data-t="mat" ${tab === 'mat' ? '' : 'hidden'}>
      <p class="hint" style="margin:0">Material de PDV ou brinde: marque a caixa quando estiver entregue.</p>
      <div id="v-mat">${matBlock()}</div>
      <div class="matadd">
        <input id="mat-item" list="dl-mat" placeholder="Material / brinde">
        <input id="mat-qtd" type="number" min="1" value="1" inputmode="numeric" aria-label="Quantidade">
        <div class="seg"><label><input type="radio" name="mat_st" value="ok" checked><span>Entregue</span></label><label><input type="radio" name="mat_st" value="pend"><span>A enviar</span></label></div>
        <button type="button" data-act="mat-add">Adicionar</button>
      </div>
      <datalist id="dl-mat">${cfg().materiais.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
    </section>

    <section class="vtab" data-t="pend" ${tab === 'pend' ? '' : 'hidden'}>
      <fieldset class="ckset"><legend>Pendências do PDV</legend><div id="v-pend">${pendBlock(v.codigo, v)}</div></fieldset>
      <fieldset class="ckset"><legend>Fotos</legend>
        <div id="v-fotos" class="thumbs"></div>
        <label class="filebtn"><input type="file" accept="image/*" multiple name="fotos"><span>📷 Tirar / anexar fotos</span></label>
      </fieldset>
      <label>${v.tipo === 'PROM' ? 'Ocorrência / Observação' : 'Observações da visita'}<textarea name="obs" rows="3">${esc(v.obs)}</textarea></label>
    </section>

    <div class="dlg-actions"><button type="button" class="danger" data-act="visita-del">Excluir</button><span class="sp"></span>
      <span class="hint">Salvo automaticamente</span><button type="button" class="primary" data-act="close">Concluir</button></div>`;

  const dots = () => {
    const set = (k, on) => { const d = $(`#dot-${k}`); if (d) d.classList.toggle('on', !!on); };
    set('exec', v.itens.some((i) => i.r)); set('nps', Object.keys(v.nps).length);
    const i = info(); set('cad', i.telefone || i.horarioEntrega || i.obsCadastro || i.ajusteEm);
    set('mat', S.materiais.some((m) => m.visitaId === v.id)); set('pend', v.obs || v.fotos?.length || S.pendencias.some((p) => p.visitaId === v.id));
  };
  const upd = () => {
    const p = execPct(v.itens); const el = $('#v-pct');
    if (el) { el.textContent = p == null ? '' : `${pctTxt(p)} ${isExec(v) ? '· Executado' : '· Não executado'}`; el.className = `pct ${pctClass(p, v.tipo)}`; }
    const m = npsMedia(v); const en = $('#v-nps');
    if (en) { en.textContent = m == null ? '' : `média ${m.toFixed(1)}`; en.className = `pct ${npsClass(m)}`; }
    dots();
  };
  const saveV = async () => {
    const fd = new FormData(dform);
    v.itens.forEach((it, i) => { it.r = fd.get(`it${i}`) || ''; });
    if (v.tipo !== 'PROM') { v.aderido = fd.get('aderido') || ''; v.possivelCT = fd.get('possivelCT') || ''; v.tipoCT = v.possivelCT === 'Sim' ? (fd.get('tipoCT') || '') : ''; }
    const nps = {}; dims.forEach((d, i) => { const n = Number(fd.get(`nps${i}`)); if (n) nps[d] = n; });
    v.nps = Object.assign({}, Object.fromEntries(Object.entries(v.nps).filter(([k]) => !dims.includes(k))), nps);
    v.npsObs = (fd.get('npsObs') || '').trim();
    v.obs = (fd.get('obs') || '').trim();
    await save('visitas', v); upd();
  };
  const saveCad = async (opts) => {
    const fd = new FormData(dform);
    const it = Object.assign({ id: normCod(v.codigo) }, info());
    const antes = `${it.telefone || ''}|${it.horarioEntrega || ''}|${it.obsCadastro || ''}|${llTxt(it)}`;
    it.telefone = (fd.get('cad_tel') || '').trim(); it.horarioEntrega = (fd.get('cad_hora') || '').trim(); it.obsCadastro = (fd.get('cad_obs') || '').trim();
    const llIn = (fd.get('cad_ll') || '').trim(), ll = parseLL(llIn);
    if (!llIn) { it.lat = null; it.lng = null; }
    else if (ll) { if (ll.lat !== it.lat || ll.lng !== it.lng) { it.lat = ll.lat; it.lng = ll.lng; it.geoEm = new Date().toISOString(); if (!opts?.acc) it.acc = null; } if (opts?.acc != null) it.acc = opts.acc; }
    else if (opts?.avisar) toast('Coordenadas inválidas: use "latitude, longitude", ex.: -7.2604, -34.9071');
    const feito = fd.get('cad_feito') === 'on';
    if (`${it.telefone}|${it.horarioEntrega}|${it.obsCadastro}|${llTxt(it)}` !== antes) { it.ajusteEm = v.data; it.ajusteVisitaId = v.id; it.ajusteColabId = v.colabId; if (!feito) it.ajusteFeito = false; }
    if (feito !== !!it.ajusteFeito) { it.ajusteFeito = feito; it.ajusteFeitoEm = feito ? today() : null; }
    it.nomePdv = v.nome;
    await save('pdvInfo', it); dots();
    const g = $('#v-geo'); if (g) g.innerHTML = geoBlock(v.codigo);
  };
  const refresh = () => {
    const p = $('#v-pend'); if (p) p.innerHTML = pendBlock(v.codigo, v);
    const g = $('#v-geo'); if (g) g.innerHTML = geoBlock(v.codigo);
    const llI = $('[name="cad_ll"]', dform); if (llI && document.activeElement !== llI) llI.value = llTxt(info());
    const m = $('#v-mat'); if (m) m.innerHTML = matBlock();
    const pl = $('#v-planos'); if (pl) pl.innerHTML = planBlock();
    dots();
  };
  const addPend = async () => {
    const inp = $('#pend-new'); const t = inp?.value.trim(); if (!t) return;
    await save('pendencias', { id: uid(), codigo: v.codigo, nomePdv: v.nome, descricao: t, criada: v.data, visitaId: v.id, agendaId: v.agendaId, colabId: v.colabId, tipo: v.tipo, resolvida: false, resolvidaEm: null });
    refresh(); $('#pend-new')?.focus(); toast('Pendência adicionada');
  };
  const addMat = async () => {
    const item = $('#mat-item')?.value.trim(); if (!item) { toast('Informe o material ou brinde'); $('#mat-item')?.focus(); return; }
    const ok = dform.querySelector('[name="mat_st"]:checked')?.value !== 'pend';
    await save('materiais', { id: uid(), codigo: v.codigo, nomePdv: v.nome, visitaId: v.id, agendaId: v.agendaId, colabId: v.colabId, data: v.data, item, qtd: Math.max(1, Number($('#mat-qtd').value) || 1), entregue: ok, entregueEm: ok ? v.data : null, obs: '' });
    $('#mat-item').value = ''; $('#mat-qtd').value = 1; refresh(); toast(ok ? 'Material registrado como entregue' : 'Material pendente de envio');
  };
  const addNpsPlano = async () => {
    const acao = $('#nps-plano')?.value.trim(); if (!acao) { toast('Descreva o plano de ação'); return; }
    if (!$('#nps-prazo').value) { toast('Informe a data de entrega'); $('#nps-prazo').focus(); return; }
    await save('planos', { id: uid(), agendaId: v.agendaId, visitaId: v.id, codigo: v.codigo, nomePdv: v.nome, data: v.data, acao, resp: '', prazo: $('#nps-prazo').value || '', feito: false, feitoEm: null, origem: `NPS · ${v.nome}` });
    $('#nps-plano').value = ''; refresh(); toast('Plano de ação adicionado');
  };
  let txtT;
  openDialog(html, {
    onOpen(f) {
      upd(); renderThumbs($('#v-fotos', f), v, true);
      for (const n of ['obs', 'npsObs']) $(`[name="${n}"]`, f).addEventListener('input', () => { clearTimeout(txtT); txtT = setTimeout(saveV, 600); });
      for (const n of ['cad_tel', 'cad_hora', 'cad_obs', 'cad_ll']) $(`[name="${n}"]`, f).addEventListener('input', () => { clearTimeout(txtT); txtT = setTimeout(saveCad, 600); });
    },
    async onChange(f, e) {
      const n = e.target.name;
      if (e.target.dataset.pend || e.target.dataset.mat || e.target.dataset.plano || n === 'mat_st') return; // tratados globalmente
      if (n === 'fotos') { await addFotos(e.target.files, v); e.target.value = ''; dots(); return; }
      if (n?.startsWith('cad_')) { clearTimeout(txtT); await saveCad({ avisar: n === 'cad_ll' }); return; }
      if (n === 'possivelCT') $('#v-tipoct', f).hidden = e.target.value !== 'Sim';
      if (n) await saveV();
    },
    onSubmit() {
      const id = document.activeElement?.id;
      if (id === 'pend-new') addPend(); else if (id === 'mat-item' || id === 'mat-qtd') addMat(); else if (id === 'nps-plano') addNpsPlano();
      return false;
    },
    refresh,
    actions: {
      vtab: (b) => {
        ui.vtab = b.dataset.t;
        dform.querySelectorAll('.vtab').forEach((s) => { s.hidden = s.dataset.t !== ui.vtab; });
        dform.querySelectorAll('.vtabs button').forEach((x) => x.classList.toggle('on', x === b));
        b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      },
      'cad-gps': () => {
        if (!navigator.geolocation) { alert('Este aparelho não oferece localização.'); return; }
        toast('Obtendo localização…');
        navigator.geolocation.getCurrentPosition(async (pos) => {
          const inp = $('[name="cad_ll"]', dform); if (!inp) return;
          inp.value = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
          await saveCad({ acc: pos.coords.accuracy });
          toast(pos.coords.accuracy > 100 ? `Coordenadas salvas, mas com baixa precisão (±${Math.round(pos.coords.accuracy)} m)` : 'Coordenadas salvas no ajuste 📍');
        }, (err) => alert(err.code === 1 ? 'Permita o acesso à localização para este app nas configurações do navegador.' : 'Não foi possível obter a localização. Tente de novo (de preferência ao ar livre).'),
        { enableHighAccuracy: true, timeout: 25000, maximumAge: 0 });
      },
      'all-sim': async () => { dform.querySelectorAll('.ckset .seg3 input[value="Sim"]').forEach((r) => { if (/^it\d+$/.test(r.name)) r.checked = true; }); await saveV(); },
      'pend-add': addPend,
      'mat-add': addMat,
      'nps-plano-add': addNpsPlano,
      relink: async () => {
        const novo = prompt(`Código do PDV "${v.nome}":`, '');
        if (novo == null) return;
        if (await relinkCodigo(v.codigo, novo)) openVisita(v.id);
      },
      'foto-del': async (b) => {
        if (!confirm('Excluir esta foto?')) return;
        await dbDel('fotos', b.dataset.id); v.fotos = v.fotos.filter((x) => x !== b.dataset.id); await save('visitas', v);
        renderThumbs($('#v-fotos'), v, true); dots();
      },
      'visita-del': async () => {
        if (!confirm(`Excluir a visita em ${v.nome}? As fotos dela também serão apagadas (pendências, materiais e planos continuam).`)) return;
        for (const fid of v.fotos || []) await dbDel('fotos', fid);
        await remove('visitas', v.id); closeDialog(); toast('Visita excluída');
      },
    },
    async onClose() { clearTimeout(txtT); render(); },
  });
}

/* ----- fotos ----- */
async function compress(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const max = 1600, s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.72));
  } catch { return file; }
}
async function addFotos(files, v) {
  if (!files?.length) return;
  toast('Processando foto(s)…');
  for (const f of files) {
    const blob = await compress(f);
    const id = uid();
    await dbPut('fotos', { id, visitaId: v.id, codigo: v.codigo, data: v.data, blob, criado: new Date().toISOString() });
    v.fotos = [...(v.fotos || []), id];
  }
  await save('visitas', v);
  renderThumbs($('#v-fotos'), v, true);
  toast(`${files.length} foto(s) salva(s)`);
}
async function renderThumbs(el, v, canDel) {
  if (!el) return;
  (el._urls || []).forEach((u) => URL.revokeObjectURL(u)); el._urls = []; // cada área cuida das suas imagens
  const fotos = (await Promise.all((v.fotos || []).map(async (id) => (await dbGet('fotos', id)) || fotoDaNuvem(id)))).filter(Boolean);
  el.innerHTML = fotos.map((f) => { const u = URL.createObjectURL(f.blob); el._urls.push(u); return `<div class="thumb"><img src="${u}" alt="Foto" data-view="${u}">${canDel ? `<button type="button" data-act="foto-del" data-id="${f.id}" aria-label="Excluir foto">×</button>` : ''}</div>`; }).join('');
}

/* ----- localização ----- */
function parseLL(t) {
  const m = String(t || '').match(/(-?\d{1,2}[.,]\d{3,})\s*[,; ]\s*(-?\d{1,3}[.,]\d{3,})/);
  if (!m) return null;
  const lat = +m[1].replace(',', '.'), lng = +m[2].replace(',', '.');
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat: +lat.toFixed(6), lng: +lng.toFixed(6) } : null;
}
const llTxt = (i) => (i && i.lat != null ? `${i.lat}, ${i.lng}` : '');
function salvarGeo(cod) {
  if (!navigator.geolocation) { alert('Este aparelho não oferece localização.'); return; }
  toast('Obtendo localização…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    cod = normCod(cod);
    const info = S.pdvInfo.find((x) => x.id === cod) || { id: cod };
    Object.assign(info, { lat: +pos.coords.latitude.toFixed(6), lng: +pos.coords.longitude.toFixed(6), acc: pos.coords.accuracy, geoEm: new Date().toISOString() });
    if (!info.ajusteEm || info.ajusteFeito) { info.ajusteEm = today(); info.ajusteFeito = false; info.ajusteFeitoEm = null; }
    if (!info.nomePdv) info.nomePdv = nomeCli(cliente(cod)) || '';
    await save('pdvInfo', info);
    toast(pos.coords.accuracy > 100 ? `Local salvo, mas com baixa precisão (±${Math.round(pos.coords.accuracy)} m). Tente atualizar ao ar livre.` : 'Localização do PDV salva 📍');
    if (dlg.open) dlgHandlers.refresh?.(); else render();
  }, (err) => {
    alert(err.code === 1 ? 'Permita o acesso à localização para este app nas configurações do navegador.' : 'Não foi possível obter a localização. Tente de novo (de preferência ao ar livre).');
  }, { enableHighAccuracy: true, timeout: 25000, maximumAge: 0 });
}

/* ----- detalhe do PDV ----- */
function openPdvDetail(cod) {
  cod = normCod(cod);
  const c = cliente(cod);
  const vs = S.visitas.filter((v) => v.codigo === cod).sort((a, b) => (b.data + b.hora).localeCompare(a.data + a.hora));
  const nome = nomeCli(c) || vs[0]?.nome || S.pendencias.find((p) => p.codigo === cod)?.nomePdv || cod;
  const kv = c ? [
    ['Código', c.id], ['Razão social', c.razao], ['Documento', c.documento], ['Endereço', [c.endereco, c.complemento].filter(Boolean).join(' - ')],
    ['Bairro / Cidade', `${c.bairro} · ${c.cidade}/${c.uf}`], ['Telefone', c.telefone], ['Categoria', c.categoria], ['Segmento', c.segmento],
    ['Setor VDE', `${c.setor}${c.diaVisita ? ' · visita ' + c.diaVisita : ''}${c.proxVisita ? ' · próx. ' + c.proxVisita : ''}`],
    ['Última compra', c.ultimaCompra], ['Fat. mês', c.fatMes], ['Média 3 meses', c.media3m], ['Comodato', c.comodato],
    ['Limite disponível', c.limiteDisp], ['Títulos pendentes', c.titulosPend],
  ].filter(([, x]) => x && String(x).trim()) : [['Código', cod], ['Base', 'PDV fora da base de clientes ativos']];
  const semCod = /^SEM-/i.test(cod);
  openDialog(`<div class="vhead"><h2>${esc(nome)}</h2>${semCod ? `<div class="banner" style="margin:6px 0 0">Registrado sem código.<button type="button" class="sm" data-act="relink">Informar código</button></div>` : ''}</div>
    <div id="v-geo">${geoBlock(cod)}</div>
    <div class="kv">${kv.map(([k, x]) => `<span class="muted">${k}</span><span>${esc(x)}</span>`).join('')}</div>
    <fieldset class="ckset"><legend>Pendências</legend><div id="v-pend">${pendBlock(cod)}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="sm" data-act="pend-nova-pdv">+ Nova pendência deste PDV</button><button type="button" class="sm" data-act="mat-novo-pdv">+ Material / brinde</button></div></fieldset>
    <fieldset class="ckset"><legend>Visitas (${vs.length})</legend>
      ${vs.length ? `<div class="checks">${vs.slice(0, 15).map((v) => `<div class="check"><span class="txt"><b>${DIAS[dow(v.data)]} ${fmtBR(v.data)} · ${esc(TIPOS[v.tipo])}${v.colabId ? ' · ' + esc(colabNome(v.colabId)) : ''}</b><small>${v.fotos?.length ? `📷${v.fotos.length} · ` : ''}${esc(v.obs || '')}</small></span><span class="pct ${pctClass(execPct(v.itens), v.tipo)}">${pctTxt(execPct(v.itens))}</span></div>`).join('')}</div>` : '<span class="hint">Nenhuma visita registrada.</span>'}
    </fieldset>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="primary" data-act="close">Fechar</button></div>`, {
    onSubmit() { return false; },
    refresh() { const p = $('#v-pend'); if (p) p.innerHTML = pendBlock(cod); const g = $('#v-geo'); if (g) g.innerHTML = geoBlock(cod); },
    onClose: render,
    actions: {
      'pend-nova-pdv': () => openNovaPend(cod),
      'mat-novo-pdv': () => openNovoMat(cod),
      relink: async () => {
        const novo = prompt(`Código do PDV "${nome}":`, '');
        if (novo == null) return;
        const ok = await relinkCodigo(cod, novo);
        if (ok) openPdvDetail(ok);
      },
    },
  });
}

/* =========================================================================
   FERIADOS E DIAS NÃO TRABALHADOS
   Cada registro: { data, desc, tipo, para }  — para '' = todos; ou id de um colaborador
   ========================================================================= */
const TIPOS_FOLGA = { feriado: '🎉 Feriado', facultativo: '🏖️ Ponto facultativo', folga: '🛌 Folga', atestado: '🩺 Atestado', naotrab: '🚫 Não trabalhado' };
const folgas = () => cfg().folgas || [];
/* dia não trabalhado para alguém: vale o registro "para todos" ou o do próprio colaborador */
/* ponto facultativo / meio expediente não bloqueia: só avisa (troque o tipo para Feriado se não for trabalhado) */
const bloqueia = (f) => f.tipo !== 'facultativo';
function folgaDe(data, colabId) { return folgas().find((f) => f.data === data && bloqueia(f) && (!f.para || (colabId && f.para === colabId))) || null; }
const folgaGeral = (data) => folgas().find((f) => f.data === data && !f.para && bloqueia(f)) || null;
const avisoFacult = (data) => folgas().find((f) => f.data === data && !bloqueia(f)) || null;
/* dia útil anterior (seg–sex) sem folga — para remanejar visita mantendo a véspera do VDE */
function diaUtilAnterior(d, colabId) { let x = addDays(d, -1); for (let i = 0; i < 10; i++) { if (dow(x) <= 5 && !folgaDe(x, colabId)) return x; x = addDays(x, -1); } return ''; }
function pascoa(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(new Date(y, mes - 1, dia));
}
function feriadosAno(y) {
  const p = pascoa(y);
  return [
    [`${y}-01-01`, 'Confraternização Universal', 'feriado'], [addDays(p, -48), 'Carnaval', 'facultativo'], [addDays(p, -47), 'Carnaval', 'facultativo'],
    [addDays(p, -2), 'Sexta-feira Santa', 'feriado'], [`${y}-04-21`, 'Tiradentes', 'feriado'], [`${y}-05-01`, 'Dia do Trabalho', 'feriado'],
    [addDays(p, 60), 'Corpus Christi', 'facultativo'], [`${y}-08-05`, 'Fundação da Paraíba (PB)', 'feriado'], [`${y}-09-07`, 'Independência', 'feriado'],
    [`${y}-10-12`, 'Nossa Senhora Aparecida', 'feriado'], [`${y}-11-02`, 'Finados', 'feriado'], [`${y}-11-15`, 'Proclamação da República', 'feriado'],
    [`${y}-11-20`, 'Consciência Negra', 'feriado'], [`${y}-12-24`, 'Véspera de Natal (meio expediente)', 'facultativo'], [`${y}-12-25`, 'Natal', 'feriado'],
    [`${y}-12-31`, 'Véspera de Ano Novo (meio expediente)', 'facultativo'],
  ].map(([data, desc, tipo]) => ({ data, desc, tipo, para: '' }));
}
async function salvarFolgas(lista) {
  S.config.folgas = lista.sort((a, b) => a.data.localeCompare(b.data));
  S.config.listasEm = new Date().toISOString();
  await saveConfig(); if (typeof agendarSync === 'function') agendarSync();
}
const paraNome = (f) => (f.para ? colabNome(f.para) : 'todos');

function cardFolgas() {
  const prox = folgas().filter((f) => f.data >= addDays(today(), -7));
  const pessoas = [...colabs('RN'), ...colabs('PROM')];
  return `<section class="card">
    <header><h3>📅 Feriados e dias não trabalhados</h3></header>
    <span class="hint">Valem na Agenda, na agenda dos promotores (visitas do dia aparecem para remanejar) e na produtividade. "Para" = todos, ou só um colaborador (folga, atestado).</span>
    ${prox.length ? `<div class="checks">${prox.map((f) => `<div class="check ${f.data < today() ? 'done' : ''}"><span class="txt"><b>${DIAS[dow(f.data)]} ${fmtBR(f.data)}/${f.data.slice(2, 4)} · ${esc(f.desc || TIPOS_FOLGA[f.tipo])}</b><small>${TIPOS_FOLGA[f.tipo] || ''} · para ${esc(paraNome(f))}</small></span>
        <button type="button" class="icon sm danger" data-act="folga-del" data-d="${f.data}" data-para="${esc(f.para || '')}" aria-label="Remover">×</button></div>`).join('')}</div>` : '<span class="hint">Nenhum dia cadastrado.</span>'}
    <div class="folga-add">
      <label>Data<input type="date" id="fg-data"></label>
      <label>Descrição<input id="fg-desc" placeholder="Ex.: Emancipação de Conde"></label>
      <label>Tipo<select id="fg-tipo">${options(Object.entries(TIPOS_FOLGA).map(([v, t]) => ({ v, t })), 'feriado')}</select></label>
      <label>Para<select id="fg-para">${options([{ v: '', t: 'Todos' }, ...pessoas.map((c) => ({ v: c.id, t: c.nome }))], '')}</select></label>
      <button data-act="folga-add">Adicionar</button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="sm" data-act="folga-nac" data-y="${today().slice(0, 4)}">+ Feriados nacionais e da PB ${today().slice(0, 4)}</button>
      <button class="sm" data-act="folga-nac" data-y="${+today().slice(0, 4) + 1}">+ ${+today().slice(0, 4) + 1}</button>
    </div>
    <span class="hint">Feriados municipais (emancipação, padroeiro) mudam por cidade: cadastre os de Conde, Caaporã, Alhandra, Pitimbu…</span>
  </section>`;
}

function openFolgaDia(d) {
  const doDia = folgas().filter((f) => f.data === d);
  const pessoas = [...colabs('RN'), ...colabs('PROM')];
  openDialog(`<h2>${DIAS[dow(d)]}, ${fmtBR(d)}/${d.slice(2, 4)}</h2>
    ${doDia.length ? `<div class="checks">${doDia.map((f) => `<div class="check"><span class="txt"><b>${esc(f.desc || TIPOS_FOLGA[f.tipo])}</b><small>${TIPOS_FOLGA[f.tipo] || ''} · para ${esc(paraNome(f))}</small></span>
      <button type="button" class="icon sm danger" data-act="folga-del" data-d="${f.data}" data-para="${esc(f.para || '')}" aria-label="Remover">×</button></div>`).join('')}</div>` : '<span class="hint">Dia normal de trabalho.</span>'}
    <fieldset class="ckset"><legend>Marcar como não trabalhado</legend>
      <label>Descrição<input name="desc" placeholder="Ex.: Natal, folga, atestado…" autofocus></label>
      <fieldset class="seg"><legend>Tipo</legend>${radios('tipo', TIPOS_FOLGA, 'feriado')}</fieldset>
      <label>Para<select name="para">${options([{ v: '', t: 'Todos' }, ...pessoas.map((c) => ({ v: c.id, t: c.nome }))], '')}</select></label>
    </fieldset>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Fechar</button><button class="primary">Marcar dia</button></div>`, {
    refresh() { closeDialog(); render(); },
    async onSubmit(f) {
      const fd = new FormData(f), tipo = fd.get('tipo') || 'feriado', para = fd.get('para') || '';
      if (folgas().some((x) => x.data === d && (x.para || '') === para)) { toast('Já existe um registro para esse dia'); return false; }
      await salvarFolgas([...folgas(), { data: d, desc: (fd.get('desc') || '').trim() || TIPOS_FOLGA[tipo].replace(/^\S+\s/, ''), tipo, para }]);
      toast('Dia marcado');
    },
  });
}

/* =========================================================================
   TASKS DE EXECUÇÃO (relatório diário) + PDVs ESSENCIAIS DO RN NO DIA
   S.config.tasks = { em, arquivo, textos: [..], lista: [{ k, pdv, setor, cl, tx, st, dv, cp, ju, pt }] }
   tx/ju = índice em textos. st = open | valid | invalid. Cada import acumula (chave PDV|id task|data visita).
   ========================================================================= */
const TASK_ST = { open: 'Open', valid: 'Valid', invalid: 'Invalid' };
const stTask = (s) => { const n = norm(s); return n.startsWith('valid') ? 'valid' : n.startsWith('invalid') ? 'invalid' : n === 'open' || !n ? 'open' : n; };
const tasksLista = () => S.config.tasks?.lista || [];
const _tx = (i) => S.config.tasks?.textos?.[i] || '';
const mesmoSetor = (a, b) => !!Number(a) && Number(a) === Number(b);
const setorTask = (t) => t.setor || cliente(t.pdv)?.setor || '';
function rnTask(t) { const s = setorTask(t), rn = rnDoSetorNum(s); return rn ? { key: rn.id, nome: rn.nome } : { key: 'set:' + (s || '?'), nome: s ? `Setor ${s}` : 'Sem RN' }; }
const diaDoCli = (cod, d) => { const c = cliente(cod); return !!c && (c.diaVisita || '').split('/').map((x) => x.trim()).includes(DIA_VDE[dow(d)]); };
const stDet = (t) => (t.st === 'open' ? (t.cp ? 'completa · aguarda validação' : _tx(t.ju) ? 'não feita: ' + _tx(t.ju) : 'a executar') : '');

async function importTasks(file) {
  let rows;
  try {
    if (/\.csv$/i.test(file.name)) {
      const b = await file.arrayBuffer(); let t;
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
      const first = t.slice(0, t.indexOf('\n'));
      rows = parseCSV(t, first.split(';').length >= first.split(',').length ? ';' : ',');
    } else rows = await lerXlsx(file);
  } catch (e) { alert(`Não consegui ler "${file.name}": ${e.message}`); return; }
  const hi = rows.findIndex((r) => r.some((c) => norm(c) === 'effectiveness result') || (r.some((c) => /cluster/.test(norm(c))) && r.some((c) => norm(c) === 'pdv')));
  if (hi < 0) { alert('Arquivo não reconhecido: não achei as colunas "Pdv" e "Effectiveness Result". Use o relatório de Tasks.'); return; }
  const head = rows[hi].map((h) => norm(h));
  const achar = (...res) => { for (const re of res) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
  const ix = { pdv: achar(/^pdv$/, /^cod.*pdv/, /pdv/), setor: achar(/^setor$/, /setor/), cl: achar(/cluster secund/, /cluster/), cl1: achar(/cluster prim/),
    tx: achar(/texto da tarefa/, /tarefa/), st: achar(/effectiveness/, /status/), dv: achar(/data visita/), cp: achar(/^completa/),
    ju: achar(/justificativa/), pt: achar(/pontuacao/), id: achar(/id task/) };
  const g = (r, k) => (ix[k] >= 0 ? String(r[ix[k]] ?? '').trim() : '');
  const P = S.config.tasks?.textos ? S.config.tasks : { textos: [], lista: [] };
  const textos = [...P.textos], tIdx = new Map(textos.map((t, i) => [t, i]));
  const ti = (t) => { if (!t) return -1; if (!tIdx.has(t)) { tIdx.set(t, textos.length); textos.push(t); } return tIdx.get(t); };
  const novos = [];
  for (const r of rows.slice(hi + 1)) {
    const pdv = normCod(g(r, 'pdv'));
    if (!pdv || !/^\d/.test(pdv)) continue;
    const dv = ix.dv >= 0 ? dataPlanilha(r[ix.dv]) : '';
    const o = { pdv, setor: g(r, 'setor'), cl: g(r, 'cl') || g(r, 'cl1') || 'Sem cluster', tx: ti(g(r, 'tx')), st: stTask(g(r, 'st')), dv, cp: g(r, 'cp') === '1', ju: ti(g(r, 'ju')), pt: Number(g(r, 'pt')) || 0 };
    o.k = `${pdv}|${g(r, 'id')}|${o.tx}|${dv}`;
    novos.push(o);
  }
  if (!novos.length) { alert('Nenhuma task encontrada no arquivo.'); return; }
  const n = (arr, s) => arr.filter((t) => t.st === s).length;
  // acumula: mantém mês atual e anterior; as do arquivo substituem as de mesma chave
  const corte = iso(new Date(+today().slice(0, 4), +today().slice(5, 7) - 2, 1));
  const map = new Map(P.lista.filter((t) => (t.dv || '9') >= corte).map((t) => [t.k, t]));
  let atual = 0; for (const o of novos) { if (map.has(o.k)) atual++; map.set(o.k, o); }
  const dvs = [...new Set(novos.map((t) => t.dv))].filter(Boolean).sort();
  if (!confirm(`Relatório de tasks: ${novos.length} task(s)${dvs.length ? ` · visitas de ${dvs.map(fmtBR).join(', ')}` : ''}\n${n(novos, 'open')} Open (${novos.filter((t) => t.cp && t.st === 'open').length} completas aguardando validação) · ${n(novos, 'valid')} Valid · ${n(novos, 'invalid')} Invalid\n\n${novos.length - atual} nova(s) · ${atual} já existiam (status atualizado).\n\nImportar?`)) return;
  S.config.tasks = { em: new Date().toISOString(), arquivo: file.name, textos, lista: [...map.values()] };
  await saveConfig();
  if (typeof agendarSync === 'function') agendarSync(500);
  render(); toast(`${novos.length} tasks importadas`);
}

function viewTasks() {
  const P = S.config.tasks;
  const input = '<input type="file" id="taskfile" accept=".xlsx,.csv" hidden>';
  if (!P?.lista?.length) return `<section class="card"><header><h3>📋 Tasks de execução</h3></header>
      <span class="hint">Importe o relatório diário de Tasks (.xlsx com Pdv, Setor, Cluster, Texto da Tarefa, Effectiveness Result). Cada importação atualiza o status e acumula o mês.</span>
      <button class="primary" data-act="task-import" style="justify-self:start">Importar tasks</button>${input}</section>`;
  const por = ui.taskPor || 'cluster', fst = ui.taskSt || '', per = ui.taskDia || 'mes', mes = today().slice(0, 7);
  const datas = [...new Set(P.lista.map((t) => t.dv).filter(Boolean))].sort().reverse();
  const L = P.lista.filter((t) => (per === 'mes' ? (t.dv || '').startsWith(mes) : per === 'tudo' ? true : t.dv === per));
  const n = (arr, s) => arr.filter((t) => t.st === s).length;
  const chave = (t) => (por === 'cluster' ? { key: t.cl, nome: t.cl } : por === 'rn' ? rnTask(t) : { key: t.pdv, nome: `${nomeCli(cliente(t.pdv)) || t.pdv} · ${t.pdv}` });
  const grp = {};
  for (const t of L) { const k = chave(t); (grp[k.key] = grp[k.key] || { ...k, ts: [] }).ts.push(t); }
  const gs = Object.values(grp).sort((a, b) => n(b.ts, 'open') - n(a.ts, 'open') || b.ts.length - a.ts.length || a.nome.localeCompare(b.nome));
  const pct = (arr) => (arr.length ? pctTxt(n(arr, 'valid') / arr.length) : '—');
  const pill = (t) => `<span class="tst ${t.st}">${esc(TASK_ST[t.st] || t.st)}${t.cp && t.st === 'open' ? ' ✓' : ''}</span>`;
  const item = (t) => `<li><code>${esc(t.pdv)}</code><span><a href="#" data-act="pdv-detail" data-cod="${esc(t.pdv)}">${esc(nomeCli(cliente(t.pdv)) || t.pdv)}</a>${por !== 'cluster' ? ` <small class="etag">${esc(t.cl)}</small>` : ''}<br><small>${esc(_tx(t.tx) || '—')}</small><br><small class="muted">visita ${fmtBR(t.dv)}${por !== 'rn' ? ` · ${esc(rnTask(t).nome)}` : ''}${t.pt ? ` · ${t.pt} pts` : ''}${stDet(t) ? ` · <b class="${t.cp ? 'okc' : _tx(t.ju) ? 'late' : ''}">${esc(stDet(t))}</b>` : ''}</small></span>${pill(t)}</li>`;
  const cp = L.filter((t) => t.st === 'open' && t.cp).length, nf = L.filter((t) => t.st === 'open' && !t.cp && _tx(t.ju)).length;
  return `<section class="card">
      <header><h3>📋 Tasks de execução</h3><button class="sm" data-act="task-import">Importar do dia</button>${input}</header>
      <span class="hint">Último: ${esc(P.arquivo)} · ${new Date(P.em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}${P.em.slice(0, 10) < today() ? ' · <b class="late">importe o relatório de hoje</b>' : ''}</span>
      <label>Período<select id="task-dia">${options([{ v: 'mes', t: 'Mês atual' }, { v: 'tudo', t: 'Tudo importado' }, ...datas.map((d) => ({ v: d, t: `Visita ${DIAS[dow(d)]} ${fmtBR(d)}` }))], per)}</select></label>
      <div class="kpis">
        <div class="kpi"><b>${L.length}</b><span>Tasks</span><small>${new Set(L.map((t) => t.pdv)).size} PDVs</small></div>
        <div class="kpi"><b>${n(L, 'open')}</b><span>Open</span><small>${cp} completa(s) · ${nf} não feita(s)</small></div>
        <div class="kpi"><b class="okc">${n(L, 'valid')}</b><span>Valid</span><small>${pct(L)} do total</small></div>
        <div class="kpi"><b class="late">${n(L, 'invalid')}</b><span>Invalid</span><small>refazer / contestar</small></div>
      </div>
      <div class="tabs"><button class="${por === 'cluster' ? 'on' : ''}" data-act="task-por" data-v="cluster">Por cluster</button><button class="${por === 'rn' ? 'on' : ''}" data-act="task-por" data-v="rn">Por RN</button><button class="${por === 'pdv' ? 'on' : ''}" data-act="task-por" data-v="pdv">Por PDV</button></div>
      <div class="tbl"><table><thead><tr><th>${por === 'cluster' ? 'Cluster' : por === 'rn' ? 'RN' : 'PDV'}</th><th>Open</th><th>Valid</th><th>Invalid</th><th>Total</th><th>% Valid</th></tr></thead>
        <tbody>${gs.slice(0, 200).map((x) => `<tr><td>${esc(x.nome)}</td><td>${n(x.ts, 'open') || ''}</td><td>${n(x.ts, 'valid') || ''}</td><td>${n(x.ts, 'invalid') || ''}</td><td>${x.ts.length}</td><td>${pct(x.ts)}</td></tr>`).join('')}
        <tr class="tot"><td>Total</td><td><b>${n(L, 'open')}</b></td><td><b>${n(L, 'valid')}</b></td><td><b>${n(L, 'invalid')}</b></td><td><b>${L.length}</b></td><td><b>${pct(L)}</b></td></tr></tbody></table></div>
    </section>
    <section class="card">
      <div class="tabs">${[['', 'Todas'], ['open', 'Open'], ['valid', 'Valid'], ['invalid', 'Invalid']].map(([v, t]) => `<button class="${fst === v ? 'on' : ''}" data-act="task-st" data-v="${v}">${t} (${v ? n(L, v) : L.length})</button>`).join('')}</div>
      ${gs.map((x) => { const ts = x.ts.filter((t) => !fst || t.st === fst); return ts.length ? `<details class="tgrp"><summary><b>${esc(x.nome)}</b> <small class="muted">${ts.length} task(s) · ${n(x.ts, 'open')} open · ${pct(x.ts)} valid</small></summary><ul class="pdvlist">${ts.slice(0, 300).map(item).join('')}</ul>${ts.length > 300 ? `<span class="hint">Mostrando 300 de ${ts.length}. Filtre o período ou mude o agrupamento.</span>` : ''}</details>` : ''; }).join('') || '<span class="hint">Nenhuma task com esse status.</span>'}
    </section>`;
}

/* PDVs essenciais do RN no dia: tasks open, novos sem compra, novos sem visita (KPI 3), prospects do dia (KPI 12) */
function essenciaisRN(colabId, d) {
  const rn = colab(colabId); if (!rn?.setor) return null;
  const set = rn.setor, T = triDe(d), m = new Map();
  const add = (cod, nome, tag, cls) => { const k = cod || 'p:' + nome; if (!m.has(k)) m.set(k, { cod, nome, tags: [] }); const x = m.get(k); if (!x.tags.some((t) => t.t === tag)) x.tags.push({ t: tag, cls }); };
  for (const t of tasksLista()) if (t.st === 'open' && !t.cp && mesmoSetor(setorTask(t), set) && (t.dv ? t.dv === d : diaDoCli(t.pdv, d))) { add(t.pdv, nomeCli(cliente(t.pdv)) || t.pdv, '', 'task'); const x = m.get(t.pdv); (x.cls = x.cls || new Set()).add(t.cl); }
  for (const c of S.clientes) {
    if (!mesmoSetor(c.setor, set) || String(c.ultimaCompra || '').trim() || !diaDoCli(c.id, d)) continue;
    const cad = brToIso(c.dataCadastro); if (cad >= T.de && cad <= T.ate) add(c.id, nomeCli(c), '🆕 novo sem compra', 'semcompra');
  }
  for (const x of S.config.planCad?.lista || []) {
    if (!mesmoSetor(x.rn, set) || x.okBI || x.ef1 || x.ef2 || prazoNC(x) < d) continue;
    if ([x.pl1, x.pl2, x.prox].includes(d) || diaDoCli(x.pdv, d)) add(x.pdv, nomeCli(cliente(x.pdv)) || x.nome, `👣 novo sem visita · prazo ${fmtBR(prazoNC(x))}`, 'semvisita');
  }
  for (const k of coolersSemConexao(d)) if (mesmoSetor(k.setor, set) && coolerNoDia(k, d)) add(normCod(k.cliente), nomeCli(cliente(k.cliente)) || k.nome, '📶 cooler sem conexão', 'cooler');
  for (const l of prospLinhas()) if (l.data === d && mesmoSetor(l.setor, set)) { add('', l.nome, `🎯 prospect · ${stProsp(l)[1]}`, 'prosp'); m.get('p:' + l.nome).prosp = l; }
  // dia ainda não publicado pelo BI: prevê os prospects em aberto do setor nas cidades da rota do RN nesse dia
  if (d >= today() && !prospLinhas().some((l) => l.data === d)) for (const l of prospPrevistos(set, d)) { add('', l.nome, `🎯 prospect em aberto · previsto · ${l._n}ª tentativa (última ${fmtBR(l.data)})`, 'prosp'); m.get('p:' + l.nome).prosp = l; }
  for (const x of m.values()) { const tk = x.tags.find((t) => t.cls === 'task'); if (tk) tk.t = `📋 ${x.cls.size > 1 ? x.cls.size + ' tasks: ' : ''}${[...x.cls].join(' · ')}`; }
  const kpi = (x) => x.tags.filter((t) => t.cls !== 'task').length;
  return [...m.values()].sort((a, b) => kpi(b) - kpi(a) || (b.cls?.size || 0) - (a.cls?.size || 0) || a.nome.localeCompare(b.nome));
}
/* cidade do endereço Google: "..., Conde - PB, 58322-000, Brazil" → Conde */
const cidadeEnd = (e) => { const ms = [...String(e || '').matchAll(/(?:^|,)\s*([^,]+?)\s*-\s*[A-Z]{2}(?![a-z])/g)]; return ms.length ? norm(ms[ms.length - 1][1]) : ''; };
/* prospects ainda em aberto do setor: o BI replaneja no mesmo dia da semana da última tentativa (semanal/quinzenal).
   Previsto = sem cadastro/compra, última tentativa nos últimos 35 dias, mesmo dia da semana do dia consultado. */
function prospPrevistos(set, d) {
  const ult = {}, n = {};
  for (const l of prospLinhas()) { if (!mesmoSetor(l.setor, set)) continue; n[l.key] = (n[l.key] || 0) + 1; if (!ult[l.key] || l.data > ult[l.key].data) ult[l.key] = l; }
  return Object.values(ult).filter((l) => dow(l.data) === dow(d) && l.data < d && l.data >= addDays(d, -35) && ['semresp', 'aguardando', 'respondido', 'validar'].includes(stProsp(l)[0]))
    .map((l) => Object.assign(Object.create(l), { _n: n[l.key] + 1 }));
}
/* marcação rápida do PDV na rota: ok (task validada / feito) ou nok (com motivo) — fica em notas, sincroniza */
const marcaPdv = (cod, d) => S.notas.find((n) => n.id === `ess|${normCod(cod)}|${d}`) || null;
function marcaBtns(cod, d, temTask) {
  const m = marcaPdv(cod, d), st = m?.st || '';
  return `<span class="marca">
    <button type="button" class="sm mk ${st === 'ok' ? 'on ok' : ''}" data-act="ess-mark" data-cod="${esc(cod)}" data-d="${d}" data-v="ok" title="${temTask ? 'Task executada e validada no PDV' : 'PDV resolvido'}">✅ ${temTask ? 'Task validada' : 'OK'}</button>
    <button type="button" class="sm mk ${st === 'nok' ? 'on nok' : ''}" data-act="ess-mark" data-cod="${esc(cod)}" data-d="${d}" data-v="nok" title="PDV fechado, recusou, sem condição…">❌ PDV NOK</button>
  </span>${st === 'nok' && m.motivo ? `<small class="late nok-mot">NOK: ${esc(m.motivo)}</small>` : ''}`;
}
function essHtml(colabId, d, compacto, agendaId) {
  const L = essenciaisRN(colabId, d);
  if (!L) return '<span class="hint">Defina o Setor VDE deste RN em Cadastros para ver os PDVs essenciais.</span>';
  const feito = (cod) => cod && S.visitas.some((v) => v.codigo === cod && v.data === d);
  const fontes = [S.config.tasks ? '' : 'tasks', S.config.planCad ? '' : 'planificador de novos cadastros', S.config.prospects ? '' : 'prospects'].filter(Boolean);
  const ultProsp = prospLinhas().reduce((m, l) => (l.data > m ? l.data : m), '');
  const avisoProsp = S.config.prospects && d > ultProsp ? `<span class="hint">🎯 O BI ainda não publicou os prospects deste dia (arquivo vai até ${fmtBR(ultProsp)}). "Previsto" = prospect do setor ainda em aberto, que o BI costuma replanejar no mesmo dia da semana da última tentativa; confirme importando o relatório do dia.</span>` : '';
  const nTask = L.filter((x) => x.tags.some((t) => t.cls === 'task')).length;
  const comCod = L.filter((x) => x.cod), feitos = comCod.filter((x) => feito(x.cod)).length;
  const nOk = comCod.filter((x) => marcaPdv(x.cod, d)?.st === 'ok').length, nNok = comCod.filter((x) => marcaPdv(x.cod, d)?.st === 'nok').length;
  const resolvidos = comCod.filter((x) => feito(x.cod) || marcaPdv(x.cod, d)).length;
  const btn = (x) => (agendaId && x.cod ? `<button type="button" class="sm ${feito(x.cod) ? 'ghost' : 'primary'} ess-go" data-act="ess-visitar" data-agenda="${agendaId}" data-cod="${esc(x.cod)}">${feito(x.cod) ? 'Abrir' : 'Visitar ▶'}</button>` : '');
  return `<details class="ess" ${compacto ? '' : 'open'}><summary><b>⭐ PDVs essenciais · ${L.length}</b> <small class="muted">${nTask} com task · ${feitos} visitado(s)${nOk ? ` · <b class="okc">✅ ${nOk}</b>` : ''}${nNok ? ` · <b class="late">❌ ${nNok} NOK</b>` : ''}${comCod.length > resolvidos ? ` · <b class="late">faltam ${comCod.length - resolvidos}</b>` : comCod.length ? ' · <b class="okc">todos resolvidos ✓</b>' : ''}</small></summary>
    ${L.length ? `<ul class="pdvlist">${L.map((x) => x.prosp ? `<li class="pli"><details><summary><code>🎯</code> <b>${esc(x.nome)}</b> <small class="etag prosp">${x.prosp._n ? `previsto · ${x.prosp._n}ª tentativa` : esc(stProsp(x.prosp)[1])}</small> <small class="muted">toque p/ detalhes</small></summary>${prospCard(x.prosp)}</details></li>` : `<li class="${feito(x.cod) || marcaPdv(x.cod, d)?.st === 'ok' ? 'feito' : ''} ${marcaPdv(x.cod, d)?.st === 'nok' ? 'nok' : ''}">${x.cod ? `<code>${esc(x.cod)}</code>` : '<code>—</code>'}<span>${x.cod ? `<a href="#" data-act="pdv-detail" data-cod="${esc(x.cod)}">${esc(x.nome)}</a>` : esc(x.nome)}${feito(x.cod) ? ' ✓' : ''}<br>${x.tags.map((t) => `<small class="etag ${t.cls}">${esc(t.t)}</small>`).join(' ')}${x.cod ? `<br>${marcaBtns(x.cod, d, x.tags.some((t) => t.cls === 'task'))}` : ''}</span>${btn(x)}</li>`).join('')}</ul>` : '<span class="hint">Nenhum PDV essencial neste dia.</span>'}
    ${avisoProsp}${fontes.length ? `<span class="hint">Sem dados de: ${fontes.join(', ')} (Cadastros → Importações).</span>` : ''}</details>`;
}

/* =========================================================================
   ROTA GUIADA (v40): coolers nos essenciais, o que fazer no PDV, lista p/ RNs,
   sugestão de RN por dia, importar tudo de uma vez, avisos de prazo, menu "Mais"
   ========================================================================= */
const mesObj = (d) => { const k = d.slice(0, 7), y = +k.slice(0, 4), m = +k.slice(5, 7); return { k, ini: `${k}-01`, fim: iso(new Date(y, m, 0)) }; };
/* coolers do KPI 14 ainda sem conexão no mês do dia d */
function coolersSemConexao(d) {
  const K = coolersKPI(), m = mesObj(d);
  return K.lista.filter((c) => !c.off && instaladoNoMes(c, m) && !conectou(c, m.k));
}
const coolerNoDia = (c, d) => c.prox === d || c.dia === DIA_VDE[dow(d)] || diaDoCli(c.cliente, d);

/* o que fazer num PDV (para a tela da visita e para a lista do RN) */
function aFazerPdv(cod, d) {
  cod = normCod(cod); const out = [];
  const c = cliente(cod), T = triDe(d);
  const vistos = new Set();
  for (const t of tasksLista()) {
    if (t.pdv !== cod || t.st !== 'open' || t.cp || (t.dv && t.dv < addDays(d, -7))) continue;
    const k = `${t.cl}|${t.tx}`; if (vistos.has(k)) continue; vistos.add(k);
    out.push({ cls: 'task', t: `📋 ${t.cl}: ${_tx(t.tx) || 'task de execução'}` });
  }
  for (const t of tasksLista()) if (t.pdv === cod && t.st === 'invalid' && t.dv >= addDays(d, -14)) { out.push({ cls: 'semvisita', t: `⚠️ Task ${t.cl} veio INVALID em ${fmtBR(t.dv)}${_tx(t.ju) ? ' (' + _tx(t.ju) + ')' : ''}: refazer certo` }); break; }
  if (c && !String(c.ultimaCompra || '').trim()) { const cad = brToIso(c.dataCadastro); if (cad >= T.de && cad <= T.ate) out.push({ cls: 'semcompra', t: `🆕 Novo cadastro (${fmtBR(cad)}) ainda sem compra: puxar o 1º pedido` }); }
  const nc = (S.config.planCad?.lista || []).find((x) => x.pdv === cod && !x.okBI && !x.ef1 && !x.ef2 && prazoNC(x) >= d);
  if (nc) out.push({ cls: 'semvisita', t: `👣 Novo cadastro sem visita: esta visita conta no KPI 3 se o RN registrar até ${fmtBR(prazoNC(nc))}` });
  for (const k of coolersSemConexao(d).filter((k) => normCod(k.cliente) === cod)) out.push({ cls: 'cooler', t: `📶 Cooler ${String(k.descricao || '').split(',').slice(0, 3).join(' ')}${k.serie ? ' · série ' + k.serie : ''} sem conexão em ${mesAno(d)}: conferir tomada/sensor e abrir o app do cooler` });
  return out;
}
function aFazerHtml(cod, d) {
  const L = aFazerPdv(cod, d);
  return L.length ? `<div class="afazer"><b>⭐ O que fazer neste PDV</b>${L.map((x) => `<div class="etag ${x.cls}">${esc(x.t)}</div>`).join('')}<div id="mk-${esc(normCod(cod))}">${marcaBtns(cod, d, L.some((x) => x.cls === 'task'))}</div></div>` : '';
}

/* ---------- lista dos essenciais para mandar aos RNs (sem as tasks) ---------- */
function txtRN(rn, d) {
  const L = (essenciaisRN(rn.id, d) || []).map((x) => ({ ...x, tags: x.tags.filter((t) => t.cls !== 'task') })).filter((x) => x.tags.length);
  if (!L.length) return '';
  const sec = (cls, titulo, linha) => { const xs = L.filter((x) => x.tags.some((t) => t.cls === cls)); return xs.length ? `\n${titulo} (${xs.length})\n${xs.map(linha).join('\n')}\n` : ''; };
  const pl = (x) => { const l = x.prosp; if (!l) return `• ${x.nome}`; const h = l.horario && !/nao disponivel/i.test(l.horario) ? ` · funciona ${l.horario}` : ''; return `• ${l.nome}${l._n ? ` (${l._n}ª tentativa)` : ''}\n   ${l.end || ''}${l.tel ? ' · ' + l.tel : ''}${h}`; };
  const cl = (x) => `• ${x.cod} ${x.nome}`;
  const nc = (x) => { const t = x.tags.find((t) => t.cls === 'semvisita'); return `• ${x.cod} ${x.nome}${t ? ' · ' + t.t.replace(/^👣 novo sem visita · /, '') : ''}`; };
  const co = (x) => { const ks = coolersSemConexao(d).filter((k) => normCod(k.cliente) === x.cod); return `• ${x.cod} ${x.nome}${ks.length ? ' · ' + ks.map((k) => k.descricao || k.serie).join(', ') : ''}`; };
  return `*${rn.nome} · Setor ${rn.setor} · ${DIAS[dow(d)]} ${fmtBR(d)}*\nPDVs prioritários do dia:\n`
    + sec('prosp', '🎯 PROSPECTS — visitar e cadastrar', pl)
    + sec('semcompra', '🆕 NOVOS SEM COMPRA — puxar o 1º pedido', cl)
    + sec('semvisita', '👣 NOVOS SEM VISITA — registrar a visita no prazo (KPI 3)', nc)
    + sec('cooler', '📶 COOLERS SEM CONEXÃO — conferir tomada/sensor', co);
}
function proxDiaUtil(d) { let x = addDays(d, 1); for (let i = 0; i < 10 && (dow(x) > 5 || folgaGeral(x)); i++) x = addDays(x, 1); return x; }
function openListaRNs(d) {
  d = d || proxDiaUtil(today());
  const rns = colabs('RN').filter((r) => r.setor && r.ativo !== false);
  const blocos = rns.map((r) => ({ r, txt: folgaDe(d, r.id) ? '' : txtRN(r, d) })).filter((b) => b.txt);
  openDialog(`<h2>📄 Lista para os RNs</h2>
    <label>Dia<input type="date" id="lrn-d" value="${d}"></label>
    <span class="hint">Prospects, novos sem compra, novos sem visita e coolers sem conexão de cada RN no dia (sem as tasks). Copie e cole no WhatsApp de cada um, ou baixe tudo em .txt.</span>
    ${blocos.length ? blocos.map((b, i) => `<div class="lrn"><div class="lrn-h"><b>${esc(b.r.nome)}</b><button type="button" class="sm" data-act="lrn-copiar" data-i="${i}">Copiar</button></div><pre id="lrn-${i}">${esc(b.txt)}</pre></div>`).join('') : '<span class="hint">Nenhum PDV prioritário para os RNs neste dia.</span>'}
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Fechar</button>${blocos.length ? `<button type="button" class="primary" data-act="lrn-baixar" data-d="${d}">Baixar .txt</button>` : ''}</div>`, {
    onOpen(f) { $('#lrn-d', f).addEventListener('change', (e) => { if (e.target.value) { closeDialog(); openListaRNs(e.target.value); } }); },
    onSubmit() { return false; },
    actions: {
      'lrn-copiar': async (b) => { const t = $(`#lrn-${b.dataset.i}`).textContent; try { await navigator.clipboard.writeText(t); toast('Copiado: cole no WhatsApp do RN'); } catch { const r = document.createRange(); r.selectNodeContents($(`#lrn-${b.dataset.i}`)); getSelection().removeAllRanges(); getSelection().addRange(r); toast('Texto selecionado: copie'); } },
      'lrn-baixar': () => {
        const txt = blocos.map((b) => b.txt).join('\n————————————\n\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }));
        a.download = `prioritarios-RNs-${d}.txt`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      },
    },
  });
}

/* ---------- sugestão de qual RN acompanhar em cada dia ---------- */
function sugestaoRN(d) {
  const m = mesObj(d), cob = cobertura(m.ini, m.fim), w = dow(d);
  return colabs('RN').filter((r) => r.setor && r.ativo !== false && !folgaDe(d, r.id)).map((r) => {
    const L = essenciaisRN(r.id, d) || [];
    const n = (cls) => L.filter((x) => x.tags.some((t) => t.cls === cls)).length;
    const c = cob.find((x) => x.c.id === r.id), coberto = c?.semana?.[w - 1]?.st === 'ok';
    const kpi = n('prosp') * 3 + n('semvisita') * 3 + n('semcompra') * 2 + n('cooler') * 2 + n('task');
    const ultima = S.visitas.filter((v) => v.colabId === r.id && v.tipo === 'RN').map((v) => v.data).sort().pop() || '';
    return { r, L, kpi: kpi + (coberto ? 0 : 6), coberto, ultima, cont: { prosp: n('prosp'), semvisita: n('semvisita'), semcompra: n('semcompra'), cooler: n('cooler'), task: n('task') } };
  }).filter((x) => x.L.length || !x.coberto).sort((a, b) => b.kpi - a.kpi);
}
function openSugestao() {
  const w = ui.week, dias = [1, 2, 3, 4, 5].map((i) => addDays(w, i - 1)).filter((d) => d >= today() && !folgaGeral(d));
  const linha = (s, d) => `<button type="button" class="item" data-act="sug-usar" data-d="${d}" data-c="${s.r.id}"><span class="main"><b>${esc(s.r.nome)} <small class="muted">setor ${esc(s.r.setor)}</small></b>
      <small>${[s.cont.prosp && `🎯 ${s.cont.prosp} prospect`, s.cont.semvisita && `👣 ${s.cont.semvisita} novo s/ visita`, s.cont.semcompra && `🆕 ${s.cont.semcompra} novo s/ compra`, s.cont.cooler && `📶 ${s.cont.cooler} cooler`, s.cont.task && `📋 ${s.cont.task} c/ task`].filter(Boolean).join(' · ') || 'sem essenciais'}</small>
      <small class="${s.coberto ? 'muted' : 'late'}">${s.coberto ? `✓ ${DIAS[dow(d)]} já coberta no mês` : `${DIAS[dow(d)]} ainda não coberta no mês`}${s.ultima ? ` · último acomp. ${fmtBR(s.ultima)}` : ' · nunca acompanhado'}</small></span><span class="icons">＋</span></button>`;
  openDialog(`<h2>💡 Com qual RN ir em cada dia</h2>
    <span class="hint">Ordem = peso nos KPIs (prospect e novo sem visita pesam mais, depois novo sem compra e cooler, depois tasks) + dia da semana da rota que você ainda não cobriu no mês. Toque para pôr na agenda.</span>
    ${dias.length ? dias.map((d) => { const S3 = sugestaoRN(d).slice(0, 3); const ja = S.agenda.filter((a) => a.data === d && a.tipo === 'RN').map((a) => colabNome(a.colabId));
      return `<h3 class="sec">${DIAS[dow(d)]} ${fmtBR(d)}${ja.length ? ` <small class="muted">· já marcado: ${esc(ja.join(', '))}</small>` : ''}</h3>${S3.length ? `<div class="list">${S3.map((s) => linha(s, d)).join('')}</div>` : '<span class="hint">Sem sugestão (cadastre o setor dos RNs ou importe os relatórios).</span>'}`; }).join('') : '<span class="hint">Nenhum dia útil restante nesta semana. Avance a semana na agenda.</span>'}
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Fechar</button></div>`, {
    onSubmit() { return false; },
    actions: { 'sug-usar': (b) => { closeDialog(); openEntry({ data: b.dataset.d, tipo: 'RN', colabId: b.dataset.c, turno: 'M' }); } },
  });
}

/* ---------- importar vários relatórios de uma vez (reconhece pelo cabeçalho) ---------- */
async function tipoArquivo(file) {
  let rows;
  try {
    if (/\.csv$/i.test(file.name)) {
      const b = await file.slice(0, 20000).arrayBuffer(); let t;
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
      rows = t.split(/\r?\n/).slice(0, 15).map((l) => l.split(/[;,]/));
    } else rows = (await lerXlsx(file)).slice(0, 15);
  } catch { return ''; }
  const h = ' ' + rows.flat().map((c) => norm(c)).join(' | ') + ' ';
  if (h.includes('effectiveness result')) return 'tasks';
  if (h.includes('primeira visita planejada')) return 'nc';
  if (h.includes('nome do pdv') && h.includes('prospect')) return 'prosp';
  if (h.includes('equipamento de conectividade') || h.includes('ultima conexao')) return 'coolers';
  if (h.includes('nro comodato')) return 'comod';
  if (h.includes('status do pdv') || h.includes('setor vde')) return 'base';
  return '';
}
const IMPORTADORES = { tasks: ['Tasks', (f) => importTasks(f)], prosp: ['Prospects', (f) => importProspects(f)], nc: ['Novos cadastros (KPI 3)', (f) => importPlanCad(f)],
  coolers: ['Planificador de coolers', (f) => importPlanCoolers(f)], comod: ['Comodatos', (f) => importComodatos(f)], base: ['Base de clientes', (f) => importBase(f)] };
async function importarVarios(files) {
  const lst = [];
  for (const f of files) lst.push({ f, tipo: await tipoArquivo(f) });
  const nao = lst.filter((x) => !x.tipo);
  if (!confirm(`${lst.filter((x) => x.tipo).map((x) => `✓ ${x.f.name} → ${IMPORTADORES[x.tipo][0]}`).join('\n')}${nao.length ? `\n\nNão reconhecidos (ignorados):\n${nao.map((x) => '✗ ' + x.f.name).join('\n')}` : ''}\n\nImportar?`)) return;
  // base primeiro (os outros usam a base para nomes/dias), depois o resto
  const ordem = ['base', 'comod', 'coolers', 'nc', 'prosp', 'tasks'];
  for (const x of lst.filter((x) => x.tipo).sort((a, b) => ordem.indexOf(a.tipo) - ordem.indexOf(b.tipo))) await IMPORTADORES[x.tipo][1](x.f);
}

/* ---------- avisos de prazo (tela Hoje) ---------- */
function avisosPrazo() {
  const d = today(), amanha = addDays(d, 1), av = [];
  const nc = (S.config.planCad?.lista || []).filter((x) => !x.okBI && !x.ef1 && !x.ef2 && !semSetor(x) && [d, amanha].includes(prazoNC(x)));
  if (nc.length) av.push({ ico: '👣', t: `${nc.length} novo(s) cadastro(s) vencem o prazo de 15 dias ${nc.some((x) => prazoNC(x) === d) ? 'hoje/amanhã' : 'amanhã'} sem visita (KPI 3)`, s: [...new Set(nc.map((x) => rnDoSetorNum(x.rn)?.nome || 'Setor ' + x.rn))].join(', '), href: '#/clientes', act: 'cli-tab', t2: 'ncv' });
  const pl = S.planos.filter((p) => !p.feito && p.prazo && [d, amanha].includes(p.prazo));
  if (pl.length) av.push({ ico: '📝', t: `${pl.length} plano(s) de ação com entrega ${pl.some((p) => p.prazo === d) ? 'hoje' : 'amanhã'}`, s: pl.slice(0, 3).map((p) => p.acao).join(' · '), href: '#/pendencias', act: 'pend-tab', tab: 'planos' });
  const inv = tasksLista().filter((t) => t.st === 'invalid' && t.dv >= addDays(d, -7));
  if (inv.length) { const por = {}; for (const t of inv) { const n = rnTask(t).nome; por[n] = (por[n] || 0) + 1; }
    av.push({ ico: '⚠️', t: `${inv.length} task(s) INVALID nos últimos 7 dias`, s: Object.entries(por).sort((a, b) => b[1] - a[1]).map(([n, q]) => `${n}: ${q}`).join(' · '), href: '#/clientes', act: 'cli-tab', t2: 'tasks', st: 'invalid' }); }
  const m = mesObj(d), fimMes = diasEntre(d, m.fim);
  if (fimMes <= 7 && fimMes >= 0) { const sc = coolersSemConexao(d).length; if (sc) av.push({ ico: '📶', t: `${sc} cooler(s) sem conexão e faltam ${fimMes} dia(s) para fechar o mês (KPI 14)`, s: '', href: '#/clientes', act: 'cli-tab', t2: 'conect' }); }
  const imp = [S.config.tasks && S.config.tasks.em.slice(0, 10) < d && 'Tasks', S.config.prospects && S.config.prospects.em.slice(0, 10) < d && 'Prospect'].filter(Boolean);
  if (imp.length && dow(d) <= 5) av.push({ ico: '📥', t: `Importar os relatórios de hoje: ${imp.join(', ')}`, s: 'Cadastros → Importar arquivos do dia (pode selecionar todos de uma vez)', href: '#/cadastros' });
  return av;
}
function avisosHtml() {
  const av = avisosPrazo(); if (!av.length) return '';
  return `<div class="avisos">${av.map((a) => `<a class="aviso" href="${a.href}" ${a.act ? `data-act="${a.act}"` : ''} ${a.t2 ? `data-t="${a.t2}"` : ''} ${a.tab ? `data-tab="${a.tab}"` : ''} ${a.st ? `data-st="${a.st}"` : ''}><span class="ai">${a.ico}</span><span><b>${esc(a.t)}</b>${a.s ? `<small>${esc(a.s)}</small>` : ''}</span></a>`).join('')}</div>`;
}

/* ---------- menu "Mais" (celular) ---------- */
function viewMais() {
  const it = (h, ico, t, s) => `<a class="item mais-it" href="${h}"><span class="ico">${ico}</span><span class="main"><b>${t}</b><small>${s}</small></span><span class="icons">›</span></a>`;
  const pend = S.pendencias.filter((p) => !p.resolvida).length;
  return `<h1>Mais</h1><div class="list">
    ${it('#/pendencias', '⚠️', 'Pendências', `${pend} aberta(s) · planos de ação · materiais`)}
    ${it('#/relatorio', '📊', 'Relatório', 'NPS, cobertura dos RNs, execução, minhas visitas')}
    ${it('#/promotores', '🛒', 'Promotores', 'Agenda e base de PDVs dos promotores')}
    ${it('#/cadastros', '⚙️', 'Cadastros', 'Importações, RNs, nuvem, feriados, listas')}
  </div>`;
}

/* =========================================================================
   MINHA AGENDA
   ========================================================================= */
function weekNav(extra = '', botaoHoje = true) {
  const w = ui.week, atual = monday(today()) === w;
  return `<div class="toolbar">
    <div class="weeknav">
      <button class="icon" data-act="wk" data-d="-7" aria-label="Semana anterior">‹</button>
      <button class="wklabel ghost" data-act="wk-today" title="Voltar para a semana atual"><b>${fmtBR(w)} – ${fmtBR(addDays(w, 5))}</b><small>${atual ? 'esta semana' : mesAno(w) + ' · toque p/ voltar'}</small></button>
      <button class="icon" data-act="wk" data-d="7" aria-label="Próxima semana">›</button>
    </div>
    <div class="tb-actions">${botaoHoje ? '<button class="ghost" data-act="wk-today">Hoje</button>' : ''}${extra}</div>
  </div>`;
}

function viewAgenda() {
  const w = ui.week, fim = addDays(w, 6);
  const ents = S.agenda.filter((a) => a.data >= w && a.data <= fim);
  const days = DIAS_SEMANA.map((i) => addDays(w, i - 1));
  return weekNav(`<button class="ghost" data-act="abrir-sugestao" title="Com qual RN ir em cada dia">💡 Sugestão</button><button class="ghost" data-act="abrir-lista-rns" title="Lista de PDVs prioritários para mandar aos RNs">📄 Lista RNs</button><button class="primary" data-act="new-entry" data-date="${today() >= w && today() <= fim ? today() : w}">+ Novo</button>`, false)
    + `<div class="week">${days.map((d) => dayCard(d, ents.filter((a) => a.data === d))).join('')}</div>`;
}

function dayCard(d, list) {
  const isToday = d === today();
  const ord = (a, b) => (a.criado || '').localeCompare(b.criado || '');
  // vários compromissos por turno: todos aparecem, na ordem em que foram lançados
  const slot = (t) => {
    const items = list.filter((a) => a.turno === t).sort(ord);
    return items.length ? `<div class="slot"><span class="slot-lbl">${TURNOS[t]}${items.length > 1 ? ` · ${items.length}` : ''}</span>${items.map(entryChip).join('')}</div>` : '';
  };
  const corpo = slot('D') + slot('M') + slot('T');
  return `<section class="day ${isToday ? 'today' : ''} ${folgaGeral(d) ? 'off' : ''}">
    <header><b>${DIAS[dow(d)]}</b><small>${fmtBR(d)}</small>${prospNoDia(d) ? `<button type="button" class="ptag" data-act="prosp-ver" data-d="${d}" title="Prospects do dia (KPI 12)">🎯 ${prospNoDia(d)}</button>` : ''}${isToday ? '<span class="tag">hoje</span>' : ''}<button class="icon sm ghost dia-cfg" data-act="folga-dia" data-d="${d}" aria-label="Feriado ou dia não trabalhado">📅</button></header>
    ${folgas().filter((f) => f.data === d).map((f) => `<div class="folga-tag ${f.para ? 'pessoa' : ''} ${bloqueia(f) ? '' : 'facult'}">${TIPOS_FOLGA[f.tipo]?.split(' ')[0] || '📅'} ${esc(f.desc)}${f.para ? ` · ${esc(colabNome(f.para))}` : ''}</div>`).join('')}
    ${corpo || (folgaGeral(d) ? '' : '<span class="hint">Livre</span>')}
  </section>`;
}

function entryChip(a) {
  let l2 = [...(a.focos || []), a.focoTxt].filter(Boolean).join(' · ');
  if (a.tipo === 'INT' && a.motivoTxt) l2 = [a.motivoTxt, l2].filter(Boolean).join(' · ');
  if (a.tipo !== 'INT' && a.rota) l2 = [a.rota, l2].filter(Boolean).join(' · ');
  const nv = S.visitas.filter((v) => v.agendaId === a.id).length;
  if (nv) l2 = `${nv} visitado(s) · ${l2}`;
  else if (a.tipo === 'PROM') { const n = pdvsDoDia(a.colabId, a.data).length; if (n) l2 = `${n} PDVs · ${l2}`; }
  return `<button class="entry t-${a.tipo} st-${a.status}" data-act="edit-entry" data-id="${a.id}">
    <span class="l1"><span class="badge">${TIPO_CURTO[a.tipo]}</span><span class="who">${esc(whoEntry(a))}</span><span class="st ${a.status}">${STATUS_ICO[a.status]}</span></span>
    ${l2 ? `<span class="l2">${esc(l2)}</span>` : ''}
  </button>`;
}

function entryDyn(v) {
  if (v.tipo === 'INT') {
    return `<label>Motivo<select name="motivo" required>${options(cfg().motivos.map((m) => ({ v: m, t: m })), v.motivo, 'Escolha o motivo…')}</select></label>
      <label>Detalhe do motivo<input name="motivoTxt" value="${esc(v.motivoTxt)}" placeholder="Opcional"></label>`;
  }
  if (v.tipo === 'IND') {
    return `<label>Rota / Região<input name="rota" value="${esc(v.rota)}" placeholder="Ex.: Conde / Jacumã"></label>
      <span class="hint">Rota sozinho: escolha um foco claro abaixo (obrigatório).</span>`;
  }
  const lista = colabs(v.tipo);
  let html = `<div class="row2">
    <label>${v.tipo === 'RN' ? 'RN' : 'Promotor'}<select name="colabId" required>${options(lista.map((c) => ({ v: c.id, t: c.nome })), v.colabId, 'Escolha…')}</select></label>
    <label>Rota / Setor<input name="rota" value="${esc(v.rota)}" placeholder="Opcional"></label></div>`;
  if (v.tipo === 'RN' && v.colabId && v.data) html += `<div class="preview">${essHtml(v.colabId, v.data, false)}</div>`;
  if (v.tipo === 'PROM' && v.colabId && v.data) {
    const ps = pdvsDoDia(v.colabId, v.data);
    html += `<div class="preview"><b style="font-size:13px">Roteiro do promotor em ${DIAS[dow(v.data)]} ${fmtBR(v.data)}: ${ps.length} PDV(s)</b>
      ${ps.length ? `<ul class="pdvlist">${ps.map((p) => `<li><code>${esc(p.codigo)}</code><span>${esc(p.nome)}${vdeTag(p.codigo, v.data)}</span></li>`).join('')}</ul>` : '<span class="hint">Nenhum PDV na base para este dia.</span>'}</div>`;
  }
  return html;
}

function readEntry(f) {
  const fd = new FormData(f);
  return {
    data: fd.get('data'), turno: fd.get('turno'), tipo: fd.get('tipo'),
    colabId: fd.get('colabId') || '', rota: (fd.get('rota') || '').trim(),
    motivo: fd.get('motivo') || '', motivoTxt: (fd.get('motivoTxt') || '').trim(),
    focos: fd.getAll('focos'), focoTxt: (fd.get('focoTxt') || '').trim(),
    status: fd.get('status') || 'plan', obs: (fd.get('obs') || '').trim(),
  };
}

function openEntry(a, opts = {}) {
  const v = Object.assign({ data: today(), turno: 'M', tipo: 'RN', status: 'plan', focos: [] }, a);
  const html = `<h2>${v.id ? 'Editar compromisso' : 'Novo compromisso'}</h2>
    ${v.id ? `<a class="sm-link" href="#/dia/${v.id}" data-act="close">▶ Abrir execução (visitas, pendências, planos)</a>` : ''}
    <label>Data<input type="date" name="data" value="${v.data}" required></label>
    <fieldset class="seg"><legend>Turno</legend>${radios('turno', TURNOS, v.turno)}</fieldset>
    <fieldset class="seg"><legend>Com quem / onde</legend>${radios('tipo', TIPOS, v.tipo)}</fieldset>
    <div id="f-dyn" style="display:grid;gap:12px">${entryDyn(v)}</div>
    <fieldset><legend>Foco do turno</legend>
      <div class="chips">${cfg().focos.map((f) => `<label><input type="checkbox" name="focos" value="${esc(f)}" ${v.focos?.includes(f) ? 'checked' : ''}><span>${esc(f)}</span></label>`).join('')}</div>
      <input name="focoTxt" value="${esc(v.focoTxt)}" placeholder="Detalhe do foco (opcional)">
    </fieldset>
    <fieldset class="seg"><legend>Status</legend>${radios('status', STATUS, v.status)}</fieldset>
    <label>Observações<textarea name="obs" rows="3">${esc(v.obs)}</textarea></label>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions">
      ${v.id ? '<button type="button" class="danger" data-act="del-entry">Excluir</button>' : ''}
      ${v.id ? '<button type="button" class="ghost" data-act="dup-entry">Duplicar</button>' : ''}
      <span class="sp"></span>
      <button type="button" class="ghost" data-act="close">Cancelar</button>
      <button class="primary">Salvar</button>
    </div>`;
  openDialog(html, {
    onChange(f, e) {
      if (['tipo', 'data', 'colabId'].includes(e.target.name)) {
        const cur = readEntry(f);
        if (e.target.name === 'tipo') cur.colabId = '';
        $('#f-dyn', f).innerHTML = entryDyn(cur);
      }
    },
    async onSubmit(f) {
      const n = readEntry(f);
      const err = $('#f-err', f);
      if (!n.data) { err.textContent = 'Informe a data.'; return false; }
      if ((n.tipo === 'RN' || n.tipo === 'PROM') && !n.colabId) { err.textContent = 'Escolha o colaborador.'; return false; }
      if (n.tipo === 'INT' && !n.motivo) { err.textContent = 'Escolha o motivo do dia interno.'; return false; }
      if (n.tipo === 'IND' && !n.focos.length && !n.focoTxt) { err.textContent = 'Rota independente precisa de um foco.'; return false; }
      if (n.tipo === 'INT') { n.colabId = ''; n.rota = ''; } else { n.motivo = ''; n.motivoTxt = ''; }
      if (n.tipo === 'IND') n.colabId = '';
      const obj = Object.assign({}, a?.id ? S.agenda.find((x) => x.id === a.id) : {}, { id: v.id || uid(), criado: v.criado || new Date().toISOString() }, n);
      await save('agenda', obj);
      if (n.data < ui.week || n.data > addDays(ui.week, 6)) ui.week = monday(n.data);
      toast('Compromisso salvo');
      if (opts.go) { closeDialog(); location.hash = `#/dia/${obj.id}`; return false; }
    },
    actions: {
      'del-entry': async () => {
        const nv = S.visitas.filter((x) => x.agendaId === v.id).length;
        if (!confirm(`Excluir este compromisso?${nv ? ` As ${nv} visita(s) registradas nele também serão excluídas.` : ''}`)) return;
        for (const x of S.visitas.filter((x) => x.agendaId === v.id)) { for (const fid of x.fotos || []) await dbDel('fotos', fid); await remove('visitas', x.id); }
        await remove('agenda', v.id); closeDialog();
        if (route().name === 'dia') location.hash = '#/hoje'; else render();
        toast('Compromisso excluído');
      },
      'dup-entry': () => { const cur = readEntry(dform); closeDialog(); openEntry(Object.assign(cur, { status: 'plan' })); },
    },
  });
}

/* =========================================================================
   PENDÊNCIAS E PLANOS DE AÇÃO
   ========================================================================= */
function viewPendencias() {
  const tabs = `<div class="tabs" role="tablist">
    <button class="${ui.pendTab === 'pend' ? 'on' : ''}" data-act="pend-tab" data-tab="pend">Pendências de PDV (${S.pendencias.filter((p) => !p.resolvida).length})</button>
    <button class="${ui.pendTab === 'planos' ? 'on' : ''}" data-act="pend-tab" data-tab="planos">Planos de ação (${S.planos.filter((p) => !p.feito).length})</button>
    <button class="${ui.pendTab === 'mat' ? 'on' : ''}" data-act="pend-tab" data-tab="mat">Material a enviar (${S.materiais.filter((m) => !m.entregue).length})</button></div>`;
  const filtro = `<div class="toolbar">
    <input class="search" type="search" placeholder="Buscar…" value="${esc(ui.pendBusca)}" data-input="pendBusca">
    <div class="tabs" style="margin:0">${(ui.pendTab === 'mat' ? [['abertas', 'A enviar'], ['resolvidas', 'Entregues'], ['todas', 'Todos']] : ui.pendTab === 'planos' ? [['abertas', 'Abertos'], ['resolvidas', 'Concluídos'], ['todas', 'Todos']] : [['abertas', 'Abertas'], ['resolvidas', 'Resolvidas'], ['todas', 'Todas']]).map(([f, t]) => `<button class="${ui.pendFiltro === f ? 'on' : ''}" data-act="pend-filtro" data-f="${f}">${t}</button>`).join('')}</div></div>`;
  const q = norm(ui.pendBusca);
  const mes = ui.prodMes || today().slice(0, 7);
  // Abertas: o que falta + o que foi resolvido HOJE (fica riscado até o fim do dia)
  // Resolvidas: o que foi resolvido no mês escolhido
  const passa = (feito, quando) => ui.pendFiltro === 'todas' ? true
    : ui.pendFiltro === 'abertas' ? (!feito || quando === today())
    : (feito && (quando || '').startsWith(mes));
  if (ui.pendTab === 'mat') {
    const list = S.materiais.filter((m) => passa(m.entregue, m.entregueEm) && (!q || norm(`${m.item} ${m.nomePdv} ${m.codigo}`).includes(q)))
      .sort((a, b) => a.entregue - b.entregue || (!a.entregue ? proxVdeISO(a.codigo).localeCompare(proxVdeISO(b.codigo)) : 0) || (b.data || '').localeCompare(a.data || ''));
    return tabs + filtro + prodBloco(S.materiais.filter((m) => m.entregue).map((m) => m.entregueEm), 'entregue', 'entregues') + `<div class="toolbar"><button class="primary" data-act="mat-novo">+ Novo material / brinde</button><span class="hint">A enviar, na ordem da próxima visita do VDE (🚚), para mandar junto com o RN. Marque quando entregar; × exclui.</span></div>`
      + (list.length ? `<div class="checks card">${list.map((m) => matItem(m, true)).join('')}</div>` : '<div class="empty">Nada por aqui.</div>');
  }
  if (ui.pendTab === 'planos') {
    const list = S.planos.filter((p) => passa(p.feito, p.feitoEm) && (!q || norm(`${p.acao} ${p.resp} ${p.origem} ${p.nomePdv || ''}`).includes(q))).sort(planoSort);
    const doMes = S.planos.filter((p) => p.feito && (p.feitoEm || '').startsWith(mes) && p.prazo);
    const atrasadosAgora = S.planos.filter((p) => !p.feito && p.prazo && p.prazo < today()).length;
    const extra = `<div><b class="${doMes.length && doMes.filter(noPrazo).length / doMes.length < 0.7 ? 'late' : ''}">${doMes.length ? pctTxt(doMes.filter(noPrazo).length / doMes.length) : '—'}</b><span>entregues no prazo</span></div>`;
    return tabs + filtro + (ui.pendFiltro !== 'resolvidas' && atrasadosAgora ? `<div class="prod-hoje late">⚠️ ${atrasadosAgora} plano(s) atrasado(s)</div>` : '')
      + prodBloco(S.planos.filter((p) => p.feito).map((p) => p.feitoEm), 'concluído', 'concluídos', extra) + `<div class="addplano card">
        <input id="pa-acao" placeholder="Novo plano de ação"><input id="pa-resp" placeholder="Responsável"><label class="pa-ent">Data de entrega<input id="pa-prazo" type="date" required></label>
        <button data-act="plano-add">Adicionar</button></div>`
      + (list.length ? `<div class="checks card">${list.map(planoItem).join('')}</div>` : '<div class="empty">Nada por aqui.</div>');
  }
  const list = S.pendencias.filter((p) => passa(p.resolvida, p.resolvidaEm) && (!q || norm(`${p.descricao} ${p.nomePdv} ${p.codigo}`).includes(q)))
    .sort((a, b) => a.resolvida - b.resolvida || (a.resolvida ? (b.resolvidaEm || '').localeCompare(a.resolvidaEm || '') : (b.criada || '').localeCompare(a.criada || '')));
  return tabs + filtro + prodBloco(S.pendencias.filter((p) => p.resolvida).map((p) => p.resolvidaEm), 'resolvida', 'resolvidas') + `<div class="toolbar"><button class="primary" data-act="pend-nova">+ Nova pendência</button><span class="hint">Marque a caixa quando resolver: fica riscada hoje e some amanhã. Toque no texto para editar; × exclui.</span></div>`
    + (list.length ? `<div class="checks card">${list.map((p) => pendItem(p, true)).join('')}</div>` : '<div class="empty">Nada por aqui.</div>');
}

/* Produtividade: hoje (na aba aberta) e o mês dia a dia (no filtro de resolvidos) */
function prodBloco(datas, um, varios, extra = '') {
  datas = datas.filter(Boolean);
  const hj = datas.filter((d) => d === today()).length, ontem = datas.filter((d) => d === addDays(today(), -1)).length;
  if (ui.pendFiltro !== 'resolvidas') {
    return `<div class="prod-hoje"><b>${hj}</b> ${hj === 1 ? um : varios} hoje <span class="muted">· ontem ${ontem}</span></div>`;
  }
  const mes = ui.prodMes || today().slice(0, 7);
  const [y, m] = mes.split('-').map(Number), ult = new Date(y, m, 0).getDate();
  const porDia = Array.from({ length: ult }, (_, i) => datas.filter((d) => d === `${mes}-${pad(i + 1)}`).length);
  const total = porDia.reduce((a, b) => a + b, 0), max = Math.max(1, ...porDia);
  const limite = mes === today().slice(0, 7) ? Number(today().slice(8)) : ult;
  let uteis = 0; for (let i = 1; i <= limite; i++) { const dd = `${mes}-${pad(i)}`; if (dow(dd) <= 5 && !folgaGeral(dd)) uteis++; }
  const melhor = porDia.indexOf(Math.max(...porDia));
  const nomeMes = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase());
  return `<section class="card prod">
    <div class="prod-head">
      <button class="icon sm" data-act="prod-mes" data-d="-1" aria-label="Mês anterior">‹</button>
      <b class="prod-mes">${nomeMes}</b>
      <button class="icon sm" data-act="prod-mes" data-d="1" aria-label="Próximo mês">›</button>
    </div>
    <div class="prod-kpis">
      <div><b>${total}</b><span>${varios} no mês</span></div>
      <div><b>${uteis ? f1(total / uteis) : '—'}</b><span>média por dia útil</span></div>
      <div><b>${total ? porDia[melhor] : '—'}</b><span>${total ? `melhor dia (${pad(melhor + 1)}/${pad(m)})` : 'melhor dia'}</span></div>${extra}
    </div>
    <div class="prod-bars" role="img" aria-label="${esc(varios)} por dia em ${nomeMes}">
      ${porDia.map((n, i) => { const d = `${mes}-${pad(i + 1)}`, fds = dow(d) >= 6; return `<div class="pb ${fds ? 'fds' : ''} ${d === today() ? 'hj' : ''}" title="${pad(i + 1)}/${pad(m)} (${DIAS[dow(d)]}): ${n} ${n === 1 ? um : varios}"><i>${n || ''}</i><span style="height:${n ? Math.max(6, Math.round((n / max) * 100)) : 0}%"></span><small>${(i + 1) % 5 === 0 || i === 0 ? i + 1 : ''}</small></div>`; }).join('')}
    </div>
  </section>`;
}

/* fotos ligadas a qualquer registro (pendência etc.); devolve os ids */
async function salvarFotos(files, dono) {
  const ids = [];
  for (const f of files) {
    const blob = await compress(f), id = uid();
    await dbPut('fotos', { id, visitaId: dono.id, codigo: dono.codigo || '', data: today(), blob, criado: new Date().toISOString() });
    ids.push(id);
  }
  if (typeof agendarSync === 'function') agendarSync();
  return ids;
}

function openPend(id, resolver) {
  const p = S.pendencias.find((x) => x.id === id);
  if (!p) return;
  p.fotos = p.fotos || []; p.fotosRes = p.fotosRes || [];
  const c = p.codigo ? cliente(p.codigo) : null;
  const res = p.resolvida || resolver;
  let enviando = Promise.resolve();
  openDialog(`<h2>${resolver ? 'Resolver pendência' : 'Pendência'}</h2>
    <div class="vhead"><b>${p.codigo ? `${esc(p.nomePdv || nomeCli(c) || p.codigo)} · ${esc(p.codigo)}` : 'Geral (sem PDV)'}</b>
      <small>aberta ${fmtBR(p.criada)}${p.colabId ? ' · ' + esc(colabNome(p.colabId)) : ''}${c ? ' · ' + esc(c.bairro) + ' · ' + esc(c.cidade) : ''}</small></div>
    <label>Pendência<textarea name="desc" rows="3">${esc(p.descricao)}</textarea></label>
    <div class="row2"><label>Aberta em<input type="date" name="criada" value="${esc(p.criada || today())}"></label>
      <label>Colaborador<select name="colabId">${options([...colabs('RN'), ...colabs('PROM')].map((c) => ({ v: c.id, t: c.nome })), p.colabId, '—')}</select></label></div>
    ${campoPdv(p.codigo, p.nomePdv)}
    <fieldset class="ckset"><legend>Fotos da pendência (opcional)</legend>
      <div id="pf-ab" class="thumbs"></div>
      <label class="filebtn"><input type="file" accept="image/*" multiple name="fotosAb"><span>📷 Adicionar foto</span></label></fieldset>
    <fieldset class="ckset"><legend>Resolução</legend>
      <label style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" name="resolvida" ${res ? 'checked' : ''}> Resolvida</label>
      <div id="pf-res" class="stack" ${res ? '' : 'hidden'}>
        <label>Resolvida em<input type="date" name="resolvidaEm" value="${esc(p.resolvidaEm || today())}"></label>
        <label>Como foi resolvida (opcional)<textarea name="solucao" rows="2" placeholder="Ex.: material entregue, cadastro ajustado…">${esc(p.solucao)}</textarea></label>
        <div id="pf-rs" class="thumbs"></div>
        <label class="filebtn"><input type="file" accept="image/*" multiple name="fotosRes"><span>📷 Foto da resolução (opcional)</span></label>
      </div></fieldset>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions"><button type="button" class="danger" data-act="pend-del-dlg">Excluir</button><span class="sp"></span>
      <button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">${resolver ? 'Confirmar resolução' : 'Salvar'}</button></div>`, {
    onOpen(f) {
      ligarCampoPdv(f, p.nomePdv, p.codigo);
      renderThumbs($('#pf-ab', f), { fotos: p.fotos }, true);
      renderThumbs($('#pf-rs', f), { fotos: p.fotosRes }, true);
    },
    async onChange(f, e) {
      const n = e.target.name;
      if (n === 'resolvida') $('#pf-res', f).hidden = !e.target.checked;
      if (n === 'fotosAb' || n === 'fotosRes') {
        let fim; enviando = new Promise((r) => { fim = r; });
        toast('Processando foto…');
        const ids = await salvarFotos(e.target.files, p); e.target.value = '';
        if (n === 'fotosAb') p.fotos.push(...ids); else p.fotosRes.push(...ids);
        await save('pendencias', p);
        renderThumbs($('#pf-ab'), { fotos: p.fotos }, true); renderThumbs($('#pf-rs'), { fotos: p.fotosRes }, true);
        toast('Foto salva'); fim();
      }
    },
    actions: {
      'foto-del': async (b) => {
        if (!confirm('Excluir esta foto?')) return;
        await dbDel('fotos', b.dataset.id);
        p.fotos = p.fotos.filter((x) => x !== b.dataset.id); p.fotosRes = p.fotosRes.filter((x) => x !== b.dataset.id);
        await save('pendencias', p);
        renderThumbs($('#pf-ab'), { fotos: p.fotos }, true); renderThumbs($('#pf-rs'), { fotos: p.fotosRes }, true);
      },
      'pend-del-dlg': async () => {
        if (!confirm(`Excluir a pendência "${p.descricao.slice(0, 80)}"?`)) return;
        for (const fid of [...p.fotos, ...p.fotosRes]) await dbDel('fotos', fid);
        await remove('pendencias', p.id); closeDialog(); render(); toast('Pendência excluída');
      },
    },
    async onSubmit(f) {
      await enviando; // se uma foto ainda está sendo processada, espera
      const fd = new FormData(f), desc = (fd.get('desc') || '').trim();
      if (!desc) { $('#f-err', f).textContent = 'Descreva a pendência.'; return false; }
      p.descricao = desc;
      p.criada = fd.get('criada') || p.criada; p.colabId = fd.get('colabId') || '';
      Object.assign(p, lerPdv(f, p.codigo, p.nomePdv));
      p.resolvida = fd.get('resolvida') === 'on';
      p.resolvidaEm = p.resolvida ? (fd.get('resolvidaEm') || today()) : null;
      p.solucao = p.resolvida ? (fd.get('solucao') || '').trim() : '';
      await save('pendencias', p);
      toast(p.resolvida ? 'Pendência resolvida ✓' : 'Pendência salva');
    },
  });
}

function campoPdv(cod, nomeAtual) {
  const c = cod ? cliente(cod) : null;
  return `<label>Código do PDV <small class="muted">(vazio = geral)</small><input name="pdvcod" value="${esc(cod || '')}" inputmode="numeric" autocomplete="off"></label>
    <small class="hint" id="pdv-nome">${cod ? esc(nomeCli(c) || nomeAtual || 'fora da base de clientes ativos') : 'Geral (sem PDV)'}</small>`;
}
function ligarCampoPdv(f, nomeAtual, codOrig) {
  const inp = f.querySelector('[name="pdvcod"]'), out = $('#pdv-nome', f);
  inp.addEventListener('input', () => { const cod = normCod(inp.value), c = cliente(cod); out.textContent = !cod ? 'Geral (sem PDV)' : c ? `${nomeCli(c)} · ${c.bairro} · ${c.cidade}` : cod === codOrig ? (nomeAtual || cod) : 'Código não está na base de clientes ativos'; });
}
function lerPdv(f, codOrig, nomeOrig) {
  const cod = normCod(f.querySelector('[name="pdvcod"]').value);
  if (!cod) return { codigo: '', nomePdv: '' };
  if (cod === codOrig) return { codigo: cod, nomePdv: nomeOrig || nomeCli(cliente(cod)) || cod };
  return { codigo: cod, nomePdv: nomeCli(cliente(cod)) || cod };
}

function openPlano(id) {
  const p = S.planos.find((x) => x.id === id); if (!p) return;
  openDialog(`<h2>Plano de ação</h2>
    <label>Ação<textarea name="acao" rows="3">${esc(p.acao)}</textarea></label>
    <div class="row2"><label>Responsável<input name="resp" value="${esc(p.resp)}"></label><label>Data de entrega<input type="date" name="prazo" value="${esc(p.prazo)}" required></label></div>
    ${campoPdv(p.codigo, p.nomePdv)}
    <fieldset class="ckset"><legend>Situação</legend>
      <label style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" name="feito" ${p.feito ? 'checked' : ''}> Concluído</label>
      <div id="pl-feito" class="stack" ${p.feito ? '' : 'hidden'}><label>Concluído em<input type="date" name="feitoEm" value="${esc(p.feitoEm || today())}"></label></div>
    </fieldset>
    ${p.origem ? `<small class="hint">Origem: ${esc(p.origem)} · criado ${fmtBR(p.data)}</small>` : ''}
    <div class="err" id="f-err"></div>
    <div class="dlg-actions"><button type="button" class="danger" data-act="plano-del-dlg">Excluir</button><span class="sp"></span><button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Salvar</button></div>`, {
    onOpen(f) { ligarCampoPdv(f, p.nomePdv, p.codigo); },
    onChange(f, e) { if (e.target.name === 'feito') $('#pl-feito', f).hidden = !e.target.checked; },
    actions: { 'plano-del-dlg': async () => { if (!confirm('Excluir este plano de ação?')) return; await remove('planos', p.id); closeDialog(); render(); toast('Plano excluído'); } },
    async onSubmit(f) {
      const fd = new FormData(f), acao = (fd.get('acao') || '').trim();
      if (!acao) { $('#f-err', f).textContent = 'Descreva a ação.'; return false; }
      if (!fd.get('prazo')) { $('#f-err', f).textContent = 'Informe a data de entrega.'; return false; }
      Object.assign(p, { acao, resp: (fd.get('resp') || '').trim(), prazo: fd.get('prazo') || '', feito: fd.get('feito') === 'on' }, lerPdv(f, p.codigo, p.nomePdv));
      p.feitoEm = p.feito ? (fd.get('feitoEm') || today()) : null;
      await save('planos', p); toast('Plano salvo');
    },
  });
}

function openMat(id) {
  const m = S.materiais.find((x) => x.id === id); if (!m) return;
  openDialog(`<h2>Material / brinde</h2>
    <div class="row2"><label>Material / brinde<input name="item" list="dl-mat3" value="${esc(m.item)}"></label>
      <label>Quantidade<input name="qtd" type="number" min="1" inputmode="numeric" value="${esc(m.qtd || 1)}"></label></div>
    <datalist id="dl-mat3">${cfg().materiais.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    ${campoPdv(m.codigo, m.nomePdv)}
    ${vdeTxt(m.codigo) ? `<small class="vde">${esc(vdeTxt(m.codigo))}</small>` : ''}
    <fieldset class="seg"><legend>Situação</legend><label><input type="radio" name="st" value="pend" ${m.entregue ? '' : 'checked'}><span>A enviar</span></label><label><input type="radio" name="st" value="ok" ${m.entregue ? 'checked' : ''}><span>Entregue</span></label></fieldset>
    <div class="row2"><label>Lançado em<input type="date" name="data" value="${esc(m.data || today())}"></label>
      <label id="mt-ent" ${m.entregue ? '' : 'hidden'}>Entregue em<input type="date" name="entregueEm" value="${esc(m.entregueEm || today())}"></label></div>
    <label>Colaborador<select name="colabId">${options([...colabs('RN'), ...colabs('PROM')].map((c) => ({ v: c.id, t: c.nome })), m.colabId, '—')}</select></label>
    <label>Observação<input name="obs" value="${esc(m.obs)}"></label>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions"><button type="button" class="danger" data-act="mat-del-dlg">Excluir</button><span class="sp"></span><button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Salvar</button></div>`, {
    onOpen(f) { ligarCampoPdv(f, m.nomePdv, m.codigo); },
    onChange(f, e) { if (e.target.name === 'st') $('#mt-ent', f).hidden = e.target.value !== 'ok'; },
    actions: { 'mat-del-dlg': async () => { if (!confirm('Excluir este lançamento de material?')) return; await remove('materiais', m.id); closeDialog(); render(); toast('Material excluído'); } },
    async onSubmit(f) {
      const fd = new FormData(f), item = (fd.get('item') || '').trim();
      if (!item) { $('#f-err', f).textContent = 'Informe o material ou brinde.'; return false; }
      const ok = fd.get('st') === 'ok';
      Object.assign(m, { item, qtd: Math.max(1, Number(fd.get('qtd')) || 1), entregue: ok, entregueEm: ok ? (fd.get('entregueEm') || today()) : null,
        data: fd.get('data') || m.data, colabId: fd.get('colabId') || '', obs: (fd.get('obs') || '').trim() }, lerPdv(f, m.codigo, m.nomePdv));
      await save('materiais', m); toast('Material salvo');
    },
  });
}

function openNovoMat(codPre) {
  let sel = codPre ? normCod(codPre) : null;
  const pdvTxt = () => {
    if (sel === '') return '<b>Geral</b> (sem PDV)';
    if (!sel) return '<span class="hint">Nenhum PDV escolhido</span>';
    const c = cliente(sel);
    return `<b>${esc(nomeCli(c) || S.materiais.find((x) => x.codigo === sel)?.nomePdv || sel)}</b> <small class="muted">${esc(sel)}${c ? ' · ' + esc(c.bairro) + ' · ' + esc(c.cidade) : ''}</small>${vdeTxt(sel) ? `<div class="vde">${esc(vdeTxt(sel))}</div>` : ''}`;
  };
  const lista = (q) => (q.trim() ? buscaClientes(q, 25) : []).map((c) => `<button type="button" class="item" data-act="nm-pick" data-cod="${esc(c.id)}"><span class="main"><b>${esc(nomeCli(c))}</b><small>${esc(c.id)} · ${esc(c.bairro)} · ${esc(c.cidade)}</small></span></button>`).join('')
    || (q.trim() ? '<p class="hint">Nada na base.</p>' : '');
  openDialog(`<h2>Novo material / brinde</h2>
    <fieldset class="ckset"><legend>PDV</legend>
      <div id="nm-sel">${pdvTxt()}</div>
      <input type="search" id="nm-q" placeholder="Buscar PDV: código, nome, bairro…" autocomplete="off" ${codPre ? '' : 'autofocus'}>
      <div id="nm-list" class="list" style="max-height:240px;overflow:auto" hidden></div>
      <button type="button" class="sm ghost" data-act="nm-geral" style="justify-self:start">Sem PDV (geral)</button>
    </fieldset>
    <div class="row2"><label>Material / brinde<input name="item" list="dl-mat2" placeholder="Ex.: Porta-cervejas"></label>
      <label>Quantidade<input name="qtd" type="number" min="1" value="1" inputmode="numeric"></label></div>
    <datalist id="dl-mat2">${cfg().materiais.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
    <fieldset class="seg"><legend>Situação</legend><label><input type="radio" name="st" value="pend" checked><span>A enviar</span></label><label><input type="radio" name="st" value="ok"><span>Entregue</span></label></fieldset>
    <div class="row2"><label>Data<input type="date" name="data" value="${today()}"></label>
      <label>Colaborador (opcional)<select name="colabId">${options([...colabs('RN'), ...colabs('PROM')].map((c) => ({ v: c.id, t: c.nome })), '', '—')}</select></label></div>
    <label>Observação<input name="obs" placeholder="Opcional"></label>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Salvar</button></div>`, {
    onOpen(f) {
      const q = $('#nm-q', f), l = $('#nm-list', f);
      q.addEventListener('input', () => { l.innerHTML = lista(q.value); l.hidden = !l.innerHTML; });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#nm-list [data-act="nm-pick"]')?.click(); } });
    },
    actions: {
      'nm-pick': (b) => { sel = b.dataset.cod; $('#nm-sel').innerHTML = pdvTxt(); $('#nm-list').hidden = true; $('#nm-q').value = ''; dform.querySelector('[name="item"]').focus(); },
      'nm-geral': () => { sel = ''; $('#nm-sel').innerHTML = pdvTxt(); $('#nm-list').hidden = true; },
    },
    async onSubmit(f) {
      const fd = new FormData(f), item = (fd.get('item') || '').trim(), err = $('#f-err', f);
      if (sel == null) { err.textContent = 'Escolha o PDV (ou "Sem PDV").'; return false; }
      if (!item) { err.textContent = 'Informe o material ou brinde.'; return false; }
      const ok = fd.get('st') === 'ok', data = fd.get('data') || today(), c = sel ? cliente(sel) : null;
      await save('materiais', { id: uid(), codigo: sel || '', nomePdv: sel ? (nomeCli(c) || S.materiais.find((x) => x.codigo === sel)?.nomePdv || sel) : '', visitaId: '', agendaId: '',
        colabId: fd.get('colabId') || '', data, item, qtd: Math.max(1, Number(fd.get('qtd')) || 1), entregue: ok, entregueEm: ok ? data : null, obs: (fd.get('obs') || '').trim() });
      toast(ok ? 'Material registrado como entregue' : 'Material a enviar registrado');
    },
  });
}

function openNovaPend(codPre) {
  let sel = codPre ? normCod(codPre) : null;
  const pdvTxt = () => {
    if (sel === '') return '<b>Geral</b> (sem PDV)';
    if (!sel) return '<span class="hint">Nenhum PDV escolhido</span>';
    const c = cliente(sel);
    return `<b>${esc(nomeCli(c) || S.pendencias.find((x) => x.codigo === sel)?.nomePdv || sel)}</b> <small class="muted">${esc(sel)}${c ? ' · ' + esc(c.bairro) + ' · ' + esc(c.cidade) : ''}</small>`;
  };
  const lista = (q) => {
    const r = q.trim() ? buscaClientes(q, 25) : [];
    return r.map((c) => `<button type="button" class="item" data-act="np-pick" data-cod="${esc(c.id)}"><span class="main"><b>${esc(nomeCli(c))}</b><small>${esc(c.id)} · ${esc(c.bairro)} · ${esc(c.cidade)}</small></span><span class="icons">${pendAbertas(c.id).length ? '⚠️' + pendAbertas(c.id).length : ''}</span></button>`).join('')
      || (q.trim() ? `<p class="hint">Nada na base.</p>` : '');
  };
  openDialog(`<h2>Nova pendência</h2>
    <fieldset class="ckset"><legend>PDV</legend>
      <div id="np-sel">${pdvTxt()}</div>
      <input type="search" id="np-q" placeholder="Buscar PDV: código, nome, bairro…" autocomplete="off" ${codPre ? '' : 'autofocus'}>
      <div id="np-list" class="list" style="max-height:240px;overflow:auto"></div>
      <button type="button" class="sm ghost" data-act="np-geral" style="justify-self:start">Sem PDV (pendência geral)</button>
    </fieldset>
    <label>Pendência<textarea name="desc" rows="3" placeholder="O que precisa ser resolvido…" ${codPre ? 'autofocus' : ''}></textarea></label>
    <label class="filebtn"><input type="file" accept="image/*" multiple name="fotosNova"><span>📷 Foto (opcional)</span></label><small class="hint" id="np-nf"></small>
    <div class="row2"><label>Data<input type="date" name="data" value="${today()}"></label>
      <label>Colaborador (opcional)<select name="colabId">${options([...colabs('RN'), ...colabs('PROM')].map((c) => ({ v: c.id, t: c.nome })), '', '—')}</select></label></div>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Salvar</button></div>`, {
    onOpen(f) {
      const q = $('#np-q', f), l = $('#np-list', f);
      l.hidden = true;
      q.addEventListener('input', () => { l.innerHTML = lista(q.value); l.hidden = !l.innerHTML; });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#np-list [data-act="np-pick"]')?.click(); } }); // Enter escolhe o 1º PDV
      f.querySelector('[name="fotosNova"]').addEventListener('change', (e) => { $('#np-nf').textContent = e.target.files.length ? `${e.target.files.length} foto(s) selecionada(s)` : ''; });
    },
    actions: {
      'np-pick': (b) => { sel = b.dataset.cod; $('#np-sel').innerHTML = pdvTxt(); $('#np-list').hidden = true; $('#np-q').value = ''; dform.querySelector('[name="desc"]').focus(); },
      'np-geral': () => { sel = ''; $('#np-sel').innerHTML = pdvTxt(); $('#np-list').hidden = true; },
    },
    async onSubmit(f) {
      const fd = new FormData(f), desc = (fd.get('desc') || '').trim(), err = $('#f-err', f);
      if (sel == null) { err.textContent = 'Escolha o PDV (ou "Sem PDV").'; return false; }
      if (!desc) { err.textContent = 'Descreva a pendência.'; return false; }
      const c = sel ? cliente(sel) : null;
      const np = { id: uid(), codigo: sel || '', nomePdv: sel ? (nomeCli(c) || S.pendencias.find((x) => x.codigo === sel)?.nomePdv || sel) : '', descricao: desc,
        criada: fd.get('data') || today(), visitaId: '', agendaId: '', colabId: fd.get('colabId') || '', tipo: '', resolvida: false, resolvidaEm: null, fotos: [], fotosRes: [] };
      const files = f.querySelector('[name="fotosNova"]').files;
      if (files.length) np.fotos = await salvarFotos(files, np);
      await save('pendencias', np);
      toast('Pendência adicionada');
    },
  });
}

/* =========================================================================
   PROMOTORES — agenda + base de PDVs
   ========================================================================= */
function viewPromotores() {
  const proms = colabs('PROM');
  if (!proms.length) return `<div class="empty">Nenhum promotor ativo. Cadastre em <a href="#/cadastros">Cadastros</a>.</div>`;
  if (!proms.some((p) => p.id === ui.promId)) ui.promId = proms[0].id;
  const tabs = `<div class="tabs" role="tablist">
    <button class="${ui.promTab === 'agenda' ? 'on' : ''}" data-act="prom-tab" data-tab="agenda">Agenda da semana</button>
    <button class="${ui.promTab === 'base' ? 'on' : ''}" data-act="prom-tab" data-tab="base">Base de PDVs</button></div>`;
  const chips = `<div class="chiprow">${proms.map((p) => {
    const n = S.pdvs.filter((x) => x.promotorId === p.id && x.ativo !== false).length;
    return `<button class="${p.id === ui.promId ? 'on' : ''}" data-act="prom-sel" data-id="${p.id}">${esc(p.nome)} <small>· ${n} PDVs</small></button>`;
  }).join('')}</div>`;
  return tabs + chips + (ui.promTab === 'agenda' ? promAgenda() : promBase());
}

function promAgenda() {
  const w = ui.week, id = ui.promId;
  const days = DIAS_SEMANA.map((i) => addDays(w, i - 1));
  const total = days.reduce((n, d) => n + (folgaDe(d, id) ? 0 : pdvsDoDia(id, d).length), 0);
  const perdidas = days.reduce((n, d) => n + (folgaDe(d, id) ? pdvsDoDia(id, d).length : 0), 0);
  const meus = S.agenda.filter((a) => a.tipo === 'PROM' && a.colabId === id && a.data >= w && a.data <= addDays(w, 6));
  return weekNav(`<button class="ghost" data-act="prom-tab" data-tab="base">Editar base</button>`, false)
    + `<p class="count">${total} visita(s) programada(s) na semana para ${esc(colabNome(id))}.${perdidas ? ` <b class="late">${perdidas} caem em dia não trabalhado — remanejar.</b>` : ''}</p>`
    + `<div class="week">${days.map((d) => {
      const ps = pdvsDoDia(id, d);
      const eu = meus.filter((a) => a.data === d);
      const off = folgaDe(d, id), novoDia = off ? diaUtilAnterior(d, id) : '';
      return `<section class="day ${d === today() ? 'today' : ''} ${off ? 'off' : ''}">
        <header><b>${DIAS[dow(d)]}</b><small>${fmtBR(d)}</small><span class="count" style="margin-left:auto">${ps.length} PDV(s)</span><button class="icon sm ghost dia-cfg" data-act="folga-dia" data-d="${d}" aria-label="Feriado ou dia não trabalhado">📅</button></header>
        ${!off && avisoFacult(d) ? `<div class="folga-tag facult">🏖️ ${esc(avisoFacult(d).desc)} — confirmar se haverá visita</div>` : ''}
        ${off ? `<div class="folga-tag ${off.para ? 'pessoa' : ''}">${TIPOS_FOLGA[off.tipo]?.split(' ')[0] || '📅'} ${esc(off.desc)} — visitas não acontecem${ps.length && novoDia ? `<br><b>Remanejar para ${DIAS[dow(novoDia)]} ${fmtBR(novoDia)}</b>` : ''}</div>` : ''}
        ${eu.length ? `<span class="pill done" style="width:fit-content">Você acompanha (${eu.map((a) => TURNOS[a.turno]).join(', ')})</span>` : ''}
        ${ps.length ? `<ul class="pdvlist ${off ? 'riscada' : ''}">${ps.map((p) => `<li><code>${esc(p.codigo)}</code><span>${esc(p.nome)}${vdeTag(p.codigo, d)}</span></li>`).join('')}</ul>` : '<span class="hint">Sem visitas</span>'}
        <button class="add-slot sm" data-act="new-entry" data-date="${d}" data-tipo="PROM" data-colab="${id}">+ Acompanhar neste dia</button>
      </section>`;
    }).join('')}</div>`;
}

function promBase() {
  const id = ui.promId, q = norm(ui.busca);
  const list = S.pdvs.filter((p) => p.promotorId === id && (!q || norm(`${p.codigo} ${p.nome} ${p.bairro}`).includes(q)))
    .sort((a, b) => (a.ativo === false) - (b.ativo === false) || a.nome.localeCompare(b.nome));
  return `<div class="toolbar">
      <input class="search" type="search" placeholder="Buscar código, nome ou bairro" value="${esc(ui.busca)}" data-input="busca">
      <div class="tb-actions"><button class="ghost" data-act="pdv-bulk">Colar lista</button><button class="primary" data-act="pdv-new">+ PDV</button></div>
    </div>
    ${list.length ? `<div class="list">${list.map((p) => `<button class="item ${p.ativo === false ? 'off' : ''}" data-act="pdv-edit" data-id="${p.id}">
        <span class="main"><b>${esc(p.nome)}</b><small>${esc(p.codigo)}${p.bairro ? ' · ' + esc(p.bairro) : ''}${p.ativo === false ? ' · inativo' : ''}</small>${vdeDias(p.codigo) ? `<small class="vde">🚚 VDE ${esc(vdeDias(p.codigo))}</small>` : ''}</span>
        <span style="display:grid;justify-items:end;gap:4px"><span class="days">${DIAS_SEMANA.map((d) => `<span class="${p.dias?.includes(d) ? 'on' : ''}">${DIAS[d]}</span>`).join('')}</span>
        <small>${PERIODOS[p.cadaSemanas] || 'Semanal'}</small></span>
      </button>`).join('')}</div>`
    : `<div class="empty">${q ? 'Nada encontrado.' : 'Nenhum PDV na base deste promotor ainda.<br>Use <b>+ PDV</b> ou <b>Colar lista</b> (copie código e nome do Excel).'}</div>`}`;
}

function pdvForm(p) {
  const v = Object.assign({ promotorId: ui.promId, dias: [], cadaSemanas: 1, inicio: monday(today()), ativo: true }, p);
  return `<h2>${v.id ? 'Editar PDV' : 'Novo PDV na base'}</h2>
    <div class="row2"><label>Código do PDV<input name="codigo" value="${esc(v.codigo)}" inputmode="numeric" autofocus></label>
    <label>Promotor<select name="promotorId">${options(colabs('PROM', true).map((c) => ({ v: c.id, t: c.nome })), v.promotorId)}</select></label></div>
    <label>Nome do PDV<input name="nome" value="${esc(v.nome)}" required></label>
    <label>Bairro / Endereço<input name="bairro" value="${esc(v.bairro)}" placeholder="Opcional"></label>
    <span class="hint" id="f-cli"></span>
    <fieldset><legend>Dias de visita</legend>${daysPicker(v.dias)}</fieldset>
    <fieldset class="seg"><legend>Periodicidade</legend>${radios('cadaSemanas', PERIODOS, v.cadaSemanas)}</fieldset>
    <label id="f-ini" ${Number(v.cadaSemanas) > 1 ? '' : 'hidden'}>Semana de referência (1ª visita)<input type="date" name="inicio" value="${esc(v.inicio)}">
      <span class="hint">A partir desta semana, o PDV entra no roteiro a cada ${Number(v.cadaSemanas) || 2} semanas.</span></label>
    <label style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" name="ativo" ${v.ativo !== false ? 'checked' : ''}> PDV ativo no roteiro</label>
    <label>Observações<textarea name="obs" rows="2">${esc(v.obs)}</textarea></label>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions">${v.id ? '<button type="button" class="danger" data-act="pdv-del">Excluir</button>' : ''}<span class="sp"></span>
      <button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Salvar</button></div>`;
}
function onPeriodChange(f, e) {
  if (e.target.name === 'codigo') {
    const c = cliente(e.target.value);
    const nome = f.querySelector('[name="nome"]'), bairro = f.querySelector('[name="bairro"]');
    if (c) {
      if (!nome.value.trim()) nome.value = nomeCli(c);
      if (bairro && !bairro.value.trim()) bairro.value = `${c.bairro} · ${c.cidade}`;
      $('#f-cli', f).textContent = `✓ Encontrado na base: ${nomeCli(c)} (${c.categoria})`;
    } else if ($('#f-cli', f)) $('#f-cli', f).textContent = S.clientes.length ? 'Código não está na base de clientes ativos.' : '';
  }
  if (e.target.name !== 'cadaSemanas') return;
  const n = Number(e.target.value), box = $('#f-ini', f);
  box.hidden = n === 1;
  box.querySelector('.hint').textContent = `A partir desta semana, o PDV entra no roteiro a cada ${n} semanas.`;
}
function openPdv(p) {
  openDialog(pdvForm(p), {
    onChange: onPeriodChange,
    async onSubmit(f) {
      const fd = new FormData(f), err = $('#f-err', f);
      const n = {
        codigo: normCod(fd.get('codigo')), nome: (fd.get('nome') || '').trim(), bairro: (fd.get('bairro') || '').trim(),
        promotorId: fd.get('promotorId'), dias: fd.getAll('dias').map(Number), cadaSemanas: Number(fd.get('cadaSemanas')) || 1,
        inicio: fd.get('inicio') || monday(today()), ativo: fd.get('ativo') === 'on', obs: (fd.get('obs') || '').trim(),
      };
      if (!n.nome) { err.textContent = 'Informe o nome do PDV.'; return false; }
      if (!n.dias.length) { err.textContent = 'Marque pelo menos um dia de visita.'; return false; }
      const dup = n.codigo && S.pdvs.find((x) => normCod(x.codigo) === n.codigo && x.promotorId === n.promotorId && x.id !== p?.id);
      if (dup) { err.textContent = `O código ${n.codigo} já está na base deste promotor (${dup.nome}).`; return false; }
      await save('pdvs', Object.assign({ id: p?.id || uid(), criado: p?.criado || new Date().toISOString() }, n));
      toast('PDV salvo');
    },
    actions: {
      'pdv-del': async () => {
        if (!confirm(`Excluir ${p.nome} da base? (Para pausar sem apagar, desmarque "PDV ativo".)`)) return;
        await remove('pdvs', p.id); closeDialog(); render(); toast('PDV excluído');
      },
    },
  });
}

function openBulk() {
  const html = `<h2>Colar lista de PDVs</h2>
    <p class="hint" style="margin:0">Uma linha por PDV: <b>código</b> e <b>nome</b> separados por TAB (copiado do Excel), ponto e vírgula ou traço. Também pode colar <b>só os códigos</b> — o nome vem da base de clientes. Os dias e a periodicidade abaixo valem para todos.</p>
    <textarea name="lista" rows="8" placeholder="20357	SQUINA MAR ACAU&#10;20002&#10;7008" autofocus></textarea>
    <label>Promotor<select name="promotorId">${options(colabs('PROM').map((c) => ({ v: c.id, t: c.nome })), ui.promId)}</select></label>
    <fieldset><legend>Dias de visita</legend>${daysPicker([])}</fieldset>
    <fieldset class="seg"><legend>Periodicidade</legend>${radios('cadaSemanas', PERIODOS, 1)}</fieldset>
    <label id="f-ini" hidden>Semana de referência (1ª visita)<input type="date" name="inicio" value="${monday(today())}"><span class="hint"></span></label>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Importar</button></div>`;
  openDialog(html, {
    onChange: onPeriodChange,
    async onSubmit(f) {
      const fd = new FormData(f), err = $('#f-err', f);
      const dias = fd.getAll('dias').map(Number);
      const promotorId = fd.get('promotorId');
      if (!dias.length) { err.textContent = 'Marque os dias de visita.'; return false; }
      const linhas = String(fd.get('lista') || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let novos = 0, pulados = 0;
      for (const l of linhas) {
        const m = l.match(/^\s*([^\t;]+?)\s*(?:\t|;|\s-\s)\s*(.+)$/);
        let codigo = m ? normCod(m[1]) : '', nome = m ? m[2].trim() : l;
        if (!m && /^\d+$/.test(l)) { codigo = normCod(l); nome = nomeCli(cliente(codigo)) || codigo; }
        const c = cliente(codigo);
        if (codigo && S.pdvs.some((x) => normCod(x.codigo) === codigo && x.promotorId === promotorId)) { pulados++; continue; }
        await save('pdvs', { id: uid(), codigo, nome, bairro: c ? `${c.bairro} · ${c.cidade}` : '', promotorId, dias, cadaSemanas: Number(fd.get('cadaSemanas')) || 1, inicio: fd.get('inicio') || monday(today()), ativo: true, obs: '', criado: new Date().toISOString() });
        novos++;
      }
      if (!novos && !pulados) { err.textContent = 'Cole pelo menos uma linha.'; return false; }
      ui.promId = promotorId;
      toast(`${novos} PDV(s) importado(s)${pulados ? `, ${pulados} já existiam` : ''}`);
    },
  });
}

/* =========================================================================
   BASE DE CLIENTES — importação do CSV do sistema
   ========================================================================= */
const COLS = {
  id: 'cod pdv', documento: 'documento', fantasia: 'nome fantasia', razao: 'razao social', endereco: 'endereco', complemento: 'complemento',
  bairro: 'bairro', cidade: 'cidade', uf: 'uf', cep: 'cep', telefone: 'telefone(s)', categoria: 'categoria', segmento: 'segmento nge',
  setor: 'setor vde', diaVisita: 'dia de visita do vde', proxVisita: 'data da prox visita vde', ultimaCompra: 'data da ultima compra',
  dataCadastro: 'data de cadastro', comodato: 'possui comodato', limiteDisp: 'limite de credito disponivel', titulosPend: 'titulos pendentes', fatMes: 'faturamento total (mes)',
  media3m: 'media faturamento(3 meses)', status: 'status do pdv',
};
function parseCSV(text, sep) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
async function importBase(file) {
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
  const first = text.slice(0, text.indexOf('\n'));
  const rows = parseCSV(text, first.split(';').length >= first.split(',').length ? ';' : ',');
  const head = rows.shift().map((h) => norm(h));
  const idx = Object.fromEntries(Object.entries(COLS).map(([k, h]) => [k, head.indexOf(h)]));
  if (idx.id < 0 || idx.status < 0) { alert('Arquivo não reconhecido: não encontrei as colunas "Cód PDV" e "Status do PDV".'); return; }
  const ativos = [];
  for (const r of rows) {
    if (r.length < head.length / 2) continue;
    if (norm(r[idx.status]) !== 'ativo') continue;
    const o = {};
    for (const [k, i] of Object.entries(idx)) o[k] = i >= 0 ? String(r[i] ?? '').trim() : '';
    o.id = normCod(o.id); if (!o.id) continue;
    delete o.status;
    ativos.push(o);
  }
  if (!ativos.length) { alert('Nenhum cliente com status "Ativo" encontrado no arquivo.'); return; }
  if (!confirm(`Importar ${ativos.length} clientes ativos (de ${rows.filter((r) => r.length > 1).length} no arquivo)?\nA base anterior será substituída. Localizações, pendências e visitas que você registrou NÃO são apagadas.`)) return;
  await dbClear('clientes');
  await dbPutMany('clientes', ativos);
  S.clientes = ativos; buildIndex();
  S.config.baseImportada = { em: new Date().toISOString(), arquivo: file.name, ativos: ativos.length };
  await saveConfig();
  if (typeof agendarSync === 'function') agendarSync(500);
  render(); toast(`${ativos.length} clientes ativos importados`);
}

/* =========================================================================
   CADASTROS + DADOS
   ========================================================================= */
function viewCadastros() {
  const lista = (tipo, titulo) => `<section class="card">
    <header><h3>${titulo}</h3><button class="sm" data-act="colab-new" data-tipo="${tipo}">+ Adicionar</button></header>
    ${colabs(tipo, true).some((c) => provisorio(c.nome) && (c.ativo !== false || !usoColab(c.id))) ? `<button class="sm ghost" data-act="colab-limpar" data-tipo="${tipo}" style="justify-self:start">🧹 Remover os "${tipo === 'RN' ? 'RN' : 'Promotor'} xx" sem nome</button>` : ''}
    <div class="list">${colabs(tipo, true).map((c) => `<button class="item ${c.ativo === false ? 'off' : ''}" data-act="colab-edit" data-id="${c.id}">
      <span class="main"><b>${esc(c.nome)}</b><small>${c.setor ? 'Setor VDE ' + esc(c.setor) : tipo === 'RN' ? 'sem setor' : ''}${tipo === 'RN' ? ` · RN ${modalidade(c)} (mín. ${minDoColab(c)})` : ''}${c.ativo === false ? ' · inativo' : ''}</small></span><small>Editar</small></button>`).join('') || '<div class="empty">Ninguém cadastrado</div>'}</div>
  </section>`;
  const listaTxt = (key, titulo, hint) => `<section class="card">
    <header><h3>${titulo}</h3></header>
    <span class="hint">${hint}</span>
    <textarea rows="7" data-list="${key}">${esc(cfg()[key].join('\n'))}</textarea>
    <button class="sm" data-act="save-list" data-key="${key}" style="justify-self:start">Salvar lista</button>
  </section>`;
  const ub = cfg().ultimoBackup, bi = cfg().baseImportada;
  const q = ui.baseBusca.trim();
  const res = q ? buscaClientes(q, 30) : [];
  return `<div class="grid2">
    ${cardNuvem()}
    <section class="card imports">
      <header><h3>📥 Importações</h3></header>
      <div class="imp destaque"><div><b>📥 Importar arquivos do dia</b><small>Selecione vários de uma vez (Tasks, Prospect, Base, Planificadores, Comodatos): o app reconhece cada um</small></div>
        <button class="primary" data-act="imp-varios">Selecionar arquivos</button><input type="file" id="varfile" accept=".xlsx,.csv" multiple hidden></div>
      <div class="imp"><div><b>Base de clientes</b><small>CSV "BASE DE CLIENTES" do sistema · ${bi ? `${S.clientes.length} ativos · ${new Date(bi.em).toLocaleDateString('pt-BR')}` : 'ainda não importada'}</small></div>
        <button class="primary" data-act="base-import">Importar</button><input type="file" id="basefile" accept=".csv" hidden></div>
      <div class="imp"><div><b>Prospects · KPI 12</b><small>XLSX do BI de Prospecção · ${S.config.prospects ? `${S.config.prospects.linhas.length} visitas · ${new Date(S.config.prospects.em).toLocaleDateString('pt-BR')}` : 'ainda não importado'}</small></div>
        <button class="primary" data-act="prosp-import">Importar</button><input type="file" id="prospfile" accept=".xlsx,.csv" hidden></div>
      <div class="imp"><div><b>Comodatos · KPI 14</b><small>CSV do relatório de comodatos · ${S.config.comodatos ? `${S.config.comodatos.lista.length} freezers · ${new Date(S.config.comodatos.em).toLocaleDateString('pt-BR')}` : 'ainda não importado'}</small></div>
        <button class="primary" data-act="comod-import">Importar</button><input type="file" id="comodfile" accept=".csv" hidden></div>
      <div class="imp"><div><b>Novos cadastros · KPI 3</b><small>XLSX do Planificador do BI Novos Cadastros · ${S.config.planCad ? `${S.config.planCad.lista.length} PDVs · ${new Date(S.config.planCad.em).toLocaleDateString('pt-BR')}` : 'ainda não importado'}</small></div>
        <button class="primary" data-act="nc-import">Importar</button><input type="file" id="ncfile" accept=".xlsx,.csv" hidden></div>
      <div class="imp"><div><b>Planificador de coolers · KPI 14</b><small>XLSX do BI de Instalação (Conectividade = Sim) · ${S.config.planCoolers ? `${S.config.planCoolers.lista.length} coolers · ${new Date(S.config.planCoolers.em).toLocaleDateString('pt-BR')}` : 'ainda não importado'}</small></div>
        <button class="primary" data-act="plan-import">Importar</button><input type="file" id="planfile" accept=".xlsx,.csv" hidden></div>
      <div class="imp"><div><b>Tasks de execução · diário</b><small>XLSX do relatório de Tasks · ${S.config.tasks ? `${S.config.tasks.lista.length} tasks acumuladas · ${new Date(S.config.tasks.em).toLocaleDateString('pt-BR')}` : 'ainda não importado'}</small></div>
        <button class="primary" data-act="task-import">Importar</button><input type="file" id="taskfile" accept=".xlsx,.csv" hidden></div>
      <div class="imp"><div><b>Backup / lançamentos</b><small>Arquivo .json (backup do app ou resumo semanal que eu preparo)</small></div>
        <button data-act="import">Importar</button><input type="file" id="importfile" hidden></div>
      <span class="hint">${nuvemOk() ? 'Conectado à nuvem: importe em um aparelho só, os outros recebem sozinhos.' : 'Cada importação fica neste aparelho.'}</span>
    </section>
    <section class="card">
      <header><h3>Base de clientes</h3></header>
      <div class="kv"><span class="muted">Clientes ativos</span><b>${S.clientes.length}</b>
        <span class="muted">Importada em</span><b>${bi ? new Date(bi.em).toLocaleString('pt-BR') : 'nunca'}</b>
        ${bi ? `<span class="muted">Arquivo</span><span>${esc(bi.arquivo)}</span>` : ''}
        <span class="muted">PDVs com local salvo</span><b>${S.pdvInfo.filter((x) => x.lat != null).length}</b></div>
      <span class="hint">Importe o CSV "BASE DE CLIENTES" exportado do sistema. Só os PDVs com status <b>Ativo</b> entram. Reimportar atualiza a base sem perder suas localizações, pendências e visitas.${nuvemOk() ? ' <b>Conectado à nuvem: importe em um aparelho só, os outros recebem sozinhos.</b>' : ''}</span>
      <span class="hint">Para importar ou atualizar, use 📥 Importações (acima).</span>
      ${S.clientes.length ? `<input type="search" placeholder="Consultar cliente: código, nome, bairro…" value="${esc(ui.baseBusca)}" data-input="baseBusca">
        ${res.length ? `<div class="list">${res.map((c) => `<button class="item" data-act="pdv-detail" data-cod="${esc(c.id)}"><span class="main"><b>${esc(nomeCli(c))}</b><small>${esc(c.id)} · ${esc(c.bairro)} · ${esc(c.cidade)} · setor ${esc(c.setor)}</small></span><span class="icons">${pendAbertas(c.id).length ? '⚠️' : ''}${geo(c.id) ? '📍' : ''}</span></button>`).join('')}</div>` : q ? '<span class="hint">Nada encontrado.</span>' : ''}` : ''}
    </section>
    ${lista('RN', 'RNs')}
    ${lista('PROM', 'Promotores')}
    <section class="card">
      <header><h3>Regras de execução</h3></header>
      <div class="row2">
        <label>% mínimo p/ "Executado" (RN e independente)<input type="number" min="0" max="100" data-cfg="minExec" value="${esc(cfg().minExec)}"></label>
        <label>RN ROTA (setor 104+): rota válida com ao menos<input type="number" min="0" data-cfg="minRota" value="${esc(cfg().minRota)}"></label>
        <label>RN OFF (setores 101–103): rota válida com ao menos<input type="number" min="0" data-cfg="minOff" value="${esc(cfg().minOff)}"></label>
        <label>Meta KPI 12 · Conversão Prospect (%)<input type="number" min="0" step="0.5" data-cfg="metaProspect" value="${esc(cfg().metaProspect)}"></label>
        <label>Meta KPI 3 · Novos Cadastros Visitados (% no mês)<input type="number" min="0" step="1" data-cfg="metaNCV" value="${esc(cfg().metaNCV)}"></label>
        <label>Meta KPI 14 · Coolers Conectados (% no mês)<input type="number" min="0" step="1" data-cfg="metaConect" value="${esc(cfg().metaConect)}"></label>
        <label>Coolers com conectividade: comodatos emitidos desde<input type="date" data-cfgtxt="conectDesde" value="${esc(cfg().conectDesde)}"></label>
      </div>
      <span class="hint">Promotor: "Executado" só com 100% (todos os itens aplicáveis com Sim). % = itens Sim ÷ itens aplicáveis (N/A sai da conta).</span>
    </section>
    ${listaTxt('checkRN', 'Check list de execução — RN / independente', 'Um item por linha. Mudou o trimestre? Ajuste aqui. Visitas antigas mantêm os itens da época.')}
    ${listaTxt('checkPROM', 'Check list — Promotor', 'Um item por linha. Em "Sem Ruptura", responda Sim quando NÃO houver ruptura.')}
    ${listaTxt('tiposCT', 'Tipos de CT (Possível CT)', 'Um por linha.')}
    ${listaTxt('npsDims', 'Perguntas do NPS (nota 1 a 5)', 'Uma por linha. Ex.: Visita do RN, Disponibilidade de Produtos, Qualidade na Entrega.')}
    ${listaTxt('materiais', 'Materiais e brindes (sugestões)', 'Um por linha. Aparecem como sugestão na aba Material da visita.')}
    ${listaTxt('focos', 'Focos do dia/turno', 'Um por linha. Aparecem como opções ao criar um compromisso.')}
    ${listaTxt('motivos', 'Motivos de dia interno', 'Um por linha. Ex.: reunião de quarta, relatórios…')}
    ${cardFolgas()}
    <section class="card">
      <header><h3>Exportar para planilha</h3></header>
      <span class="hint">Arquivos CSV no mesmo esquema da planilha "Agenda Rota" — abrem direto no Excel.</span>
      <div class="row2"><label>De<input type="date" id="ex-de" value="${monday(today())}"></label><label>Até<input type="date" id="ex-ate" value="${today()}"></label></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button data-act="csv-rn">Visitas RN / independente</button>
        <button data-act="csv-prom">Visitas promotores</button>
        <button data-act="csv-pend">Pendências</button>
        <button data-act="csv-planos">Planos de ação</button>
        <button data-act="csv-mat">Materiais / brindes</button>
        <button data-act="csv-cad">Ajustes de cadastro</button>
      </div>
    </section>
    <section class="card">
      <header><h3>Backup</h3><small style="margin-left:auto">app versão ${APP_VERSION}</small></header>
      <div class="kv">
        <span class="muted">Compromissos</span><b>${S.agenda.length}</b>
        <span class="muted">Visitas</span><b>${S.visitas.length}</b>
        <span class="muted">Pendências</span><b>${S.pendencias.length}</b>
        <span class="muted">Último backup</span><b>${ub ? new Date(ub).toLocaleString('pt-BR') : 'nunca'}</b>
        <span class="muted">Armazenamento</span><b id="persist">verificando…</b>
      </div>
      <span class="hint">${nuvemOk() ? 'Conectado à nuvem: seus dados já ficam guardados lá. O backup em arquivo é opcional (cópia extra).' : 'Os dados ficam só neste aparelho. Faça backup com frequência e guarde o arquivo (Drive, e-mail…), ou conecte à nuvem.'}</span>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="primary" data-act="export">Exportar backup</button>
      </div>
    </section>
  </div>`;
}

const provisorio = (n) => /^(rn|promotor) \d+$/i.test(String(n || '').trim());
function usoColab(id) {
  const n = (arr, f) => arr.filter(f).length;
  return n(S.agenda, (x) => x.colabId === id) + n(S.visitas, (x) => x.colabId === id) + n(S.pendencias, (x) => x.colabId === id)
    + n(S.materiais, (x) => x.colabId === id) + n(S.pdvs, (x) => x.promotorId === id);
}
async function excluirColab(c) {
  const uso = usoColab(c.id);
  if (uso) {
    if (confirm(`${c.nome} tem ${uso} registro(s) no histórico (agenda, visitas, pendências ou base de PDVs).\n\nExcluir faria esses registros perderem o nome. Prefere marcar como INATIVO? (some das listas e mantém o histórico)\n\nOK = marcar inativo · Cancelar = não fazer nada`)) {
      await save('colaboradores', Object.assign(c, { ativo: false })); toast(`${c.nome} marcado como inativo`); return true;
    }
    return false;
  }
  if (!confirm(`Excluir ${c.nome}?`)) return false;
  await remove('colaboradores', c.id); toast(`${c.nome} excluído`); return true;
}

function openColab(c, tipo) {
  const v = Object.assign({ tipo, ativo: true }, c);
  const setores = Object.entries(S.clientes.reduce((m, x) => { if (x.setor) m[x.setor] = (m[x.setor] || 0) + 1; return m; }, {})).sort();
  openDialog(`<h2>${v.id ? 'Editar' : 'Novo'} ${v.tipo === 'RN' ? 'RN' : 'promotor'}</h2>
    <label>Nome<input name="nome" value="${esc(v.nome)}" required autofocus></label>
    <fieldset class="seg"><legend>Tipo</legend>${radios('tipo', { RN: 'RN', PROM: 'Promotor' }, v.tipo)}</fieldset>
    <label>Setor VDE (da base de clientes)${setores.length
      ? `<select name="setor">${options(setores.map(([s, n]) => ({ v: s, t: `${s} — ${n} clientes` })), v.setor, 'Sem setor')}</select>`
      : `<input name="setor" value="${esc(v.setor)}" placeholder="Ex.: 00104 (importe a base para escolher da lista)">`}</label>
    <span class="hint">Com o setor definido, na rota com este RN o app sugere os PDVs do setor no dia de visita.</span>
    <label>Tipo de RN<select name="modalidade">${options([{ v: 'ROTA', t: 'RN ROTA — mínimo de PDVs da rota' }, { v: 'OFF', t: 'RN OFF — mínimo menor' }], v.modalidade, 'Automático pelo setor (101–103 = OFF)')}</select></label>
    <label style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" name="ativo" ${v.ativo !== false ? 'checked' : ''}> Ativo</label>
    <span class="hint">Inativo some das listas, mas o histórico continua.</span>
    <div class="err" id="f-err"></div>
    <div class="dlg-actions">${v.id ? '<button type="button" class="danger" data-act="colab-del">Excluir</button>' : ''}<span class="sp"></span><button type="button" class="ghost" data-act="close">Cancelar</button><button class="primary">Salvar</button></div>`, {
    actions: { 'colab-del': async () => { if (await excluirColab(colab(v.id))) { closeDialog(); render(); } } },
    async onSubmit(f) {
      const fd = new FormData(f), nome = (fd.get('nome') || '').trim();
      if (!nome) { $('#f-err', f).textContent = 'Informe o nome.'; return false; }
      const ordem = v.ordem ?? Math.max(0, ...S.colaboradores.map((x) => x.ordem ?? 0)) + 1;
      await save('colaboradores', Object.assign({}, v, { id: v.id || uid(), nome, tipo: fd.get('tipo'), setor: (fd.get('setor') || '').trim(), modalidade: fd.get('modalidade') || '', ativo: fd.get('ativo') === 'on', ordem }));
      toast('Salvo');
    },
  });
}

/* ----- exportações ----- */
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
async function shareOrDownload(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ files: [file], title: name }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  download(blob, name); return true;
}
function csvBlob(rows) {
  const cell = (v) => { v = String(v ?? ''); return /[;"\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  return new Blob(['﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
}
const brDate = (s) => (s ? s.split('-').reverse().join('/') : '');
function periodo() { const de = $('#ex-de')?.value || '0000', ate = $('#ex-ate')?.value || '9999'; return [de, ate]; }
async function exportCSV(kind) {
  const [de, ate] = periodo();
  const inP = (d) => d >= de && d <= ate;
  const noDia = (v) => S.visitas.filter((x) => x.data === v.data && x.agendaId === v.agendaId).length;
  const pendDe = (v) => S.pendencias.filter((p) => p.visitaId === v.id);
  let rows, name;
  if (kind === 'rn' || kind === 'prom') {
    const isP = kind === 'prom';
    const vs = S.visitas.filter((v) => inP(v.data) && (isP ? v.tipo === 'PROM' : v.tipo !== 'PROM')).sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora));
    const itens = [...new Set([...(isP ? cfg().checkPROM : cfg().checkRN), ...vs.flatMap((v) => v.itens.map((i) => i.n))])];
    const head = ['Data', 'Dia', isP ? 'Promotor' : 'RN', 'Cód. PDV', 'Nome do PDV', ...itens, 'Itens OK', '% Execução', 'Status Execução'];
    const dims = cfg().npsDims;
    const npsH = [...dims.map((d) => `NPS ${d}`), 'NPS médio', 'Obs NPS'];
    rows = [isP ? [...head, 'Ocorrência / Observação', 'Pendências', 'PDVs no Dia (Promotor)', 'Fotos', ...npsH]
      : [...head, 'PDV Aderido', 'Pendência', 'Descrição da Pendência', 'Possível CT', 'Tipo de CT', 'Observações', 'PDVs no Dia (RN)', 'Rota válida? (≥ mín.)', 'Tipo de rota', 'Fotos', ...npsH]];
    for (const v of vs) {
      const p = execPct(v.itens), aplic = v.itens.filter((i) => i.r !== 'N/A').length, sim = v.itens.filter((i) => i.r === 'Sim').length;
      const base = [brDate(v.data), DIAS[dow(v.data)], v.tipo === 'IND' ? 'Independente' : colabNome(v.colabId), v.codigo, v.nome,
        ...itens.map((n) => v.itens.find((i) => i.n === n)?.r || ''), p == null ? '' : `${sim}/${aplic}`, p == null ? '' : pctTxt(p), p == null ? '' : isExec(v) ? 'Executado' : 'Não Executado'];
      const pe = pendDe(v), n = noDia(v), nm = npsMedia(v);
      const npsC = [...dims.map((d) => v.nps?.[d] || ''), nm == null ? '' : nm.toFixed(1).replace('.', ','), v.npsObs || ''];
      rows.push(isP ? [...base, v.obs, pe.map((x) => x.descricao).join(' | '), n, v.fotos?.length || 0, ...npsC]
        : [...base, v.aderido, pe.length ? 'Sim' : 'Não', pe.map((x) => x.descricao + (x.resolvida ? ' (resolvida)' : '')).join(' | '), v.possivelCT, v.tipoCT, v.obs, n,
          v.tipo === 'RN' ? (n >= minDoColab(colab(v.colabId)) ? 'Sim' : 'Não') : '', TIPOS[v.tipo], v.fotos?.length || 0, ...npsC]);
    }
    name = `visitas-${isP ? 'promotores' : 'rn'}_${de}_${ate}.csv`;
  } else if (kind === 'pend') {
    rows = [['Aberta em', 'Cód. PDV', 'Nome do PDV', 'Pendência', 'Colaborador', 'Situação', 'Resolvida em', 'Como foi resolvida', 'Fotos']];
    for (const p of S.pendencias.filter((p) => inP(p.criada) || (!p.resolvida))) rows.push([brDate(p.criada), p.codigo, p.nomePdv, p.descricao, p.colabId ? colabNome(p.colabId) : '', p.resolvida ? 'Resolvida' : 'Aberta', brDate(p.resolvidaEm), p.solucao || '', (p.fotos?.length || 0) + (p.fotosRes?.length || 0)]);
    name = `pendencias_${today()}.csv`;
  } else if (kind === 'mat') {
    rows = [['Data', 'Cód. PDV', 'Nome do PDV', 'Material / brinde', 'Qtd', 'Situação', 'Entregue em', 'Colaborador', 'Dia de visita VDE', 'Próx. visita VDE', 'Setor VDE']];
    for (const m of S.materiais.filter((m) => inP(m.data) || !m.entregue)) { const c = cliente(m.codigo); rows.push([brDate(m.data), m.codigo, m.nomePdv, m.item, m.qtd, m.entregue ? 'Entregue' : 'A enviar', brDate(m.entregueEm), m.colabId ? colabNome(m.colabId) : '', (c?.diaVisita || '').split('/').filter(Boolean).join('/'), c?.proxVisita || '', c?.setor || '']); }
    name = `materiais_${today()}.csv`;
  } else if (kind === 'cad') {
    rows = [['Data do ajuste', 'Cód. PDV', 'Nome do PDV', 'Telefone', 'Melhor horário de entrega', 'Observação', 'Latitude', 'Longitude', 'Situação']];
    for (const i of S.pdvInfo.filter((i) => i.ajusteEm && (inP(i.ajusteEm) || !i.ajusteFeito))) rows.push([brDate(i.ajusteEm), i.id, i.nomePdv || nomeCli(cliente(i.id)), i.telefone, i.horarioEntrega, i.obsCadastro, i.lat ?? '', i.lng ?? '', i.ajusteFeito ? 'Feito' : 'A fazer']);
    name = `ajustes-cadastro_${today()}.csv`;
  } else {
    rows = [['Criado em', 'Ação', 'Responsável', 'Prazo', 'Situação', 'Concluído em', 'Origem']];
    for (const p of S.planos.slice().sort(planoSort)) rows.push([brDate(p.data), p.acao, p.resp, brDate(p.prazo), p.feito ? 'Concluído' : (p.prazo && p.prazo < today() ? 'Atrasado' : 'Aberto'), brDate(p.feitoEm), p.origem]);
    name = `planos-de-acao_${today()}.csv`;
  }
  if (rows.length < 2) { toast('Nada para exportar no período'); return; }
  await shareOrDownload(csvBlob(rows), name);
}

const blobToDataURL = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
async function exportBackup(comFotos) {
  const data = { app: 'nivel-servico', versao: 2, exportado: new Date().toISOString(), config: S.config };
  for (const s of MEM_STORES) data[s] = S[s];
  if (comFotos) {
    toast('Preparando fotos…');
    data.fotos = await Promise.all((await dbAll('fotos')).map(async (f) => ({ ...f, blob: await blobToDataURL(f.blob) })));
  }
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const ok = await shareOrDownload(blob, `ns-backup-${today()}${comFotos ? '-com-fotos' : ''}.json`);
  if (!ok) return;
  S.config.ultimoBackup = new Date().toISOString(); await saveConfig(); render(); toast('Backup exportado');
}

/* Lançamentos: soma registros aos dados atuais (não apaga nada).
   Colaboradores vêm por nome; se não existir, usa um "RN 01"/"Promotor 01" ainda sem uso, ou cria. */
async function importLancamentos(data) {
  const usados = new Set([...S.agenda, ...S.visitas].map((x) => x.colabId).filter(Boolean));
  const plano = [], map = {};
  for (const c of data.colaboradores || []) {
    let x = S.colaboradores.find((k) => k.tipo === c.tipo && norm(k.nome) === norm(c.nome));
    let acao = x ? 'existente' : '';
    if (!x) {
      x = colabs(c.tipo, true).find((k) => /^(rn|promotor) \d+$/i.test(k.nome) && !usados.has(k.id) && !plano.some((p) => p.x === k));
      if (x) acao = `renomeia "${x.nome}"`;
    }
    if (!x) { x = { id: uid(), tipo: c.tipo, ativo: true, ordem: Math.max(0, ...S.colaboradores.map((k) => k.ordem ?? 0)) + 1 }; acao = 'novo'; }
    plano.push({ c, x, acao });
  }
  const n = (k) => (data[k] || []).length;
  const resumo = plano.map((p) => `• ${p.c.nome} (${p.c.tipo === 'RN' ? 'RN' : 'Promotor'}${p.c.setor ? ' setor ' + p.c.setor : ''}) — ${p.acao}`).join('\n');
  if (!confirm(`${data.descricao || 'Lançamentos'}\n\nSerão SOMADOS aos dados atuais (nada é apagado):\n${n('agenda')} compromissos, ${n('visitas')} visitas, ${n('pendencias')} pendências, ${n('planos')} planos de ação.\n\nColaboradores:\n${resumo}\n\nContinuar?`)) return;
  for (const p of plano) {
    p.x.nome = p.c.nome;
    if (p.c.setor && !p.x.setor) p.x.setor = p.c.setor;
    await save('colaboradores', p.x); map[norm(p.c.nome)] = p.x.id;
  }
  const fix = (o) => { const r = { ...o }; if ('colab' in r) { r.colabId = r.colab ? map[norm(r.colab)] || '' : ''; delete r.colab; } if (r.codigo != null) r.codigo = normCod(r.codigo); return r; };
  for (const s of ['agenda', 'visitas', 'pendencias', 'planos']) for (const o of data[s] || []) await save(s, fix(o));
  render(); toast('Lançamentos importados');
}

/* PDV registrado sem código (SEM-…): informar o código depois e levar tudo junto */
async function relinkCodigo(antigo, novo) {
  antigo = normCod(antigo); novo = normCod(novo);
  if (!novo || novo === antigo) return null;
  const c = cliente(novo);
  if (!c && !confirm(`O código ${novo} não está na base de clientes ativos. Usar mesmo assim?`)) return null;
  for (const v of S.visitas.filter((x) => x.codigo === antigo)) { v.codigo = novo; if (c) v.nome = nomeCli(c); await save('visitas', v); }
  for (const p of S.pendencias.filter((x) => x.codigo === antigo)) { p.codigo = novo; if (c) p.nomePdv = nomeCli(c); await save('pendencias', p); }
  for (const p of S.pdvs.filter((x) => normCod(x.codigo) === antigo)) { p.codigo = novo; await save('pdvs', p); }
  for (const st of ['planos', 'materiais']) for (const p of S[st].filter((x) => x.codigo === antigo)) { p.codigo = novo; if (c) p.nomePdv = nomeCli(c); await save(st, p); }
  const gi = S.pdvInfo.find((x) => x.id === antigo);
  if (gi && !S.pdvInfo.some((x) => x.id === novo)) { await remove('pdvInfo', antigo); await save('pdvInfo', { ...gi, id: novo }); }
  toast(`Código ${novo} vinculado`);
  return novo;
}

async function importBackup(file) {
  let data;
  try { data = JSON.parse((await file.text()).replace(/^﻿/, '')); } catch (e) {
    alert(`Não consegui ler "${file.name}" (${Math.round(file.size / 1024)} KB).\nEscolha o arquivo .json do backup ou dos lançamentos.\n\nDetalhe: ${e.message}`); return;
  }
  if (data.app !== 'nivel-servico') { alert('Este arquivo não é um backup do app Nível de Serviço.'); return; }
  if (data.tipo === 'lancamentos') { await importLancamentos(data); return; }
  if (data.tipo === 'sync') { await importSync(data); return; }
  if (!confirm(`Substituir TODOS os dados deste aparelho pelo backup de ${new Date(data.exportado).toLocaleString('pt-BR')}?\n(${data.agenda?.length || 0} compromissos, ${data.visitas?.length || 0} visitas, ${data.clientes?.length || 0} clientes${data.fotos ? `, ${data.fotos.length} fotos` : ''})`)) return;
  for (const s of STORES) if (s !== 'fotos' || data.fotos) await dbClear(s);
  for (const s of MEM_STORES) { S[s] = data[s] || []; await dbPutMany(s, S[s]); }
  if (data.fotos) {
    const fotos = await Promise.all(data.fotos.map(async (f) => ({ ...f, blob: await (await fetch(f.blob)).blob() })));
    await dbPutMany('fotos', fotos);
  }
  S.config = Object.assign(structuredClone(DEFAULT_CFG), data.config, { id: 'main' });
  await saveConfig(); buildIndex();
  render(); toast('Backup importado');
}

/* =========================================================================
   SINCRONIZAR CELULAR ↔ PC (por arquivo)
   Junta os dados dos dois aparelhos: o registro mais recente vence,
   exclusões viajam junto, nada é substituído em massa.
   ========================================================================= */
const SYNC_STORES = ['pdvs', 'agenda', 'pdvInfo', 'visitas', 'pendencias', 'planos', 'materiais', 'notas'];
async function importSync(data) {
  const newer = (a, b) => (a?.atualizado || '') > (b?.atualizado || '');
  // 1) colaboradores: mesmo id, ou mesmo nome+tipo, ou novo
  const map = {}, colabNovos = [], renomes = [];
  const provisorio = (n) => /^(rn|promotor) \d+$/i.test(n || '');
  const usados = new Set([...S.agenda, ...S.visitas].map((x) => x.colabId).filter(Boolean));
  for (const c of data.colaboradores || []) {
    let loc = S.colaboradores.find((k) => k.id === c.id) || S.colaboradores.find((k) => k.tipo === c.tipo && norm(k.nome) === norm(c.nome));
    if (!loc && !provisorio(c.nome)) {
      // aparelho novo: aproveita um "RN 0x"/"Promotor 0x" ainda sem uso em vez de duplicar a equipe
      loc = colabs(c.tipo, true).find((k) => provisorio(k.nome) && !usados.has(k.id) && !renomes.some((r) => r.loc === k) && !(data.colaboradores || []).some((x) => x.id === k.id));
      if (loc) { renomes.push({ loc, c }); usados.add(loc.id); }
    }
    if (!loc) { if (!provisorio(c.nome)) { colabNovos.push(c); map[c.id] = c.id; } continue; }
    map[c.id] = loc.id;
  }
  const remap = (o) => {
    const r = { ...o };
    for (const k of ['colabId', 'promotorId', 'ajusteColabId']) if (r[k] && map[r[k]]) r[k] = map[r[k]];
    return r;
  };
  // 2) contar o que muda
  const plano = [];
  for (const s of SYNC_STORES) for (const o of data[s] || []) {
    const loc = S[s].find((x) => x.id === o.id);
    if (!loc) plano.push({ s, o: remap(o), novo: true }); else if (newer(o, loc)) plano.push({ s, o: remap(o), novo: false });
  }
  const dels = (data.excluidos || []).filter((d) => { const loc = S[d.s]?.find((x) => x.id === d.id); return loc && (loc.atualizado || '') <= d.em; });
  const fotos = (data.fotos || []);
  const cnt = (s, novo) => plano.filter((p) => p.s === s && p.novo === novo).length;
  const linha = (s, nome) => { const a = cnt(s, true), b = cnt(s, false); return a + b ? `• ${nome}: ${a} novo(s)${b ? `, ${b} atualizado(s)` : ''}\n` : ''; };
  const resumo = linha('agenda', 'Compromissos') + linha('visitas', 'Visitas') + linha('pendencias', 'Pendências') + linha('planos', 'Planos de ação')
    + linha('materiais', 'Materiais') + linha('pdvInfo', 'Dados de PDV (local, cadastro)') + linha('pdvs', 'Base de PDVs dos promotores') + linha('notas', 'Notas de relatório')
    + (colabNovos.length ? `• Colaboradores novos: ${colabNovos.map((c) => c.nome).join(', ')}\n` : '')
    + (renomes.length ? `• Renomeados: ${renomes.map((r) => `${r.loc.nome} → ${r.c.nome}`).join(', ')}\n` : '') + (dels.length ? `• Exclusões: ${dels.length}\n` : '') + (fotos.length ? `• Fotos no arquivo: ${fotos.length}\n` : '');
  if (!plano.length && !dels.length && !colabNovos.length && !renomes.length && !fotos.length) { alert('Nada novo: este aparelho já está com tudo o que veio no arquivo.'); return; }
  if (!confirm(`Sincronizar com os dados do ${data.aparelho || 'outro aparelho'} (${new Date(data.exportado).toLocaleString('pt-BR')})?\n\n${resumo}\nNada é apagado em massa: fica sempre a versão mais recente de cada registro.`)) return;
  for (const c of colabNovos) await save('colaboradores', { ...c });
  for (const r of renomes) await save('colaboradores', Object.assign(r.loc, { nome: r.c.nome, setor: r.loc.setor || r.c.setor || '', ativo: r.c.ativo !== false }));
  for (const p of plano) { const o = p.o; const keep = o.atualizado; await dbPut(p.s, o); const arr = S[p.s]; const i = arr.findIndex((x) => x.id === o.id); if (i >= 0) arr[i] = o; else arr.push(o); o.atualizado = keep; }
  for (const d of dels) { S[d.s] = S[d.s].filter((x) => x.id !== d.id); await dbDel(d.s, d.id); }
  S.config.excluidos = [...(S.config.excluidos || []), ...dels].slice(-1000);
  if (fotos.length) {
    const ja = new Set((await dbAll('fotos')).map((f) => f.id));
    const novas = await Promise.all(fotos.filter((f) => !ja.has(f.id)).map(async (f) => ({ ...f, blob: await (await fetch(f.blob)).blob() })));
    if (novas.length) await dbPutMany('fotos', novas);
  }
  S.config.ultimoSyncRecebido = new Date().toISOString(); await saveConfig();
  render(); toast('Sincronizado ✓');
}

/* =========================================================================
   RELATÓRIO DO DIA / DA SEMANA
   ========================================================================= */
function periodoRel() {
  const d = ui.relData || today();
  if (ui.relMode === 'semana') { const m = monday(d); return [m, addDays(m, 6)]; }
  if (ui.relMode === 'mes' || ui.relMode === 'tri') {
    const x = parse(d), m0 = ui.relMode === 'tri' ? Math.floor(x.getMonth() / 3) * 3 : x.getMonth(), n = ui.relMode === 'tri' ? 3 : 1;
    return [iso(new Date(x.getFullYear(), m0, 1)), iso(new Date(x.getFullYear(), m0 + n, 0))];
  }
  return [d, d];
}
function tituloRel(de, ate) {
  if (ui.relMode === 'semana') return `Semana ${fmtBR(de)} a ${fmtBR(ate)}`;
  if (ui.relMode === 'mes') return parse(de).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase());
  if (ui.relMode === 'tri') return `${Math.floor(parse(de).getMonth() / 3) + 1}º trimestre ${parse(de).getFullYear()} (${fmtBR(de)} a ${fmtBR(ate)})`;
  return `${DIAS[dow(de)]}, ${fmtBR(de)}`;
}

/* Acompanhamento das rotas (igual à aba da planilha): dias de Seg a Sex cobertos, rota válida, execução */
function cobertura(de, ate) {
  const vs = S.visitas.filter((v) => v.data >= de && v.data <= ate && (v.tipo === 'RN' || v.tipo === 'PROM'));
  return [...colabs('RN'), ...colabs('PROM')].map((c) => {
    const mine = vs.filter((v) => v.colabId === c.id);
    const porDia = {};
    for (const v of mine) (porDia[v.data] = porDia[v.data] || []).push(v);
    const min = minDoColab(c);
    const dias = Object.entries(porDia).map(([d, l]) => ({ d, n: l.length, ok: l.length >= min })).sort((a, b) => a.d.localeCompare(b.d));
    const semana = [1, 2, 3, 4, 5].map((k) => {
      const ds = dias.filter((x) => dow(x.d) === k);
      return { st: ds.some((x) => x.ok) ? 'ok' : ds.length ? 'baixo' : '', n: ds.reduce((m, x) => Math.max(m, x.n), 0), dias: ds.length };
    });
    const av = mine.filter((v) => execPct(v.itens) != null);
    return {
      c, mod: c.tipo === 'PROM' ? 'PROM' : modalidade(c), min, dias, diasValidos: dias.filter((x) => x.ok).length, semana,
      metaPct: semana.filter((x) => x.st === 'ok').length / 5, pdvs: mine.length, clientes: new Set(mine.map((v) => v.codigo)).size,
      avaliadas: av.length, exec: av.length ? av.filter(isExec).length / av.length : null, execMedia: avg(av.map((v) => execPct(v.itens))),
      nps: avg(mine.map(npsMedia).filter((m) => m != null)), ultima: dias.length ? dias[dias.length - 1].d : '',
    };
  });
}
function minhasVisitas(de, ate) {
  const inP = (d) => d && d >= de && d <= ate;
  const vs = S.visitas.filter((v) => inP(v.data));
  const ag = S.agenda.filter((a) => inP(a.data));
  const av = vs.filter((v) => execPct(v.itens) != null);
  const diasCampo = [...new Set(vs.map((v) => v.data))].sort();
  const porTipo = { RN: 0, PROM: 0, IND: 0 }; for (const v of vs) porTipo[v.tipo] = (porTipo[v.tipo] || 0) + 1;
  return {
    visitas: vs.length, clientes: new Set(vs.map((v) => v.codigo)).size, diasCampo: diasCampo.length,
    diasInternos: new Set(ag.filter((a) => a.tipo === 'INT' && a.status !== 'nao').map((a) => a.data)).size,
    mediaDia: diasCampo.length ? vs.length / diasCampo.length : null, avaliadas: av.length, executados: av.filter(isExec).length,
    exec: av.length ? av.filter(isExec).length / av.length : null, porTipo,
    rotas: ag.filter((a) => a.tipo !== 'INT').length, rotasRealizadas: ag.filter((a) => a.tipo !== 'INT' && (a.status === 'ok' || S.visitas.some((v) => v.agendaId === a.id))).length,
    porDia: diasCampo.map((d) => ({ d, n: vs.filter((v) => v.data === d).length, quem: [...new Set(vs.filter((v) => v.data === d).map((v) => (v.tipo === 'IND' ? 'Independente' : colabNome(v.colabId))))].join(', ') })),
  };
}
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const f1 = (n) => (n == null ? '—' : n.toFixed(1).replace('.', ','));

function dadosRel() {
  const [de, ate] = periodoRel();
  const inP = (d) => d && d >= de && d <= ate;
  const vs = S.visitas.filter((v) => inP(v.data));
  const ag = S.agenda.filter((a) => inP(a.data));
  const dims = [...new Set([...cfg().npsDims, ...vs.flatMap((v) => Object.keys(v.nps || {}))])];
  const npsVs = vs.filter((v) => npsMedia(v) != null);
  const dimStats = dims.map((d) => {
    const xs = vs.map((v) => Number(v.nps?.[d])).filter((n) => n >= 1);
    const dist = [1, 2, 3, 4, 5].map((n) => xs.filter((x) => x === n).length);
    return { d, n: xs.length, media: avg(xs), dist, sat: xs.filter((x) => x >= 4).length, ins: xs.filter((x) => x <= 2).length };
  }).filter((x) => x.n || cfg().npsDims.includes(x.d));
  const medias = npsVs.map(npsMedia);
  const grupos = { sat: medias.filter((m) => m >= 4).length, neu: medias.filter((m) => m >= 3 && m < 4).length, ins: medias.filter((m) => m < 3).length };
  const insatisfeitos = vs.filter((v) => { const m = npsMedia(v); return m != null && (m < 3 || Object.values(v.nps).some((n) => n <= 2)); });
  const avaliadas = vs.filter((v) => execPct(v.itens) != null);
  const exec = avaliadas.filter(isExec).length;
  const itemStats = {};
  for (const v of vs) for (const it of v.itens) {
    if (!it.r) continue;
    const k = `${v.tipo === 'PROM' ? 'Promotor' : 'RN'}|${it.n}`;
    const s = itemStats[k] || (itemStats[k] = { tipo: v.tipo === 'PROM' ? 'Promotor' : 'RN', n: it.n, sim: 0, nao: 0, na: 0 });
    if (it.r === 'Sim') s.sim++; else if (it.r === 'Não') s.nao++; else s.na++;
  }
  const itens = Object.values(itemStats).map((s) => ({ ...s, aplic: s.sim + s.nao, pct: s.sim + s.nao ? s.sim / (s.sim + s.nao) : null }));
  const porColab = {};
  for (const v of vs) {
    const k = v.tipo === 'IND' ? 'IND' : v.colabId || '?';
    const p = porColab[k] || (porColab[k] = { nome: v.tipo === 'IND' ? 'Rota independente' : colabNome(v.colabId), tipo: v.tipo, vs: [] });
    p.vs.push(v);
  }
  const colabs = Object.values(porColab).map((p) => {
    const av = p.vs.filter((v) => execPct(v.itens) != null);
    return { ...p, clientes: new Set(p.vs.map((v) => v.codigo)).size, exec: av.length ? av.filter(isExec).length / av.length : null, nps: avg(p.vs.map(npsMedia).filter((m) => m != null)) };
  }).sort((a, b) => b.vs.length - a.vs.length);
  const pendNovas = S.pendencias.filter((p) => inP(p.criada));
  const pendResolv = S.pendencias.filter((p) => inP(p.resolvidaEm));
  const pendAbertasTot = S.pendencias.filter((p) => !p.resolvida).length;
  const matEntregue = S.materiais.filter((m) => m.entregue && inP(m.entregueEm));
  const matPend = S.materiais.filter((m) => !m.entregue);
  const planosNovos = S.planos.filter((p) => inP(p.data));
  const planosAtras = S.planos.filter((p) => !p.feito && p.prazo && p.prazo < today());
  const ajustes = S.pdvInfo.filter((i) => inP(i.ajusteEm));
  const cob = cobertura(de, ate), eu = minhasVisitas(de, ate);
  const naoRealizados = ag.filter((a) => a.status === 'nao' || (a.status === 'plan' && a.data < today() && !S.visitas.some((v) => v.agendaId === a.id) && a.tipo !== 'INT'));

  // fortalezas e falhas automáticas
  const fort = [], fal = [];
  for (const s of dimStats) if (s.n) { if (s.media >= 4) fort.push(`Satisfação alta em ${s.d}: média ${f1(s.media)} (${s.sat} de ${s.n} deram 4–5)`); else if (s.media < 3.5) fal.push(`Satisfação baixa em ${s.d}: média ${f1(s.media)} (${s.ins} de ${s.n} deram 1–2)`); }
  const fortes = itens.filter((s) => s.aplic >= 3 && s.pct >= 0.8).sort((a, b) => b.pct - a.pct);
  const fracos_ = itens.filter((s) => s.aplic >= 3 && s.pct <= 0.5).sort((a, b) => a.pct - b.pct);
  if (fortes.length) fort.push(`Execução forte em: ${fortes.map((s) => `${s.n} ${pctTxt(s.pct)}`).join(', ')}`);
  if (fracos_.length) fal.push(`Execução fraca em: ${fracos_.map((s) => `${s.n} ${pctTxt(s.pct)}`).join(', ')}`);
  if (avaliadas.length >= 3) { const p = exec / avaliadas.length; if (p >= 0.7) fort.push(`Execução: ${pctTxt(p)} dos PDVs executados`); else if (p < 0.4) fal.push(`Execução: apenas ${pctTxt(p)} dos PDVs executados (${exec}/${avaliadas.length})`); }
  const best = colabs.filter((c) => c.vs.length >= 3 && c.exec != null).sort((a, b) => b.exec - a.exec)[0];
  if (best && best.exec >= 0.6) fort.push(`Melhor execução: ${best.nome} (${pctTxt(best.exec)} em ${best.vs.length} visitas)`);
  if (pendResolv.length) fort.push(`${pendResolv.length} pendência(s) resolvida(s) no período`);
  if (matEntregue.length) fort.push(`${matEntregue.length} entrega(s) de material/brinde`);
  if (grupos.ins) fal.push(`${grupos.ins} cliente(s) insatisfeito(s) (média NPS abaixo de 3)`);
  const rnCob = cob.filter((x) => x.mod !== 'PROM');
  const baixos = rnCob.flatMap((x) => x.dias.filter((d) => !d.ok).map((d) => `${x.c.nome} ${fmtBR(d.d)} (${d.n}/${x.min})`));
  const validos = rnCob.reduce((n, x) => n + x.diasValidos, 0);
  if (validos) fort.push(`${validos} rota(s) com RN validada(s) no período`);
  if (baixos.length) fal.push(`Rotas com RN abaixo do mínimo de PDVs: ${baixos.join(', ')}`);
  if (pendNovas.filter((p) => !p.resolvida).length) fal.push(`${pendNovas.filter((p) => !p.resolvida).length} pendência(s) aberta(s) no período ainda sem solução`);
  if (matPend.length) fal.push(`${matPend.length} material(is)/brinde(s) pendente(s) de envio`);
  if (naoRealizados.length) fal.push(`${naoRealizados.length} compromisso(s) da agenda não realizado(s)`);
  if (planosAtras.length) fal.push(`${planosAtras.length} plano(s) de ação atrasado(s)`);

  return { cob, eu, de, ate, vs, ag, dimStats, npsVs, medias, grupos, insatisfeitos, avaliadas, exec, itens, colabs, pendNovas, pendResolv, pendAbertasTot, matEntregue, matPend, planosNovos, planosAtras, ajustes, naoRealizados, fort, fal, clientes: new Set(vs.map((v) => v.codigo)).size };
}

function npsBar(s) {
  const tot = s.dist.reduce((a, b) => a + b, 0);
  const lbl = ['muito insatisfeito', 'insatisfeito', 'neutro', 'satisfeito', 'muito satisfeito'];
  return `<div class="nbar" role="img" aria-label="${esc(s.d)}: ${s.dist.map((n, i) => `${n} nota ${i + 1}`).join(', ')}">
    ${tot ? s.dist.map((n, i) => (n ? `<span class="seg s${i + 1}" style="flex:${n}" title="Nota ${i + 1} (${lbl[i]}): ${n} cliente(s) · ${Math.round((n / tot) * 100)}%"></span>` : '')).join('') : '<span class="seg empty"></span>'}
  </div>`;
}

function viewRelatorio() {
  const R = dadosRel();
  const titulo = tituloRel(R.de, R.ate);
  const notaId = `rel-${ui.relMode}-${R.de}`;
  const nota = S.notas.find((n) => n.id === notaId) || {};
  const mediaGeral = avg(R.medias);
  const lista = (xs, vazio) => (xs.length ? `<ul class="bul">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<span class="hint">${vazio}</span>`);
  return `<div class="toolbar noprint">
      <div class="tabs" style="margin:0">${[['dia', 'Dia'], ['semana', 'Semana'], ['mes', 'Mês'], ['tri', 'Trimestre']].map(([m, t]) => `<button class="${(ui.relMode || 'dia') === m ? 'on' : ''}" data-act="rel-mode" data-m="${m}">${t}</button>`).join('')}</div>
      <div class="weeknav"><button class="icon" data-act="rel-nav" data-d="-1" aria-label="Anterior">‹</button>
        <div class="wklabel"><b>${titulo}</b><small>${mesAno(R.de)}</small></div>
        <button class="icon" data-act="rel-nav" data-d="1" aria-label="Próximo">›</button></div>
      <div class="tb-actions"><button class="ghost" data-act="rel-hoje">Hoje</button><button data-act="rel-copy">Copiar resumo</button><button class="primary" data-act="rel-print">Imprimir / PDF</button></div>
    </div>
    <h1 class="printonly">Relatório Nível de Serviço — ${titulo}</h1>

    <div class="kpis">
      <div class="kpi"><b>${R.clientes}</b><span>Clientes visitados</span><small>${R.vs.length} visita(s)</small></div>
      <div class="kpi"><b>${f1(mediaGeral)}</b><span>NPS médio (1–5)</span><small>${R.npsVs.length} cliente(s) responderam</small></div>
      <div class="kpi"><b>${R.avaliadas.length ? pctTxt(R.exec / R.avaliadas.length) : '—'}</b><span>Execução</span><small>${R.exec} de ${R.avaliadas.length} executados</small></div>
      <div class="kpi"><b>${R.pendNovas.length}</b><span>Pendências lançadas</span><small>${R.pendResolv.length} resolvida(s) · ${R.pendAbertasTot} aberta(s) no total</small></div>
    </div>

    <section class="card">
      <header><h3>NPS — satisfação dos clientes</h3></header>
      ${R.npsVs.length ? `
      <div class="grupos">
        <span class="pill gsat">😀 ${R.grupos.sat} satisfeito(s) <small>(média ≥ 4)</small></span>
        <span class="pill gneu">😐 ${R.grupos.neu} neutro(s) <small>(3 a 3,9)</small></span>
        <span class="pill gins">☹️ ${R.grupos.ins} insatisfeito(s) <small>(abaixo de 3)</small></span>
      </div>
      <div class="nps-dims">${R.dimStats.map((s) => `<div class="nd">
          <div class="nd-h"><span>${esc(s.d)}</span><b class="${npsClass(s.media)}">${f1(s.media)}</b></div>
          ${npsBar(s)}
          <small class="muted">${s.n} resposta(s) · ${s.dist.map((n, i) => `nota ${i + 1}: ${n}`).join(' · ')}</small>
        </div>`).join('')}</div>
      <div class="nlegend" aria-hidden="true">${['1 muito insatisfeito', '2', '3 neutro', '4', '5 muito satisfeito'].map((t, i) => `<span><i class="sw s${i + 1}"></i>${t}</span>`).join('')}</div>
      ${R.insatisfeitos.length ? `<h4>Clientes com nota baixa</h4><div class="checks">${R.insatisfeitos.map((v) => `<div class="check"><span class="txt"><b><a href="#" data-act="pdv-detail" data-cod="${esc(v.codigo)}">${esc(v.nome)}</a></b><small>${Object.entries(v.nps).map(([k, n]) => `${esc(k)}: ${n}`).join(' · ')}${v.npsObs ? ' — ' + esc(v.npsObs) : ''}</small></span></div>`).join('')}</div>` : ''}`
      : '<span class="hint">Nenhum NPS registrado no período. Preencha na aba NPS da visita.</span>'}
    </section>

    <div class="grid2">
      <section class="card"><header><h3>💪 Fortalezas</h3></header>${lista(R.fort, 'Nada destacado automaticamente ainda.')}
        <label>Minhas observações<textarea rows="3" data-nota="${notaId}" data-campo="fortalezas" placeholder="O que funcionou bem…">${esc(nota.fortalezas)}</textarea></label></section>
      <section class="card"><header><h3>⚠️ Falhas</h3></header>${lista(R.fal, 'Nenhuma falha destacada automaticamente.')}
        <label>Minhas observações<textarea rows="3" data-nota="${notaId}" data-campo="falhas" placeholder="O que precisa melhorar…">${esc(nota.falhas)}</textarea></label></section>
    </div>

    <section class="card">
      <header><h3>Acompanhamento das rotas</h3></header>
      <span class="hint">Rota válida no dia: RN ROTA com ao menos ${cfg().minRota} PDVs · RN OFF com ao menos ${cfg().minOff} · promotor com ao menos ${cfg().minProm}. Meta: rodar com cada um em todos os dias de Seg a Sex no período.</span>
      <div class="tbl"><table class="cob"><thead><tr><th>Colaborador</th><th>Tipo</th>${[1, 2, 3, 4, 5].map((k) => `<th>${DIAS[k]}</th>`).join('')}<th>Dias válidos</th><th>% meta</th><th>PDVs</th><th>% exec. rota</th><th>NPS</th></tr></thead>
      <tbody>${R.cob.map((x) => `<tr class="${x.pdvs ? '' : 'zero'}"><td>${esc(x.c.nome)}${x.c.setor ? ` <small class="muted">${esc(x.c.setor)}</small>` : ''}</td><td><small>${x.mod === 'PROM' ? 'Promotor' : x.mod}</small> <small class="muted">≥${x.min}</small></td>
        ${x.semana.map((d) => `<td><span class="cel ${d.st}" title="${d.st === 'ok' ? 'rota válida' : d.st === 'baixo' ? 'rodou, mas abaixo do mínimo' : 'ainda não rodou'}">${d.st === 'ok' ? '✓' : d.st === 'baixo' ? d.n : '·'}</span></td>`).join('')}
        <td><b>${x.diasValidos}</b>${x.dias.length > x.diasValidos ? ` <small class="muted">de ${x.dias.length}</small>` : ''}</td><td>${pctTxt(x.metaPct)}</td><td>${x.pdvs}</td>
        <td>${x.exec == null ? '—' : `<span class="pct ${x.exec >= 0.7 ? 'good' : x.exec >= 0.4 ? 'mid' : 'bad'}">${pctTxt(x.exec)}</span>`}</td><td>${f1(x.nps)}</td></tr>`).join('')}</tbody></table></div>
      <div class="nlegend"><span><i class="cel ok">✓</i> rota válida</span><span><i class="cel baixo">n</i> rodou abaixo do mínimo (n PDVs)</span><span><i class="cel">·</i> não rodou</span><span>% exec. rota = PDVs executados ÷ PDVs avaliados</span></div>
    </section>

    <section class="card">
      <header><h3>Minhas visitas</h3></header>
      <div class="kpis" style="margin:0">
        <div class="kpi"><b>${R.eu.diasCampo}</b><span>Dias em campo</span><small>${R.eu.diasInternos} dia(s) interno(s)</small></div>
        <div class="kpi"><b>${R.eu.visitas}</b><span>PDVs visitados</span><small>${R.eu.clientes} clientes · média ${R.eu.mediaDia == null ? '—' : f1(R.eu.mediaDia)}/dia</small></div>
        <div class="kpi"><b>${R.eu.exec == null ? '—' : pctTxt(R.eu.exec)}</b><span>Execução nas minhas visitas</span><small>${R.eu.executados} de ${R.eu.avaliadas} avaliados</small></div>
        <div class="kpi"><b>${R.eu.rotasRealizadas}/${R.eu.rotas}</b><span>Rotas realizadas</span><small>RN ${R.eu.porTipo.RN || 0} · Promotor ${R.eu.porTipo.PROM || 0} · Indep. ${R.eu.porTipo.IND || 0} visitas</small></div>
      </div>
      ${R.eu.porDia.length ? `<div class="checks">${R.eu.porDia.map((x) => `<div class="check"><span class="txt"><b>${DIAS[dow(x.d)]} ${fmtBR(x.d)} · ${x.n} PDV(s)</b><small>${esc(x.quem)}</small></span></div>`).join('')}</div>` : ''}
    </section>

    ${R.itens.length ? `<section class="card"><header><h3>Checklist de execução</h3></header>
      <div class="tbl"><table><thead><tr><th>Item</th><th>Sim</th><th>Não</th><th>N/A</th><th>% Sim</th></tr></thead>
      <tbody>${R.itens.sort((a, b) => (a.pct ?? 2) - (b.pct ?? 2)).map((s) => `<tr><td>${esc(s.n)} <small class="muted">${s.tipo}</small></td><td>${s.sim}</td><td>${s.nao}</td><td>${s.na}</td><td><span class="pct ${s.pct == null ? '' : s.pct >= 0.8 ? 'good' : s.pct >= 0.5 ? 'mid' : 'bad'}">${s.pct == null ? '—' : pctTxt(s.pct)}</span></td></tr>`).join('')}</tbody></table></div></section>` : ''}

    <div class="grid2">
      <section class="card"><header><h3>Agenda do período</h3></header>
        ${R.ag.length ? `<div class="checks">${R.ag.sort((a, b) => (a.data + TURNO_ORD[a.turno]).localeCompare(b.data + TURNO_ORD[b.turno])).map((a) => `<div class="check"><span class="txt"><b>${DIAS[dow(a.data)]} ${fmtBR(a.data)} · ${esc(whoEntry(a))}</b><small>${TURNOS[a.turno]} · ${STATUS[a.status]}${a.tipo !== 'INT' ? ` · ${S.visitas.filter((v) => v.agendaId === a.id).length} PDV(s)` : ''}${[...(a.focos || []), a.focoTxt].filter(Boolean).length ? ' · 🎯 ' + esc([...(a.focos || []), a.focoTxt].filter(Boolean).join(', ')) : ''}</small></span></div>`).join('')}</div>` : '<span class="hint">Nada na agenda.</span>'}
      </section>
      <section class="card"><header><h3>Ajustes de cadastro (${R.ajustes.length})</h3></header>
        ${R.ajustes.length ? `<div class="checks">${R.ajustes.map((i) => `<div class="check ${i.ajusteFeito ? 'done' : ''}"><span class="txt"><b><a href="#" data-act="pdv-detail" data-cod="${esc(i.id)}">${esc(i.nomePdv || nomeCli(cliente(i.id)) || i.id)}</a></b><small>${[i.telefone && '📞 ' + i.telefone, i.lat != null && '📍 ' + llTxt(i), i.horarioEntrega && '🕘 ' + i.horarioEntrega, i.obsCadastro].filter(Boolean).map(esc).join(' · ')}${i.ajusteFeito ? ' · feito no sistema' : ' · a fazer'}</small></span></div>`).join('')}</div>` : '<span class="hint">Nenhum ajuste no período.</span>'}
      </section>
    </div>

    <div class="grid2">
      <section class="card"><header><h3>Material / brinde</h3></header>
        <div class="kv"><span class="muted">Entregues no período</span><b>${R.matEntregue.reduce((n, m) => n + (m.qtd || 1), 0)} item(ns) em ${R.matEntregue.length} lançamento(s)</b>
        <span class="muted">Pendentes de envio</span><b>${R.matPend.length}</b></div>
        ${R.matPend.length ? `<div class="checks">${R.matPend.slice(0, 12).map((m) => matItem(m, true)).join('')}</div>` : ''}
      </section>
      <section class="card"><header><h3>Planos de ação</h3></header>
        <div class="kv"><span class="muted">Criados no período</span><b>${R.planosNovos.length}</b><span class="muted">Atrasados (geral)</span><b>${R.planosAtras.length}</b></div>
        ${R.planosNovos.length ? `<div class="checks">${R.planosNovos.sort(planoSort).map(planoItem).join('')}</div>` : ''}
      </section>
    </div>`;
}

function textoRel() {
  const R = dadosRel();
  const titulo = tituloRel(R.de, R.ate);
  const nota = S.notas.find((n) => n.id === `rel-${ui.relMode}-${R.de}`) || {};
  const L = [`*Relatório Nível de Serviço — ${titulo}*`, '',
    `Clientes visitados: ${R.clientes} (${R.vs.length} visitas)`,
    `Execução: ${R.avaliadas.length ? pctTxt(R.exec / R.avaliadas.length) : '—'} (${R.exec}/${R.avaliadas.length})`, '',
    `*NPS (1 a 5)* — média ${f1(avg(R.medias))} · ${R.npsVs.length} cliente(s)`,
    ...R.dimStats.filter((s) => s.n).map((s) => `• ${s.d}: ${f1(s.media)}`),
    `😀 ${R.grupos.sat} satisfeitos · 😐 ${R.grupos.neu} neutros · ☹️ ${R.grupos.ins} insatisfeitos`, '',
    '*Fortalezas*', ...(R.fort.length ? R.fort.map((x) => `• ${x}`) : ['• —']), ...(nota.fortalezas ? [`• ${nota.fortalezas}`] : []), '',
    '*Falhas*', ...(R.fal.length ? R.fal.map((x) => `• ${x}`) : ['• —']), ...(nota.falhas ? [`• ${nota.falhas}`] : []), '',
    `Pendências: ${R.pendNovas.length} lançadas, ${R.pendResolv.length} resolvidas · Material a enviar: ${R.matPend.length} · Planos atrasados: ${R.planosAtras.length}`];
  return L.join('\n');
}

/* =========================================================================
   NUVEM (Supabase) — sincronização automática entre celular e PC
   - Funciona offline: tudo é salvo no aparelho; quando há sinal, envia e recebe.
   - Vence o registro alterado por último. Exclusões também viajam.
   - Base de clientes: vai inteira numa linha só (protegida pelo login), importada uma vez em qualquer aparelho.
   ========================================================================= */
const NUVEM = { url: 'https://ehdqrvufwwomqhcdhdkz.supabase.co', key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVoZHFydnVmd3dvbXFoY2RoZGt6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwMDI2NjEsImV4cCI6MjExMTU3ODY2MX0.mFE6zP7ittSPw_vE1y4eB6sUYHYzKTMvIY5W8QWUZTM' };
const CLOUD_STORES = ['colaboradores', ...SYNC_STORES];
const LISTAS = ['focos', 'motivos', 'checkRN', 'checkPROM', 'tiposCT', 'npsDims', 'materiais', 'minExec', 'minRota', 'minOff', 'minProm', 'metaProspect', 'metaConect', 'conectDesde', 'metaNCV', 'folgas'];
const nv = () => (S.config ? (S.config.nuvem = S.config.nuvem || {}) : {});
const nuvemOk = () => !!(NUVEM.key && !NUVEM.key.startsWith('__') && nv().refresh_token);
const isoN = (x) => (x ? new Date(x).toISOString() : '');
let syncState = { rodando: false, erro: '', pendente: false, ultimo: null };

async function authFetch(path, body) {
  const r = await fetch(NUVEM.url + path, { method: 'POST', headers: { apikey: NUVEM.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = j.msg || j.error_description || j.message || j.error || `Erro ${r.status}`;
    const pt = { 'Invalid login credentials': 'e-mail ou senha incorretos', 'Email not confirmed': 'confirme seu e-mail (link enviado) antes de entrar', 'User already registered': 'este e-mail já tem conta: use Entrar' };
    throw new Error(pt[m] || (/rate limit/i.test(m) ? 'muitas tentativas, aguarde alguns minutos' : /password/i.test(m) ? 'a senha precisa ter pelo menos 6 caracteres' : m));
  }
  return j;
}
async function guardarSessao(j) {
  Object.assign(nv(), { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000, user_id: j.user?.id || nv().user_id, email: j.user?.email || nv().email });
  await saveConfig();
}
async function token() {
  const n = nv();
  if (!n.refresh_token) throw new Error('Não conectado');
  if (n.access_token && n.expires_at - 60000 > Date.now()) return n.access_token;
  const j = await authFetch('/auth/v1/token?grant_type=refresh_token', { refresh_token: n.refresh_token });
  await guardarSessao(j);
  return j.access_token;
}
async function api(path, opts = {}) {
  const t = await token();
  const r = await fetch(NUVEM.url + path, Object.assign({}, opts, { headers: Object.assign({ apikey: NUVEM.key, Authorization: `Bearer ${t}` }, opts.headers || {}) }));
  if (!r.ok) { const tx = await r.text(); throw new Error(`${r.status}: ${tx.slice(0, 160)}`); }
  return r;
}

async function nuvemEntrar(email, senha, criar) {
  if (criar) {
    const j = await authFetch('/auth/v1/signup?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { email, password: senha });
    if (!j.access_token) { alert(`Conta criada. Abra o e-mail enviado para ${email}, confirme no link e depois volte aqui e clique em Entrar.`); return false; }
    await guardarSessao(j);
  } else {
    await guardarSessao(await authFetch('/auth/v1/token?grant_type=password', { email, password: senha }));
  }
  toast('Conectado à nuvem ☁️');
  sincronizar(true);
  return true;
}
async function nuvemSair() {
  if (!confirm('Desconectar este aparelho da nuvem? Os dados continuam aqui, só param de sincronizar.')) return;
  try { await api('/auth/v1/logout', { method: 'POST' }); } catch {}
  S.config.nuvem = { email: nv().email }; await saveConfig(); render(); toast('Desconectado');
}
/* volta do link de confirmação do e-mail: #access_token=...&refresh_token=... */
async function lerRetornoLogin() {
  if (!location.hash.includes('access_token=')) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  await guardarSessao({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: Number(p.get('expires_in')) || 3600 });
  try { const u = await (await api('/auth/v1/user')).json(); nv().user_id = u.id; nv().email = u.email; await saveConfig(); } catch {}
  history.replaceState(null, '', location.pathname + '#/cadastros');
  toast('E-mail confirmado. Conectado à nuvem ☁️');
  return true;
}

/* Na primeira conexão de um aparelho, junta a equipe local com a da nuvem pelo nome
   (evita "Helbert" duplicado com ids diferentes em cada aparelho). */
async function unificarColab(remoto) {
  const loc = S.colaboradores.find((k) => k.id !== remoto.id && k.tipo === remoto.tipo && norm(k.nome) === norm(remoto.nome));
  if (!loc) return;
  const de = loc.id, para = remoto.id;
  for (const s of ['agenda', 'visitas', 'pendencias', 'planos', 'materiais', 'pdvs', 'pdvInfo']) {
    for (const o of S[s]) {
      let mudou = false;
      for (const k of ['colabId', 'promotorId', 'ajusteColabId']) if (o[k] === de) { o[k] = para; mudou = true; }
      if (mudou) { o.atualizado = new Date().toISOString(); await dbPut(s, o); }
    }
  }
  S.colaboradores = S.colaboradores.filter((k) => k.id !== de); await dbDel('colaboradores', de);
}

async function baixar() {
  const n = nv();
  let desde = n.lastPull || '1970-01-01T00:00:00Z', total = 0, primeira = !n.lastPull;
  for (;;) {
    const r = await api(`/rest/v1/registros?select=store,id,data,deleted,atualizado,servidor_em&servidor_em=gt.${encodeURIComponent(desde)}&order=servidor_em.asc&limit=500`);
    const rows = await r.json();
    if (!rows.length) break;
    for (const row of rows) {
      desde = row.servidor_em;
      const at = isoN(row.atualizado);
      if (row.store === 'base' && row.id === 'planCad') {
        if (!row.deleted && Array.isArray(row.data?.lista) && (row.data.em || '') > (S.config.planCad?.em || '')) {
          S.config.planCad = row.data; S.config.planCadEnviadoEm = row.data.em; total++;
          toast(`Novos cadastros atualizados pela nuvem (${row.data.lista.length})`);
        }
        continue;
      }
      if (row.store === 'base' && row.id === 'tasks') {
        if (!row.deleted && Array.isArray(row.data?.lista) && (row.data.em || '') > (S.config.tasks?.em || '')) {
          S.config.tasks = row.data; S.config.tasksEnviadoEm = row.data.em; total++;
          toast(`Tasks atualizadas pela nuvem (${row.data.lista.length})`);
        }
        continue;
      }
      if (row.store === 'base' && row.id === 'planCoolers') {
        if (!row.deleted && Array.isArray(row.data?.lista) && (row.data.em || '') > (S.config.planCoolers?.em || '')) {
          S.config.planCoolers = row.data; S.config.planEnviadoEm = row.data.em; total++;
          toast(`Planificador de coolers atualizado pela nuvem (${row.data.lista.length})`);
        }
        continue;
      }
      if (row.store === 'base' && row.id === 'comodatos') {
        if (!row.deleted && Array.isArray(row.data?.lista) && (row.data.em || '') > (S.config.comodatos?.em || '')) {
          S.config.comodatos = row.data; S.config.comodEnviadoEm = row.data.em; total++;
          toast(`Comodatos atualizados pela nuvem (${row.data.lista.length} freezers)`);
        }
        continue;
      }
      if (row.store === 'base' && row.id === 'prospects') {
        if (!row.deleted && Array.isArray(row.data?.linhas) && (row.data.em || '') > (S.config.prospects?.em || '')) {
          S.config.prospects = row.data; S.config.prospEnviadoEm = row.data.em; total++;
          toast(`Prospects atualizados pela nuvem (${row.data.linhas.length} visitas)`);
        }
        continue;
      }
      if (row.store === 'base' && row.id === 'clientes') {
        const em = row.data?.meta?.em || at;
        if (!row.deleted && Array.isArray(row.data?.lista) && em > (S.config.baseImportada?.em || '')) {
          await dbClear('clientes'); await dbPutMany('clientes', row.data.lista);
          S.clientes = row.data.lista; buildIndex();
          S.config.baseImportada = row.data.meta; S.config.baseEnviadaEm = em; total++;
          toast(`Base de clientes atualizada pela nuvem (${row.data.lista.length} ativos)`);
        }
        continue;
      }
      if (row.store === 'config' && row.id === 'listas') {
        if (!row.deleted && at > (S.config.listasEm || '')) { for (const k of LISTAS) if (row.data?.[k] != null) S.config[k] = row.data[k]; S.config.listasEm = at; }
        continue;
      }
      if (!CLOUD_STORES.includes(row.store)) continue;
      const arr = S[row.store], i = arr.findIndex((x) => x.id === row.id), loc = i >= 0 ? arr[i] : null;
      if (row.deleted) { if (loc && isoN(loc.atualizado) <= at) { arr.splice(i, 1); await dbDel(row.store, row.id); total++; } continue; }
      // excluído neste aparelho depois dessa versão: não ressuscita (a exclusão sobe no envio)
      if (!loc && (S.config.excluidos || []).some((d) => d.s === row.store && d.id === row.id && d.em >= at)) continue;
      if (row.store === 'colaboradores' && !loc) await unificarColab(row.data);
      if (!loc || at > isoN(loc.atualizado)) {
        const o = Object.assign({}, row.data, { atualizado: at });
        const j = S[row.store].findIndex((x) => x.id === o.id);
        if (j >= 0) S[row.store][j] = o; else S[row.store].push(o);
        await dbPut(row.store, o); total++;
      }
    }
    if (rows.length < 500) break;
  }
  if (primeira) {
    // aparelho novo: descarta "RN 0x"/"Promotor 0x" sem uso se a nuvem já trouxe a equipe
    const usados = new Set([...S.agenda, ...S.visitas, ...S.pdvs].flatMap((x) => [x.colabId, x.promotorId]).filter(Boolean));
    for (const t of ['RN', 'PROM']) {
      const reais = S.colaboradores.filter((k) => k.tipo === t && !/^(rn|promotor) \d+$/i.test(k.nome));
      if (!reais.length) continue;
      for (const k of S.colaboradores.filter((k) => k.tipo === t && /^(rn|promotor) \d+$/i.test(k.nome) && !usados.has(k.id))) {
        S.colaboradores = S.colaboradores.filter((x) => x.id !== k.id); await dbDel('colaboradores', k.id);
      }
    }
  }
  n.lastPull = desde;
  return total;
}

async function enviar() {
  const n = nv(), corte = n.lastPush || '', agora = new Date().toISOString();
  const rows = [];
  for (const s of CLOUD_STORES) for (const o of S[s]) {
    const at = isoN(o.atualizado || o.criado) || '2000-01-01T00:00:00.000Z';
    if (!corte || at > corte) rows.push({ store: s, id: o.id, data: o, deleted: false, atualizado: at });
  }
  for (const d of S.config.excluidos || []) if (CLOUD_STORES.includes(d.s) && d.em > corte) rows.push({ store: d.s, id: d.id, data: null, deleted: true, atualizado: d.em });
  if ((S.config.listasEm || '') > corte) rows.push({ store: 'config', id: 'listas', data: Object.fromEntries(LISTAS.map((k) => [k, S.config[k]])), deleted: false, atualizado: S.config.listasEm });
  for (let i = 0; i < rows.length; i += 400) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows.slice(i, i + 400)) });
  }
  // planificador de novos cadastros (KPI 3): uma linha só
  const pcad = S.config.planCad;
  if (pcad?.em && S.config.planCadEnviadoEm !== pcad.em) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ store: 'base', id: 'planCad', data: pcad, deleted: false, atualizado: isoN(pcad.em) }]) });
    S.config.planCadEnviadoEm = pcad.em;
  }
  // tasks de execução: uma linha só
  const tk = S.config.tasks;
  if (tk?.em && S.config.tasksEnviadoEm !== tk.em) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ store: 'base', id: 'tasks', data: tk, deleted: false, atualizado: isoN(tk.em) }]) });
    S.config.tasksEnviadoEm = tk.em;
  }
  // planificador de coolers (KPI 14): uma linha só
  const pc = S.config.planCoolers;
  if (pc?.em && S.config.planEnviadoEm !== pc.em) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ store: 'base', id: 'planCoolers', data: pc, deleted: false, atualizado: isoN(pc.em) }]) });
    S.config.planEnviadoEm = pc.em;
  }
  // comodatos (KPI 14): uma linha só
  const cm = S.config.comodatos;
  if (cm?.em && S.config.comodEnviadoEm !== cm.em) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ store: 'base', id: 'comodatos', data: cm, deleted: false, atualizado: isoN(cm.em) }]) });
    S.config.comodEnviadoEm = cm.em;
  }
  // prospects (KPI 12): uma linha só
  const pr = S.config.prospects;
  if (pr?.em && S.config.prospEnviadoEm !== pr.em) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ store: 'base', id: 'prospects', data: pr, deleted: false, atualizado: isoN(pr.em) }]) });
    S.config.prospEnviadoEm = pr.em;
  }
  // base de clientes: uma linha só, enviada quando houver importação nova neste aparelho
  const bi = S.config.baseImportada;
  if (bi?.em && S.clientes.length && S.config.baseEnviadaEm !== bi.em) {
    await api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ store: 'base', id: 'clientes', data: { meta: bi, lista: S.clientes }, deleted: false, atualizado: isoN(bi.em) }]) });
    S.config.baseEnviadaEm = bi.em;
  }
  // fotos ainda não enviadas
  let fotos = 0;
  for (const f of await dbAll('fotos')) {
    if (f.enviada) continue;
    await api(`/storage/v1/object/fotos/${n.user_id}/${f.id}.jpg`, { method: 'POST', headers: { 'Content-Type': f.blob.type || 'image/jpeg', 'x-upsert': 'true' }, body: f.blob });
    f.enviada = true; await dbPut('fotos', f); fotos++;
  }
  n.lastPush = agora;
  return { registros: rows.length, fotos };
}
/* foto que existe na nuvem mas não neste aparelho: baixa na hora de mostrar */
async function fotoDaNuvem(id) {
  if (!nuvemOk() || !navigator.onLine) return null;
  try {
    const r = await api(`/storage/v1/object/authenticated/fotos/${nv().user_id}/${id}.jpg`);
    const f = { id, blob: await r.blob(), enviada: true, criado: new Date().toISOString() };
    await dbPut('fotos', f); return f;
  } catch { return null; }
}

let syncTimer;
function agendarSync(ms = 4000) { if (!nuvemOk()) return; syncState.pendente = true; desenharNuvem(); clearTimeout(syncTimer); syncTimer = setTimeout(() => sincronizar(), ms); }
async function sincronizar(avisar) {
  if (!nuvemOk() || syncState.rodando) return;
  if (!navigator.onLine) { syncState.erro = ''; desenharNuvem(); return; }
  syncState.rodando = true; syncState.erro = ''; desenharNuvem();
  try {
    const recebidos = await baixar();
    const env = await enviar();
    nv().ultimoOk = new Date().toISOString();
    await saveConfig();
    syncState.ultimo = new Date().toISOString(); syncState.pendente = false;
    if (recebidos) { buildIndex(); if (!dlg.open) render(); }
    if (avisar) toast(`Sincronizado ☁️ · ${recebidos} recebido(s), ${env.registros} enviado(s)${env.fotos ? `, ${env.fotos} foto(s)` : ''}`);
  } catch (e) {
    syncState.erro = e.message;
    if (/refresh|invalid.*token|JWT/i.test(e.message)) { S.config.nuvem = { email: nv().email }; await saveConfig(); syncState.erro = 'Sessão expirada: entre de novo em Cadastros → Nuvem'; }
    if (avisar) toast('Falha ao sincronizar: ' + syncState.erro);
  } finally {
    syncState.rodando = false; desenharNuvem();
    if ($('#nuvem-card')) render();
  }
}
function desenharNuvem() {
  const el = $('#sync'); if (!el) return;
  const net = $('#net'); if (net) net.hidden = nuvemOk();
  if (!nuvemOk()) { el.hidden = true; return; }
  el.hidden = false;
  const st = !navigator.onLine ? ['off', 'Sem sinal: salvo no aparelho, envia quando voltar'] : syncState.rodando ? ['run', 'Sincronizando…']
    : syncState.erro ? ['err', 'Erro na sincronização: ' + syncState.erro] : syncState.pendente ? ['pend', 'Alterações aguardando envio'] : ['ok', `Sincronizado${syncState.ultimo ? ' às ' + hm(syncState.ultimo) : ''}`];
  el.className = `sync ${st[0]}`; el.title = st[1]; el.setAttribute('aria-label', st[1]);
}

async function diagNuvem() {
  const el = $('#nv-diag'); if (!el) return;
  el.innerHTML = '<b>Conferência</b><span class="hint">consultando a nuvem…</span>';
  try {
    const r = await api('/rest/v1/registros?select=store,deleted&limit=10000');
    const rows = await r.json();
    const nuv = {}; for (const x of rows) if (!x.deleted) nuv[x.store] = (nuv[x.store] || 0) + 1;
    const nomes = { agenda: 'Compromissos', visitas: 'Visitas', pendencias: 'Pendências', planos: 'Planos de ação', materiais: 'Materiais', colaboradores: 'Equipe', pdvs: 'PDVs dos promotores', pdvInfo: 'Dados de PDV', notas: 'Notas' };
    const linhas = Object.entries(nomes).map(([k, t]) => `<span class="muted">${t}</span><b>${S[k].length}</b><b>${nuv[k] || 0}</b>`).join('');
    const baseN = nuv.base ? 'sim' : 'não';
    el.innerHTML = `<b>Conferência</b><div class="kv3"><span></span><small>neste aparelho</small><small>na nuvem</small>${linhas}
      <span class="muted">Base de clientes</span><b>${S.clientes.length}</b><b>${baseN === 'sim' ? 'enviada' : 'não enviada'}</b></div>
      <span class="hint">Conta: ${esc(nv().email || '')} · se "na nuvem" estiver zerado, entre no aparelho onde você lançou os dados e use "Reenviar tudo".</span>`;
  } catch (e) { el.innerHTML = `<b>Conferência</b><span class="err">Não consegui consultar a nuvem: ${esc(e.message)}</span>`; }
}

function cardNuvem() {
  const n = nv();
  if (!NUVEM.key || NUVEM.key.startsWith('__')) return '';
  if (!nuvemOk()) return `<section class="card sync" id="nuvem-card">
      <header><h3>☁️ Nuvem — sincronização automática</h3></header>
      <span class="hint">Entre com o mesmo e-mail e senha no celular e no PC. A partir daí, o que você lançar num aparece no outro sozinho quando houver sinal. Sem sinal, tudo continua funcionando. A base de clientes também sincroniza: importe o CSV em um aparelho só.</span>
      <label>E-mail<input id="nv-email" type="email" autocomplete="username" value="${esc(n.email)}"></label>
      <label>Senha<input id="nv-senha" type="password" autocomplete="current-password" minlength="6"></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="primary" data-act="nv-entrar">Entrar</button><button data-act="nv-criar">Criar minha conta</button></div>
      <span class="hint">Primeira vez: "Criar minha conta" (senha com 6+ caracteres), confirme no e-mail e depois "Entrar". Nos outros aparelhos, só "Entrar".</span>
    </section>`;
  return `<section class="card sync" id="nuvem-card">
      <header><h3>☁️ Nuvem — conectado</h3></header>
      <div class="kv"><span class="muted">Conta</span><b>${esc(n.email || '')}</b>
        <span class="muted">Situação</span><b>${!navigator.onLine ? 'sem sinal (envia quando voltar)' : syncState.rodando ? 'sincronizando…' : syncState.erro ? '⚠️ ' + esc(syncState.erro) : 'em dia ✓'}</b>
        <span class="muted">Última sincronização</span><b>${syncState.ultimo ? new Date(syncState.ultimo).toLocaleString('pt-BR') : n.lastPush ? new Date(n.lastPush).toLocaleString('pt-BR') : '—'}</b></div>
      <div class="diag" id="nv-diag"><b>Conferência</b><span class="hint">toque em "Conferir" para comparar este aparelho com a nuvem</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="primary" data-act="nv-sync">Sincronizar agora</button><button data-act="nv-diag">Conferir</button><button class="ghost" data-act="nv-sair">Desconectar</button></div>
      <details><summary class="hint">Recuperação (se algo não apareceu no outro aparelho)</summary>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <button data-act="nv-reenviar">⬆️ Reenviar tudo deste aparelho</button>
          <button data-act="nv-rebaixar">⬇️ Baixar tudo da nuvem de novo</button>
        </div>
        <span class="hint">Nada é apagado: vale sempre a versão mais recente de cada registro.</span>
      </details>
    </section>`;
}

/* =========================================================================
   LEITOR DE XLSX (sem biblioteca): XLSX é um ZIP com XMLs dentro.
   Usa só o que o navegador já tem (DecompressionStream + DOMParser).
   ========================================================================= */
async function lerXlsx(file) {
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('não parece um arquivo .xlsx');
  const total = dv.getUint16(eocd + 10, true), td = new TextDecoder();
  let p = dv.getUint32(eocd + 16, true);
  const arqs = {};
  for (let k = 0; k < total && dv.getUint32(p, true) === 0x02014b50; k++) {
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    arqs[td.decode(buf.subarray(p + 46, p + 46 + nl))] = { metodo: dv.getUint16(p + 10, true), tam: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true) };
    p += 46 + nl + el + cl;
  }
  const ler = async (nome) => {
    const f = arqs[nome]; if (!f) return '';
    const ini = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true);
    const dados = buf.subarray(ini, ini + f.tam);
    if (f.metodo === 0) return td.decode(dados);
    return new Response(new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
  const xml = (t) => new DOMParser().parseFromString(t, 'application/xml');
  const tags = (el, n) => [...el.getElementsByTagNameNS('*', n)];
  const ss = [];
  const ssx = await ler('xl/sharedStrings.xml');
  if (ssx) for (const si of tags(xml(ssx), 'si')) ss.push(tags(si, 't').map((t) => t.textContent).join(''));
  const planilha = Object.keys(arqs).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))[0];
  if (!planilha) throw new Error('planilha não encontrada no arquivo');
  const col = (ref) => { let c = 0; for (const ch of ref.replace(/\d+/g, '')) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };
  const linhas = [];
  for (const r of tags(xml(await ler(planilha)), 'row')) {
    const ln = [];
    for (const c of tags(r, 'c')) {
      const t = c.getAttribute('t'), v = tags(c, 'v')[0]?.textContent, ref = c.getAttribute('r');
      let val;
      if (t === 's') val = ss[Number(v)] ?? '';
      else if (t === 'inlineStr') val = tags(c, 't').map((x) => x.textContent).join('');
      else if (t === 'str' || t === 'b' || t === 'e') val = v ?? '';
      else val = v != null && v !== '' ? Number(v) : '';
      ln[ref ? col(ref) : ln.length] = val;
    }
    const idx = r.getAttribute('r') ? Number(r.getAttribute('r')) - 1 : linhas.length;
    linhas[idx] = Array.from(ln, (x) => x ?? '');
  }
  return Array.from(linhas, (x) => x || []);
}
/* data vinda do Excel (número de série) ou texto → AAAA-MM-DD */
function dataPlanilha(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return brToIso(s);
}

/* =========================================================================
   SPO — KPI 12 Conversão Prospect
   ========================================================================= */
const PROSP_COLS = { data: 'data', setor: 'rn / setor', nome: 'nome do pdv', doc: 'documento', end: 'endereco google', tel: 'telefone google', horario: 'horario no dia',
  gps: 'gps', foto: 'link foto', cadastrado: 'prospect cadastrado', resposta: 'resposta survey', cadEf: 'cadastro efetivo', compEf: 'comprador efetivo',
  unbpdv: 'unb/pdv', dataInc: 'data inclusao pdv', dataCompra: 'data primeira compra', operacao: 'operacao', gv: 'nome gv' };

async function importProspects(file) {
  let rows;
  try {
    if (/\.csv$/i.test(file.name)) {
      const b = await file.arrayBuffer(); let t;
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
      const first = t.slice(0, t.indexOf('\n'));
      rows = parseCSV(t, first.split(';').length >= first.split(',').length ? ';' : ',');
    } else rows = await lerXlsx(file);
  } catch (e) { alert(`Não consegui ler "${file.name}": ${e.message}`); return; }
  const hi = rows.findIndex((r) => r.some((c) => norm(c) === 'nome do pdv'));
  if (hi < 0) { alert('Arquivo não reconhecido: não achei a coluna "Nome do PDV". Use a exportação do BI de Prospects (aba Planificador/Export).'); return; }
  const head = rows[hi].map((h) => norm(h));
  const ix = Object.fromEntries(Object.entries(PROSP_COLS).map(([k, h]) => [k, head.indexOf(h)]));
  if (ix.resposta < 0) ix.resposta = head.findIndex((h) => h.startsWith('resposta survey')); // export novo: "Resposta Survey Ajustada"
  if (ix.gv < 0) ix.gv = head.indexOf('codigo gv');
  const g = (r, k) => (ix[k] >= 0 ? r[ix[k]] : '');
  const linhas = [];
  for (const r of rows.slice(hi + 1)) {
    const data = dataPlanilha(g(r, 'data')), nome = String(g(r, 'nome')).trim();
    if (!data || !nome) continue; // ignora "Total", "Filtros aplicados" e linhas vazias
    const end = String(g(r, 'end')).trim();
    linhas.push({ data, setor: String(g(r, 'setor')).trim(), nome, doc: String(g(r, 'doc')).trim(), end, tel: String(g(r, 'tel')).trim(),
      horario: String(g(r, 'horario')).trim(), gps: String(g(r, 'gps')).trim(), foto: !!String(g(r, 'foto')).trim(),
      cadastrado: String(g(r, 'cadastrado')).trim(), resposta: String(g(r, 'resposta')).trim(),
      cadEf: Number(g(r, 'cadEf')) === 1, compEf: Number(g(r, 'compEf')) === 1 || !!dataPlanilha(g(r, 'dataCompra')),
      unbpdv: String(g(r, 'unbpdv')).trim(), dataInc: dataPlanilha(g(r, 'dataInc')), dataCompra: dataPlanilha(g(r, 'dataCompra')),
      key: `${norm(nome)}|${norm(end)}` });
  }
  if (!linhas.length) { alert('Nenhuma visita de prospect encontrada no arquivo.'); return; }
  const unicos = new Set(linhas.map((l) => l.key)).size, ds = linhas.map((l) => l.data).sort();
  if (!confirm(`Importar ${linhas.length} visitas de prospect (${unicos} prospects únicos), de ${fmtBR(ds[0])} a ${fmtBR(ds[ds.length - 1])}?\n\nSubstitui a lista anterior de prospects. Suas marcações (falei com o RN / acompanhei / visitei) continuam.`)) return;
  S.config.prospects = { em: new Date().toISOString(), arquivo: file.name, linhas };
  await saveConfig();
  if (typeof agendarSync === 'function') agendarSync(500);
  render(); toast(`${linhas.length} visitas de prospect importadas`);
}

const prospLinhas = () => S.config.prospects?.linhas || [];
function triDe(d) { const y = +d.slice(0, 4), q = Math.floor((+d.slice(5, 7) - 1) / 3); return { de: iso(new Date(y, q * 3, 1)), ate: iso(new Date(y, q * 3 + 3, 0)), nome: `${q + 1}º tri ${y}` }; }
function rnDoSetorNum(setor) { const n = Number(setor); return n ? S.colaboradores.find((c) => c.tipo === 'RN' && c.setor && Number(c.setor) === n && c.ativo !== false) || null : null; }
const rnProsp = (l) => rnDoSetorNum(l.setor)?.nome || `Setor ${l.setor || '?'}`;
/* Prospect que o BI ainda não validou, mas já aparece cadastrado na base de clientes:
   mesmo nome (ou um contém o outro) ou mesmo telefone, cadastrado a partir da 1ª visita do prospect. */
let _cliProsp = { ver: '', map: new Map() };
function cliDoProsp(key) {
  const ver = `${S.config.baseImportada?.em}|${S.config.prospects?.em}`;
  if (_cliProsp.ver !== ver) {
    const map = new Map(), L = prospLinhas(), pri = {};
    for (const l of L) if (!pri[l.key] || l.data < pri[l.key].data) pri[l.key] = l;
    const dig = (t) => String(t || '').replace(/\D/g, '');
    for (const [k, l] of Object.entries(pri)) {
      const nm = norm(l.nome), tel = dig(l.tel).slice(-8), desde = addDays(l.data, -7);
      const c = S.clientes.find((c) => {
        if (brToIso(c.dataCadastro) < desde) return false;
        const f = norm(c.fantasia), r = norm(c.razao);
        const nomeOk = nm.length >= 5 && (f === nm || r === nm || (f.length >= 6 && (f.includes(nm) || nm.includes(f))));
        const telOk = tel.length === 8 && dig(c.telefone).includes(tel);
        return nomeOk || telOk;
      });
      if (c) map.set(k, c);
    }
    _cliProsp = { ver, map };
  }
  return _cliProsp.map.get(key) || null;
}
function stProsp(l) {
  if (l.compEf) return ['comprador', 'Comprou ✓'];
  if (l.cadEf) return ['cadastrado', 'Cadastro efetivo'];
  { const c = cliDoProsp(l.key); if (c) return String(c.ultimaCompra || '').trim() ? ['basecomp', 'Comprou · não validado no BI'] : ['base', 'Cadastro feito · não validado no BI']; }
  if (norm(l.cadastrado) === 'sim') return ['validar', 'RN cadastrou · validar documento'];
  if (l.cadastrado) return ['respondido', 'Não cadastrou'];
  return l.data < today() ? ['semresp', 'RN não respondeu'] : ['aguardando', l.data === today() ? 'Hoje' : 'Planejado'];
}
const prospHoje = () => prospLinhas().filter((l) => l.data === today());
const prospNoDia = (d) => prospLinhas().filter((l) => l.data === d).length;
const acaoProsp = (l) => S.notas.find((n) => n.id === `pr|${l.key}|${l.data}`) || {};

function prospCard(l) {
  const mesmos = prospLinhas().filter((x) => x.key === l.key).map((x) => x.data).sort();
  const tent = { [`${l.key}|${l.data}`]: mesmos.indexOf(l.data) + 1 }, totTent = { [l.key]: mesmos.length };
  const [cls, txt] = stProsp(l), a = acaoProsp(l), rn = rnDoSetorNum(l.setor), id = `${l.key}|${l.data}`;
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${l.nome} ${l.end}`)}`;
  return `<div class="prosp ${cls}">
    <div class="pl1"><b>${esc(l.nome)}</b><span class="pst ${cls}">${txt}</span></div>
    <small>${esc(rn ? rn.nome : 'Setor ' + l.setor)}${rn ? ` <span class="muted">(setor ${esc(l.setor)})</span>` : ''} · tentativa ${tent[id] || 1} de ${totTent[l.key]}${l.horario && !/nao disponivel/i.test(l.horario) ? ' · 🕘 funciona ' + esc(l.horario) + ' (Google)' : ''}${l.gps ? ' · GPS ' + esc(l.gps) : ''}</small>
    <small>📍 <a href="${maps}" target="_blank" rel="noopener">${esc(l.end || 'ver no mapa')}</a>${l.tel ? ` · 📞 <a href="tel:${esc(l.tel.replace(/\D/g, ''))}">${esc(l.tel)}</a>` : ''}</small>
    ${l.resposta ? `<small>💬 ${esc(l.resposta)}</small>` : ''}${l.unbpdv ? `<small>✓ Cadastro ${esc(l.unbpdv)}${l.dataInc ? ' em ' + fmtBR(l.dataInc) : ''}${l.dataCompra ? ' · 1ª compra ' + fmtBR(l.dataCompra) : ''}</small>` : ''}
    <div class="pacoes">${[['falei', 'Falei com o RN'], ['acompanhei', 'Acompanhei a visita'], ['visitei', 'Visitei eu mesmo']].map(([c, t]) => `<label><input type="checkbox" data-pr="${esc(id)}" data-campo="${c}" ${a[c] ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
  </div>`;
}

function viewProspect() {
  const P = S.config.prospects;
  const input = '<input type="file" id="prospfile" accept=".xlsx,.csv" hidden>';
  if (!P?.linhas?.length) return `<section class="card"><header><h3>🎯 KPI 12 · Conversão Prospect</h3></header>
      <span class="hint">Importe a exportação do <b>BI Novos Cadastros Compradores → Prospecção</b> (o arquivo .xlsx com Data, RN/Setor, Nome do PDV, Prospect Cadastrado, Comprador Efetivo…). Pode importar aqui ou em Cadastros → Importações.</span>
      <button class="primary" data-act="prosp-import" style="justify-self:start">Importar prospects (.xlsx)</button>${input}</section>`;
  const L = P.linhas;
  // tentativa: ordem da visita dentro do mesmo prospect
  const tent = {}, totTent = {};
  for (const l of [...L].sort((a, b) => a.data.localeCompare(b.data))) { totTent[l.key] = (totTent[l.key] || 0) + 1; tent[`${l.key}|${l.data}`] = totTent[l.key]; }
  // ---- KPI do trimestre ----
  const T = triDe(ui.prospTri || today());
  const LT = L.filter((l) => l.data >= T.de && l.data <= T.ate);
  const porKey = {};
  for (const l of LT) { const k = porKey[l.key] = porKey[l.key] || { key: l.key, nome: l.nome, end: l.end, setor: l.setor, visitas: [], resp: false, cad: false, comp: false }; k.visitas.push(l); if (l.cadastrado) k.resp = true; if (l.cadEf) k.cad = true; else if (norm(l.cadastrado) === 'sim') k.validar = true; if (l.compEf) k.comp = true; }
  for (const u of Object.values(porKey)) if (!u.cad) { u.cli = cliDoProsp(u.key); if (u.cli) { u.base = true; u.baseComp = !!String(u.cli.ultimaCompra || '').trim(); } }
  const U = Object.values(porKey), nU = U.length, comp = U.filter((u) => u.comp).length, cad = U.filter((u) => u.cad).length, resp = U.filter((u) => u.resp).length;
  const meta = Number(cfg().metaProspect) || 8, real = nU ? comp / nU : 0, ating = meta ? real / (meta / 100) : 0;
  const precisa = Math.max(0, Math.ceil((meta / 100) * nU) - comp);
  const barra = (n, txt) => `<div class="fun"><span class="fun-l">${txt}</span><span class="fun-b"><i style="width:${nU ? Math.max(n ? 2 : 0, (n / nU) * 100) : 0}%"></i></span><b>${n}</b></div>`;
  // ---- dia ----
  const dia = ui.prospDia || today();
  const doDia = L.filter((l) => l.data === dia).sort((a, b) => rnProsp(a).localeCompare(rnProsp(b)) || a.nome.localeCompare(b.nome));
  const datas = [...new Set(L.map((l) => l.data))].sort();
  const prox = datas.filter((d) => d > dia).slice(0, 5), ant = datas.filter((d) => d < dia).slice(-1)[0];
  const card = prospCard;
  // ---- por RN (trimestre) ----
  // por RN: cada visita conta para o RN que a recebeu (o mesmo prospect pode cair para RNs diferentes)
  const grp = {};
  for (const l of LT) {
    const nm = rnProsp(l), x = grp[nm] = grp[nm] || { nm, keys: new Set(), visitas: 0, resp: new Set(), cad: new Set(), comp: new Set(), semresp: 0 };
    x.keys.add(l.key); x.visitas++;
    if (l.cadastrado) x.resp.add(l.key); if (l.cadEf) x.cad.add(l.key); if (l.compEf) x.comp.add(l.key);
    if (!l.cadastrado && l.data < today()) x.semresp++;
  }
  const linhasRN = Object.values(grp).map((x) => ({ nm: x.nm, unicos: x.keys.size, visitas: x.visitas, resp: x.resp.size, cad: x.cad.size, comp: x.comp.size, semresp: x.semresp }))
    .sort((a, b) => a.nm.startsWith('Setor') - b.nm.startsWith('Setor') || b.unicos - a.unicos);

  // ---- cadastrados: acompanhar até o pedido entregue ----
  const cads = U.filter((u) => u.cad || u.validar || u.base).map((u) => {
    const vc = u.visitas.find((v) => v.cadEf) || u.visitas.find((v) => norm(v.cadastrado) === 'sim') || u.visitas[0];
    const n = S.notas.find((x) => x.id === `prc|${u.key}`) || {};
    const pedidoBI = u.comp;
    return { u, vc, n, visita: !!n.visita, pedido: pedidoBI || !!n.pedido, pedidoBI };
  }).sort((a, b) => (a.pedido - b.pedido) || (a.visita - b.visita) || a.u.nome.localeCompare(b.u.nome));
  const cadCard = cads.length ? `<section class="card cadpros">
      <header><h3>✅ Prospects cadastrados</h3><small class="muted" style="margin-left:auto">${cads.filter((c) => c.pedido).length} de ${cads.length} com pedido entregue</small></header>
      ${cads.map(({ u, vc, n, visita, pedido, pedidoBI }) => `<div class="cadp ${pedido ? 'ok' : ''}">
        <div class="cadp-t"><b>${esc(u.nome)}</b>
          <small>${esc(rnProsp(vc))} · ${u.cad ? `cadastro efetivo${vc.unbpdv ? ' ' + esc(vc.unbpdv) : ''}${vc.dataInc ? ' em ' + fmtBR(vc.dataInc) : ''}`
            : u.base ? `<b class="basec">Cadastro feito · não validado no BI</b> · base: <a href="#" data-act="pdv-detail" data-cod="${esc(u.cli.id)}">${esc(u.cli.id)}</a> em ${esc(u.cli.dataCadastro)}${u.baseComp ? ` · <b class="okc">comprou ${esc(String(u.cli.ultimaCompra).slice(0, 5))} (base)</b>` : ' · ainda sem compra'}`
            : '<b class="warnc">RN disse que cadastrou · validar documento</b>'}${vc.tel ? ` · 📞 <a href="tel:${esc(vc.tel.replace(/\D/g, ''))}">${esc(vc.tel)}</a>` : ''}</small></div>
        <div class="pacoes">
          <label><input type="checkbox" data-prc="${esc(u.key)}" data-campo="visita" ${visita ? 'checked' : ''}><span>Visita${n.visitaEm ? ' ' + fmtBR(n.visitaEm) : ''}</span></label>
          <label><input type="checkbox" data-prc="${esc(u.key)}" data-campo="pedido" ${pedido ? 'checked' : ''} ${pedidoBI ? 'disabled' : ''}><span>Pedido entregue${pedidoBI ? ' (BI)' : n.pedidoEm ? ' ' + fmtBR(n.pedidoEm) : ''}</span></label>
          ${!u.cad && (u.base || u.validar) ? '<span class="pst validar" title="O KPI só conta depois que o BI valida o cadastro (documento certo na tarefa)">não validado no BI</span>' : ''}
        </div></div>`).join('')}
      <span class="hint">Só conta no KPI com cadastro efetivo e 1ª compra entregue no trimestre. "Pedido entregue" marca sozinho quando o BI trouxer o comprador.</span>
    </section>` : '';

  return `${cadCard}<section class="card kpi12">
      <header><h3>🎯 KPI 12 · Conversão Prospect</h3>
        <span class="tri-nav"><button class="icon sm" data-act="prosp-tri" data-d="-3" aria-label="Trimestre anterior">‹</button><b>${T.nome}</b><button class="icon sm" data-act="prosp-tri" data-d="3" aria-label="Próximo trimestre">›</button></span></header>
      <div class="k12">
        <div class="k12-big"><b class="${real * 100 >= meta ? 'okc' : 'late'}">${(real * 100).toFixed(1).replace('.', ',')}%</b><span>${comp} comprador(es) ÷ ${nU} prospects únicos planejados</span>
          <small>Meta ${meta}% · atingimento ${Math.round(ating * 100)}%${precisa ? ` · faltam <b>${precisa}</b> comprador(es)` : ' · meta batida ✓'}</small></div>
        <div class="funil">${barra(nU, 'Planejados')}${barra(resp, 'Respondidos')}${barra(cad, 'Cadastro efetivo')}${barra(comp, 'Compradores')}
          ${U.filter((u) => u.base).length ? `<small class="hint">+ ${U.filter((u) => u.base).length} cadastro(s) feito(s) na base, não validado(s) no BI${U.filter((u) => u.baseComp).length ? ` (${U.filter((u) => u.baseComp).length} já com compra)` : ''}</small>` : ''}</div>
      </div>
      ${U.filter((u) => u.base).length ? `<div class="banner info">🔎 ${U.filter((u) => u.base).length} prospect(s) com cadastro feito na base de clientes, mas ainda não validado no BI: ${esc(U.filter((u) => u.base).map((u) => `${u.nome} (${u.cli.id})`).join(', '))}. Confira se o documento da tarefa bate com o cadastro.</div>` : ''}
      ${U.filter((u) => u.validar && !u.cad && !u.base).length ? `<div class="banner">⚠️ ${U.filter((u) => u.validar && !u.cad && !u.base).length} prospect(s) que o RN disse ter cadastrado mas não aparecem nem no BI nem na base: ${esc(U.filter((u) => u.validar && !u.cad && !u.base).map((u) => u.nome).join(', '))}. Confira o cadastro e o documento (CNPJ/CPF) na tarefa.</div>` : ''}
      <span class="hint">Conta só prospect cadastrado (documento certo na tarefa) com 1ª compra entregue no trimestre. Base: ${esc(P.arquivo)} · importada ${new Date(P.em).toLocaleDateString('pt-BR')}.</span>
    </section>

    <section class="card">
      <div class="prod-head">
        <button class="icon sm" data-act="prosp-dia" data-d="${ant || ''}" ${ant ? '' : 'disabled'} aria-label="Dia anterior com prospect">‹</button>
        <b class="prod-mes">${dia === today() ? '📍 Hoje, ' : ''}${DIAS[dow(dia)]} ${fmtBR(dia)} · ${doDia.length} prospect(s)</b>
        <button class="icon sm" data-act="prosp-dia" data-d="${prox[0] || ''}" ${prox[0] ? '' : 'disabled'} aria-label="Próximo dia com prospect">›</button>
      </div>
      <div class="chips pdias">${dia !== today() ? `<button class="sm" data-act="prosp-dia" data-d="${today()}">Hoje (${prospNoDia(today())})</button>` : ''}${prox.map((d) => `<button class="sm" data-act="prosp-dia" data-d="${d}">${DIAS[dow(d)]} ${fmtBR(d)} (${prospNoDia(d)})</button>`).join('')}</div>
      ${doDia.length ? `<div class="plist">${doDia.map(card).join('')}</div>` : '<span class="hint">Nenhum prospect planejado neste dia.</span>'}
    </section>

    <section class="card">
      <header><h3>Por RN · ${T.nome}</h3></header>
      <div class="tbl"><table class="cob cli"><thead><tr><th>RN</th><th>Prospects</th><th>Visitas</th><th>Resp.</th><th>Cadastr.</th><th>Compr.</th><th>Sem resp.</th></tr></thead>
      <tbody>${linhasRN.map((x) => `<tr><td>${esc(x.nm)}</td><td><b>${x.unicos}</b></td><td>${x.visitas}</td><td>${x.resp}</td><td>${x.cad}</td><td><b class="${x.comp ? 'okc' : ''}">${x.comp}</b></td><td class="${x.semresp ? 'late' : ''}">${x.semresp}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td><b>${nU}</b></td><td>${LT.length}</td><td>${resp}</td><td>${cad}</td><td><b>${comp}</b></td><td>${linhasRN.reduce((n, x) => n + x.semresp, 0)}</td></tr></tbody></table></div>
      <span class="hint">Cada visita conta para o RN que a recebeu; o total de prospects é único (um prospect pode ter caído para mais de um RN). "Sem resp." = visitas já passadas sem a tarefa (formulário) respondida.</span>
    </section>

    <details class="card"><summary><b>Todos os prospects do ${T.nome} (${nU})</b></summary>
      <div class="list">${U.sort((a, b) => (b.comp - a.comp) || (b.cad - a.cad) || (b.resp - a.resp) || a.nome.localeCompare(b.nome)).map((u) => { const ult = u.visitas.sort((a, b) => b.data.localeCompare(a.data))[0], [cls, txt] = stProsp(ult);
        return `<div class="item"><span class="main"><b>${esc(u.nome)}</b><small>${esc(rnDoSetorNum(u.setor)?.nome || 'Setor ' + u.setor)} · ${u.visitas.length} tentativa(s) · última ${fmtBR(ult.data)}${ult.resposta ? ' · ' + esc(ult.resposta) : ''}</small></span><span class="pst ${u.comp ? 'comprador' : u.cad ? 'cadastrado' : u.base ? 'base' : u.validar ? 'validar' : cls}">${u.comp ? 'Comprou ✓' : u.cad ? 'Cadastro efetivo' : u.base ? (u.baseComp ? 'Comprou · não validado no BI' : 'Cadastro feito · não validado no BI') : u.validar ? 'Validar documento' : txt}</span></div>`; }).join('')}</div>
    </details>
    <div><button data-act="prosp-import">Atualizar prospects (.xlsx)</button>${input}</div>`;
}

/* =========================================================================
   SPO — KPI 14 Coolers Conectados (Sensify)
   Base: relatório de comodatos → freezers emitidos desde a data de corte, ainda no PDV.
   Conexão mensal marcada por cooler (o que o BI de Instalação mostra como "Sensify").
   ========================================================================= */
const COMOD_COLS = { cliente: 'cliente', nome: 'nome / razao', setor: 'codigo setor', rota: 'rota', nro: 'nro comodato', emissao: 'data emissao',
  recolha: 'data recolha', operacao: 'data operacao', produto: 'codigo produto', descricao: 'descricao', serie: 'nro serie mercadoria', saldo: 'saldo',
  tipo: 'tipo material', statusCli: 'status cliente', fabricacao: 'data fabricacao', auditoria: 'status auditoria' };
const ehFreezer = (desc) => /REFRIG|COOLER|FREEZER|CERVEJEIRA|PC RET|EXPOSITOR/i.test(desc) && !/CAIXA TERMICA|MESA|GARRAFEIRA|GFA /i.test(desc);

async function importComodatos(file) {
  const b = await file.arrayBuffer(); let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
  const first = t.slice(0, t.indexOf('\n'));
  const rows = parseCSV(t, first.split(';').length >= first.split(',').length ? ';' : ',');
  const head = rows.shift().map((h) => norm(h));
  const ix = Object.fromEntries(Object.entries(COMOD_COLS).map(([k, h]) => [k, head.indexOf(h)]));
  if (ix.nro < 0 || ix.descricao < 0 || ix.cliente < 0) { alert('Arquivo não reconhecido: não achei "Nro Comodato", "Cliente" e "Descricao". Use o relatório de comodatos do sistema.'); return; }
  const g = (r, k) => (ix[k] >= 0 ? String(r[ix[k]] ?? '').trim() : '');
  const d0 = (s) => (/^00\/00\/0000$/.test(s) ? '' : brToIso(s));
  const todos = rows.filter((r) => r.length > 5 && g(r, 'nro')).map((r) => ({
    id: g(r, 'nro'), cliente: normCod(g(r, 'cliente')), nome: g(r, 'nome'), setor: g(r, 'setor'), rota: g(r, 'rota'), emissao: d0(g(r, 'emissao')),
    recolha: d0(g(r, 'recolha')) || d0(g(r, 'operacao')), produto: g(r, 'produto'), descricao: g(r, 'descricao').replace(/,+\s*$/, '').replace(/,{2,}/g, ','),
    serie: g(r, 'serie'), saldo: Number(g(r, 'saldo').replace(',', '.')) || 0, tipo: g(r, 'tipo'), statusCli: g(r, 'statusCli'), fabricacao: d0(g(r, 'fabricacao')), auditoria: g(r, 'auditoria') }));
  const fr = todos.filter((c) => ehFreezer(c.descricao));
  if (!fr.length) { alert('Nenhum refrigerador/freezer encontrado no arquivo.'); return; }
  const desde = cfg().conectDesde || '2025-09-01';
  const noCorte = fr.filter((c) => c.emissao >= desde), noPdv = noCorte.filter((c) => c.saldo < 0 && !c.recolha);
  if (!confirm(`Comodatos: ${todos.length} no arquivo, ${fr.length} refrigeradores/freezers.\nEmitidos desde ${fmtBR(desde)}/${desde.slice(2, 4)}: ${noCorte.length} (${noPdv.length} ainda no PDV).\n\nImportar? Substitui a lista anterior; as marcações de conexão continuam.`)) return;
  S.config.comodatos = { em: new Date().toISOString(), arquivo: file.name, lista: fr };
  await saveConfig();
  if (typeof agendarSync === 'function') agendarSync(500);
  render(); toast(`${fr.length} freezers em comodato importados`);
}

const mesesTri = (T) => [0, 1, 2].map((i) => { const x = new Date(+T.de.slice(0, 4), +T.de.slice(5, 7) - 1 + i, 1); return { k: iso(x).slice(0, 7), ini: iso(x), fim: iso(new Date(x.getFullYear(), x.getMonth() + 1, 0)), n: x.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') }; });
const segOff = (cli) => /^AS\b/i.test(String(cliente(cli)?.segmento || '').trim());

/* ---- Planificador do BI de Instalação (base oficial do KPI 14) ---- */
async function importPlanCoolers(file) {
  let rows;
  try {
    if (/\.csv$/i.test(file.name)) {
      const b = await file.arrayBuffer(); let t;
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
      const first = t.slice(0, t.indexOf('\n'));
      rows = parseCSV(t, first.split(';').length >= first.split(',').length ? ';' : ',');
    } else rows = await lerXlsx(file);
  } catch (e) { alert(`Não consegui ler "${file.name}": ${e.message}`); return; }
  const hi = rows.findIndex((r) => r.some((c) => norm(c) === 'equipamento de conectividade'));
  if (hi < 0) { alert('Arquivo não reconhecido: não achei a coluna "Equipamento de Conectividade". Use o Planificador do BI de Instalação com o filtro Conectividade – Tipo = Sim.'); return; }
  const head = rows[hi].map((h) => norm(h));
  const at = (h) => head.indexOf(h), ult = (h) => head.lastIndexOf(h);
  const ix = { catPdv: at('categoria'), pdv: at('pdv'), nome: at('nome fantasia'), prox: at('proxima visita'), setor: at('cod setor'), rn: at('cod rn'),
    inst: at('data instalacao'), recolha: at('data recolha'), catEquip: ult('categoria'), marca: at('marca'), id: at('id do equipamento interno'),
    equip: at('equipamento'), temConect: at('equipamento de conectividade'), conexao: at('conexao'), ultima: at('ultima conexao'), etiqueta: at('etiqueta'), rg: at('rg'), novo: at('equipamento novo') };
  const g = (r, k) => (ix[k] >= 0 ? r[ix[k]] ?? '' : '');
  const lista = [];
  for (const r of rows.slice(hi + 1)) {
    const pdv = normCod(String(g(r, 'pdv')).trim()), id = String(g(r, 'id')).trim() || String(g(r, 'etiqueta')).trim();
    if (!pdv || !id || !/^\d/.test(pdv)) continue; // ignora "Filtros aplicados" e linhas vazias
    lista.push({ id, pdv, nome: String(g(r, 'nome')).trim(), catPdv: String(g(r, 'catPdv')).trim(), prox: dataPlanilha(g(r, 'prox')), setor: String(g(r, 'setor')).trim(),
      inst: dataPlanilha(g(r, 'inst')), recolha: dataPlanilha(g(r, 'recolha')), catEquip: String(g(r, 'catEquip')).trim(), marca: String(g(r, 'marca')).trim(),
      equip: String(g(r, 'equip')).trim(), temConect: norm(g(r, 'temConect')) === 'sim', conexao: String(g(r, 'conexao')).trim(), ultima: dataPlanilha(g(r, 'ultima')),
      etiqueta: String(g(r, 'etiqueta')).trim(), rg: String(g(r, 'rg')).trim() });
  }
  if (!lista.length) { alert('Nenhum equipamento encontrado no arquivo.'); return; }
  const anos = [...new Set(lista.map((c) => c.inst.slice(0, 4)).filter(Boolean))].sort();
  if (!confirm(`Planificador de coolers: ${lista.length} equipamento(s) com conectividade, instalados em ${anos.join(', ')}.\n${lista.filter((c) => /sensify/i.test(c.conexao)).length} já conectaram (Sensify).\n\nImportar como base oficial do KPI 14? Substitui o planificador anterior.`)) return;
  S.config.planCoolers = { em: new Date().toISOString(), arquivo: file.name, lista };
  await saveConfig();
  if (typeof agendarSync === 'function') agendarSync(500);
  render(); toast(`${lista.length} cooler(s) conectados importados do BI`);
}

/* Lista única de coolers para o KPI: planificador do BI (oficial) ou, sem ele, comodatos desde a data de corte */
function coolersKPI() {
  const P = S.config.planCoolers, C = S.config.comodatos;
  const comodPorSerie = (et) => { const e = String(et || '').replace(/\D/g, ''); return e && C ? C.lista.find((c) => { const s = String(c.serie || '').replace(/\D/g, '').replace(/^0+/, ''); return s.length >= 4 && (e === String(c.serie).replace(/\D/g, '') || e.endsWith(s)); }) : null; };
  if (P?.lista?.length) {
    // próxima visita do export pode já ter passado: avança semana a semana (periodicidade semanal)
    const proxReal = (d) => { if (!d) return ''; let x = d; while (x < today()) x = addDays(x, 7); return x; };
    return { fonte: 'bi', lista: P.lista.map((x) => { const cm = comodPorSerie(x.etiqueta), prox = proxReal(x.prox);
      return { id: x.id, cliente: x.pdv, nome: x.nome, setor: x.setor.padStart(5, '0'), dia: prox ? DIA_VDE[dow(prox)] : '', prox, descricao: x.equip, serie: x.etiqueta, ref: cm ? `comodato ${cm.id}` : '',
        inst: x.inst, recolha: x.recolha, off: false, ultima: x.ultima, conexao: x.conexao, catPdv: x.catPdv, catEquip: x.catEquip, statusCli: '' }; }) };
  }
  if (!C?.lista?.length) return { fonte: '', lista: [] };
  const desde = cfg().conectDesde || '2025-09-01';
  return { fonte: 'comod', lista: C.lista.filter((c) => c.emissao >= desde && (c.saldo < 0 || c.recolha)).map((c) => ({ id: c.id, cliente: c.cliente, nome: c.nome, setor: c.setor,
    dia: (c.rota || '').toUpperCase().slice(0, 3), prox: '', descricao: c.descricao, serie: c.serie, ref: `comodato ${c.id}`, inst: c.emissao, recolha: c.recolha,
    off: segOff(c.cliente), ultima: '', conexao: '', statusCli: c.statusCli })) };
}
/* cooler conta no mês se já estava instalado até o fim do mês e não foi recolhido antes do início */
const instaladoNoMes = (c, m) => c.inst && c.inst <= m.fim && (!c.recolha || c.recolha >= m.ini);
/* conectou no mês: última conexão do BI dentro do mês, ou marcado por você */
const conectou = (c, mk) => (c.ultima && c.ultima.startsWith(mk)) || !!S.notas.find((n) => n.id === `cx|${c.id}|${mk}`)?.ok;
const conectouBI = (c, mk) => !!(c.ultima && c.ultima.startsWith(mk));

function viewConect() {
  const K = coolersKPI();
  const input = '<input type="file" id="comodfile" accept=".csv" hidden><input type="file" id="planfile" accept=".xlsx,.csv" hidden>';
  if (!K.lista.length) return `<section class="card"><header><h3>📶 KPI 14 · Coolers Conectados</h3></header>
      <span class="hint">Importe o <b>Planificador do BI de Instalação</b> (filtros: Operação, Conectividade – Tipo = Sim, Categoria PDV = ON Trade e Vizinhança). Sem ele, dá para usar o relatório de comodatos como aproximação.</span>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="primary" data-act="plan-import">Importar planificador (.xlsx)</button><button data-act="comod-import">Importar comodatos (.csv)</button></div>${input}</section>`;
  const bi = K.fonte === 'bi';
  const T = triDe(ui.cxTri || today()), M = mesesTri(T);
  const mesAtual = M.find((m) => m.k === (ui.cxMes || today().slice(0, 7))) || M.find((m) => m.k === today().slice(0, 7)) || M[M.length - 1];
  const incluirOff = !!ui.cxOff;
  const elegivel = (c) => incluirOff || !c.off;
  const meta = Number(cfg().metaConect) || 60;
  const porMes = M.map((m) => { const base = K.lista.filter((c) => instaladoNoMes(c, m) && elegivel(c)); const ok = base.filter((c) => conectou(c, m.k)).length; return { ...m, base: base.length, ok }; });
  const totBase = porMes.reduce((n, m) => n + m.base, 0), totOk = porMes.reduce((n, m) => n + m.ok, 0);
  const pm = porMes.find((m) => m.k === mesAtual.k);
  const realMes = pm.base ? pm.ok / pm.base : 0, faltam = Math.max(0, Math.ceil((meta / 100) * pm.base) - pm.ok);
  const hojeDia = DIA_VDE[dow(today())];
  const visitaHoje = (c) => (c.prox ? c.prox === today() : c.dia === hojeDia);
  const lista0 = K.lista.filter((c) => instaladoNoMes(c, mesAtual));
  const grupoC = (c) => { const rn = rnDoSetor(c.setor) || rnDoSetorNum(c.setor); return rn ? { key: rn.id, nome: rn.nome } : { key: 'set:' + c.setor, nome: 'Sem RN' }; };
  const grp = {};
  for (const c of lista0.filter(elegivel)) { const gk = grupoC(c), x = grp[gk.key] = grp[gk.key] || { ...gk, setor: c.setor, base: 0, ok: 0 }; x.base++; if (conectou(c, mesAtual.k)) x.ok++; }
  const linhas = Object.values(grp).sort((a, b) => a.key.startsWith('set:') - b.key.startsWith('set:') || a.nome.localeCompare(b.nome) || a.setor.localeCompare(b.setor));
  const fRN = ui.cxRN && grp[ui.cxRN] ? ui.cxRN : '', fDia = ui.cxDia === 'hoje' ? hojeDia : ui.cxDia || '', so = ui.cxSo || '';
  const q = norm(ui.cxBusca);
  const lista = lista0.filter((c) => (!fRN || grupoC(c).key === fRN) && (!fDia || c.dia === fDia) && (!so || (so === 'pend' ? !conectou(c, mesAtual.k) : conectou(c, mesAtual.k)))
    && (!q || norm(`${c.cliente} ${c.nome} ${nomeCli(cliente(c.cliente))} ${c.serie} ${c.id} ${c.ref}`).includes(q)))
    .sort((a, b) => conectou(a, mesAtual.k) - conectou(b, mesAtual.k) || visitaHoje(b) - visitaHoje(a) || (a.prox || '9').localeCompare(b.prox || '9') || a.setor.localeCompare(b.setor) || a.nome.localeCompare(b.nome));
  const pct = (a, b) => (b ? (a / b * 100).toFixed(0) + '%' : '—');
  // comodatos de freezer desde a data de corte que não aparecem no planificador
  let foraBI = [];
  if (bi && S.config.comodatos) {
    const desde = cfg().conectDesde || '2025-09-01', ets = K.lista.map((c) => String(c.serie).replace(/\D/g, ''));
    foraBI = S.config.comodatos.lista.filter((c) => c.emissao >= desde && c.saldo < 0 && !c.recolha && !ets.some((e) => { const s = String(c.serie || '').replace(/\D/g, '').replace(/^0+/, ''); return s.length >= 4 && (e === String(c.serie).replace(/\D/g, '') || e.endsWith(s)); }));
  }
  // dia de visita do comodato: rota do relatório, ou o dia do VDE na base de clientes
  const diaComod = (c) => { const r = String(c.rota || '').toUpperCase().slice(0, 3); return r ? [r] : (cliente(c.cliente)?.diaVisita || '').split('/').filter(Boolean); };
  const foraLista = foraBI.filter((c) => (!fDia || diaComod(c).includes(fDia)) && (!fRN || grupoC(c).key === fRN))
    .sort((a, b) => diaComod(b).includes(hojeDia) - diaComod(a).includes(hojeDia) || a.setor.localeCompare(b.setor) || b.emissao.localeCompare(a.emissao));

  const item = (c) => {
    const cli = cliente(c.cliente), hj = visitaHoje(c), ok = conectou(c, mesAtual.k), okBI = conectouBI(c, mesAtual.k);
    return `<div class="prosp cx ${ok ? 'comprador' : hj ? 'aguardando' : ''}">
      <div class="pl1"><b>${esc(nomeCli(cli) || c.nome)}</b>${c.off ? '<span class="pst">AS · fora da meta</span>' : ''}${ok ? `<span class="pst comprador">Conectado ${mesAtual.n}${okBI ? ' (BI)' : ''}</span>` : ''}</div>
      <small><a href="#" data-act="pdv-detail" data-cod="${esc(c.cliente)}">${esc(c.cliente)}</a> · ${esc(grupoC(c).nome)} (setor ${esc(c.setor)})${c.prox ? ` · próx. visita ${c.prox === today() ? '<b class="okc">hoje</b>' : fmtBR(c.prox)}` : c.dia ? ` · rota ${c.dia}${hj ? ' · <b class="okc">visita hoje</b>' : ''}` : ''}${c.catPdv ? ' · ' + esc(c.catPdv) : ''}${c.statusCli && c.statusCli !== 'ATIVO' ? ` · <b class="late">${esc(c.statusCli)}</b>` : ''}</small>
      <small>❄️ ${esc(c.descricao)}${c.catEquip ? ' · ' + esc(c.catEquip) : ''} · ${bi ? 'etiqueta' : 'série'} ${esc(c.serie || '—')}${c.ref ? ' · ' + esc(c.ref) : ''} · instalado ${fmtBR(c.inst)}/${c.inst.slice(2, 4)}${c.recolha ? ` · <b class="late">recolhido ${fmtBR(c.recolha)}</b>` : ''}</small>
      ${bi ? `<small>📶 ${c.ultima ? `última conexão <b>${fmtBR(c.ultima)}/${c.ultima.slice(2, 4)}</b>` : '<b class="late">nunca conectou</b>'}${c.conexao ? ' · ' + esc(c.conexao) : ''}</small>` : ''}
      <div class="pacoes">${M.map((m) => instaladoNoMes(c, m) ? (conectouBI(c, m.k) ? `<label><input type="checkbox" checked disabled><span>Conectou ${m.n} (BI)</span></label>` : `<label><input type="checkbox" data-cx="${esc(c.id)}" data-mes="${m.k}" ${conectou(c, m.k) ? 'checked' : ''}><span>Conectou ${m.n}</span></label>`) : '').join('')}
        <button type="button" class="sm ghost" data-act="cx-nao" data-id="${esc(c.id)}">Não conecta → pendência</button></div>
    </div>`;
  };

  return `<section class="card kpi12">
      <header><h3>📶 KPI 14 · Coolers Conectados</h3>
        <span class="tri-nav"><button class="icon sm" data-act="cx-tri" data-d="-3" aria-label="Trimestre anterior">‹</button><b>${T.nome}</b><button class="icon sm" data-act="cx-tri" data-d="3" aria-label="Próximo trimestre">›</button></span></header>
      <div class="chips">${porMes.map((m) => `<button class="sm ${m.k === mesAtual.k ? 'on' : ''}" data-act="cx-mes" data-k="${m.k}">${m.n} · ${pct(m.ok, m.base)}</button>`).join('')}</div>
      <div class="k12">
        <div class="k12-big"><b class="${realMes * 100 >= meta ? 'okc' : 'late'}">${(realMes * 100).toFixed(0)}%</b><span>${pm.ok} conectado(s) ÷ ${pm.base} cooler(s) em ${mesAtual.n}</span>
          <small>Meta ${meta}% · ${faltam ? `faltam <b>${faltam}</b> conexão(ões) no mês` : 'meta do mês batida ✓'}</small></div>
        <div class="funil">
          ${porMes.map((m) => `<div class="fun"><span class="fun-l">${m.n}</span><span class="fun-b"><i style="width:${m.base ? (m.ok / m.base) * 100 : 0}%"></i></span><b>${m.ok}/${m.base}</b></div>`).join('')}
          <small class="hint">${T.nome}: real ${pct(totOk, totBase)} (ponderado: ${totOk}/${totBase}) · meta ${meta}% (média simples)</small>
        </div>
      </div>
      ${bi ? '' : `<label style="display:flex;gap:8px;align-items:center;color:var(--text);font-size:13px"><input type="checkbox" data-cxoff ${incluirOff ? 'checked' : ''}> Incluir PDVs AS (OFF Trade) na conta</label>`}
      <span class="hint">${bi ? `Base oficial: Planificador do BI de Instalação (${esc(S.config.planCoolers.arquivo)}, importado ${new Date(S.config.planCoolers.em).toLocaleDateString('pt-BR')}). "Conectou" vem da Última conexão do BI; você pode marcar à mão o que souber antes da próxima importação.`
        : `Aproximação pelos comodatos de freezer emitidos desde ${fmtBR(cfg().conectDesde || '2025-09-01')}/${(cfg().conectDesde || '2025-09-01').slice(2, 4)}. Importe o Planificador do BI para usar a base oficial.`}</span>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="sm" data-act="plan-import">${bi ? 'Atualizar' : 'Importar'} planificador do BI</button><button class="sm ghost" data-act="comod-import">Atualizar comodatos</button></div>${input}
    </section>

    <section class="card">
      <header><h3>Por RN · ${mesAtual.n}</h3></header>
      <div class="tbl"><table class="cob cli"><thead><tr><th>RN</th><th>Coolers</th><th>Conectados</th><th>%</th><th>Faltam</th></tr></thead>
      <tbody>${linhas.map((x) => `<tr class="${fRN === x.key ? 'sel' : ''} tap" data-act="cx-rn" data-k="${esc(x.key)}"><td>${esc(x.nome)}<small class="muted"> ${esc(x.setor)}</small></td><td><b>${x.base}</b></td><td>${x.ok}</td><td class="${x.base && x.ok / x.base >= meta / 100 ? 'okc' : 'late'}">${pct(x.ok, x.base)}</td><td>${x.base - x.ok}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td><b>${pm.base}</b></td><td>${pm.ok}</td><td>${pct(pm.ok, pm.base)}</td><td>${pm.base - pm.ok}</td></tr></tbody></table></div>
    </section>

    <section class="card filtros">
      <div class="chips vdefil"><span class="hint">Mostrar:</span>${[['', 'Todos'], ['pend', 'Não conectados'], ['ok', 'Conectados']].map(([v, t]) => `<button class="sm ${so === v ? 'on' : ''}" data-act="cx-so" data-v="${v}">${t}</button>`).join('')}</div>
      <div class="chips vdefil"><span class="hint">👤 RN:</span><button class="sm ${!fRN ? 'on' : ''}" data-act="cx-rn" data-k="">Todos</button>${linhas.map((x) => `<button class="sm ${fRN === x.key ? 'on' : ''}" data-act="cx-rn" data-k="${esc(x.key)}">${esc(x.nome === 'Sem RN' ? 'Sem RN ' + x.setor : x.nome)} (${x.base - x.ok})</button>`).join('')}</div>
      <div class="chips vdefil"><span class="hint">🚚 Dia da visita:</span>${[['', 'Todos'], ['hoje', `Hoje (${DIAS[dow(today())]})`], ...['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'].map((d) => [d, d[0] + d.slice(1).toLowerCase()])].map(([v, t]) => `<button class="sm ${(ui.cxDia || '') === v ? 'on' : ''}" data-act="cx-dia" data-v="${v}">${t}</button>`).join('')}</div>
      <div class="toolbar" style="margin:0"><input class="search" type="search" placeholder="Buscar cliente, etiqueta, comodato…" value="${esc(ui.cxBusca)}" data-input="cxBusca">
        <div class="tb-actions"><button data-act="cx-csv">Exportar lista</button></div></div>
    </section>
    <h2 class="sec">Coolers · ${mesAtual.n} (${lista.length})</h2>
    ${lista.length ? `<div class="plist">${lista.map(item).join('')}</div>` : '<div class="empty">Nada por aqui.</div>'}
    ${foraBI.length ? `<details class="card" ${ui.cxForaAberto ? 'open' : ''} data-toggle="cxForaAberto"><summary><b>Freezers em comodato desde ${fmtBR(cfg().conectDesde || '2025-09-01')}/${(cfg().conectDesde || '2025-09-01').slice(2, 4)} que não estão no planificador (${foraLista.length}${foraLista.length !== foraBI.length ? ` de ${foraBI.length}` : ''})</b>${foraLista.filter((c) => diaComod(c).includes(hojeDia)).length ? ` <span class="pst aguardando">${foraLista.filter((c) => diaComod(c).includes(hojeDia)).length} com visita hoje</span>` : ''}</summary>
      <span class="hint">Não aparecem no BI como equipamento com conectividade (ou o export filtrou o ano). Vale confirmar se têm controlador Sensify. Os filtros de RN e dia da visita acima valem aqui também.</span>
      <div class="list">${foraLista.map((c) => { const dias = diaComod(c), hj = dias.includes(hojeDia);
        return `<button class="item" data-act="pdv-detail" data-cod="${esc(c.cliente)}"><span class="main"><b>${esc(nomeCli(cliente(c.cliente)) || c.nome)}</b><small>${esc(c.cliente)} · ${esc(grupoC(c).nome)} (setor ${esc(c.setor)}) · ${esc(c.descricao)} · série ${esc(c.serie || '—')} · emitido ${fmtBR(c.emissao)}/${c.emissao.slice(2, 4)}</small>
          ${dias.length ? `<small class="vde ${hj ? 'junto' : ''}">🚚 rota ${esc(dias.join('/'))}${hj ? ' · visita hoje' : ''}</small>` : ''}</span></button>`; }).join('') || '<span class="hint">Nenhum com esses filtros.</span>'}</div></details>` : ''}`;
}

async function exportConectCSV() {
  const K = coolersKPI(); if (!K.lista.length) return;
  const T = triDe(ui.cxTri || today()), M = mesesTri(T);
  const rows = [['ID / Comodato', 'Cód. Cliente', 'Cliente', 'Setor', 'RN', 'Próx. visita / rota', 'Equipamento', 'Etiqueta / série', 'Instalação', 'Última conexão', ...M.map((m) => `Conectou ${m.n}`)]];
  for (const c of K.lista.filter((c) => M.some((m) => instaladoNoMes(c, m)))) {
    const cli = cliente(c.cliente);
    rows.push([c.id, c.cliente, nomeCli(cli) || c.nome, c.setor, (rnDoSetor(c.setor) || rnDoSetorNum(c.setor))?.nome || '', c.prox ? brDate(c.prox) : c.dia, c.descricao, c.serie, brDate(c.inst), brDate(c.ultima), ...M.map((m) => (instaladoNoMes(c, m) ? (conectou(c, m.k) ? 'Sim' : 'Não') : '—'))]);
  }
  await shareOrDownload(csvBlob(rows), `coolers-conectados_${T.de.slice(0, 7)}_tri.csv`);
}

/* =========================================================================
   SPO — KPI 3 Novos Cadastros Visitados
   OK = 1ª ou 2ª visita planejada efetiva até o 15º dia após o cadastro.
   Base: Planificador do BI Novos Cadastros.
   ========================================================================= */
async function importPlanCad(file) {
  let rows;
  try {
    if (/\.csv$/i.test(file.name)) {
      const b = await file.arrayBuffer(); let t;
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
      const first = t.slice(0, t.indexOf('\n'));
      rows = parseCSV(t, first.split(';').length >= first.split(',').length ? ';' : ',');
    } else rows = await lerXlsx(file);
  } catch (e) { alert(`Não consegui ler "${file.name}": ${e.message}`); return; }
  const hi = rows.findIndex((r) => r.some((c) => norm(c) === 'primeira visita planejada'));
  if (hi < 0) { alert('Arquivo não reconhecido: não achei "Primeira Visita Planejada". Use o Planificador do BI Novos Cadastros.'); return; }
  const head = rows[hi].map((h) => norm(h)), at = (h) => head.indexOf(h);
  const ix = { pdv: at('cod pdv'), status: at('status pdv'), rn: at('cod rn'), nome: at('nome fantasia'), tel: at('telefone'), freq: at('frequencia de visita'), per: at('periodicidade'),
    cidade: at('cidade'), end: at('endereco'), compl: at('complemento'), doc: at('documento'), seg: at('segmentacao'), cad: at('data de cadastro'), dias: at('dias de vida'),
    compra: at('data primeira compra'), pl1: at('primeira visita planejada'), ef1: at('primeira visita efetiva'), pl2: at('segunda visita planejada'), ef2: at('segunda visita efetiva'),
    ok: at('novo cadastro visitado ok'), prox: at('data proxima visita'), origem: at('origem do cadastro'), bonif: at('bonificacao'), vis: at('total de visitas'), visEf: at('total de visitas efetivas') };
  const g = (r, k) => (ix[k] >= 0 ? r[ix[k]] ?? '' : '');
  const lista = [];
  for (const r of rows.slice(hi + 1)) {
    const pdv = normCod(String(g(r, 'pdv')).trim()), cad = dataPlanilha(g(r, 'cad'));
    if (!pdv || !cad || !/^\d/.test(pdv)) continue;
    const prox = dataPlanilha(g(r, 'prox'));
    lista.push({ pdv, nome: String(g(r, 'nome')).trim(), status: String(g(r, 'status')).trim(), rn: String(g(r, 'rn')).trim(), tel: String(g(r, 'tel')).trim(),
      freq: String(g(r, 'freq')).trim(), per: String(g(r, 'per')).trim(), cidade: String(g(r, 'cidade')).trim(), end: String(g(r, 'end')).trim(), compl: String(g(r, 'compl')).trim(),
      doc: String(g(r, 'doc')).trim(), seg: String(g(r, 'seg')).trim(), cad, compra: dataPlanilha(g(r, 'compra')),
      pl1: dataPlanilha(g(r, 'pl1')), ef1: dataPlanilha(g(r, 'ef1')), pl2: dataPlanilha(g(r, 'pl2')), ef2: dataPlanilha(g(r, 'ef2')),
      okBI: Number(g(r, 'ok')) === 1, prox: prox && prox > '2025-06-01' ? prox : '', origem: String(g(r, 'origem')).trim(), bonif: String(g(r, 'bonif')).trim(),
      vis: Number(g(r, 'vis')) || 0, visEf: Number(g(r, 'visEf')) || 0 });
  }
  if (!lista.length) { alert('Nenhum cadastro encontrado no arquivo.'); return; }
  const filtroCompr = rows.slice(-3).some((r) => /compradores\s*[=é]\s*0|compradores é 0/i.test(String(r[0] || '')));
  if (!confirm(`Planificador de novos cadastros: ${lista.length} PDV(s).\n${lista.filter((x) => x.okBI).length} com "Novo Cadastro Visitado OK".${filtroCompr ? '\n\n⚠️ O export veio com o filtro "compradores = 0" (só quem ainda não comprou). O KPI considera todos os cadastros do mês.' : ''}\n\nImportar? Substitui o planificador anterior; suas marcações continuam.`)) return;
  S.config.planCad = { em: new Date().toISOString(), arquivo: file.name, lista, filtroCompr };
  await saveConfig();
  if (typeof agendarSync === 'function') agendarSync(500);
  render(); toast(`${lista.length} novos cadastros importados`);
}

const semSetor = (x) => !x.rn || x.rn === '0' || x.rn === '-1';
const prazoNC = (x) => addDays(x.cad, 15); // 15º dia após o cadastro
/* situação de cada novo cadastro pela regra do KPI */
function stNC(x) {
  const lim = prazoNC(x);
  const ef = [x.ef1, x.ef2].filter(Boolean).sort()[0] || '';
  if (x.okBI) return { k: 'ok', t: 'Visitado OK', m: `visita efetiva ${fmtBR(ef || x.ef1 || x.ef2)} (até o 15º dia)` };
  // visita planejada futura (dentro ou fora do prazo)
  const futuras = [!x.ef1 && x.pl1, !x.ef2 && x.pl2, x.prox].filter((d) => d && d >= today()).sort();
  const proxPlan = futuras[0] || '';
  if (lim >= today()) {
    const falta = diasEntre(today(), lim);
    if (semSetor(x)) return { k: 'setor', t: 'Sem setor de RN', m: `alocar setor e visitar até ${fmtBR(lim)}`, falta, proxPlan };
    if (!proxPlan) return { k: 'semplan', t: 'Sem visita planejada', m: `planejar visita até ${fmtBR(lim)}`, falta, proxPlan };
    if (proxPlan > lim) return { k: 'fora', t: 'Visita após o prazo', m: `planejada ${fmtBR(proxPlan)}, prazo ${fmtBR(lim)}`, falta, proxPlan };
    return { k: 'janela', t: proxPlan === today() ? 'Visita hoje' : 'Visita planejada', m: `visita ${proxPlan === today() ? 'hoje' : fmtBR(proxPlan)} · prazo ${fmtBR(lim)}`, falta, proxPlan };
  }
  // prazo vencido e sem OK: motivo
  if (semSetor(x)) return { k: 'nok', t: 'NOK', m: 'PDV sem setor de RN (sem visita planejada)' };
  if (!x.pl1 && !x.pl2) return { k: 'nok', t: 'NOK', m: 'sem visita planejada' };
  if ((x.pl1 || x.pl2) > lim && (!x.pl1 || x.pl1 > lim)) return { k: 'nok', t: 'NOK', m: `1ª visita planejada após o 15º dia (${fmtBR(x.pl1 || x.pl2)})` };
  if (ef && ef > lim) return { k: 'nok', t: 'NOK', m: `visita efetiva após o 15º dia (${fmtBR(ef)})` };
  return { k: 'nok', t: 'NOK', m: 'visita planejada não efetivada' };
}

function viewNCV() {
  const P = S.config.planCad;
  const input = '<input type="file" id="ncfile" accept=".xlsx,.csv" hidden>';
  if (!P?.lista?.length) return `<section class="card"><header><h3>🆕 KPI 3 · Novos Cadastros Visitados</h3></header>
      <span class="hint">Importe o <b>Planificador do BI Novos Cadastros</b> (Sales Lab → Novos Cadastros → aba Planificador), com Data de Cadastro, 1ª/2ª Visita Planejada/Efetiva e "Novo Cadastro Visitado OK".</span>
      <button class="primary" data-act="nc-import" style="justify-self:start">Importar planificador (.xlsx)</button>${input}</section>`;
  // até o dia 15 a safra do mês anterior ainda está aberta (o KPI fecha no dia 15 do mês seguinte)
  const mesPadrao = Number(today().slice(8)) <= 15 ? addDays(today().slice(0, 8) + '01', -1).slice(0, 7) : today().slice(0, 7);
  const L = P.lista, T = triDe(ui.ncTri || (ui.ncMes ? ui.ncMes + '-01' : mesPadrao + '-01')), M = mesesTri(T), meta = Number(cfg().metaNCV) || 70;
  const mesAtual = M.find((m) => m.k === (ui.ncMes || mesPadrao)) || M.find((m) => m.k === today().slice(0, 7)) || M[M.length - 1];
  const porMes = M.map((m) => { const x = L.filter((c) => c.cad.startsWith(m.k)); const ok = x.filter((c) => c.okBI).length; const proj = ok + x.filter((c) => stNC(c).k === 'janela').length; return { ...m, base: x.length, ok, proj }; });
  const tb = porMes.reduce((n, m) => n + m.base, 0), tok = porMes.reduce((n, m) => n + m.ok, 0);
  const pm = porMes.find((m) => m.k === mesAtual.k), real = pm.base ? pm.ok / pm.base : 0, faltam = Math.max(0, Math.ceil((meta / 100) * pm.base) - pm.ok);
  const pct = (a, b) => (b ? (a / b * 100).toFixed(0) + '%' : '—');
  const grupo = (x) => { if (semSetor(x)) return { key: 'semsetor', nome: 'Sem setor', setor: x.rn }; const rn = rnDoSetorNum(x.rn); return rn ? { key: rn.id, nome: rn.nome, setor: x.rn } : { key: 'set:' + x.rn, nome: `Setor ${x.rn}`, setor: x.rn }; };
  // agir agora: na janela de 15 dias e ainda sem OK
  const ordemK = { setor: 0, semplan: 1, fora: 2, janela: 3 };
  const agir = L.filter((x) => !x.okBI && prazoNC(x) >= today()).map((x) => ({ x, s: stNC(x) }))
    .sort((a, b) => a.s.falta - b.s.falta || ordemK[a.s.k] - ordemK[b.s.k]);
  // lista do mês
  const doMes = L.filter((x) => x.cad.startsWith(mesAtual.k));
  const grp = {};
  for (const x of doMes) { const gk = grupo(x), s = stNC(x), y = grp[gk.key] = grp[gk.key] || { ...gk, base: 0, ok: 0, jan: 0, nok: 0, sem: 0 }; y.base++; if (s.k === 'ok') y.ok++; else if (s.k === 'nok') y.nok++; else y.jan++; if (semSetor(x)) y.sem++; }
  const linhas = Object.values(grp).sort((a, b) => (a.key === 'semsetor') - (b.key === 'semsetor') || a.key.startsWith('set:') - b.key.startsWith('set:') || a.nome.localeCompare(b.nome));
  const fRN = ui.ncRN && grp[ui.ncRN] ? ui.ncRN : '', fSt = ui.ncSt || '';
  const lista = doMes.filter((x) => (!fRN || grupo(x).key === fRN) && (!fSt || (fSt === 'ok' ? x.okBI : fSt === 'nok' ? stNC(x).k === 'nok' : !x.okBI && stNC(x).k !== 'nok')))
    .sort((a, b) => b.cad.localeCompare(a.cad));
  const marc = (x) => S.notas.find((n) => n.id === `nc|${x.pdv}`) || {};
  const card = (x, s) => {
    const n = marc(x), gk = grupo(x);
    return `<div class="prosp ${s.k === 'ok' ? 'comprador' : s.k === 'nok' ? 'semresp' : s.k === 'janela' ? (s.proxPlan === today() ? 'aguardando' : 'cadastrado') : 'validar'}">
      <div class="pl1"><b>${esc(x.nome)}</b><span class="pst ${s.k === 'ok' ? 'comprador' : s.k === 'nok' ? 'semresp' : s.k === 'janela' ? 'cadastrado' : 'validar'}">${s.t}${s.falta != null ? ` · ${s.falta === 0 ? 'vence hoje' : `faltam ${s.falta}d`}` : ''}</span></div>
      <small><a href="#" data-act="pdv-detail" data-cod="${esc(x.pdv)}">${esc(x.pdv)}</a> · ${esc(gk.nome)}${!semSetor(x) && !gk.key.startsWith('set:') ? ` (setor ${esc(x.rn)})` : ''} · cadastro ${fmtBR(x.cad)} (${diasEntre(x.cad, today())}d) · ${esc(x.origem || '')}${x.freq && x.freq !== 'Indefinido' ? ' · visita ' + esc(x.freq.replace(/\/$/, '')) : ''}</small>
      <small>👉 ${esc(s.m)}</small>
      <small>1ª plan. ${x.pl1 ? fmtBR(x.pl1) : '—'} / efet. ${x.ef1 ? fmtBR(x.ef1) : '—'} · 2ª plan. ${x.pl2 ? fmtBR(x.pl2) : '—'} / efet. ${x.ef2 ? fmtBR(x.ef2) : '—'}${x.prox ? ' · próx. ' + fmtBR(x.prox) : ''}</small>
      <small>📍 ${esc([x.end, x.compl, x.cidade].filter(Boolean).join(' · '))}${x.tel && !/^43900000000$/.test(x.tel) ? ` · 📞 <a href="tel:${esc(x.tel.replace(/\D/g, ''))}">${esc(x.tel)}</a>` : ''}</small>
      <div class="pacoes">${[['falei', 'Falei com o RN'], ['setor', 'Aloquei setor'], ['visitei', 'Visitei eu mesmo']].map(([c, t]) => `<label><input type="checkbox" data-nc="${esc(x.pdv)}" data-campo="${c}" ${n[c] ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
    </div>`;
  };
  const cont = (k) => agir.filter((a) => a.s.k === k).length;

  return `<section class="card kpi12">
      <header><h3>🆕 KPI 3 · Novos Cadastros Visitados</h3>
        <span class="tri-nav"><button class="icon sm" data-act="nc-tri" data-d="-3" aria-label="Trimestre anterior">‹</button><b>${T.nome}</b><button class="icon sm" data-act="nc-tri" data-d="3" aria-label="Próximo trimestre">›</button></span></header>
      <div class="chips">${porMes.map((m) => `<button class="sm ${m.k === mesAtual.k ? 'on' : ''}" data-act="nc-mes" data-k="${m.k}">${m.n} · ${pct(m.ok, m.base)}</button>`).join('')}</div>
      <div class="k12">
        <div class="k12-big"><b class="${real * 100 >= meta ? 'okc' : 'late'}">${(real * 100).toFixed(0)}%</b><span>${pm.ok} visitado(s) OK ÷ ${pm.base} cadastro(s) de ${mesAtual.n}</span>
          <small>${pm.base ? `Meta ${meta}% · ${faltam ? `faltam <b>${faltam}</b>` : 'meta batida ✓'} · projeção ${pct(pm.proj, pm.base)} (OK + visita planejada no prazo)` : `Sem cadastros em ${mesAtual.n} neste planificador`}${mesAtual.k < today().slice(0, 7) && Number(today().slice(8)) <= 15 && mesAtual.k === mesPadrao ? ` · <b>safra aberta até 15/${today().slice(5, 7)}</b>` : ''}</small></div>
        <div class="funil">
          ${porMes.map((m) => `<div class="fun"><span class="fun-l">${m.n}</span><span class="fun-b"><i style="width:${m.base ? (m.ok / m.base) * 100 : 0}%"></i></span><b>${m.ok}/${m.base}</b></div>`).join('')}
          <small class="hint">${T.nome}: real ${pct(tok, tb)} (ponderado ${tok}/${tb}) · meta ${meta}% (média simples) · fecha no dia 15 do mês seguinte</small>
        </div>
      </div>
      ${P.filtroCompr ? '<div class="banner">⚠️ Este export veio com o filtro "compradores = 0" — só PDVs que ainda não compraram. O KPI conta todos os cadastros do mês; exporte sem esse filtro para o % bater com o BI.</div>' : ''}
      <span class="hint">OK = 1ª ou 2ª visita planejada efetiva até o 15º dia após o cadastro (coluna "Novo Cadastro Visitado OK" do BI). Base: ${esc(P.arquivo)}, importado ${new Date(P.em).toLocaleDateString('pt-BR')}.</span>
      <div><button class="sm" data-act="nc-import">Atualizar planificador</button>${input}</div>
    </section>

    <section class="card">
      <header><h3>⏱️ Agir agora · dentro dos 15 dias (${agir.length})</h3></header>
      <div class="chips">${[['setor', 'sem setor de RN'], ['semplan', 'sem visita planejada'], ['fora', 'visita após o prazo'], ['janela', 'visita planejada no prazo']].map(([k, t]) => cont(k) ? `<span class="pst ${k === 'janela' ? 'cadastrado' : k === 'setor' ? 'semresp' : 'validar'}">${cont(k)} ${t}</span>` : '').join(' ')}</div>
      ${agir.length ? `<div class="plist">${agir.map((a) => card(a.x, a.s)).join('')}</div>` : '<span class="hint">Nenhum cadastro pendente dentro do prazo. 👏</span>'}
      <span class="hint">Sem setor: aloque o PDV no setor padrão do RN no Promax. Sem visita no prazo: ajuste o planejamento para cair até o 15º dia.</span>
    </section>

    <section class="card">
      <header><h3>Por RN · cadastros de ${mesAtual.n}</h3></header>
      <div class="tbl"><table class="cob cli"><thead><tr><th>RN</th><th>Cadastros</th><th>OK</th><th>%</th><th>No prazo</th><th>NOK</th></tr></thead>
      <tbody>${linhas.map((y) => `<tr class="${fRN === y.key ? 'sel' : ''} tap" data-act="nc-rn" data-k="${esc(y.key)}"><td>${esc(y.nome)}</td><td><b>${y.base}</b></td><td>${y.ok}</td><td class="${y.base && y.ok / y.base >= meta / 100 ? 'okc' : 'late'}">${pct(y.ok, y.base)}</td><td>${y.jan}</td><td class="${y.nok ? 'late' : ''}">${y.nok}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td><b>${pm.base}</b></td><td>${pm.ok}</td><td>${pct(pm.ok, pm.base)}</td><td>${linhas.reduce((n, y) => n + y.jan, 0)}</td><td>${linhas.reduce((n, y) => n + y.nok, 0)}</td></tr></tbody></table></div>
    </section>

    <section class="card filtros">
      <div class="chips vdefil"><span class="hint">Mostrar:</span>${[['', 'Todos'], ['ok', 'OK'], ['prazo', 'No prazo'], ['nok', 'NOK']].map(([v, t]) => `<button class="sm ${fSt === v ? 'on' : ''}" data-act="nc-st" data-v="${v}">${t}</button>`).join('')}</div>
      <div class="chips vdefil"><span class="hint">👤 RN:</span><button class="sm ${!fRN ? 'on' : ''}" data-act="nc-rn" data-k="">Todos</button>${linhas.map((y) => `<button class="sm ${fRN === y.key ? 'on' : ''}" data-act="nc-rn" data-k="${esc(y.key)}">${esc(y.nome)} (${y.base})</button>`).join('')}</div>
    </section>
    <h2 class="sec">Cadastros de ${mesAtual.n} (${lista.length})</h2>
    ${lista.length ? `<div class="plist">${lista.map((x) => card(x, stNC(x))).join('')}</div>` : '<div class="empty">Nada por aqui.</div>'}`;
}

/* =========================================================================
   CLIENTES — cadastros sem compra e novos cadastros (da base de clientes)
   ========================================================================= */
const brToIso = (x) => { const m = String(x || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
/* RN responsável pelo PDV: pelo setor VDE cadastrado no RN */
function rnDoSetor(setor) { return S.colaboradores.find((c) => c.tipo === 'RN' && c.setor && c.setor === setor && c.ativo !== false) || null; }
function grupoRN(c) {
  const rn = rnDoSetor(c.setor);
  return rn ? { key: rn.id, nome: rn.nome, setor: c.setor } : { key: 'set:' + (c.setor || '?'), nome: 'Sem RN', setor: c.setor || '' };
}
const visitado = (cod) => S.visitas.some((v) => v.codigo === cod);

function viewClientes() {
  const abas = (t) => `<div class="tabs" role="tablist">
      <button class="${t === 'prosp' ? 'on' : ''}" data-act="cli-tab" data-t="prosp">🎯 Prospect (KPI 12)</button>
      <button class="${t === 'cad' ? 'on' : ''}" data-act="cli-tab" data-t="cad">Cadastros</button>
      <button class="${t === 'ncv' ? 'on' : ''}" data-act="cli-tab" data-t="ncv">🆕 NC Visitados</button>
      <button class="${t === 'conect' ? 'on' : ''}" data-act="cli-tab" data-t="conect">📶 Conectividade</button>
      <button class="${t === 'tasks' ? 'on' : ''}" data-act="cli-tab" data-t="tasks">📋 Tasks</button></div>`;
  if (ui.cliTab === 'ncv') return abas('ncv') + viewNCV();
  if (ui.cliTab === 'tasks') return abas('tasks') + viewTasks();
  if (!ui.cliTab || ui.cliTab === 'prosp') return abas('prosp') + viewProspect();
  if (ui.cliTab === 'conect') return abas('conect') + viewConect();
  if (!S.clientes.length) return abas('cad') + '<div class="empty">Importe a base de clientes em Cadastros → Importações para ver esta aba.</div>';
  const temData = S.clientes.some((c) => c.dataCadastro);
  // novos cadastros: trimestre (out–nov–dez no 4º tri); sem compra: geral
  const T = triDe(ui.cliTri || today());
  const semCompra = S.clientes.filter((c) => !String(c.ultimaCompra || '').trim());
  const novos = S.clientes.filter((c) => { const d = brToIso(c.dataCadastro); return d >= T.de && d <= T.ate; });
  const comprou = (c) => !!String(c.ultimaCompra || '').trim();
  const meses = [0, 1, 2].map((i) => { const x = new Date(+T.de.slice(0, 4), +T.de.slice(5, 7) - 1 + i, 1); return { k: iso(x).slice(0, 7), n: x.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') }; });

  // contagem por RN
  const grupos = {};
  const add = (c) => { const g = grupoRN(c); return (grupos[g.key] = grupos[g.key] || { ...g, sem: 0, novos: 0, novosCompra: 0, novosVisit: 0 }); };
  for (const c of semCompra) add(c).sem++;
  for (const c of novos) { const x = add(c); x.novos++; if (comprou(c)) x.novosCompra++; if (visitado(c.id)) x.novosVisit++; }
  const linhas = Object.values(grupos).sort((a, b) => (a.key.startsWith('set:') - b.key.startsWith('set:')) || a.nome.localeCompare(b.nome) || a.setor.localeCompare(b.setor));
  const totNovosCompra = novos.filter(comprou).length, totNovosVisit = novos.filter((c) => visitado(c.id)).length;

  // lista (embaixo): qual lista + filtros por RN e por dia do VDE
  const qual = ui.cliLista === 'novos' ? 'novos' : 'sem';
  const base = qual === 'novos' ? novos : semCompra;
  const filtro = ui.cliRN && grupos[ui.cliRN] ? ui.cliRN : '';
  const diaHoje = DIA_VDE[dow(today())];
  const fv = ui.cliVde === 'hoje' ? diaHoje : ui.cliVde || '';
  const q = norm(ui.cliBusca);
  const lista = base.filter((c) => (!filtro || grupoRN(c).key === filtro) && (!fv || (c.diaVisita || '').split('/').includes(fv)) && (!q || norm(`${c.id} ${c.fantasia} ${c.razao} ${c.bairro} ${c.cidade}`).includes(q)))
    .sort((a, b) => brToIso(b.dataCadastro).localeCompare(brToIso(a.dataCadastro)) || nomeCli(a).localeCompare(nomeCli(b)));
  // RNs que aparecem na lista escolhida (para o filtro de baixo)
  const rnsLista = linhas.filter((g) => (qual === 'novos' ? g.novos : g.sem) > 0);
  const temSemRN = rnsLista.some((g) => g.key.startsWith('set:'));

  return `${abas('cad')}
    ${!temData ? '<div class="banner">Reimporte o CSV da base de clientes (Cadastros → Importações) para trazer a <b>data de cadastro</b>. Só precisa uma vez.</div>' : ''}
    <div class="kpis">
      <div class="kpi"><b>${semCompra.length}</b><span>sem compra (geral)</span><small>de ${S.clientes.length} ativos</small></div>
      <div class="kpi"><b>${novos.length}</b><span>novos cadastros · ${T.nome}</span><small>${meses.map((m) => `${m.n} ${S.clientes.filter((c) => brToIso(c.dataCadastro).startsWith(m.k)).length}`).join(' · ')}</small></div>
      <div class="kpi"><b>${totNovosCompra}</b><span>novos que já compraram</span><small>${novos.length ? pctTxt(totNovosCompra / novos.length) : '—'} dos novos</small></div>
      <div class="kpi"><b>${totNovosVisit}</b><span>novos visitados por mim</span><small>${novos.length ? pctTxt(totNovosVisit / novos.length) : '—'} dos novos</small></div>
    </div>
    <section class="card">
      <header><h3>Por RN</h3>
        <span class="tri-nav"><button class="icon sm" data-act="cli-tri" data-d="-3" aria-label="Trimestre anterior">‹</button><b>${T.nome}</b><button class="icon sm" data-act="cli-tri" data-d="3" aria-label="Próximo trimestre">›</button></span></header>
      <div class="tbl"><table class="cob cli"><thead><tr><th>RN</th><th>Sem compra<br><small>geral</small></th><th>Novos<br><small>tri</small></th><th>Novos c/ compra</th><th>Novos visitados</th></tr></thead>
      <tbody>${linhas.map((g) => `<tr class="${filtro === g.key ? 'sel' : ''} tap" data-act="cli-rn" data-k="${esc(g.key)}"><td>${esc(g.nome)}<small class="muted"> ${esc(g.setor)}</small></td><td><b>${g.sem}</b></td><td><b>${g.novos}</b></td><td>${g.novos ? g.novosCompra : '—'}</td><td>${g.novos ? g.novosVisit : '—'}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td><b>${semCompra.length}</b></td><td><b>${novos.length}</b></td><td>${totNovosCompra}</td><td>${totNovosVisit}</td></tr></tbody></table></div>
      <span class="hint">Sem compra = todos os ativos sem última compra. Novos = data de cadastro no ${T.nome} (${fmtBR(T.de)} a ${fmtBR(T.ate)}). Toque numa linha para filtrar a lista.</span>
    </section>

    <section class="card filtros">
      <div class="tabs" style="margin:0">
        <button class="${qual === 'sem' ? 'on' : ''}" data-act="cli-lista" data-v="sem">Lista: sem compra (${semCompra.length})</button>
        <button class="${qual === 'novos' ? 'on' : ''}" data-act="cli-lista" data-v="novos">Lista: novos do tri (${novos.length})</button></div>
      <div class="chips vdefil"><span class="hint">👤 RN:</span>
        <button class="sm ${!filtro ? 'on' : ''}" data-act="cli-rn" data-k="">Todos</button>
        ${rnsLista.filter((g) => !g.key.startsWith('set:')).map((g) => `<button class="sm ${filtro === g.key ? 'on' : ''}" data-act="cli-rn" data-k="${esc(g.key)}">${esc(g.nome)} (${qual === 'novos' ? g.novos : g.sem})</button>`).join('')}
        ${temSemRN ? rnsLista.filter((g) => g.key.startsWith('set:')).map((g) => `<button class="sm ${filtro === g.key ? 'on' : ''}" data-act="cli-rn" data-k="${esc(g.key)}">Sem RN ${esc(g.setor)} (${qual === 'novos' ? g.novos : g.sem})</button>`).join('') : ''}</div>
      <div class="chips vdefil"><span class="hint">🚚 Dia do VDE:</span>${[['', 'Todos'], ['hoje', `Hoje (${DIAS[dow(today())]})`], ...['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'].map((d) => [d, d[0] + d.slice(1).toLowerCase()])].map(([v, t]) => `<button class="sm ${(ui.cliVde || '') === v ? 'on' : ''}" data-act="cli-vde" data-v="${v}">${t}</button>`).join('')}</div>
      <div class="toolbar" style="margin:0">
        <input class="search" type="search" placeholder="Buscar PDV…" value="${esc(ui.cliBusca)}" data-input="cliBusca">
        <div class="tb-actions"><button data-act="cli-csv">Exportar lista</button></div>
      </div>
    </section>
    <h2 class="sec">${qual === 'novos' ? `Novos cadastros · ${T.nome}` : 'PDVs sem compra'}${filtro ? ' · ' + esc(grupos[filtro].nome === 'Sem RN' ? 'Sem RN ' + grupos[filtro].setor : grupos[filtro].nome) : ''}${fv ? ' · VDE ' + fv : ''} (${lista.length})</h2>
    ${lista.length ? `<div class="list">${lista.map((c) => { const g = grupoRN(c), dc = brToIso(c.dataCadastro), vh = (c.diaVisita || '').split('/').includes(diaHoje);
        return `<button class="item" data-act="pdv-detail" data-cod="${esc(c.id)}"><span class="main"><b>${esc(nomeCli(c))}</b>
          <small>${esc(c.id)} · ${esc(c.bairro)} · ${esc(c.cidade)} · ${esc(g.nome)}${g.nome === 'Sem RN' ? ' (setor ' + esc(g.setor) + ')' : ''}</small>
          <small>cadastro ${dc ? fmtBR(dc) + '/' + dc.slice(2, 4) : '—'}${comprou(c) ? ` · comprou ${esc(c.ultimaCompra.slice(0, 5))}` : ' · <b class="late">sem compra</b>'}${qual === 'sem' && dc ? ` · há ${diasEntre(dc, today())} dia(s)` : ''}${vdeDias(c.id) && !vh ? ' · 🚚 VDE ' + esc(vdeDias(c.id)) : ''}</small>
          ${vh ? '<small class="vde junto">🚚 VDE visita hoje</small>' : ''}</span>
          <span class="icons">${visitado(c.id) ? '✓ visitado' : ''}${pendAbertas(c.id).length ? ' ⚠️' : ''}</span></button>`; }).join('')}</div>`
      : '<div class="empty">Nada por aqui.</div>'}`;
}
async function exportClientesCSV() {
  const T = triDe(ui.cliTri || today()), qual = ui.cliLista === 'novos' ? 'novos' : 'sem';
  const base = qual === 'novos' ? S.clientes.filter((c) => { const d = brToIso(c.dataCadastro); return d >= T.de && d <= T.ate; }) : S.clientes.filter((c) => !String(c.ultimaCompra || '').trim());
  const fv = ui.cliVde === 'hoje' ? DIA_VDE[dow(today())] : ui.cliVde || '';
  const lst = base.filter((c) => (!ui.cliRN || grupoRN(c).key === ui.cliRN) && (!fv || (c.diaVisita || '').split('/').includes(fv)));
  const rows = [['Cód. PDV', 'Nome do PDV', 'Razão social', 'Bairro', 'Cidade', 'Setor VDE', 'RN', 'Dia de visita VDE', 'Data de cadastro', 'Última compra', 'Visitado por mim', 'Telefone']];
  for (const c of lst) rows.push([c.id, nomeCli(c), c.razao, c.bairro, c.cidade, c.setor, grupoRN(c).nome, vdeDias(c.id), c.dataCadastro, c.ultimaCompra, visitado(c.id) ? 'Sim' : 'Não', c.telefone]);
  if (rows.length < 2) { toast('Nada para exportar'); return; }
  await shareOrDownload(csvBlob(rows), qual === 'novos' ? `novos-cadastros_${T.de.slice(0, 7)}_tri.csv` : `cadastros-sem-compra_${today()}.csv`);
}

/* =========================================================================
   ROTEAMENTO E EVENTOS
   ========================================================================= */
const ROUTES = { mais: viewMais, hoje: viewHoje, agenda: viewAgenda, pendencias: viewPendencias, relatorio: viewRelatorio, clientes: viewClientes, promotores: viewPromotores, cadastros: viewCadastros };
function route() {
  const [name, id] = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  return { name: name || 'hoje', id };
}

function render() {
  const r = route();
  const nav = r.name === 'dia' ? 'hoje' : (ROUTES[r.name] ? r.name : 'hoje');
  const grupoMais = ['mais', 'pendencias', 'relatorio', 'promotores', 'cadastros'];
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === nav || (a.dataset.r === 'mais' && grupoMais.includes(nav))));
  const y = window.scrollY, same = render.last === location.hash;
  $('#view').innerHTML = r.name === 'dia' ? viewDia(r.id) : (ROUTES[r.name] || viewHoje)();
  render.last = location.hash;
  if (same) window.scrollTo(0, y);
  renderBanner();
  const el = $('#persist');
  if (el) {
    if (navigator.storage?.persisted) navigator.storage.persisted().then((p) => { el.textContent = p ? 'protegido ✓' : 'pode ser limpo pelo sistema'; });
    else el.textContent = 'não informado';
  }
}

/* iPhone no Safari (fora da tela de início): ensina a instalar — instalado funciona sem internet e o iOS não apaga os dados */
const ehIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalado = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
function renderBanner() {
  if (ehIOS && !instalado() && localStorage.getItem('nsIosDica') !== '1') {
    $('#banner').innerHTML = `<div class="banner ios">📲 <span>Instale no iPhone para usar sem internet: toque em <b>Compartilhar</b> <span class="ios-share" aria-hidden="true">⎋</span> e depois <b>Adicionar à Tela de Início</b>. No app instalado, entre na nuvem de novo (o iPhone guarda os dados do app separados do Safari).</span><button class="sm ghost" data-act="ios-ok">Entendi</button></div>`;
    return;
  }
  if (typeof nuvemOk === 'function' && nuvemOk()) {
    // nuvem é o backup: só avisa se ficar dias sem conseguir sincronizar
    const ok = nv().ultimoOk, d = ok ? (Date.now() - new Date(ok)) / 864e5 : 0;
    $('#banner').innerHTML = ok && d > 3 ? `<div class="banner">⚠️ Há ${Math.floor(d)} dias sem sincronizar com a nuvem. Conecte à internet e abra o app.<button class="sm" data-act="nv-sync">Sincronizar</button></div>` : '';
    return;
  }
  const ub = cfg().ultimoBackup, tem = S.agenda.length + S.pdvs.length + S.visitas.length > 0;
  const dias = ub ? (Date.now() - new Date(ub)) / 864e5 : Infinity;
  $('#banner').innerHTML = tem && dias > 7
    ? `<div class="banner">⚠️ ${ub ? `Último backup há ${Math.floor(dias)} dias.` : 'Você ainda não fez backup.'} Os dados ficam só neste aparelho.<button class="sm" data-act="export">Fazer backup</button></div>`
    : '';
}

async function addPlano(agendaId) {
  const acao = $('#pa-acao')?.value.trim();
  if (!acao) { toast('Descreva o plano de ação'); $('#pa-acao')?.focus(); return; }
  if (!$('#pa-prazo').value) { toast('Informe a data de entrega'); $('#pa-prazo').focus(); return; }
  const a = agendaId ? S.agenda.find((x) => x.id === agendaId) : null;
  await save('planos', { id: uid(), agendaId: agendaId || '', data: today(), acao, resp: $('#pa-resp').value.trim(), prazo: $('#pa-prazo').value || '', feito: false, feitoEm: null, origem: a ? `${a.motivo || whoEntry(a)} ${fmtBR(a.data)}` : 'Avulso' });
  render(); $('#pa-acao')?.focus(); toast('Plano de ação adicionado');
}

const ACTIONS = {
  wk: (b) => { ui.week = addDays(ui.week, Number(b.dataset.d)); render(); },
  'wk-today': () => { ui.week = monday(today()); render(); },
  'new-entry': (b) => openEntry({ data: b.dataset.date, turno: b.dataset.turno || 'M', tipo: b.dataset.tipo || 'RN', colabId: b.dataset.colab || '' }, { go: !!b.dataset.go }),
  'edit-entry': (b) => openEntry(S.agenda.find((a) => a.id === b.dataset.id)),
  'entry-start': async (b) => { const a = S.agenda.find((x) => x.id === b.dataset.id); a.inicio = new Date().toISOString(); await save('agenda', a); render(); toast('Bom trabalho! ▶'); },
  'entry-end': async (b) => {
    const a = S.agenda.find((x) => x.id === b.dataset.id);
    const nv = visitasDe(a.id).length;
    if (a.tipo !== 'INT' && !nv && !confirm('Nenhum PDV registrado. Encerrar mesmo assim?')) return;
    a.fim = new Date().toISOString(); a.status = 'ok'; await save('agenda', a); render(); toast('Encerrado e marcado como Realizado');
  },
  'entry-reopen': async (b) => { const a = S.agenda.find((x) => x.id === b.dataset.id); a.fim = null; await save('agenda', a); render(); },
  'visita-add': (b) => openPicker(S.agenda.find((a) => a.id === b.dataset.agenda)),
  'visita-edit': (b) => openVisita(b.dataset.id),
  'geo-save': (b) => salvarGeo(b.dataset.cod),
  'geo-copy': async (b) => { try { await navigator.clipboard.writeText(b.dataset.ll); toast('Coordenadas copiadas'); } catch { prompt('Coordenadas do PDV:', b.dataset.ll); } },
  'mat-del': async (b) => { if (!confirm('Excluir este lançamento de material?')) return; await remove('materiais', b.dataset.id); if (dlg.open) dlgHandlers.refresh?.(); else render(); },
  'rel-mode': (b) => { ui.relMode = b.dataset.m; saveUI(); render(); },
  'rel-nav': (b) => {
    const k = Number(b.dataset.d), d = ui.relData || today();
    if (ui.relMode === 'mes' || ui.relMode === 'tri') { const x = parse(d); ui.relData = iso(new Date(x.getFullYear(), x.getMonth() + k * (ui.relMode === 'tri' ? 3 : 1), 1)); }
    else ui.relData = addDays(d, k * (ui.relMode === 'semana' ? 7 : 1));
    render();
  },
  'rel-hoje': () => { ui.relData = today(); render(); },
  'rel-print': () => window.print(),
  'rel-copy': async () => {
    const t = textoRel();
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ text: t }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(t); toast('Resumo copiado: cole no WhatsApp ou e-mail'); } catch { prompt('Copie o resumo:', t); }
  },

  'pdv-detail': (b) => openPdvDetail(b.dataset.cod),
  'plano-add': (b) => addPlano(b.dataset.agenda),
  'plano-del': async (b) => { if (!confirm('Excluir este plano de ação?')) return; await remove('planos', b.dataset.id); if (dlg.open) dlgHandlers.refresh?.(); else render(); },
  'pend-del': async (b) => {
    const p = S.pendencias.find((x) => x.id === b.dataset.id);
    if (!p || !confirm(`Excluir a pendência "${p.descricao.slice(0, 80)}"?`)) return;
    await remove('pendencias', p.id); toast('Pendência excluída');
    if (dlg.open) dlgHandlers.refresh?.(); else render();
  },
  'pend-nova': () => openNovaPend(),
  'pend-abrir': (b) => openPend(b.dataset.id),
  'plano-abrir': (b) => openPlano(b.dataset.id),
  'mat-abrir': (b) => openMat(b.dataset.id),
  'mat-novo': () => openNovoMat(),
  'pend-tab': (b) => { ui.pendTab = b.dataset.tab; saveUI(); if (route().name !== 'pendencias') location.hash = '#/pendencias'; else render(); },
  'pend-filtro': (b) => { ui.pendFiltro = b.dataset.f; saveUI(); render(); },
  'prod-mes': (b) => { const [y, m] = (ui.prodMes || today().slice(0, 7)).split('-').map(Number); const d = new Date(y, m - 1 + Number(b.dataset.d), 1); ui.prodMes = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; render(); },
  'prom-tab': (b) => { ui.promTab = b.dataset.tab; saveUI(); if (route().name !== 'promotores') location.hash = '#/promotores'; else render(); },
  'prom-sel': (b) => { ui.promId = b.dataset.id; saveUI(); render(); },
  'pdv-new': () => openPdv(null),
  'pdv-edit': (b) => openPdv(S.pdvs.find((p) => p.id === b.dataset.id)),
  'pdv-bulk': openBulk,
  'colab-new': (b) => openColab(null, b.dataset.tipo),
  'colab-edit': (b) => openColab(colab(b.dataset.id)),
  'colab-limpar': async (b) => {
    const lst = colabs(b.dataset.tipo, true).filter((c) => provisorio(c.nome));
    const livres = lst.filter((c) => !usoColab(c.id)), presos = lst.filter((c) => usoColab(c.id));
    if (!lst.length) return;
    if (!confirm(`Remover ${livres.length} sem uso (${livres.map((c) => c.nome).join(', ') || '—'})?${presos.length ? `\n${presos.length} com histórico (${presos.map((c) => c.nome).join(', ')}) serão marcados como inativos.` : ''}`)) return;
    for (const c of livres) await remove('colaboradores', c.id);
    for (const c of presos) await save('colaboradores', Object.assign(c, { ativo: false }));
    render(); toast('Lista limpa');
  },
  'save-list': async (b) => {
    const k = b.dataset.key;
    const vals = [...new Set($(`[data-list="${k}"]`).value.split('\n').map((s) => s.trim()).filter(Boolean))];
    if (!vals.length) { toast('A lista não pode ficar vazia'); return; }
    S.config[k] = vals; S.config.listasEm = new Date().toISOString(); await saveConfig(); agendarSync(); toast('Lista salva');
  },
  'base-import': () => $('#basefile').click(),
  'nv-entrar': async () => { const e = $('#nv-email').value.trim(), p = $('#nv-senha').value; if (!e || !p) { toast('Informe e-mail e senha'); return; } try { await nuvemEntrar(e, p, false); render(); } catch (err) { alert('Não foi possível entrar: ' + err.message); } },
  'nv-criar': async () => { const e = $('#nv-email').value.trim(), p = $('#nv-senha').value; if (!e || p.length < 6) { toast('E-mail e senha com 6+ caracteres'); return; } try { await nuvemEntrar(e, p, true); render(); } catch (err) { alert('Não foi possível criar a conta: ' + err.message); } },
  'nv-sync': () => sincronizar(true),
  'cli-tab': (b) => { ui.cliTab = b.dataset.t; ui.cliRN = ''; if (b.dataset.st !== undefined) ui.taskSt = b.dataset.st; if (location.hash !== '#/clientes') location.hash = '#/clientes'; else render(); },
  'ess-visitar': (b) => { const a = S.agenda.find((x) => x.id === b.dataset.agenda); if (a) criarVisita(a, b.dataset.cod); },
  'abrir-sugestao': () => openSugestao(),
  'ess-mark': async (b) => {
    const cod = normCod(b.dataset.cod), d = b.dataset.d, v = b.dataset.v, id = `ess|${cod}|${d}`;
    const n = S.notas.find((x) => x.id === id) || { id };
    if (n.st === v) { n.st = ''; n.motivo = ''; }
    else {
      if (v === 'nok') { const m = prompt('Motivo do PDV NOK (opcional): fechado, recusou, sem responsável, sem material…', n.motivo || ''); if (m === null) return; n.motivo = m.trim(); }
      else n.motivo = '';
      n.st = v;
    }
    n.em = new Date().toISOString(); await save('notas', n);
    toast(n.st === 'ok' ? '✅ Marcado' : n.st === 'nok' ? '❌ PDV NOK' : 'Desmarcado');
    const box = $(`#mk-${cod}`);
    if (dlg.open && box) box.innerHTML = marcaBtns(cod, d, /Task validada/.test(box.textContent)); else render();
  },
  'abrir-lista-rns': () => openListaRNs(),
  'imp-varios': () => $('#varfile').click(),
  'cli-vde': (b) => { ui.cliVde = b.dataset.v; render(); },
  'folga-dia': (b) => openFolgaDia(b.dataset.d),
  'folga-del': async (b) => {
    const f = folgas().find((x) => x.data === b.dataset.d && (x.para || '') === (b.dataset.para || ''));
    if (!f || !confirm(`Remover "${f.desc}" de ${fmtBR(f.data)}?`)) return;
    await salvarFolgas(folgas().filter((x) => x !== f)); toast('Removido');
    if (dlg.open) { closeDialog(); openFolgaDia(b.dataset.d); } render();
  },
  'folga-add': async () => {
    const data = $('#fg-data').value, tipo = $('#fg-tipo').value, para = $('#fg-para').value;
    if (!data) { toast('Informe a data'); return; }
    if (folgas().some((x) => x.data === data && (x.para || '') === para)) { toast('Já existe um registro para esse dia'); return; }
    await salvarFolgas([...folgas(), { data, desc: $('#fg-desc').value.trim() || TIPOS_FOLGA[tipo].replace(/^\S+\s/, ''), tipo, para }]);
    render(); toast('Dia cadastrado');
  },
  'folga-nac': async (b) => {
    const y = Number(b.dataset.y), novos = feriadosAno(y).filter((f) => !folgas().some((x) => x.data === f.data && !x.para));
    if (!novos.length) { toast(`Feriados de ${y} já cadastrados`); return; }
    if (!confirm(`Adicionar ${novos.length} feriado(s)/ponto(s) facultativo(s) de ${y}?\n\n${novos.map((f) => `${fmtBR(f.data)} ${f.desc}`).join('\n')}\n\nDepois você pode remover os que não valerem para a operação.`)) return;
    await salvarFolgas([...folgas(), ...novos]); render(); toast(`${novos.length} dia(s) adicionado(s)`);
  },
  'comod-import': () => $('#comodfile').click(),
  'plan-import': () => $('#planfile').click(),
  'nc-import': () => $('#ncfile').click(),
  'task-import': () => $('#taskfile').click(),
  'task-por': (b) => { ui.taskPor = b.dataset.v; render(); },
  'task-st': (b) => { ui.taskSt = b.dataset.v; render(); },
  'nc-mes': (b) => { ui.ncMes = b.dataset.k; ui.ncRN = ''; render(); },
  'nc-tri': (b) => { const x = parse((ui.ncTri || today()).slice(0, 8) + '01'); ui.ncTri = iso(new Date(x.getFullYear(), x.getMonth() + Number(b.dataset.d), 1)); ui.ncMes = ''; render(); },
  'nc-rn': (b) => { ui.ncRN = ui.ncRN === b.dataset.k ? '' : b.dataset.k; render(); },
  'nc-st': (b) => { ui.ncSt = b.dataset.v; render(); },
  'cx-mes': (b) => { ui.cxMes = b.dataset.k; render(); },
  'cx-tri': (b) => { const x = parse((ui.cxTri || today()).slice(0, 8) + '01'); ui.cxTri = iso(new Date(x.getFullYear(), x.getMonth() + Number(b.dataset.d), 1)); ui.cxMes = ''; render(); },
  'cx-rn': (b) => { ui.cxRN = ui.cxRN === b.dataset.k ? '' : b.dataset.k; render(); },
  'cx-dia': (b) => { ui.cxDia = b.dataset.v; render(); },
  'cx-so': (b) => { ui.cxSo = b.dataset.v; render(); },
  'cx-csv': exportConectCSV,
  'cx-nao': async (b) => {
    const c = coolersKPI().lista.find((x) => x.id === b.dataset.id); if (!c) return;
    const desc = `Cooler não conecta (Sensify) — ${c.serie ? 'etiqueta/série ' + c.serie : ''}${c.ref ? ', ' + c.ref : ''}. Bluetooth ativo? Etiqueta com "I"/"J"? Gravar vídeo da tentativa e acionar o suporte Sensify.`;
    if (!confirm(`Criar pendência no PDV ${c.cliente}?\n\n${desc}`)) return;
    await save('pendencias', { id: uid(), codigo: c.cliente, nomePdv: nomeCli(cliente(c.cliente)) || c.nome, descricao: desc, criada: today(), visitaId: '', agendaId: '', colabId: rnDoSetor(c.setor)?.id || '', tipo: '', resolvida: false, resolvidaEm: null, fotos: [], fotosRes: [] });
    toast('Pendência criada em Pendências');
  },
  'prosp-import': () => $('#prospfile').click(),
  'prosp-dia': (b) => { if (b.dataset.d) { ui.prospDia = b.dataset.d; render(); } },
  'prosp-tri': (b) => { const x = parse((ui.prospTri || today()).slice(0, 8) + '01'); ui.prospTri = iso(new Date(x.getFullYear(), x.getMonth() + Number(b.dataset.d), 1)); render(); },
  'spo-hoje': () => { ui.cliTab = 'prosp'; ui.prospDia = today(); if (route().name === 'clientes') render(); else location.hash = '#/clientes'; },
  'ios-ok': () => { localStorage.setItem('nsIosDica', '1'); renderBanner(); },
  'prosp-ver': (b) => {
    const d = b.dataset.d, L = prospLinhas().filter((l) => l.data === d).sort((a, c) => rnProsp(a).localeCompare(rnProsp(c)) || a.nome.localeCompare(c.nome));
    const rns = [...new Set(L.map(rnProsp))];
    openDialog(`<h2>🎯 Prospects · ${DIAS[dow(d)]} ${fmtBR(d)}</h2>
      ${rns.map((r) => `<h3 class="sec">${esc(r)} · ${L.filter((l) => rnProsp(l) === r).length}</h3><div class="prosp-hoje-lista">${L.filter((l) => rnProsp(l) === r).map(prospCard).join('')}</div>`).join('') || '<span class="hint">Nenhum prospect neste dia.</span>'}
      <div class="dlg-actions"><button type="button" class="ghost" data-act="prosp-ir" data-d="${d}">Abrir no SPO</button><span class="sp"></span><button type="button" class="primary" data-act="close">Fechar</button></div>`, {});
  },
  'prosp-ir': (b) => { if (dlg.open) closeDialog(); ui.cliTab = 'prosp'; ui.prospDia = b.dataset.d; location.hash = '#/clientes'; },
  'cli-rn': (b) => { ui.cliRN = ui.cliRN === b.dataset.k ? '' : b.dataset.k; render(); },
  'cli-lista': (b) => { ui.cliLista = b.dataset.v; ui.cliRN = ''; render(); },
  'cli-tri': (b) => { const x = parse((ui.cliTri || today()).slice(0, 8) + '01'); ui.cliTri = iso(new Date(x.getFullYear(), x.getMonth() + Number(b.dataset.d), 1)); render(); },
  'cli-mes': (b) => { const [y, m] = (ui.cliMes || today().slice(0, 7)).split('-').map(Number); const d = new Date(y, m - 1 + Number(b.dataset.d), 1); ui.cliMes = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; render(); },
  'cli-csv': exportClientesCSV,
  'nv-diag': diagNuvem,
  'nv-reenviar': async () => {
    if (!confirm('Reenviar para a nuvem todos os registros deste aparelho (agenda, visitas, pendências, planos, base de clientes…)?')) return;
    // zera a marca de "já enviado": tudo sobe de novo com a data real de cada registro
    nv().lastPush = ''; S.config.baseEnviadaEm = ''; await saveConfig();
    await sincronizar(true); diagNuvem();
  },
  'nv-rebaixar': async () => { nv().lastPull = ''; await saveConfig(); await sincronizar(true); diagNuvem(); },
  'nv-sair': nuvemSair,
  'ir-nuvem': () => { location.hash = '#/cadastros'; },
  'csv-mat': () => exportCSV('mat'), 'csv-cad': () => exportCSV('cad'),
  'csv-rn': () => exportCSV('rn'), 'csv-prom': () => exportCSV('prom'), 'csv-pend': () => exportCSV('pend'), 'csv-planos': () => exportCSV('planos'),
  export: () => exportBackup(false),
  import: () => $('#importfile').click(),
  close: closeDialog,
};

document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-view]');
  if (img) { showPhoto(img.dataset.view); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  const fn = (dlg.open && dlgHandlers.actions?.[act]) || ACTIONS[act];
  if (act === 'close' && b.tagName === 'A') { closeDialog(); return; } // link segue normalmente
  if (fn) { e.preventDefault(); fn(b); }
});
document.addEventListener('input', (e) => {
  const k = e.target.dataset.input;
  if (k) {
    ui[k] = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const el = $(`[data-input="${k}"]`); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch {} }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.closest('.addplano')) { e.preventDefault(); $('.addplano [data-act="plano-add"]')?.click(); }
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'importfile' && t.files[0]) { importBackup(t.files[0]); t.value = ''; return; }
  if (t.id === 'basefile' && t.files[0]) { importBase(t.files[0]); t.value = ''; return; }
  if (t.id === 'prospfile' && t.files[0]) { importProspects(t.files[0]); t.value = ''; return; }
  if (t.id === 'comodfile' && t.files[0]) { importComodatos(t.files[0]); t.value = ''; return; }
  if (t.id === 'planfile' && t.files[0]) { importPlanCoolers(t.files[0]); t.value = ''; return; }
  if (t.id === 'ncfile' && t.files[0]) { importPlanCad(t.files[0]); t.value = ''; return; }
  if (t.id === 'taskfile' && t.files[0]) { importTasks(t.files[0]); t.value = ''; return; }
  if (t.id === 'varfile' && t.files.length) { const fs = [...t.files]; t.value = ''; importarVarios(fs); return; }
  if (t.id === 'task-dia') { ui.taskDia = t.value; render(); return; }
  if (t.dataset.nc) {
    const id = `nc|${t.dataset.nc}`, n = S.notas.find((x) => x.id === id) || { id };
    n[t.dataset.campo] = t.checked; n[t.dataset.campo + 'Em'] = t.checked ? today() : null; await save('notas', n);
    toast(t.checked ? 'Marcado ✓' : 'Desmarcado'); return;
  }
  if (t.dataset.cx) {
    const id = `cx|${t.dataset.cx}|${t.dataset.mes}`, n = S.notas.find((x) => x.id === id) || { id };
    n.ok = t.checked; n.em = today(); await save('notas', n); toast(t.checked ? 'Conexão marcada ✓' : 'Conexão desmarcada'); render(); return;
  }
  if (t.dataset.cxoff !== undefined) { ui.cxOff = t.checked; render(); return; }
  if (t.dataset.cfgtxt) { S.config[t.dataset.cfgtxt] = t.value; S.config.listasEm = new Date().toISOString(); await saveConfig(); agendarSync(); toast('Salvo'); return; }
  if (t.dataset.prc) {
    const id = `prc|${t.dataset.prc}`, n = S.notas.find((x) => x.id === id) || { id };
    n[t.dataset.campo] = t.checked; n[t.dataset.campo + 'Em'] = t.checked ? today() : null; await save('notas', n);
    toast(t.checked ? 'Marcado ✓' : 'Desmarcado'); render(); return;
  }
  if (t.dataset.pr) {
    const id = `pr|${t.dataset.pr}`, n = S.notas.find((x) => x.id === id) || { id };
    n[t.dataset.campo] = t.checked; n.em = new Date().toISOString(); await save('notas', n);
    toast(t.checked ? 'Marcado ✓' : 'Desmarcado'); return;
  }
  if (t.dataset.pend) {
    const p = S.pendencias.find((x) => x.id === t.dataset.pend);
    p.resolvida = t.checked; p.resolvidaEm = t.checked ? today() : null; if (!t.checked) p.solucao = ''; await save('pendencias', p);
    toast(t.checked ? 'Pendência resolvida ✓' : 'Pendência reaberta');
    if (dlg.open) dlgHandlers.refresh?.(); else render();
    return;
  }
  if (t.dataset.mat) {
    const m = S.materiais.find((x) => x.id === t.dataset.mat);
    m.entregue = t.checked; m.entregueEm = t.checked ? today() : null; await save('materiais', m);
    toast(t.checked ? 'Material entregue ✓' : 'Material voltou para pendente');
    if (dlg.open) dlgHandlers.refresh?.(); else render();
    return;
  }
  if (t.dataset.nota) {
    const n = S.notas.find((x) => x.id === t.dataset.nota) || { id: t.dataset.nota };
    n[t.dataset.campo] = t.value.trim(); await save('notas', n); toast('Salvo'); return;
  }
  if (t.dataset.plano) {
    const p = S.planos.find((x) => x.id === t.dataset.plano);
    p.feito = t.checked; p.feitoEm = t.checked ? today() : null; await save('planos', p);
    toast(t.checked ? 'Plano concluído ✓' : 'Plano reaberto'); if (dlg.open) dlgHandlers.refresh?.(); else render(); return;
  }
  if (t.dataset.entryField) {
    const a = S.agenda.find((x) => x.id === t.dataset.id); a[t.dataset.entryField] = t.value; await save('agenda', a); toast('Salvo'); return;
  }
  if (t.dataset.cfg) { S.config[t.dataset.cfg] = Number(t.value) || 0; S.config.listasEm = new Date().toISOString(); await saveConfig(); agendarSync(); toast('Regra salva'); }
});
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
// <details data-toggle="chave"> lembra se estava aberto entre redesenhos da tela
document.addEventListener('toggle', (e) => { const k = e.target?.dataset?.toggle; if (k) ui[k] = e.target.open; }, true);

function netStatus() {
  const n = $('#net'); n.classList.toggle('off', !navigator.onLine);
  n.title = navigator.onLine ? 'Online' : 'Offline — tudo continua funcionando';
}
window.addEventListener('online', () => { netStatus(); desenharNuvem(); sincronizar(); });
window.addEventListener('offline', () => { netStatus(); desenharNuvem(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sincronizar(); });
setInterval(() => { if (document.visibilityState === 'visible') sincronizar(); }, 120000);

/* ---------- início ---------- */
(async function init() {
  try {
    await load();
  } catch (e) {
    $('#view').innerHTML = `<div class="empty">Não foi possível abrir o armazenamento local.<br><small>${esc(e.message)}</small></div>`;
    return;
  }
  netStatus();
  try { await lerRetornoLogin(); } catch {}
  render();
  desenharNuvem();
  sincronizar();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // quando chega versão nova do app, recarrega uma vez para usá-la
    const tinha = !!navigator.serviceWorker.controller;
    let recarregou = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!tinha || recarregou || dlg.open) return;
      recarregou = true; location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
})();
document.addEventListener('toggle', (e) => { if (e.target.classList?.contains('prosp-hoje-d')) ui.prospHojeOpen = e.target.open; }, true);
