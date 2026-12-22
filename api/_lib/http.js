// ---------------------------------------------------------
// HTTP: leitura da requisição, respostas e cookies
// ---------------------------------------------------------

export class ErroHttp extends Error {
  constructor(status, mensagem, extra = {}) {
    super(mensagem);
    this.status = status;
    this.extra = extra;
  }
}

export function json(dados, { status = 200, cookies = [] } = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  cookies.forEach((c) => headers.append('Set-Cookie', c));
  return new Response(JSON.stringify(dados), { status, headers });
}

// __Host- obriga HTTPS, caminho "/" e nenhum subdomínio.
export function criarCookie(nome, valor, segundos) {
  return `__Host-${nome}=${encodeURIComponent(valor)}; Path=/; Max-Age=${segundos}; HttpOnly; Secure; SameSite=Lax`;
}

export function lerCookie(request, nome) {
  const alvo = `__Host-${nome}=`;
  const item = (request.headers.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(alvo));
  if (!item) return '';
  try {
    return decodeURIComponent(item.slice(alvo.length));
  } catch {
    return '';
  }
}

// Na Vercel, x-forwarded-for é preenchido pela plataforma e não pelo visitante.
export function lerIp(request) {
  const ip = request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-forwarded-for') || '';
  return ip.split(',')[0].trim() || 'desconhecido';
}

export function origemDoSite(request) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const local = /^localhost(:\d+)?$/.test(host || '');
  return `${local ? 'http' : 'https'}://${host}`;
}

// CSRF: toda gravação precisa vir de uma página do próprio site.
function conferirOrigem(request) {
  if (request.headers.get('origin') !== origemDoSite(request)) {
    throw new ErroHttp(403, 'Requisição não permitida.');
  }
}

export async function lerCorpo(request) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) {
    throw new ErroHttp(415, 'Formato não aceito.');
  }
  const texto = await request.text();
  if (texto.length > 20000) throw new ErroHttp(413, 'Conteúdo muito grande.');
  try {
    const corpo = JSON.parse(texto || '{}');
    if (corpo && typeof corpo === 'object' && !Array.isArray(corpo)) return corpo;
  } catch { /* responde abaixo */ }
  throw new ErroHttp(400, 'Não foi possível ler os dados enviados.');
}

// Liga cada ação ao seu método: { GET: { estado }, POST: { enviar } }
export function criarRotas(rotas) {
  return async function atender(request) {
    try {
      const acao = new URL(request.url).pathname.split('/').filter(Boolean).pop();
      const doMetodo = rotas[request.method] || {};
      if (!Object.hasOwn(doMetodo, acao)) throw new ErroHttp(404, 'Endereço não encontrado.');
      if (request.method !== 'GET') conferirOrigem(request);
      return await doMetodo[acao](request);
    } catch (erro) {
      if (erro instanceof ErroHttp) {
        return json({ erro: erro.message, ...erro.extra }, { status: erro.status });
      }
      // Sem dados pessoais no log: só o tipo da falha.
      console.error('Falha interna:', erro.message);
      return json({ erro: 'Não foi possível concluir agora. Tente de novo em instantes.' }, { status: 500 });
    }
  };
}
