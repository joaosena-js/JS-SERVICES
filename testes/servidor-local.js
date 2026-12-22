// Site + API em http://localhost:3000 com banco em memória e dados fictícios.
// Painel de teste: um@teste.com / senha-de-teste / segundo fator 123456
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { iniciar } from './apoio.js';

await iniciar();
const raiz = fileURLToPath(new URL('..', import.meta.url));
const api = {
  cliente: await import('../api/cliente/[acao].js'),
  painel: await import('../api/painel/[acao].js'),
};
const { headers: regras } = JSON.parse(await readFile(join(raiz, 'vercel.json'), 'utf8'));
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.png': 'image/png',
};
const porta = Number(process.env.PORT || 3000);

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${porta}`);
  const [, pasta, grupo] = url.pathname.split('/');
  if (pasta === 'api' && Object.hasOwn(api, grupo) && api[grupo][req.method]) {
    const partes = [];
    for await (const p of req) partes.push(p);
    const r = await api[grupo][req.method](new Request(url, {
      method: req.method,
      headers: { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress },
      body: req.method === 'GET' ? undefined : Buffer.concat(partes),
    }));
    r.headers.forEach((valor, nome) => { if (nome !== 'set-cookie') res.setHeader(nome, valor); });
    res.setHeader('Set-Cookie', r.headers.getSetCookie());
    res.writeHead(r.status);
    return res.end(Buffer.from(await r.arrayBuffer()));
  }
  let caminho = normalize(url.pathname);
  if (caminho === '/') caminho = '/index.html';
  else if (!extname(caminho)) caminho += '.html';
  try {
    const arquivo = await readFile(join(raiz, caminho));
    const cabecalhos = { 'Content-Type': TIPOS[extname(caminho)] || 'application/octet-stream' };
    regras.filter((r) => new RegExp(`^${r.source}$`).test(url.pathname))
      .forEach((r) => r.headers.forEach((h) => { cabecalhos[h.key] = h.value; }));
    res.writeHead(200, cabecalhos);
    res.end(arquivo);
  } catch {
    res.writeHead(404).end('Não encontrado');
  }
}).listen(porta, () => console.log(`http://localhost:${porta}`));
