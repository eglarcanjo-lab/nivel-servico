/* Núcleo compartilhado entre o app (navegador) e o script de publicação (Node):
   leitura do relatório de pedidos, classificação RGB e criptografia da base publicada. */
'use strict';
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const normCod = (s) => String(s ?? '').replace(/[="\s]/g, '').replace(/^0+(?=\d)/, '');
const titulo = (s) => String(s || '').toLowerCase().replace(/(^|\s|-|\/)(\S)/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(De|Da|Do|Dos|Das|E)\b/g, (m) => m.toLowerCase());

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
function processarPedidos(text, arquivo) {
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
  return { meta: { arquivo, importadoEm: new Date().toISOString(), de, ate, itens, compradores: compradores.size, pdvsRgb: pdvs.size, semCatalogo: [...semCatalogo].slice(0, 30) },
           pdvs: [...pdvs.values()] };
}

function decodificar(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

/* ---------------- base publicada (criptografada: AES-GCM, chave derivada por PBKDF2) ---------------- */
const limpaChave = (k) => String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const b64e = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function chaveAES(chave, salt, iter, uso) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(limpaChave(chave)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [uso]);
}
async function cifrar(obj, chave) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iter = 200000;
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await chaveAES(chave, salt, iter, 'encrypt'), new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, gerado: obj.pedidos.meta.importadoEm, de: obj.pedidos.meta.de, ate: obj.pedidos.meta.ate, iter, salt: b64e(salt), iv: b64e(iv), dados: b64e(new Uint8Array(ct)) };
}
async function decifrar(p, chave) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(p.iv) }, await chaveAES(chave, b64d(p.salt), p.iter, 'decrypt'), b64d(p.dados));
  return JSON.parse(new TextDecoder().decode(pt));
}
