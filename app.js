'use strict';
/* =========================================================================
   NS Execução — app de execução no PDV (offline primeiro, celular e PC)
   Módulo 1: RGB — quem está comprando cerveja em garrafa retornável
   (600 ml, 300 ml e 1 L), por marca, para decidir onde executar a faixa de RGB.
   Base: relatório "consulta-pedidos" (CSV). O Claude processa e publica a base
   criptografada (dados.enc); o celular baixa com a chave. Também dá para
   importar o CSV direto no aparelho. Faixas marcadas ficam no aparelho.
   ========================================================================= */
const APP_VERSION = '52';
const TAMANHOS = ['600', '300', '1L'];
const ROTULO_TAM = { 600: '600', 300: '300', '1L': '1 L' };
const DIAS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];
const ORDEM_MARCAS = ['Brahma', 'Skol', 'Antarctica', 'Original', 'Budweiser', 'Spaten', 'Stella Artois', 'Stella Pure Gold', 'Brahma Zero', 'Brahma Duplo Malte', 'Antarctica Subzero', 'Bohemia'];

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dataBR = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
const dataHoraBR = (iso) => { if (!iso) return ''; const d = new Date(iso), p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const fmtCx = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('pt-BR');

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

async function lerPedidos(file) {
  return processarPedidos(decodificar(await file.arrayBuffer()), file.name);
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
    S.pedidos = novo;
    await kvSet('pedidos', novo); await salvarConfig();
    render(); toast(`${novo.meta.pdvsRgb} PDVs com RGB importados`);
  } catch (e) { alert(e.message || String(e)); }
}
function escolherArquivo() { $('#arquivo').click(); }

/* ---------------- base de clientes (vem junto com a base publicada) ---------------- */
function usarClientes(lista) {
  S.clientes = lista || null; S.cli = new Map((lista || []).map((c) => [normCod(c.id), c]));
}
const diasVisita = (cod) => { const c = S.cli.get(cod); return c?.diaVisita ? c.diaVisita.split('/').map((d) => d.trim().toUpperCase()).filter(Boolean) : []; };

