// Banco PostgreSQL em memória + Supabase simulado, para testar as funções
// de /api de ponta a ponta sem internet e sem dados reais.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

export const ATENDENTE = '11111111-1111-4111-8111-111111111111';
export const OUTRO = '22222222-2222-4222-8222-222222222222';
export const SEM_ACESSO = '33333333-3333-4333-8333-333333333333';
export const SENHA = 'senha-de-teste';
export const CODIGO_2F = '123456';

export async function iniciar() {
  const banco = new PGlite();
  await banco.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    insert into auth.users values ('${ATENDENTE}'), ('${OUTRO}'), ('${SEM_ACESSO}');`);
  await banco.exec(readFileSync(new URL('../supabase/migrations/001_atendimento.sql', import.meta.url), 'utf8'));
  await banco.exec(`insert into public.atendentes (id, nome)
    values ('${ATENDENTE}', 'Atendente Um'), ('${OUTRO}', 'Atendente Dois');`);

  Object.assign(process.env, {
    SUPABASE_URL: 'https://supabase.teste',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste',
    SUPABASE_SECRET_KEY: 'sb_secret_teste',
  });

  const contas = {
    'um@teste.com': { id: ATENDENTE, factors: [] },
    'dois@teste.com': { id: OUTRO, factors: [] },
    'fora@teste.com': { id: SEM_ACESSO, factors: [] },
  };
  const tokens = new Map();
  const avisos = [];
  let contador = 0;

  const criarSessao = (conta, aal) => {
    const corpo = Buffer.from(JSON.stringify({ sub: conta.id, aal, n: ++contador })).toString('base64url');
    const access_token = `x.${corpo}.x`;
    tokens.set(access_token, conta);
    tokens.set(`renovar-${contador}`, { conta, aal });
    return { access_token, refresh_token: `renovar-${contador}`, user: conta };
  };
  const responder = (dados, status = 200) => new Response(JSON.stringify(dados), { status });
  const real = globalThis.fetch;

  globalThis.fetch = async (url, opcoes = {}) => {
    const u = new URL(url);
    const corpo = typeof opcoes.body === 'string' ? JSON.parse(opcoes.body) : {};
    if (u.host === 'api.telegram.org') {
      avisos.push(corpo.text);
      if (process.env.TELEGRAM_FALHA) throw new Error('sem rede');
      return responder({ ok: true });
    }
    if (u.host === 'challenges.cloudflare.com') {
      return responder({ success: opcoes.body.get('response') === 'humano' });
    }
    if (u.host !== 'supabase.teste') return real(url, opcoes);

    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const funcao = u.pathname.split('/').pop();
      const nomes = Object.keys(corpo);
      try {
        const r = await banco.transaction(async (tx) => {
          await tx.exec('set local role service_role');
          return tx.query(
            `select public.${funcao}(${nomes.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`,
            nomes.map((n) => corpo[n]));
        });
        return responder(r.rows[0].r === undefined ? null : r.rows[0].r);
      } catch (erro) {
        return responder({ message: erro.message }, 400);
      }
    }

    const token = (opcoes.headers.Authorization || '').replace('Bearer ', '');
    const conta = tokens.get(token);
    const caminho = u.pathname.replace('/auth/v1', '');
    if (caminho === '/token') {
      if (u.searchParams.get('grant_type') === 'password') {
        const alvo = contas[corpo.email];
        return alvo && corpo.password === SENHA ? responder(criarSessao(alvo, 'aal1')) : responder({}, 400);
      }
      const antiga = tokens.get(corpo.refresh_token);
      return antiga ? responder(criarSessao(antiga.conta, antiga.aal)) : responder({}, 400);
    }
    if (!conta) return responder({}, 401);
    if (caminho === '/user') return responder(conta);
    if (caminho === '/factors') {
      const fator = { id: '99999999-9999-4999-8999-999999999999', factor_type: 'totp', status: 'unverified' };
      conta.factors = [fator];
      const qr = `data:image/svg+xml;utf-8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 9 9'><path d='M0 0h3v3H0zM6 0h3v3H6zM0 6h3v3H0zM4 4h2v2H4z'/></svg>`;
      return responder({ id: fator.id, totp: { qr_code: qr, secret: 'CHAVETESTE' } });
    }
    if (caminho.endsWith('/challenge')) return responder({ id: 'desafio' });
    if (caminho.endsWith('/verify')) {
      if (corpo.code !== CODIGO_2F) return responder({}, 422);
      conta.factors[0].status = 'verified';
      return responder(criarSessao(conta, 'aal2'));
    }
    if (caminho === '/logout') {
      tokens.delete(token);
      return responder({});
    }
    return responder({}, 200);
  };

  return { banco, avisos, tokens };
}

// Navegador simplificado: guarda cookies e envia a origem correta.
export function criarNavegador(rotas, ip = '10.0.0.1') {
  const cookies = new Map();
  const pedir = async (caminho, corpo, extras = {}) => {
    const modulo = caminho.startsWith('/api/cliente/') ? rotas.cliente : rotas.painel;
    const metodo = corpo === undefined ? 'GET' : 'POST';
    const resposta = await modulo[metodo](new Request(`https://site.teste${caminho}`, {
      method: metodo,
      headers: {
        host: 'site.teste',
        'x-forwarded-for': ip,
        cookie: [...cookies].map(([n, v]) => `${n}=${v}`).join('; '),
        ...(corpo === undefined ? {} : { origin: 'https://site.teste', 'content-type': 'application/json' }),
        ...extras,
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    }));
    for (const c of resposta.headers.getSetCookie()) {
      const [par] = c.split(';');
      const i = par.indexOf('=');
      if (/Max-Age=0/.test(c)) cookies.delete(par.slice(0, i));
      else cookies.set(par.slice(0, i), par.slice(i + 1));
    }
    return { status: resposta.status, dados: await resposta.json(), cookies: resposta.headers.getSetCookie() };
  };
  return { pedir, cookies };
}
