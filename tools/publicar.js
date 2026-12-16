#!/usr/bin/env node
/* Publica a base do app: lê o CSV de pedidos (consulta-pedidos) e, se houver, a base de
   clientes (PY050094), processa com o mesmo código do app e grava dados.enc criptografado.
   Uso: node tools/publicar.js <pedidos.csv> [clientes.csv]
   A chave fica em ../chave-app-ns.txt (fora do repositório). */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const raiz = path.join(__dirname, '..');
for (const f of ['catalogo.js', 'nucleo.js']) vm.runInThisContext(fs.readFileSync(path.join(raiz, f), 'utf8'), { filename: f });
const { processarPedidos, decodificar, cifrar, decifrar, parseCSV, norm, normCod, limpaChave } = vm.runInThisContext('({ processarPedidos, decodificar, cifrar, decifrar, parseCSV, norm, normCod, limpaChave })');

const arqChave = path.join(raiz, '..', 'chave-app-ns.txt');
function lerChave() {
  if (fs.existsSync(arqChave)) return fs.readFileSync(arqChave, 'utf8').trim();
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = require('crypto').randomBytes(20);
  const k = [...b].map((x) => A[x % A.length]).join('').match(/.{4}/g).join('-');
  fs.writeFileSync(arqChave, k + '\n');
  console.log('Chave nova criada em', arqChave);
  return k;
}
const COLS_CLI = { id: 'cod pdv', fantasia: 'nome fantasia', razao: 'razao social', endereco: 'endereco', complemento: 'complemento', bairro: 'bairro', cidade: 'cidade',
  telefone: 'telefone(s)', setor: 'setor vde', diaVisita: 'dia de visita do vde', status: 'status do pdv' };
function lerClientes(file) {
  const text = decodificar(fs.readFileSync(file)).replace(/^\ufeff/, '');
  const first = text.slice(0, text.indexOf('\n'));
  const rows = parseCSV(text, first.split(';').length >= first.split(',').length ? ';' : ',');
  const head = rows.shift().map(norm);
  const ix = Object.fromEntries(Object.entries(COLS_CLI).map(([k, h]) => [k, head.indexOf(h)]));
  if (ix.id < 0) throw new Error('Base de clientes sem a coluna "Cód PDV"');
  const out = [];
  for (const r of rows) {
    if (r.length < head.length / 2) continue;
    if (ix.status >= 0 && norm(r[ix.status]) !== 'ativo') continue;
    const o = {};
    for (const [k, i] of Object.entries(ix)) if (k !== 'status') o[k] = i >= 0 ? String(r[i] ?? '').trim() : '';
    o.id = normCod(o.id); if (o.id) out.push(o);
  }
  return out;
}

(async () => {
  const [pedArq, cliArq] = process.argv.slice(2);
  if (!pedArq) { console.error('Uso: node tools/publicar.js <pedidos.csv> [clientes.csv]'); process.exit(1); }
  const pedidos = processarPedidos(decodificar(fs.readFileSync(pedArq)), path.basename(pedArq));
  if (!pedidos.pdvs.length) throw new Error('Nenhuma compra de RGB no arquivo');
  const clientes = cliArq ? lerClientes(cliArq) : null;
  const chave = lerChave();
  const pac = await cifrar({ pedidos, clientes }, chave);
  const volta = await decifrar(pac, chave);
  if (volta.pedidos.pdvs.length !== pedidos.pdvs.length) throw new Error('Falha na conferência da criptografia');
  fs.writeFileSync(path.join(raiz, 'dados.enc'), JSON.stringify(pac));
  const m = pedidos.meta;
  console.log(`dados.enc: pedidos ${m.de} a ${m.ate}, ${m.pdvsRgb} PDVs com RGB de ${m.compradores} compradores, ${m.itens} itens` +
    (clientes ? `, ${clientes.length} clientes` : '') + `, ${(fs.statSync(path.join(raiz, 'dados.enc')).size / 1024).toFixed(0)} KB`);
  if (m.semCatalogo.length) console.log('Classificados pela descrição:', m.semCatalogo.join(' | '));
  console.log(`Link: https://eglarcanjo-lab.github.io/nivel-servico/#chave=${chave}`);
})().catch((e) => { console.error('ERRO:', e.message); process.exit(1); });