/* ---------------- faixa executada ---------------- */
async function marcarFaixa(cod, feito, obs) {
  const ant = S.exec[cod] || {};
  S.exec[cod] = { feito, em: feito ? (ant.feito ? ant.em : hoje()) : '', obs: obs ?? ant.obs ?? '', atualizado: new Date().toISOString() };
  await kvSet('exec', S.exec);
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
      ${chave() ? `<p class="hint">${est.baixando ? 'Buscando a base publicada…' : est.erro ? esc(est.erro) : 'Nenhuma base publicada ainda.'}</p>` : '<p class="hint">Ou abra o link com a chave para receber a base publicada (veja <a href="#/conta">Dados</a>).</p>'}</section>`;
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
  const m = S.pedidos?.meta;
  const feitas = Object.entries(S.exec).filter(([, v]) => v.feito);
  return `<section class="card">
      <h2>Base de pedidos</h2>
      ${m ? `<p>${esc(m.arquivo)}<br><span class="muted">Pedidos de ${dataBR(m.de)} a ${dataBR(m.ate)} · ${m.pdvsRgb} PDVs com RGB de ${m.compradores} compradores · atualizada ${dataHoraBR(m.importadoEm)}</span></p>` : '<p class="muted">Nenhuma base neste aparelho.</p>'}
      ${chave() ? `<p class="muted">${est.baixando ? 'Buscando…' : est.erro ? esc(est.erro) : est.ultimo ? 'Conferido ' + dataHoraBR(est.ultimo) + '. Atualiza sozinha ao abrir o app com internet.' : 'Atualiza sozinha ao abrir o app com internet.'}</p>
        <button class="pri" data-act="baixar">Buscar base nova</button> <button class="sm" data-act="trocar-chave">Trocar chave</button>`
      : `<p>Digite a chave (ou abra o link com a chave) para receber a base publicada:</p>
        <form id="formchave" class="login"><input name="chave" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" autocomplete="off" autocapitalize="characters" required><button class="pri">Salvar chave</button></form>`}
      <p><button class="sm" data-act="importar">Importar CSV neste aparelho</button></p>
      ${m?.semCatalogo?.length ? `<details><summary>${m.semCatalogo.length} produto(s) classificados pela descrição</summary><ul>${m.semCatalogo.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></details>` : ''}
      <p class="hint">Conta como RGB: cerveja em garrafa de vidro retornável de 600 ml, 300 ml e 1 L, conforme o cadastro de produtos. Long neck, lata e one way 600 não entram. Só pedidos de venda; cancelado e nota devolvida ficam fora.</p>
    </section>
    <section class="card"><h2>Faixas executadas</h2>
      <p>${feitas.length} PDV(s) com faixa RGB marcada neste aparelho.</p>
      ${feitas.length ? '<button data-act="enviar-faixas">Enviar faixas</button> <button class="sm" data-act="csv-faixas">Baixar CSV</button>' : ''}
      <p class="hint">As marcações ficam guardadas neste aparelho. Para um relatório, envie a lista.</p></section>
    <p class="hint versao">NS Execução · versão ${APP_VERSION}${S.clientes ? ` · ${S.clientes.length} clientes com endereço e dia de visita` : ''}</p>`;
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
  baixarArquivo(lin, `RGB${ui.marca ? '_' + ui.marca.replace(/\s+/g, '') : ''}_${hoje()}.csv`);
}

/* ---------------- base publicada ---------------- */
function linhasFaixas() {
  const porCod = new Map((S.pedidos?.pdvs || []).map((p) => [p.c, p]));
  return Object.entries(S.exec).filter(([, v]) => v.feito).map(([c, v]) => ({ c, v, p: porCod.get(c) })).sort((a, b) => (a.v.em || '').localeCompare(b.v.em || ''));
}
async function enviarFaixas() {
  const l = linhasFaixas();
  const t = `Faixas RGB executadas (${l.length})\n\n` + l.map(({ c, v, p }) => `${dataBR(v.em)} · ${c} ${p?.n || ''}${p ? ` (${p.cid} · ${p.rn})` : ''}${v.obs ? `\n   ${v.obs}` : ''}`).join('\n');
  if (navigator.share) { try { await navigator.share({ text: t }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(t); toast('Lista copiada'); } catch { alert(t); }
}
function csvFaixas() {
  const lin = [['Data', 'Cod PDV', 'PDV', 'Cidade', 'Setor', 'RN', 'Obs']].concat(linhasFaixas().map(({ c, v, p }) => [dataBR(v.em), c, p?.n || '', p?.cid || '', p?.set || '', p?.rn || '', v.obs || '']));
  baixarArquivo(lin, `Faixas_RGB_${hoje()}.csv`);
}
function baixarArquivo(lin, nome) {
  const csv = '\ufeff' + lin.map((r) => r.map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = nome; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const chave = () => { try { return localStorage.getItem('nsx-chave') || ''; } catch { return ''; } };
const est = { baixando: false, erro: '', ultimo: null };
async function baixarBase(manual) {
  if (est.baixando || !chave()) { mostrarSync(); return; }
  est.baixando = true; est.erro = ''; mostrarSync();
  try {
    const r = await fetch('dados.enc?t=' + Date.now(), { cache: 'no-store' });
    if (r.status === 404) throw new Error('Nenhuma base publicada ainda.');
    if (!r.ok) throw new Error('Erro ao buscar a base (' + r.status + ')');
    const pac = await r.json();
    if (S.pedidos && S.pedidos.meta.importadoEm >= pac.gerado) { if (manual) toast('A base já é a mais nova'); }
    else {
      let dados;
      try { dados = await decifrar(pac, chave()); } catch { throw new Error('Chave errada: confira a chave em Dados.'); }
      S.pedidos = dados.pedidos; await kvSet('pedidos', S.pedidos);
      if (dados.clientes) { usarClientes(dados.clientes); await kvSet('clientes', dados.clientes); }
      toast(`Base nova: pedidos de ${dataBR(pac.de)} a ${dataBR(pac.ate)}`);
    }
    est.ultimo = new Date().toISOString();
  } catch (e) { est.erro = navigator.onLine ? e.message : 'Sem internet: usando a base guardada.'; }
  est.baixando = false; render();
}
function mostrarSync() {
  const b = $('#sync'); if (!b) return;
  const m = S.pedidos?.meta;
  b.textContent = !chave() ? 'Sem chave' : est.baixando ? 'Atualizando…' : m ? `Base até ${dataBR(m.ate)}` : 'Sem base';
  b.className = 'sync ' + (!chave() ? 'off' : est.baixando ? 'vai' : est.erro && /Chave/.test(est.erro) ? 'erro' : m ? 'ok' : 'off');
}
async function salvarChave(k) {
  if (limpaChave(k).length < 16) { alert('Chave incompleta.'); return; }
  try { localStorage.setItem('nsx-chave', limpaChave(k)); } catch {}
  await baixarBase(true);
}
/* link com a chave: .../#chave=XXXX-XXXX-... (fica só no aparelho; o que vem depois do # não vai para o servidor) */
function lerChaveDoLink() {
  const m = location.hash.match(/chave=([A-Za-z0-9-]+)/);
  if (!m) return;
  try { localStorage.setItem('nsx-chave', limpaChave(m[1])); } catch {}
  history.replaceState(null, '', location.pathname + '#/rgb');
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
  else if (act === 'baixar') await baixarBase(true);
  else if (act === 'trocar-chave') { if (confirm('Trocar a chave deste aparelho?')) { try { localStorage.removeItem('nsx-chave'); } catch {} render(); } }
  else if (act === 'enviar-faixas') enviarFaixas();
  else if (act === 'csv-faixas') csvFaixas();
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
  if (e.target.id !== 'formchave') return;
  e.preventDefault();
  await salvarChave(new FormData(e.target).get('chave'));
});
$('#arquivo').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importar(f); });
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
window.addEventListener('online', () => baixarBase());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') baixarBase(); });
// arrastar o CSV para a janela (PC)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) importar(f); });

(async function iniciar() {
  db = await abrirDB();
  S.config = (await kvGet('config')) || {};
  S.pedidos = (await kvGet('pedidos')) || null;
  S.exec = (await kvGet('exec')) || {};
  usarClientes((await kvGet('clientes')) || null);
  lerChaveDoLink();
  render();
  baixarBase();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    let recarregou = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!recarregou) { recarregou = true; location.reload(); } });
  }
})();
