'use strict';
/* =========================================================================
   NS Execução — app de execução no PDV (offline primeiro, celular e PC)
   Módulo 1: RGB — quem está comprando cerveja em garrafa retornável
   (600 ml, 300 ml e 1 L), por marca, para decidir onde executar a faixa de RGB.
   Base: relatório "consulta-pedidos" (CSV) importado no aparelho e enviado
   para a nuvem (mesma conta e mesma base do app anterior).
   ========================================================================= */
const APP_VERSION = '51';
const TAMANHOS = ['600', '300', '1L'];
const ROTULO_TAM = { 600: '600', 300: '300', '1L': '1 L' };
const DIAS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];
const ORDEM_MARCAS = ['Brahma', 'Skol', 'Antarctica', 'Original', 'Budweiser', 'Spaten', 'Stella Artois', 'Stella Pure Gold', 'Brahma Zero', 'Brahma Duplo Malte', 'Antarctica Subzero', 'Bohemia'];

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const normCod = (s) => String(s ?? '').replace(/[="\s]/g, '').replace(/^0+(?=\d)/, '');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dataBR = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
const dataHoraBR = (iso) => { if (!iso) return ''; const d = new Date(iso), p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const fmtCx = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('pt-BR');
const titulo = (s) => String(s || '').toLowerCase().replace(/(^|\s|-|\/)(\S)/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(De|Da|Do|Dos|Das|E)\b/g, (m) => m.toLowerCase());

/* ---------------- armazenamento local (IndexedDB) ---------------- */
let db;
function abrirDB() {
  return new Promise((ok, erro) => {
    const r = indexedDB.open('ns-execucao', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => erro(r.error);
  });
}
const kvGet = (k) => new Promise((ok, erro) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); });
const kvSet = (k, v) => new Promise((ok, erro) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => erro(t.error); });

const S = { config: {}, pedidos: null, exec: {}, clientes: null, cli: new Map() };
const ui = Object.assign({ marca: '', rn: '', cidade: '', dia: '', tam: [], faixa: '', busca: '', ordem: 'volume', aberto: true }, lerUI());
function lerUI() { try { return JSON.parse(localStorage.getItem('nsx-ui') || '{}'); } catch { return {}; } }
const salvarUI = () => { try { localStorage.setItem('nsx-ui', JSON.stringify({ marca: ui.marca, rn: ui.rn, cidade: ui.cidade, dia: ui.dia, tam: ui.tam, faixa: ui.faixa, ordem: ui.ordem, aberto: ui.aberto })); } catch {} };
const salvarConfig = () => kvSet('config', S.config);

/* ---------------- classificação dos produtos RGB ---------------- */
const MARCAS_CERVEJA = new Set(Object.values(CATALOGO_RGB).map((v) => v[3].split(' ')[0]));
function classificar(cod, desc) {
  const c = CATALOGO_RGB[cod];
  if (c) return { marca: c[0], tam: c[1], un: c[2] || 12 };
  // produto novo que ainda não está no catálogo: tenta pela descrição
  const d = String(desc || '').toUpperCase();
  if (!MARCAS_CERVEJA.has(d.split(' ')[0]) || /ONE ?WAY|\bOW\b|LONG|LATA|\bLT\b|PET|SLEEK|BARRIL|KEG|ZERO ALC/.test(d)) return null;
  let tam = null;
  if (/\b600 ?ML\b/.test(d)) tam = '600';
  else if (/\b300 ?ML\b/.test(d)) tam = '300';
  else if (/GFA VD 1 ?L\b|GARRAFA VIDRO 1 ?L\b/.test(d)) tam = '1L';
  if (!tam) return null;
  const marcaDesc = Object.values(CATALOGO_RGB).find((v) => v[3].split(' ')[0] === d.split(' ')[0]);
  return { marca: marcaDesc ? marcaDesc[0] : titulo(d.split(' ')[0]), tam, un: tam === '300' ? 23 : 12 };
}

/* ---------------- leitura do CSV de pedidos ---------------- */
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
const COL_PED = {
  data: 'data entrega', cli: 'cod. cliente', fant: 'nome fantasia', nome: 'nome cliente', setor: 'cod. setor', vend: 'nome vendedor',
  mun: 'desc. municipio', mov: 'desc. tipo movimento', sit: 'situacao item', prod: 'cod. produto', desc: 'desc. produto',
  qtd: 'quant. venda', un: 'unidade venda', ped: 'numero pedido',
};
const CANCELADO = new Set(['CANCELADO', 'REJEITADO', 'FATURADO_NF_DEVOLVIDA', 'FATURADO_NF_CANCELADA', 'DEVOLVIDO']);
const num = (s) => Number(String(s || '0').replace(/\./g, '').replace(',', '.')) || 0;
const isoData = (s) => { const m = String(s).match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };

async function lerPedidos(file) {
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = parseCSV(text, ';');
  const head = rows.shift().map(norm);
  const ix = Object.fromEntries(Object.entries(COL_PED).map(([k, h]) => [k, head.indexOf(h)]));
  const faltam = ['data', 'cli', 'mov', 'sit', 'prod', 'desc', 'qtd'].filter((k) => ix[k] < 0).map((k) => COL_PED[k]);
  if (faltam.length) throw new Error('Este arquivo não parece ser o relatório de pedidos (consulta-pedidos). Faltam as colunas: ' + faltam.join(', '));
  const pdvs = new Map(), compradores = new Set(); let de = '', ate = '', itens = 0, semCatalogo = new Set();
  for (const r of rows) {
    if (r.length < head.length / 2) continue;
    if (norm(r[ix.mov]) !== 'venda') continue;
    const sit = String(r[ix.sit] || '').trim().toUpperCase();
    if (CANCELADO.has(sit)) continue;
    const cod = normCod(r[ix.cli]); if (!cod) continue;
    const dt = isoData(r[ix.data]);
    itens++; compradores.add(cod);
    if (dt) { if (!de || dt < de) de = dt; if (!ate || dt > ate) ate = dt; }
    const prod = normCod(r[ix.prod]);
    const k = classificar(prod, r[ix.desc]);
    if (!k) continue;
    if (!CATALOGO_RGB[prod]) semCatalogo.add(String(r[ix.desc]).trim());
    let p = pdvs.get(cod);
    if (!p) {
      p = { c: cod, n: String((ix.fant >= 0 && r[ix.fant]) || (ix.nome >= 0 && r[ix.nome]) || '').trim(), cid: titulo(ix.mun >= 0 ? r[ix.mun] : ''),
            set: ix.setor >= 0 ? String(Number(r[ix.setor]) || r[ix.setor]).trim() : '', rn: ix.vend >= 0 ? titulo(String(r[ix.vend]).split(' ')[0]) : '', m: {}, cx: 0 };
      pdvs.set(cod, p);
    }
    const q = num(r[ix.qtd]), un = norm(ix.un >= 0 ? r[ix.un] : 'cx');
    const cx = un === 'cx' || un === 'dz' ? q : q / (k.un || 12);
    const m = (p.m[k.marca] = p.m[k.marca] || {});
    const t = (m[k.tam] = m[k.tam] || { cx: 0, ab: 0, ult: '' });
    if (sit === 'ENTREGUE') { t.cx += cx; p.cx += cx; if (dt > t.ult) t.ult = dt; }
    else t.ab += cx;
  }
  for (const p of pdvs.values()) for (const m of Object.values(p.m)) for (const t of Object.values(m)) { t.cx = Math.round(t.cx * 100) / 100; t.ab = Math.round(t.ab * 100) / 100; }
  for (const p of pdvs.values()) p.cx = Math.round(p.cx * 100) / 100;
  return { meta: { arquivo: file.name, importadoEm: new Date().toISOString(), de, ate, itens, compradores: compradores.size, pdvsRgb: pdvs.size, semCatalogo: [...semCatalogo].slice(0, 30) },
           pdvs: [...pdvs.values()] };
}

async function importar(file) {
  try {
    toast('Lendo o relatório…');
    const novo = await lerPedidos(file);
    if (!novo.pdvs.length) { alert('Nenhuma compra de RGB encontrada neste arquivo.'); return; }
    const ant = S.pedidos?.meta;
    const msg = `Pedidos de ${dataBR(novo.meta.de)} a ${dataBR(novo.meta.ate)}\n${novo.meta.pdvsRgb} PDVs comprando RGB (de ${novo.meta.compradores} PDVs com compra).`
      + (ant ? `\n\nSubstitui a base atual (${dataBR(ant.de)} a ${dataBR(ant.ate)}). As faixas marcadas como executadas continuam.` : '');
    if (!confirm(msg + '\n\nImportar?')) return;
    S.pedidos = novo; S.config.pedidosSujo = true;
    await kvSet('pedidos', novo); await salvarConfig();
    render(); toast(`${novo.meta.pdvsRgb} PDVs com RGB importados`);
    agendarSync(300);
  } catch (e) { alert(e.message || String(e)); }
}
function escolherArquivo() { $('#arquivo').click(); }

/* ---------------- base de clientes (vem da nuvem, do app anterior) ---------------- */
function usarClientes(lista) {
  S.clientes = lista || null; S.cli = new Map((lista || []).map((c) => [normCod(c.id), c]));
}
const diasVisita = (cod) => { const c = S.cli.get(cod); return c?.diaVisita ? c.diaVisita.split('/').map((d) => d.trim().toUpperCase()).filter(Boolean) : []; };

/* ---------------- faixa executada ---------------- */
async function marcarFaixa(cod, feito, obs) {
  const ant = S.exec[cod] || {};
  S.exec[cod] = { feito, em: feito ? (ant.feito ? ant.em : hoje()) : '', obs: obs ?? ant.obs ?? '', atualizado: new Date().toISOString(), sujo: true };
  await kvSet('exec', S.exec);
  agendarSync(1500);
}

/* ---------------- filtros e lista ---------------- */
function marcasDaBase() {
  const cont = {}, tams = {};
  for (const p of S.pedidos?.pdvs || []) for (const [mc, ts] of Object.entries(p.m)) {
    cont[mc] = (cont[mc] || 0) + 1;
    for (const t of Object.keys(ts)) (tams[mc] = tams[mc] || new Set()).add(t);
  }
  const ordem = Object.keys(cont).sort((a, b) => { const ia = ORDEM_MARCAS.indexOf(a), ib = ORDEM_MARCAS.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || cont[b] - cont[a]; });
  return { ordem, cont, tams: Object.fromEntries(Object.entries(tams).map(([k, v]) => [k, TAMANHOS.filter((t) => v.has(t))])) };
}
const temTam = (p, marca, tam) => { const ms = marca ? [marca] : Object.keys(p.m); return ms.some((mc) => { const t = p.m[mc]?.[tam]; return t && (t.cx > 0 || (ui.aberto && t.ab > 0)); }); };
const comprou = (t) => t && (t.cx > 0 || (ui.aberto && t.ab > 0));

function filtrar(semMarca) {
  const b = norm(ui.busca);
  return (S.pedidos?.pdvs || []).filter((p) => {
    if (!semMarca && ui.marca && !Object.values(p.m[ui.marca] || {}).some(comprou)) return false;
    if (!Object.values(p.m).some((m) => Object.values(m).some(comprou))) return false;
    if (ui.rn && p.set !== ui.rn) return false;
    if (ui.cidade && p.cid !== ui.cidade) return false;
    if (ui.dia && !diasVisita(p.c).includes(ui.dia)) return false;
    if (!semMarca && ui.tam.length && !ui.tam.every((t) => temTam(p, ui.marca, t))) return false;
    const feito = !!S.exec[p.c]?.feito;
    if (ui.faixa === 'feito' && !feito) return false;
    if (ui.faixa === 'falta' && feito) return false;
    if (b && !norm(`${p.c} ${p.n} ${p.cid} ${S.cli.get(p.c)?.bairro || ''}`).includes(b)) return false;
    return true;
  });
}
function ordenar(lista) {
  const vol = (p) => (ui.marca ? Object.values(p.m[ui.marca] || {}).reduce((s, t) => s + t.cx, 0) : p.cx);
  const f = { volume: (a, b) => vol(b) - vol(a), nome: (a, b) => a.n.localeCompare(b.n), cidade: (a, b) => a.cid.localeCompare(b.cid) || a.n.localeCompare(b.n), rn: (a, b) => a.set.localeCompare(b.set, undefined, { numeric: true }) || vol(b) - vol(a) }[ui.ordem] || (() => 0);
  return lista.sort(f);
}

function linhaMarca(p, mc, tams) {
  const cel = tams.map((t) => {
    const x = p.m[mc]?.[t];
    const st = x?.cx > 0 ? 'ok' : x?.ab > 0 && ui.aberto ? 'ab' : 'no';
    const ic = st === 'ok' ? '✓' : st === 'ab' ? '◔' : '✗';
    const tip = st === 'ok' ? `${fmtCx(x.cx)} cx${x.ab > 0 ? ` + ${fmtCx(x.ab)} em aberto` : ''}` : st === 'ab' ? `${fmtCx(x.ab)} cx em aberto` : 'não comprou';
    return `<span class="ck ${st}" title="${esc(tip)}">${ROTULO_TAM[t]} <b>${ic}</b></span>`;
  }).join('');
  return `<div class="mrow"><span class="mnome">${esc(mc)}</span><span class="cks">${cel}</span></div>`;
}

function viewRGB() {
  if (!S.pedidos) {
    return `<section class="vazio card"><h2>Base de pedidos</h2>
      <p>Importe o relatório <b>consulta-pedidos</b> (CSV) do mês. O app separa quem está comprando cerveja em garrafa retornável (600, 300 e 1 L) por marca.</p>
      <button class="pri" data-act="importar">Importar pedidos</button>
      ${S.config.nuvem?.refresh_token ? '<p class="hint">Se você já importou em outro aparelho, a base chega pela nuvem em instantes.</p>' : '<p class="hint">Para receber a base em outro aparelho, entre na sua conta em <a href="#/conta">Conta</a>.</p>'}</section>`;
  }
  const { ordem, cont, tams } = marcasDaBase();
  if (ui.marca && !cont[ui.marca]) ui.marca = '';
  const base = filtrar(true), lista = ordenar(filtrar(false));
  const rns = [...new Map((S.pedidos.pdvs).map((p) => [p.set, p.rn])).entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  const cidades = [...new Set(S.pedidos.pdvs.map((p) => p.cid))].filter(Boolean).sort();
  const contMarca = (mc) => base.filter((p) => Object.values(p.m[mc] || {}).some(comprou)).length;
  const tamsVis = ui.marca ? tams[ui.marca] || TAMANHOS : TAMANHOS;
  const feitos = lista.filter((p) => S.exec[p.c]?.feito).length;
  const meta = S.pedidos.meta;
  const porTam = TAMANHOS.map((t) => [t, base.filter((p) => temTam(p, ui.marca, t)).length]);

  const item = (p) => {
    const ms = ui.marca ? [ui.marca] : ordem.filter((mc) => Object.values(p.m[mc] || {}).some(comprou));
    const dv = diasVisita(p.c), cli = S.cli.get(p.c), ex = S.exec[p.c];
    return `<article class="pdv${ex?.feito ? ' feito' : ''}">
      <a class="pdv-top" href="#/pdv/${esc(p.c)}">
        <span class="cod">${esc(p.c)}</span>
        <span class="pnome">${esc(p.n)}</span>
      </a>
      <div class="pdv-sub">${esc([p.cid, cli?.bairro && titulo(cli.bairro)].filter(Boolean).join(' · '))} · ${esc(p.rn || 'Setor ' + p.set)}${dv.length ? ` · <span class="dias">${esc(dv.join('/'))}</span>` : ''}</div>
      <div class="marcas">${ms.map((mc) => linhaMarca(p, mc, ui.marca ? tamsVis : tams[mc] || TAMANHOS)).join('')}</div>
      <label class="faixa"><input type="checkbox" data-faixa="${esc(p.c)}" ${ex?.feito ? 'checked' : ''}> Faixa RGB executada${ex?.feito && ex.em ? ` <small>${dataBR(ex.em)}</small>` : ''}</label>
    </article>`;
  };
  const opt = (v, t, sel) => `<option value="${esc(v)}"${sel === v ? ' selected' : ''}>${esc(t)}</option>`;
  return `
    <section class="resumo">
      <div class="periodo">Pedidos de <b>${dataBR(meta.de)}</b> a <b>${dataBR(meta.ate)}</b> <span class="muted">· importado ${dataHoraBR(meta.importadoEm)}</span>
        <button class="sm" data-act="importar">Importar</button></div>
      <div class="kpis">
        <div class="kpi"><b>${ui.marca ? contMarca(ui.marca) : base.length}</b><span>${ui.marca ? `PDVs comprando ${esc(ui.marca)} RGB` : `PDVs com RGB de ${meta.compradores} compradores`}</span></div>
        ${porTam.map(([t, n]) => `<button class="kpi kt${ui.tam.includes(t) ? ' on' : ''}" data-tam="${t}"><b>${n}</b><span>compram ${ROTULO_TAM[t]}${t === '1L' ? '' : ' ml'}</span></button>`).join('')}
        <div class="kpi"><b>${lista.filter((p) => S.exec[p.c]?.feito).length}</b><span>faixas executadas na lista</span></div>
      </div>
    </section>
    <nav class="chips" aria-label="Marca">
      <button class="chip${!ui.marca ? ' on' : ''}" data-marca="">Todas <small>${base.length}</small></button>
      ${ordem.map((mc) => `<button class="chip${ui.marca === mc ? ' on' : ''}" data-marca="${esc(mc)}">${esc(mc)} <small>${contMarca(mc)}</small></button>`).join('')}
    </nav>
    <section class="filtros">
      <input type="search" id="busca" placeholder="Buscar PDV, código, bairro…" value="${esc(ui.busca)}">
      <select data-f="rn">${opt('', 'Todos os RNs', ui.rn)}${rns.map(([s, n]) => opt(s, `${s} · ${n}`, ui.rn)).join('')}</select>
      <select data-f="cidade">${opt('', 'Todas as cidades', ui.cidade)}${cidades.map((c) => opt(c, c, ui.cidade)).join('')}</select>
      ${S.clientes ? `<select data-f="dia">${opt('', 'Qualquer dia de visita', ui.dia)}${DIAS.map((d) => opt(d, 'Visita ' + d, ui.dia)).join('')}</select>` : ''}
      <select data-f="faixa">${opt('', 'Faixa: todos', ui.faixa)}${opt('falta', 'Faixa: a executar', ui.faixa)}${opt('feito', 'Faixa: executada', ui.faixa)}</select>
      <select data-f="ordem">${opt('volume', 'Maior volume de RGB', ui.ordem)}${opt('rn', 'Por RN', ui.ordem)}${opt('cidade', 'Por cidade', ui.ordem)}${opt('nome', 'Por nome', ui.ordem)}</select>
      <label class="tg"><input type="checkbox" data-f="aberto" ${ui.aberto ? 'checked' : ''}> Contar pedido em aberto</label>
    </section>
    <div class="lista-top"><span><b>${lista.length}</b> PDV(s)${ui.tam.length ? ` que compram ${ui.tam.map((t) => ROTULO_TAM[t]).join(' + ')}` : ''}${feitos ? ` · ${feitos} com faixa` : ''}</span>
      <span class="acoes"><button class="sm" data-act="compartilhar">Enviar lista</button><button class="sm" data-act="csv">Baixar CSV</button></span></div>
    <p class="legenda"><span class="ck ok">✓</span> comprou (entregue) <span class="ck ab">◔</span> pedido em aberto <span class="ck no">✗</span> não comprou</p>
    <div class="lista">${lista.map(item).join('') || '<p class="hint">Nenhum PDV com esses filtros.</p>'}</div>`;
}

function viewPDV(cod) {
  const p = S.pedidos?.pdvs.find((x) => x.c === cod);
  if (!p) return `<p class="hint">PDV ${esc(cod)} não está na base de pedidos de RGB. <a href="#/rgb">Voltar</a></p>`;
  const { ordem, tams } = marcasDaBase();
  const cli = S.cli.get(cod), ex = S.exec[cod] || {}, dv = diasVisita(cod);
  const end = cli ? [cli.endereco, cli.complemento, cli.bairro, cli.cidade].filter(Boolean).join(', ') : '';
  const ms = ordem.filter((mc) => p.m[mc]);
  return `<a class="voltar" href="#/rgb">‹ Voltar</a>
    <section class="card">
      <h2><span class="cod">${esc(p.c)}</span> ${esc(p.n)}</h2>
      <p class="muted">${esc(p.cid)}${cli?.bairro ? ' · ' + esc(titulo(cli.bairro)) : ''} · RN ${esc(p.set)} ${esc(p.rn)}${dv.length ? ' · visita ' + esc(dv.join('/')) : ''}</p>
      ${end ? `<p>${esc(end)} <a class="sm-link" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(end)}">Maps</a></p>` : ''}
      ${cli?.telefone ? `<p>Tel. <a href="tel:${esc(cli.telefone.replace(/\D/g, ''))}">${esc(cli.telefone)}</a></p>` : ''}
    </section>
    <section class="card">
      <h3>Compras de RGB no período</h3>
      <table class="tab"><thead><tr><th>Marca</th>${TAMANHOS.map((t) => `<th>${ROTULO_TAM[t]}</th>`).join('')}</tr></thead><tbody>
      ${ms.map((mc) => `<tr><th>${esc(mc)}</th>${TAMANHOS.map((t) => {
        const x = p.m[mc][t];
        if (!x) return `<td class="${(tams[mc] || []).includes(t) ? 'no' : 'na'}">${(tams[mc] || []).includes(t) ? '✗' : ''}</td>`;
        return `<td class="${x.cx > 0 ? 'ok' : 'ab'}">${x.cx > 0 ? `${fmtCx(x.cx)} cx<small>últ. ${dataBR(x.ult)}</small>` : ''}${x.ab > 0 ? `<small class="abt">${fmtCx(x.ab)} cx em aberto</small>` : ''}</td>`;
      }).join('')}</tr>`).join('')}
      </tbody></table>
      <p class="hint">✗ = a marca tem esse tamanho na base, mas o PDV não comprou.</p>
    </section>
    <section class="card">
      <label class="faixa grande"><input type="checkbox" data-faixa="${esc(p.c)}" ${ex.feito ? 'checked' : ''}> Faixa RGB executada${ex.feito && ex.em ? ` em ${dataBR(ex.em)}` : ''}</label>
      <label class="obs">Observação<textarea id="obs" rows="3" placeholder="Ex.: faixa na gôndola de cerveja, falta 300 ml…">${esc(ex.obs || '')}</textarea></label>
    </section>`;
}

function viewConta() {
  const n = S.config.nuvem || {};
  const m = S.pedidos?.meta;
  return `<section class="card">
      <h2>Conta e nuvem</h2>
      ${n.refresh_token && S.trocarSenha ? `<p>Conectado como <b>${esc(n.email || '')}</b>. Defina a nova senha:</p>
        <form id="novasenha" class="login"><input type="password" name="senha" placeholder="nova senha (mín. 6)" autocomplete="new-password" minlength="6" required>
        <input type="password" name="senha2" placeholder="repita a nova senha" autocomplete="new-password" minlength="6" required><button class="pri">Salvar senha</button></form>`
      : n.refresh_token ? `<p>Conectado como <b>${esc(n.email || '')}</b>.</p>
        <p class="muted">${sync.erro ? 'Último erro: ' + esc(sync.erro) : sync.ultimo ? 'Sincronizado ' + dataHoraBR(sync.ultimo) : 'Ainda não sincronizou nesta abertura.'}</p>
        <button data-act="sync">Sincronizar agora</button> <button class="sm" data-act="sair">Sair</button>`
      : `<p>Entre com a mesma conta do app anterior para receber a base e as faixas marcadas em todos os aparelhos.</p>
        <form id="login" class="login"><input type="email" name="email" placeholder="e-mail" autocomplete="username" required>
        <input type="password" name="senha" placeholder="senha" autocomplete="current-password" required><button class="pri">Entrar</button></form>
        <p><button type="button" class="sm" data-act="esqueci">Esqueci a senha</button></p>
        <p class="hint">Não lembra o e-mail? Abra o app no celular ou no PC onde você já usava o app anterior: ele entra sozinho e mostra aqui o e-mail da conta.</p>`}
    </section>
    <section class="card">
      <h2>Base de pedidos</h2>
      ${m ? `<p>${esc(m.arquivo)}<br><span class="muted">Pedidos de ${dataBR(m.de)} a ${dataBR(m.ate)} · ${m.pdvsRgb} PDVs com RGB de ${m.compradores} compradores · importado ${dataHoraBR(m.importadoEm)}</span></p>` : '<p class="muted">Nenhuma base importada.</p>'}
      <button data-act="importar">Importar pedidos (CSV)</button>
      ${m?.semCatalogo?.length ? `<details><summary>${m.semCatalogo.length} produto(s) classificados pela descrição</summary><ul>${m.semCatalogo.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></details>` : ''}
      <p class="hint">Conta como RGB: cerveja em garrafa de vidro retornável de 600 ml, 300 ml e 1 L, conforme o cadastro de produtos. Long neck, lata e one way 600 não entram. Só pedidos de venda; cancelado e nota devolvida ficam fora.</p>
    </section>
    <section class="card"><h2>Base de clientes</h2>
      <p class="muted">${S.clientes ? `${S.clientes.length} clientes (bairro, endereço e dia de visita do RN), vindos da nuvem.` : 'Ainda não recebida. Ela vem da nuvem quando você entra na conta.'}</p></section>
    <p class="hint versao">NS Execução · versão ${APP_VERSION}</p>`;
}

/* ---------------- compartilhar / exportar ---------------- */
function listaAtual() { return ordenar(filtrar(false)); }
function textoLista() {
  const { tams, ordem } = marcasDaBase();
  const lista = listaAtual();
  const cab = `RGB${ui.marca ? ' ' + ui.marca : ''} · pedidos ${dataBR(S.pedidos.meta.de)} a ${dataBR(S.pedidos.meta.ate)}${ui.rn ? ' · RN ' + ui.rn : ''}${ui.cidade ? ' · ' + ui.cidade : ''}${ui.dia ? ' · visita ' + ui.dia : ''}`;
  const linhas = lista.map((p) => {
    const ms = ui.marca ? [ui.marca] : ordem.filter((mc) => Object.values(p.m[mc] || {}).some(comprou));
    return `${p.c} ${p.n} (${p.cid})${S.exec[p.c]?.feito ? ' [faixa OK]' : ''}\n` + ms.map((mc) => '   ' + mc + ': ' + (tams[mc] || TAMANHOS).map((t) => `${ROTULO_TAM[t]} ${comprou(p.m[mc]?.[t]) ? '✓' : '✗'}`).join('  ')).join('\n');
  });
  return `${cab}\n${lista.length} PDVs\n\n${linhas.join('\n')}`;
}
async function compartilhar() {
  const t = textoLista();
  if (navigator.share) { try { await navigator.share({ text: t }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(t); toast('Lista copiada: cole no WhatsApp'); } catch { alert(t); }
}
function baixarCSV() {
  const { tams, ordem } = marcasDaBase();
  const lin = [['Cod PDV', 'PDV', 'Cidade', 'Bairro', 'Setor', 'RN', 'Dia visita', 'Marca', '600', '300', '1L', 'Caixas entregues', 'Faixa executada', 'Data faixa', 'Obs']];
  for (const p of listaAtual()) {
    const ms = ui.marca ? [ui.marca] : ordem.filter((mc) => Object.values(p.m[mc] || {}).some(comprou));
    const cli = S.cli.get(p.c), ex = S.exec[p.c] || {};
    for (const mc of ms) {
      lin.push([p.c, p.n, p.cid, cli?.bairro || '', p.set, p.rn, diasVisita(p.c).join('/'), mc,
        ...TAMANHOS.map((t) => ((tams[mc] || []).includes(t) ? (comprou(p.m[mc]?.[t]) ? 'SIM' : 'NAO') : '')),
        String(Object.values(p.m[mc]).reduce((s, x) => s + x.cx, 0)).replace('.', ','), ex.feito ? 'SIM' : 'NAO', ex.em ? dataBR(ex.em) : '', ex.obs || '']);
    }
  }
  const csv = '﻿' + lin.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `RGB${ui.marca ? '_' + ui.marca.replace(/\s+/g, '') : ''}_${hoje()}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- nuvem (Supabase, mesma conta do app anterior) ---------------- */
const NUVEM = { url: 'https://ehdqrvufwwomqhcdhdkz.supabase.co', key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVoZHFydnVmd3dvbXFoY2RoZGt6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwMDI2NjEsImV4cCI6MjExMTU3ODY2MX0.mFE6zP7ittSPw_vE1y4eB6sUYHYzKTMvIY5W8QWUZTM' };
const sync = { rodando: false, erro: '', ultimo: null, timer: 0 };
const nv = () => (S.config.nuvem = S.config.nuvem || {});
async function authFetch(path, body) {
  const r = await fetch(NUVEM.url + path, { method: 'POST', headers: { apikey: NUVEM.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = j.msg || j.error_description || j.message || j.error || `Erro ${r.status}`;
    throw new Error({ 'Invalid login credentials': 'e-mail ou senha incorretos', 'Email not confirmed': 'confirme seu e-mail antes de entrar' }[m] || m);
  }
  return j;
}
async function guardarSessao(j) {
  Object.assign(nv(), { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000, user_id: j.user?.id || nv().user_id, email: j.user?.email || nv().email });
  await salvarConfig();
}
async function token() {
  const n = nv();
  if (!n.refresh_token) throw new Error('Não conectado');
  if (n.access_token && n.expires_at - 60000 > Date.now()) return n.access_token;
  await guardarSessao(await authFetch('/auth/v1/token?grant_type=refresh_token', { refresh_token: n.refresh_token }));
  return nv().access_token;
}
async function api(path, opts = {}) {
  const t = await token();
  const r = await fetch(NUVEM.url + path, Object.assign({}, opts, { headers: Object.assign({ apikey: NUVEM.key, Authorization: `Bearer ${t}` }, opts.headers || {}) }));
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 160)}`);
  return r;
}
const enviarLinhas = (rows) => api('/rest/v1/registros?on_conflict=user_id,store,id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows) });

function agendarSync(ms = 2000) { clearTimeout(sync.timer); sync.timer = setTimeout(sincronizar, ms); }
async function sincronizar() {
  if (sync.rodando || !nv().refresh_token || !navigator.onLine) return;
  sync.rodando = true; sync.erro = ''; mostrarSync();
  try {
    // recebe: base de pedidos, faixas e base de clientes
    const desde = S.config.syncDesde || '1970-01-01T00:00:00Z';
    let mudou = false, maior = desde;
    for (;;) {
      const r = await api(`/rest/v1/registros?select=store,id,data,deleted,atualizado,servidor_em&or=(store.in.(rgb,rgbExec),and(store.eq.base,id.eq.clientes))&servidor_em=gt.${encodeURIComponent(maior)}&order=servidor_em.asc&limit=500`);
      const rows = await r.json();
      for (const row of rows) {
        if (row.servidor_em > maior) maior = row.servidor_em;
        if (row.store === 'rgb' && row.id === 'pedidos' && !row.deleted && row.data?.meta) {
          if (!S.pedidos || row.data.meta.importadoEm > S.pedidos.meta.importadoEm) { S.pedidos = row.data; S.config.pedidosSujo = false; await kvSet('pedidos', S.pedidos); mudou = true; }
        } else if (row.store === 'rgbExec') {
          const loc = S.exec[row.id];
          if (!loc || (row.atualizado || '') > (loc.atualizado || '')) { S.exec[row.id] = Object.assign({}, row.data, { sujo: false }); mudou = true; }
        } else if (row.store === 'base' && row.id === 'clientes' && row.data?.lista) {
          usarClientes(row.data.lista); await kvSet('clientes', row.data.lista); mudou = true;
        }
      }
      if (rows.length < 500) break;
    }
    // envia: base de pedidos (se importada aqui) e faixas alteradas
    if (S.config.pedidosSujo && S.pedidos) {
      await enviarLinhas([{ store: 'rgb', id: 'pedidos', data: S.pedidos, deleted: false, atualizado: S.pedidos.meta.importadoEm }]);
      S.config.pedidosSujo = false;
    }
    const sujos = Object.entries(S.exec).filter(([, v]) => v.sujo);
    if (sujos.length) {
      await enviarLinhas(sujos.map(([id, v]) => ({ store: 'rgbExec', id, data: { feito: v.feito, em: v.em, obs: v.obs, atualizado: v.atualizado }, deleted: false, atualizado: v.atualizado })));
      for (const [, v] of sujos) v.sujo = false;
    }
    await kvSet('exec', S.exec);
    S.config.syncDesde = maior; await salvarConfig();
    sync.ultimo = new Date().toISOString();
    if (mudou) render();
  } catch (e) { sync.erro = e.message || String(e); }
  sync.rodando = false; mostrarSync();
}
function mostrarSync() {
  const b = $('#sync'); if (!b) return;
  const n = nv();
  b.textContent = !n.refresh_token ? 'Entrar' : sync.rodando ? 'Sincronizando…' : sync.erro ? 'Erro na nuvem' : navigator.onLine ? 'Nuvem ok' : 'Sem sinal';
  b.className = 'sync ' + (!n.refresh_token ? 'off' : sync.erro ? 'erro' : sync.rodando ? 'vai' : 'ok');
}
async function entrar(email, senha) {
  await guardarSessao(await authFetch('/auth/v1/token?grant_type=password', { email, password: senha }));
  S.config.syncDesde = ''; await salvarConfig();
  await sincronizar(); render();
}
async function esqueciSenha() {
  const email = (prompt('Digite o e-mail da conta. Chega um link para criar uma senha nova.', $('#login [name=email]')?.value || '') || '').trim();
  if (!email) return;
  try {
    await authFetch('/auth/v1/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { email });
    alert(`Se ${email} tiver conta, chega um e-mail em instantes (veja também o spam).\nAbra o link NESTE aparelho: o app abre já conectado para você criar a senha nova.`);
  } catch (e) { alert('Não foi possível enviar: ' + e.message); }
}
async function salvarNovaSenha(senha) {
  await api('/auth/v1/user', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: senha }) });
  S.trocarSenha = false;
}
/* volta do link do e-mail (recuperação de senha ou confirmação): #access_token=...&refresh_token=...&type=recovery */
async function lerLinkDoEmail() {
  const h = location.hash.replace(/^#/, '');
  if (!/(^|&)(access_token|error)=/.test(h)) return;
  const p = new URLSearchParams(h);
  history.replaceState(null, '', location.pathname + '#/conta');
  if (p.get('error')) { setTimeout(() => alert('O link do e-mail não vale mais (' + (p.get('error_description') || p.get('error')).replace(/\+/g, ' ') + '). Peça outro em "Esqueci a senha".'), 300); return; }
  await guardarSessao({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: Number(p.get('expires_in')) || 3600 });
  try { const u = await (await api('/auth/v1/user')).json(); Object.assign(nv(), { user_id: u.id, email: u.email }); await salvarConfig(); } catch {}
  S.config.syncDesde = ''; await salvarConfig();
  if (p.get('type') === 'recovery') S.trocarSenha = true;
}
async function sair() {
  if (!confirm('Sair da conta neste aparelho? Os dados continuam salvos aqui e na nuvem.')) return;
  try { await api('/auth/v1/logout', { method: 'POST' }); } catch {}
  S.config.nuvem = {}; await salvarConfig(); render();
}
/* aproveita o login do app anterior (mesmo endereço), sem pedir senha de novo */
async function migrarLogin() {
  if (nv().refresh_token || !indexedDB.databases) return;
  try {
    const dbs = await indexedDB.databases();
    if (!dbs.some((d) => d.name === 'nivel-servico')) return;
    const antigo = await new Promise((ok, erro) => { const r = indexedDB.open('nivel-servico'); r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); });
    if (!antigo.objectStoreNames.contains('config')) { antigo.close(); return; }
    const cfg = await new Promise((ok) => { const r = antigo.transaction('config').objectStore('config').get('main'); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); });
    antigo.close();
    if (cfg?.nuvem?.refresh_token) { S.config.nuvem = cfg.nuvem; await salvarConfig(); }
  } catch {}
}

/* ---------------- tela ---------------- */
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 2600); }
function rota() { const h = location.hash.replace(/^#\/?/, ''); const [r, a] = h.split('/'); return { r: r || 'rgb', a: decodeURIComponent(a || '') }; }
function render() {
  const { r, a } = rota();
  const v = $('#view');
  const foco = document.activeElement?.id === 'busca' ? $('#busca').selectionStart : null;
  v.innerHTML = r === 'pdv' ? viewPDV(a) : r === 'conta' ? viewConta() : viewRGB();
  $$('#nav a').forEach((x) => x.classList.toggle('on', x.dataset.r === (r === 'pdv' ? 'rgb' : r)));
  if (foco != null) { const b = $('#busca'); b.focus(); b.setSelectionRange(foco, foco); }
  mostrarSync();
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act],[data-marca],[data-tam]');
  if (!t) return;
  if (t.dataset.marca !== undefined) { ui.marca = t.dataset.marca; salvarUI(); render(); return; }
  if (t.dataset.tam) { const x = t.dataset.tam; ui.tam = ui.tam.includes(x) ? ui.tam.filter((y) => y !== x) : [...ui.tam, x]; salvarUI(); render(); return; }
  const act = t.dataset.act;
  if (act === 'importar') escolherArquivo();
  else if (act === 'csv') baixarCSV();
  else if (act === 'compartilhar') compartilhar();
  else if (act === 'sync') { await sincronizar(); render(); }
  else if (act === 'sair') sair();
  else if (act === 'esqueci') esqueciSenha();
  else if (act === 'ir-conta') location.hash = '#/conta';
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.faixa) { await marcarFaixa(t.dataset.faixa, t.checked); render(); toast(t.checked ? 'Faixa marcada como executada' : 'Faixa desmarcada'); return; }
  if (t.dataset.f) { ui[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value; salvarUI(); render(); }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'busca') { ui.busca = e.target.value; clearTimeout(render.t); render.t = setTimeout(render, 200); }
  if (e.target.id === 'obs') { const cod = rota().a; clearTimeout(marcarFaixa.t); marcarFaixa.t = setTimeout(() => marcarFaixa(cod, !!S.exec[cod]?.feito, e.target.value), 700); }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id === 'novasenha') {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('senha') !== f.get('senha2')) { alert('As duas senhas não são iguais.'); return; }
    try { await salvarNovaSenha(String(f.get('senha'))); toast('Senha nova salva'); render(); } catch (er) { alert('Não foi possível salvar: ' + er.message); }
    return;
  }
  if (e.target.id !== 'login') return;
  e.preventDefault();
  const f = new FormData(e.target), b = $('button', e.target);
  b.disabled = true; b.textContent = 'Entrando…';
  try { await entrar(String(f.get('email')).trim(), String(f.get('senha'))); toast('Conectado'); }
  catch (er) { alert('Não foi possível entrar: ' + er.message); b.disabled = false; b.textContent = 'Entrar'; }
});
$('#arquivo').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importar(f); });
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
window.addEventListener('online', () => { mostrarSync(); agendarSync(500); });
window.addEventListener('offline', mostrarSync);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') agendarSync(800); });
// arrastar o CSV para a janela (PC)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) importar(f); });

(async function iniciar() {
  db = await abrirDB();
  S.config = (await kvGet('config')) || {};
  S.pedidos = (await kvGet('pedidos')) || null;
  S.exec = (await kvGet('exec')) || {};
  usarClientes((await kvGet('clientes')) || null);
  await lerLinkDoEmail();
  await migrarLogin();
  render();
  agendarSync(300);
  setInterval(() => agendarSync(0), 5 * 60 * 1000);
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    let recarregou = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!recarregou) { recarregou = true; location.reload(); } });
  }
})();
