// ---------------------------------------------------------
// API DO PAINEL: /api/painel/<ação>
// O login fica em cookies que o JavaScript da página não lê.
// Nenhum dado é devolvido sem senha + segundo fator (aal2).
// ---------------------------------------------------------
import { ErroHttp, criarCookie, criarRotas, json, lerCookie, lerCorpo } from '../_lib/http.js';
import { confirmarTentativa, gerarCodigo, hashDoCodigo, reservarTentativa } from '../_lib/seguranca.js';
import { auth, rpc } from '../_lib/supabase.js';
import { formatarNumero } from '../_lib/telegram.js';
import { RESULTADOS, lerDepois, limparTexto, validarId, validarMensagem } from '../_lib/validacao.js';

const DOZE_HORAS = 12 * 60 * 60;
const LIMITES = { limite: 5, limiteIp: 20, minutos: 15 };
const ABAS = ['fila', 'meus', 'aguardando_cliente', 'encerrados'];

const cookiesDoLogin = (s) => [
  criarCookie('painel', s.access_token, DOZE_HORAS),
  criarCookie('painel_renovar', s.refresh_token, DOZE_HORAS),
];
const apagarCookies = () => [criarCookie('painel', '', 0), criarCookie('painel_renovar', '', 0)];

const semLogin = () => new ErroHttp(401, 'Entre para continuar.', { etapa: 'senha' });

// O token já foi conferido pelo Supabase antes de ler o nível de segurança.
function nivelDoToken(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).aal;
}

async function identificar(request) {
  let token = lerCookie(request, 'painel');
  let cookies = [];
  let usuario = token ? await auth('/user', { metodo: 'GET', token }) : { ok: false };
  if (!usuario.ok) {
    const renovar = lerCookie(request, 'painel_renovar');
    if (!renovar) throw semLogin();
    const nova = await auth('/token?grant_type=refresh_token', { corpo: { refresh_token: renovar } });
    if (!nova.ok) throw semLogin();
    token = nova.dados.access_token;
    cookies = cookiesDoLogin(nova.dados);
    usuario = await auth('/user', { metodo: 'GET', token });
    if (!usuario.ok) throw semLogin();
  }
  const fator = (usuario.dados.factors || []).find((f) => f.factor_type === 'totp' && f.status === 'verified');
  return { id: usuario.dados.id, token, cookies, fator, factors: usuario.dados.factors || [], aal: nivelDoToken(token) };
}

// Envolve as ações que exigem login completo e devolve cookies renovados.
const protegida = (acao) => async (request) => {
  const quem = await identificar(request);
  if (quem.aal !== 'aal2') {
    throw new ErroHttp(401, 'Confirme o segundo fator.', { etapa: quem.fator ? 'codigo' : 'cadastro' });
  }
  return json(await acao(request, quem.id), { cookies: quem.cookies });
};

async function entrar(request) {
  const corpo = await lerCorpo(request);
  const email = limparTexto(corpo.email).toLowerCase();
  const senha = typeof corpo.senha === 'string' ? corpo.senha : '';
  const recusa = () => new ErroHttp(401, 'E-mail ou senha não conferem.');
  if (!email || !senha || senha.length > 200) throw recusa();
  const tentativa = await reservarTentativa(request, 'login', email, LIMITES);
  const login = await auth('/token?grant_type=password', { corpo: { email, password: senha } });
  // A mesma resposta para senha errada e para conta que não é de atendente.
  if (!login.ok || !(await rpc('atendente_ativo', { p_id: login.dados.user.id }))) throw recusa();
  await confirmarTentativa(tentativa);
  const temFator = (login.dados.user.factors || []).some((f) => f.factor_type === 'totp' && f.status === 'verified');
  return json({ etapa: temFator ? 'codigo' : 'cadastro' }, { cookies: cookiesDoLogin(login.dados) });
}

