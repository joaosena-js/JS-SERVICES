import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { ATENDENTE, CODIGO_2F, SENHA, criarNavegador, iniciar } from './apoio.js';

let banco;
let avisos;
let rotas;
let ultimoIp = 0;
const navegador = (ip) => criarNavegador(rotas, ip || `10.1.0.${++ultimoIp}`);
const pessoa = (extra = {}) => ({
  nome: 'Maria', sobrenome: 'Souza', celular: '(92) 98888-0001', email: '', tipo: 'planilha', detalhe: 'Controle de estoque', ...extra,
});

async function abrir(extra) {
  const n = navegador();
  const r = await n.pedir('/api/cliente/abrir', pessoa(extra));
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  return { n, ...r.dados };
}
const idDe = async (numero) =>
  (await banco.query('select id from atendimentos where numero = $1', [Number(numero.slice(3))])).rows[0].id;

async function logar(email) {
  const n = navegador();
  const r = await n.pedir('/api/painel/entrar', { email, senha: SENHA });
  assert.equal(r.status, 200);
  let fator;
  if (r.dados.etapa === 'cadastro') fator = (await n.pedir('/api/painel/cadastrar-fator', {})).dados.fator;
  assert.equal((await n.pedir('/api/painel/confirmar-fator', { codigo: CODIGO_2F, fator })).status, 200);
  return n;
}

before(async () => {
  ({ banco, avisos } = await iniciar());
  rotas = { cliente: await import('../api/cliente/[acao].js'), painel: await import('../api/painel/[acao].js') };
});

test('abre atendimento com número, código, mensagem inicial e cookie protegido', async () => {
  const n = navegador();
  const r = await n.pedir('/api/cliente/abrir', pessoa());
  assert.match(r.dados.numero, /^NO-\d{4}$/);
  assert.match(r.dados.codigo, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  assert.match(r.cookies[0], /^__Host-atendimento=.*HttpOnly; Secure; SameSite=Lax$/);
  const e = (await n.pedir('/api/cliente/estado')).dados;
  assert.equal(e.status, 'aguardando_atendimento');
  assert.deepEqual(e.mensagens.map((m) => m.autor), ['cliente', 'sistema']);
  assert.ok(e.mensagens[1].texto.includes(r.dados.numero));
});

test('valida os campos no servidor', async () => {
  const r = await navegador().pedir('/api/cliente/abrir', pessoa({ nome: ' ', celular: '123', tipo: 'x', email: 'a@' }));
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.dados.campos).sort(), ['celular', 'email', 'nome', 'tipo']);
});

test('código e sessão não ficam em texto no banco', async () => {
  const { n, codigo } = await abrir();
  const tudo = JSON.stringify([
    (await banco.query('select * from atendimentos')).rows, (await banco.query('select * from sessoes_cliente')).rows]);
  assert.ok(!tudo.includes(codigo) && !tudo.includes(codigo.replace('-', '')));
  assert.ok(!tudo.includes(n.cookies.get('__Host-atendimento')));
});

test('celular e código retomam a conversa em outro aparelho; celular sozinho não', async () => {
  const { numero, codigo } = await abrir({ celular: '92988880002' });
  const outro = navegador();
  assert.equal((await outro.pedir('/api/cliente/retomar', { celular: '92988880002', codigo: '' })).status, 401);
  assert.equal((await outro.pedir('/api/cliente/retomar', { celular: '92988880003', codigo })).status, 401);
  assert.equal((await outro.pedir('/api/cliente/estado')).status, 401);
  const r = await outro.pedir('/api/cliente/retomar', { celular: '+55 92 98888-0002', codigo: codigo.toLowerCase() });
  assert.equal(r.status, 200);
  assert.equal((await outro.pedir('/api/cliente/estado')).dados.numero, numero);
});

