// ---------------------------------------------------------
// API DO CLIENTE: /api/cliente/<ação>
// ---------------------------------------------------------
import { ErroHttp, criarCookie, criarRotas, json, lerCookie, lerCorpo, lerIp, origemDoSite } from '../_lib/http.js';
import {
  conferirRobo, confirmarTentativa, gerarCodigo, gerarToken, hashDoCodigo, hashDoToken,
  normalizarCodigo, reservarTentativa,
} from '../_lib/seguranca.js';
import { rpc } from '../_lib/supabase.js';
import { avisarAtendente, formatarNumero } from '../_lib/telegram.js';
import { TIPOS, lerDepois, normalizarCelular, validarAbertura, validarMensagem } from '../_lib/validacao.js';

const TRINTA_DIAS = 30 * 24 * 60 * 60;
const cookieDaSessao = (token) => criarCookie('atendimento', token, TRINTA_DIAS);
const apagarCookie = () => criarCookie('atendimento', '', 0);

function sessao(request) {
  const token = lerCookie(request, 'atendimento');
  if (!token) throw new ErroHttp(401, 'Entre com o celular e o código.', { codigo: 'sem_sessao' });
  return hashDoToken(token);
}

async function config() {
  return json({
    turnstile: process.env.TURNSTILE_SITE_KEY || null,
    horario: process.env.HORARIO_ATENDIMENTO || null,
  });
}

async function abrir(request) {
  const corpo = await lerCorpo(request);
  // Campo armadilha: fica escondido na tela, só robôs preenchem.
  if (corpo.site) throw new ErroHttp(400, 'Não foi possível enviar. Tente de novo.');
  const dados = validarAbertura(corpo);
  await reservarTentativa(request, 'abrir', lerIp(request), { limite: 10, limiteIp: 10, minutos: 60 });
  await conferirRobo(request, corpo.robo);

  const codigo = gerarCodigo();
  const token = gerarToken();
  const horario = process.env.HORARIO_ATENDIMENTO;
  const boasVindas = `Olá, ${dados.nome}! Recebemos seu pedido. Seu atendimento é o {numero} e a resposta vai chegar por aqui.`
    + (horario ? ` Horário de atendimento: ${horario}.` : '')
    + ' Se sair desta página, volte com seu celular e o código de acesso.';
  const { numero } = await rpc('cliente_abrir', {
    p_nome: dados.nome,
    p_sobrenome: dados.sobrenome,
    p_celular: dados.celular,
    p_email: dados.email || null,
    p_tipo: dados.tipo,
    p_detalhe: dados.detalhe || null,
    p_boas_vindas: boasVindas,
    p_codigo_hash: await hashDoCodigo(dados.celular, codigo),
    p_token_hash: hashDoToken(token),
  });
  await avisarAtendente(
    `Novo atendimento ${formatarNumero(numero)}, ${TIPOS[dados.tipo]}.\n${origemDoSite(request)}/painel`);
  return json({ numero: formatarNumero(numero), codigo }, { status: 201, cookies: [cookieDaSessao(token)] });
}

async function estado(request) {
  const depois = lerDepois(new URL(request.url).searchParams.get('depois'));
  const dados = await rpc('cliente_estado', { p_token_hash: sessao(request), p_depois: depois });
  return json({ ...dados, numero: formatarNumero(dados.numero) });
}

async function enviar(request) {
  const token = sessao(request);
  const texto = validarMensagem((await lerCorpo(request)).texto);
  const r = await rpc('cliente_enviar', { p_token_hash: token, p_texto: texto });
  if (r.avisar) {
    await avisarAtendente(`O cliente respondeu no ${formatarNumero(r.numero)}.\n${origemDoSite(request)}/painel`);
  }
  return json({ id: r.id }, { status: 201 });
}

async function retomar(request) {
  const corpo = await lerCorpo(request);
  const celular = normalizarCelular(corpo.celular);
  const codigo = normalizarCodigo(corpo.codigo);
  // Sempre a mesma resposta, para não revelar se o celular tem atendimento.
  const recusa = () => new ErroHttp(401, 'Celular ou código não conferem.');
  if (!celular || !codigo) throw recusa();
  const tentativa = await reservarTentativa(request, 'retomar', celular, { limite: 5, limiteIp: 20, minutos: 15 });
  await conferirRobo(request, corpo.robo);
  const token = gerarToken();
  const achou = await rpc('cliente_retomar', {
    p_celular: celular,
    p_codigo_hash: await hashDoCodigo(celular, codigo),
    p_token_hash: hashDoToken(token),
  });
  if (!achou) throw recusa();
  await confirmarTentativa(tentativa);
  return json({ ok: true }, { cookies: [cookieDaSessao(token)] });
}

async function novoCodigo(request) {
  const token = sessao(request);
  const celular = await rpc('cliente_celular', { p_token_hash: token });
  if (!celular) throw new ErroHttp(401, 'Entre com o celular e o código.', { codigo: 'sem_sessao' });
  const codigo = gerarCodigo();
  const numero = await rpc('cliente_novo_codigo', {
    p_token_hash: token,
    p_codigo_hash: await hashDoCodigo(celular, codigo),
  });
  return json({ numero: formatarNumero(numero), codigo });
}

async function sair(request) {
  const token = lerCookie(request, 'atendimento');
  if (token) await rpc('cliente_sair', { p_token_hash: hashDoToken(token) });
  return json({ ok: true }, { cookies: [apagarCookie()] });
}

const atender = criarRotas({
  GET: { config, estado },
  POST: { abrir, enviar, retomar, 'novo-codigo': novoCodigo, sair },
});
export { atender as GET, atender as POST };
