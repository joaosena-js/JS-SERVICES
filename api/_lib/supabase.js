// ---------------------------------------------------------
// SUPABASE: banco (chave secreta) e login (chave pública)
// ---------------------------------------------------------
import { ErroHttp } from './http.js';

const ERROS = {
  sem_sessao: [401, 'Sua sessão terminou. Entre com o celular e o código.'],
  sem_permissao: [403, 'Seu usuário não tem acesso ao painel.'],
  prazo_encerrado: [409, 'Este atendimento foi encerrado há mais de 30 dias. Abra um novo.'],
  muitas_mensagens: [429, 'Muitas mensagens seguidas. Aguarde um minuto.'],
  ja_assumido: [409, 'Este atendimento já foi assumido.'],
  nao_responsavel: [409, 'Este atendimento não está com você ou já foi encerrado.'],
};

export function variavel(nome) {
  const valor = process.env[nome];
  if (!valor) throw new Error(`variável de ambiente ausente: ${nome}`);
  return valor;
}

async function chamar(caminho, opcoes) {
  return fetch(variavel('SUPABASE_URL').replace(/\/$/, '') + caminho, {
    ...opcoes,
    signal: AbortSignal.timeout(8000),
  });
}

export async function rpc(funcao, parametros = {}) {
  const chave = variavel('SUPABASE_SECRET_KEY');
  const headers = { apikey: chave, 'Content-Type': 'application/json' };
  // As chaves antigas (JWT) também precisam ir no Authorization.
  if (!chave.startsWith('sb_')) headers.Authorization = `Bearer ${chave}`;
  const resposta = await chamar(`/rest/v1/rpc/${funcao}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(parametros),
  });
  const texto = await resposta.text();
  if (resposta.ok) return texto ? JSON.parse(texto) : null;
  let codigo = '';
  try {
    codigo = JSON.parse(texto).message;
  } catch { /* resposta sem JSON */ }
  if (Object.hasOwn(ERROS, codigo)) throw new ErroHttp(...ERROS[codigo], { codigo });
  throw new Error(`banco respondeu ${resposta.status} em ${funcao}`);
}

// Devolve { ok, status, dados } porque quem chama decide a mensagem.
export async function auth(caminho, { metodo = 'POST', token, corpo } = {}) {
  const headers = { apikey: variavel('SUPABASE_PUBLISHABLE_KEY'), 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resposta = await chamar(`/auth/v1${caminho}`, {
    method: metodo,
    headers,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const dados = await resposta.json().catch(() => ({}));
  if (resposta.status >= 500) throw new Error(`login respondeu ${resposta.status}`);
  return { ok: resposta.ok, status: resposta.status, dados };
}