test('bloqueia a sexta tentativa, mesmo com o código certo e outros IPs', async () => {
  const { n, codigo } = await abrir({ celular: '92988880004' });
  for (let i = 0; i < 5; i++) {
    assert.equal((await navegador().pedir('/api/cliente/retomar', { celular: '92988880004', codigo: 'AAAA-AAAA' })).status, 401);
  }
  assert.equal((await navegador().pedir('/api/cliente/retomar', { celular: '92988880004', codigo })).status, 429);
  assert.equal((await n.pedir('/api/cliente/estado')).status, 200, 'quem já está dentro continua');
  await banco.exec("update tentativas_acesso set criado_em = criado_em - interval '16 minutes'");
  assert.equal((await navegador().pedir('/api/cliente/retomar', { celular: '92988880004', codigo })).status, 200);
});

test('chamadas simultâneas não passam do limite de tentativas', async () => {
  await abrir({ celular: '92988880005' });
  const rs = await Promise.all(Array.from({ length: 12 }, () =>
    navegador().pedir('/api/cliente/retomar', { celular: '92988880005', codigo: 'BBBB-BBBB' })));
  assert.equal(rs.filter((r) => r.status === 401).length, 5);
  assert.equal(rs.filter((r) => r.status === 429).length, 7);
});

test('informar o número de outro atendimento não muda a conversa devolvida', async () => {
  const a = await abrir({ nome: 'Ana', celular: '92988880006' });
  const b = await abrir({ nome: 'Bia', celular: '92988880007' });
  const id = await idDe(b.numero);
  const r = await a.n.pedir(`/api/cliente/estado?id=${id}&numero=${b.numero}&conversa=${id}`);
  assert.equal(r.dados.nome, 'Ana');
});

test('novo código derruba o anterior e as outras sessões', async () => {
  const { n, codigo } = await abrir({ celular: '92988880008' });
  const outro = navegador();
  await outro.pedir('/api/cliente/retomar', { celular: '92988880008', codigo });
  const novo = (await n.pedir('/api/cliente/novo-codigo', {})).dados.codigo;
  assert.equal((await outro.pedir('/api/cliente/estado')).status, 401);
  assert.equal((await n.pedir('/api/cliente/estado')).status, 200);
  assert.equal((await outro.pedir('/api/cliente/retomar', { celular: '92988880008', codigo })).status, 401);
  assert.equal((await outro.pedir('/api/cliente/retomar', { celular: '92988880008', codigo: novo })).status, 200);
});

test('sair encerra a sessão também no servidor', async () => {
  const { n } = await abrir({ celular: '92988880009' });
  const copia = n.cookies.get('__Host-atendimento');
  await n.pedir('/api/cliente/sair', {});
  n.cookies.set('__Host-atendimento', copia);
  assert.equal((await n.pedir('/api/cliente/estado')).status, 401);
});

test('recusa gravação vinda de outro site ou sem origem', async () => {
  const { n } = await abrir({ celular: '92988880010' });
  for (const origin of ['https://golpe.teste', 'null', 'https://site.teste.golpe.com']) {
    assert.equal((await n.pedir('/api/cliente/enviar', { texto: 'x' }, { origin })).status, 403);
  }
});

test('campo armadilha e verificação de robô impedem a abertura', async () => {
  assert.equal((await navegador().pedir('/api/cliente/abrir', pessoa({ site: 'http://spam' }))).status, 400);
  process.env.TURNSTILE_SECRET_KEY = 'x';
  assert.equal((await navegador().pedir('/api/cliente/abrir', pessoa())).status, 400);
  assert.equal((await navegador().pedir('/api/cliente/abrir', pessoa({ robo: 'humano' }))).status, 201);
  delete process.env.TURNSTILE_SECRET_KEY;
});

test('limita aberturas por IP', async () => {
  const n = navegador('10.9.9.9');
  const status = [];
  for (let i = 0; i < 11; i++) status.push((await n.pedir('/api/cliente/abrir', pessoa())).status);
  assert.equal(status.filter((s) => s === 201).length, 10);
  assert.equal(status[10], 429);
});