// Primeiro acesso: gera o QR Code para o aplicativo autenticador.
async function cadastrarFator(request) {
  await lerCorpo(request);
  const quem = await identificar(request);
  if (quem.fator) throw new ErroHttp(409, 'O segundo fator já está cadastrado.', { etapa: 'codigo' });
  for (const antigo of quem.factors) {
    await auth(`/factors/${antigo.id}`, { metodo: 'DELETE', token: quem.token });
  }
  const novo = await auth('/factors', {
    token: quem.token,
    corpo: { factor_type: 'totp', friendly_name: 'Painel Nova Orbe', issuer: 'Nova Orbe' },
  });
  if (!novo.ok) throw new Error(`cadastro do segundo fator respondeu ${novo.status}`);
  return json({ fator: novo.dados.id, qr: novo.dados.totp.qr_code, chave: novo.dados.totp.secret }, { cookies: quem.cookies });
}

async function confirmarFator(request) {
  const corpo = await lerCorpo(request);
  const quem = await identificar(request);
  const codigo = String(corpo.codigo ?? '').replace(/\D/g, '');
  const fator = quem.fator?.id || validarId(corpo.fator);
  if (codigo.length !== 6) throw new ErroHttp(400, 'Digite os 6 números do aplicativo.');
  const tentativa = await reservarTentativa(request, 'codigo2f', quem.id, LIMITES);
  const desafio = await auth(`/factors/${fator}/challenge`, { token: quem.token, corpo: {} });
  if (!desafio.ok) throw new ErroHttp(400, 'Não foi possível confirmar o código. Entre de novo.');
  const login = await auth(`/factors/${fator}/verify`, {
    token: quem.token,
    corpo: { challenge_id: desafio.dados.id, code: codigo },
  });
  if (!login.ok) throw new ErroHttp(401, 'Código incorreto ou vencido.');
  await confirmarTentativa(tentativa);
  return json({ ok: true }, { cookies: cookiesDoLogin(login.dados) });
}

async function sair(request) {
  const token = lerCookie(request, 'painel');
  if (token) await auth('/logout?scope=local', { token }).catch(() => {});
  return json({ ok: true }, { cookies: apagarCookies() });
}

const estado = protegida(async (request, atendente) => {
  const q = new URL(request.url).searchParams;
  const dados = await rpc('painel_estado', {
    p_atendente: atendente,
    p_aba: ABAS.includes(q.get('aba')) ? q.get('aba') : 'fila',
    p_busca: limparTexto(q.get('busca')).slice(0, 80),
    p_conversa: q.get('conversa') ? validarId(q.get('conversa')) : null,
    p_depois: lerDepois(q.get('depois')),
  });
  dados.lista.forEach((a) => { a.numero = formatarNumero(a.numero); });
  if (dados.conversa) dados.conversa.numero = formatarNumero(dados.conversa.numero);
  return dados;
});

const assumir = protegida(async (request, atendente) => {
  await rpc('painel_assumir', { p_atendente: atendente, p_id: validarId((await lerCorpo(request)).id) });
  return { ok: true };
});

const responder = protegida(async (request, atendente) => {
  const corpo = await lerCorpo(request);
  await rpc('painel_responder', {
    p_atendente: atendente, p_id: validarId(corpo.id), p_texto: validarMensagem(corpo.texto),
  });
  return { ok: true };
});

const encerrar = protegida(async (request, atendente) => {
  const corpo = await lerCorpo(request);
  if (!RESULTADOS.includes(corpo.resultado)) throw new ErroHttp(400, 'Escolha o resultado do atendimento.');
  await rpc('painel_encerrar', { p_atendente: atendente, p_id: validarId(corpo.id), p_resultado: corpo.resultado });
  return { ok: true };
});

const novoCodigo = protegida(async (request, atendente) => {
  const id = validarId((await lerCorpo(request)).id);
  const celular = await rpc('painel_celular', { p_atendente: atendente, p_id: id });
  const codigo = gerarCodigo();
  await rpc('painel_novo_codigo', {
    p_atendente: atendente, p_id: id, p_codigo_hash: await hashDoCodigo(celular, codigo),
  });
  return { codigo };
});

const atender = criarRotas({
  GET: { estado },
  POST: {
    entrar, 'cadastrar-fator': cadastrarFator, 'confirmar-fator': confirmarFator, sair,
    assumir, responder, encerrar, 'novo-codigo': novoCodigo,
  },
});
export { atender as GET, atender as POST };
