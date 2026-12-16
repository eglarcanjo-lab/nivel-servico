# NS Execução

App de execução no PDV (PWA, funciona offline). Recomeçado do zero na versão 50;
o app anterior (v43) está na tag `app-antigo-v43`.

## Módulo RGB
Quem está comprando cerveja em garrafa de vidro retornável (600 ml, 300 ml e 1 L), por marca,
com checklist por PDV e marcação de "faixa RGB executada".

## Como a base chega no celular
- `tools/publicar.js <pedidos.csv> [clientes.csv]` processa o relatório "consulta-pedidos"
  (e a base de clientes, para endereço e dia de visita) e grava `dados.enc`,
  **criptografado** (AES-GCM, chave PBKDF2). O repositório é público: sem a chave, o arquivo não abre.
- A chave fica fora do repositório. O celular recebe a chave uma vez pelo link `#chave=…`
  e baixa sozinho cada base nova publicada.
- Também dá para importar o CSV direto no aparelho (Dados → Importar CSV).
- As faixas marcadas ficam no aparelho (Dados → Enviar faixas para relatório).

Dados reais em texto aberto (CSV, planilhas, JSON) nunca entram no repositório.