test('aviso no Telegram não leva dados pessoais e a falha dele não impede o atendimento', async () => {
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', TELEGRAM_FALHA: '1' });
  const { numero } = await abrir({ nome: 'Zuleide', celular: '92988880011' });
  const aviso = avisos.at(-1);
  assert.ok(aviso.includes(numero) && aviso.includes('Planilha'));
  assert.ok(!/Zuleide|Souza|98888/.test(aviso));
  delete process.env.TELEGRAM_BOT_TOKEN;
});

test('painel só responde com senha e segundo fator', async () => {
  const n = navegador();
  assert.equal((await n.pedir('/api/painel/estado')).status, 401);
  assert.equal((await n.pedir('/api/painel/entrar', { email: 'um@teste.com', senha: 'errada' })).status, 401);
  assert.equal((await n.pedir('/api/painel/entrar', { email: 'fora@teste.com', senha: SENHA })).status, 401);
  assert.equal(n.cookies.size, 0);
  assert.equal((await n.pedir('/api/painel/entrar', { email: 'um@teste.com', senha: SENHA })).status, 200);
  const id = await idDe('NO-0001');
  for (const [rota, corpo] of [['estado'], ['assumir', { id }], ['responder', { id, texto: 'x' }],
    ['encerrar', { id, resultado: 'aceito' }], ['novo-codigo', { id }]]) {
    assert.equal((await n.pedir(`/api/painel/${rota}`, corpo)).status, 401, rota);
  }
  const { fator } = (await n.pedir('/api/painel/cadastrar-fator', {})).dados;
  assert.equal((await n.pedir('/api/painel/confirmar-fator', { codigo: '000000', fator })).status, 401);
  assert.equal((await n.pedir('/api/painel/confirmar-fator', { codigo: CODIGO_2F, fator })).status, 200);
  assert.equal((await n.pedir('/api/painel/estado')).status, 200);
  assert.equal((await n.pedir('/api/painel/cadastrar-fator', {})).status, 409);
});

test('login vencido é renovado sem perder o segundo fator', async () => {
  const n = await logar('um@teste.com');
  n.cookies.set('__Host-painel', 'vencido');
  assert.equal((await n.pedir('/api/painel/estado')).status, 200);
  assert.notEqual(n.cookies.get('__Host-painel'), 'vencido');
});

