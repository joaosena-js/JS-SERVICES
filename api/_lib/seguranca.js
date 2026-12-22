// ---------------------------------------------------------
// CÓDIGOS, HASHES E LIMITE DE TENTATIVAS
// ---------------------------------------------------------
import { createHash, createHmac, randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { ErroHttp, lerIp } from './http.js';
import { rpc, variavel } from './supabase.js';

const scryptAsync = promisify(scrypt);
const LETRAS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 símbolos, sem 0/O e 1/I

export function gerarCodigo() {
  const letras = [...randomBytes(8)].map((b) => LETRAS[b & 31]).join('');
  return `${letras.slice(0, 4)}-${letras.slice(4)}`;
}

export function normalizarCodigo(valor) {
  const codigo = String(valor ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return codigo.length === 8 ? codigo : '';
}

// scrypt deixa cada tentativa lenta mesmo para quem copiar o banco. O celular
// entra como sal, então cada cliente tem um hash diferente para o mesmo código.
export async function hashDoCodigo(celular, codigo) {
  const chave = await scryptAsync(normalizarCodigo(codigo), `novaorbe:${celular}`, 32);
  return chave.toString('hex');
}

export const gerarToken = () => randomBytes(32).toString('base64url');
export const hashDoToken = (token) => createHash('sha256').update(token).digest('hex');

// Para celular, e-mail e IP: sem a chave do servidor, não dá para testar valores.
const hashReservado = (valor) =>
  createHmac('sha256', variavel('SUPABASE_SECRET_KEY')).update(valor).digest('hex');

// Bloqueia após "limite" erros da mesma chave ou "limiteIp" erros do mesmo IP.
export async function reservarTentativa(request, acao, chave, { limite, limiteIp, minutos }) {
  const id = await rpc('reservar_tentativa', {
    p_acao: acao,
    p_chave: hashReservado(chave),
    p_ip: hashReservado(lerIp(request)),
    p_limite_chave: limite,
    p_limite_ip: limiteIp,
    p_minutos: minutos,
  });
  if (id === null) {
    throw new ErroHttp(429, `Muitas tentativas. Aguarde ${minutos} minutos e tente de novo.`);
  }
  return id;
}

export const confirmarTentativa = (id) => rpc('confirmar_tentativa', { p_id: id });

export async function conferirRobo(request, resposta) {
  const segredo = process.env.TURNSTILE_SECRET_KEY;
  if (!segredo) return; // desativado até as chaves serem cadastradas
  const corpo = new URLSearchParams({ secret: segredo, response: String(resposta || ''), remoteip: lerIp(request) });
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: corpo,
    signal: AbortSignal.timeout(8000),
  });
  const dados = await r.json();
  if (!dados.success) {
    throw new ErroHttp(400, 'Não foi possível confirmar que você não é um robô. Tente de novo.', { codigo: 'robo' });
  }
}