test('dois atendentes assumindo juntos resultam em um responsável', async () => {
  const { numero } = await abrir({ celular: '92988880012' });
  const id = await idDe(numero);
  const [a, b] = [await logar('um@teste.com'), await logar('dois@teste.com')];
  const rs = await Promise.all([a.pedir('/api/painel/assumir', { id }), b.pedir('/api/painel/assumir', { id })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  const perdeu = rs[0].status === 409 ? a : b;
  assert.equal((await perdeu.pedir('/api/painel/responder', { id, texto: 'oi' })).status, 409);
  assert.equal((await perdeu.pedir('/api/painel/encerrar', { id, resultado: 'aceito' })).status, 409);
  assert.equal((await perdeu.pedir('/api/painel/novo-codigo', { id })).status, 409);
});

test('status acompanha quem escreveu, encerra, reabre em 30 dias e recusa depois', async () => {
  const { n, numero } = await abrir({ celular: '92988880013' });
  const id = await idDe(numero);
  const p = await logar('um@teste.com');
  const status = async () => (await n.pedir('/api/cliente/estado')).dados.status;
  await p.pedir('/api/painel/assumir', { id });
  assert.equal(await status(), 'em_atendimento');
  await p.pedir('/api/painel/responder', { id, texto: 'Qual o prazo?' });
  assert.equal(await status(), 'aguardando_cliente');
  await n.pedir('/api/cliente/enviar', { texto: 'Sexta' });
  assert.equal(await status(), 'em_atendimento');
  assert.equal((await p.pedir('/api/painel/encerrar', { id, resultado: 'inventado' })).status, 400);
  await p.pedir('/api/painel/encerrar', { id, resultado: 'aceito' });
  assert.equal(await status(), 'encerrado');
  await n.pedir('/api/cliente/enviar', { texto: 'Mais uma coisa' });
  assert.equal(await status(), 'aguardando_atendimento');
  await p.pedir('/api/painel/encerrar', { id, resultado: 'aceito' });
  await banco.query("update atendimentos set encerrado_em = now() - interval '31 days' where id = $1", [id]);
  assert.equal((await n.pedir('/api/cliente/enviar', { texto: 'tarde' })).status, 409);
  const eventos = (await banco.query('select tipo from eventos where atendimento_id = $1 order by id', [id])).rows.map((e) => e.tipo);
  assert.deepEqual(eventos, ['aberto', 'assumido', 'atendente_respondeu', 'cliente_respondeu', 'encerrado', 'reaberto', 'encerrado']);
});

test('busca trata o texto como texto e encontra por nome, número e celular', async () => {
  const { numero } = await abrir({ nome: 'Procurada', sobrenome: "D'Ávila", celular: '92977770014' });
  const p = await logar('um@teste.com');
  const buscar = async (b) => (await p.pedir(`/api/painel/estado?aba=fila&busca=${encodeURIComponent(b)}`)).dados.lista;
  for (const b of ['procurada', "d'ávila", numero, '97777-0014']) {
    assert.ok((await buscar(b)).some((a) => a.numero === numero), b);
  }
  assert.equal((await buscar("' or 1=1 --")).length, 0);
  assert.equal((await buscar('%')).length, 0);
});

test('mensagem com HTML é guardada e devolvida como texto', async () => {
  const { n } = await abrir({ celular: '92988880015' });
  const texto = '<script>alert(1)</script>';
  await n.pedir('/api/cliente/enviar', { texto });
  assert.equal((await n.pedir('/api/cliente/estado')).dados.mensagens.at(-1).texto, texto);
  assert.equal((await n.pedir('/api/cliente/enviar', { texto: 'a'.repeat(2001) })).status, 400);
});

test('rotina diária encerra parados e apaga dados pessoais após 6 meses', async () => {
  const parado = await abrir({ celular: '92988880016' });
  const antigo = await abrir({ celular: '92988880017' });
  const [idParado, idAntigo] = [await idDe(parado.numero), await idDe(antigo.numero)];
  await banco.query(`update atendimentos set status = 'aguardando_cliente', atendente_id = '${ATENDENTE}',
    ultima_mensagem_em = now() - interval '8 days' where id = $1`, [idParado]);
  await banco.query(`update atendimentos set status = 'encerrado', encerrado_em = now() - interval '7 months' where id = $1`, [idAntigo]);
  await banco.exec('select rotina_diaria()');
  const a = (await banco.query('select * from atendimentos where id = $1', [idParado])).rows[0];
  assert.deepEqual([a.status, a.resultado], ['encerrado', 'sem_resposta']);
  const b = (await banco.query('select * from atendimentos where id = $1', [idAntigo])).rows[0];
  assert.deepEqual([b.nome, b.celular, b.codigo_hash], ['', '', null]);
  assert.equal((await banco.query('select 1 from mensagens where atendimento_id = $1', [idAntigo])).rows.length, 0);
  assert.equal((await antigo.n.pedir('/api/cliente/estado')).status, 401);
});

test('visitante e usuário comum não acessam tabelas nem funções do banco', async () => {
  for (const papel of ['anon', 'authenticated']) {
    for (const sql of ['select * from atendimentos', 'select * from mensagens', "select cliente_sessao('x')",
      'select rotina_diaria()', `select atendente_ativo('${ATENDENTE}')`]) {
      await assert.rejects(banco.transaction(async (tx) => {
        await tx.exec(`set local role ${papel}`);
        await tx.query(sql);
      }), /permission denied/, `${papel}: ${sql}`);
    }
  }
});
