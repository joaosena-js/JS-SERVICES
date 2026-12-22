// ---------------------------------------------------------
// ATENDIMENTO: formulário, retomada e chat do cliente
// Toda mensagem entra na página como texto (textContent),
// nunca como HTML. As regras valem no servidor (/api/cliente).
// ---------------------------------------------------------
const $ = (id) => document.getElementById(id);
const INTERVALO = 5000;

const STATUS = {
  aguardando_atendimento: () => 'Aguardando atendimento. Pode adiantar os detalhes por aqui.',
  em_atendimento: (e) => `Em atendimento com ${e.atendente}`,
  aguardando_cliente: (e) => `${e.atendente} respondeu e aguarda você`,
  encerrado: () => 'Encerrado',
};

let ultimaId = 0;
let relogio = null;
let buscando = false;
let config = { turnstile: null, horario: null };

// ---------- Comunicação com o servidor ----------
async function api(acao, corpo) {
  let resposta;
  try {
    resposta = await fetch(`/api/cliente/${acao}`, corpo === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
  } catch {
    throw new Error('Sem conexão. Confira a internet e tente de novo.');
  }
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    throw Object.assign(new Error(dados.erro || 'O atendimento está indisponível agora. Fale pelo WhatsApp.'),
      { status: resposta.status, campos: dados.campos || {} });
  }
  return dados;
}

// ---------- Telas ----------
function mostrar(tela) {
  ['carregando', 'entrada', 'chat'].forEach((id) => { $(id).hidden = id !== tela; });
  if (tela !== 'chat') clearTimeout(relogio);
}

function escolherAba(retomar) {
  $('aba-novo').setAttribute('aria-selected', String(!retomar));
  $('aba-retomar').setAttribute('aria-selected', String(retomar));
  $('form-novo').hidden = retomar;
  $('form-retomar').hidden = !retomar;
}

function mostrarEntrada(retomar, aviso = '') {
  mostrar('entrada');
  escolherAba(retomar);
  $(retomar ? 'form-retomar' : 'form-novo').querySelector('.erro-form').textContent = aviso;
}

function perguntar(titulo, texto, sim) {
  $('dialogo-titulo').textContent = titulo;
  $('dialogo-texto').textContent = texto;
  $('dialogo-sim').textContent = sim;
  const dialogo = $('dialogo');
  dialogo.returnValue = 'nao';
  dialogo.showModal();
  return new Promise((r) => dialogo.addEventListener('close', () => r(dialogo.returnValue === 'sim'), { once: true }));
}

// ---------- Formulários ----------
function formatarCelular(campo) {
  let d = campo.value.replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  d = d.slice(0, 11);
  if (d.length > 7) campo.value = `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  else if (d.length > 2) campo.value = `(${d.slice(0, 2)}) ${d.slice(2)}`;
  else campo.value = d;
}

function mostrarErros(form, erro) {
  form.querySelectorAll('.campo-erro').forEach((e) => e.remove());
  form.querySelectorAll('[aria-invalid]').forEach((c) => {
    c.removeAttribute('aria-invalid');
    c.removeAttribute('aria-describedby');
  });
  form.querySelector('.erro-form').textContent = erro ? erro.message : '';
  const nomes = Object.keys(erro?.campos || {});
  nomes.forEach((nome) => {
    const campo = form.elements[nome];
    const aviso = document.createElement('p');
    aviso.className = 'campo-erro';
    aviso.id = `erro-${campo.id}`;
    aviso.textContent = erro.campos[nome];
    campo.setAttribute('aria-invalid', 'true');
    campo.setAttribute('aria-describedby', aviso.id);
    campo.after(aviso);
  });
  if (nomes.length) form.elements[nomes[0]].focus();
}

function prepararRobo(form) {
  const caixa = form.querySelector('.robo');
  if (config.turnstile && window.turnstile && !caixa.dataset.id) {
    caixa.dataset.id = window.turnstile.render(caixa, { sitekey: config.turnstile, language: 'pt-br' });
  }
}

async function enviarFormulario(form, acao, aoConcluir) {
  const botao = form.querySelector('[type="submit"]');
  if (botao.disabled) return;
  const dados = Object.fromEntries(new FormData(form));
  const caixa = form.querySelector('.robo');
  if (caixa.dataset.id) dados.robo = window.turnstile.getResponse(caixa.dataset.id);
  botao.disabled = true;
  mostrarErros(form, null);
  try {
    const resposta = await api(acao, dados);
    form.reset();
    await aoConcluir(resposta);
  } catch (erro) {
    mostrarErros(form, erro);
  } finally {
    if (caixa.dataset.id) window.turnstile.reset(caixa.dataset.id);
    botao.disabled = false;
  }
}

// ---------- Conversa ----------
const hora = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function desenharMensagem(m) {
  const item = document.createElement('div');
  item.className = `msg ${m.autor === 'cliente' ? 'minha' : m.autor}`;
  const texto = document.createElement('p');
  texto.textContent = m.texto;
  const quando = document.createElement('time');
  quando.dateTime = m.em;
  quando.textContent = hora.format(new Date(m.em));
  item.append(texto, quando);
  return item;
}

async function atualizar() {
  if (buscando) return;
  buscando = true;
  clearTimeout(relogio);
  let continuar = true;
  try {
    const estado = await api(`estado?depois=${ultimaId}`);
    const caixa = $('mensagens');
    const noFim = caixa.scrollHeight - caixa.scrollTop - caixa.clientHeight < 80;
    $('chat-numero').textContent = `Atendimento ${estado.numero}`;
    $('chat-status').textContent = STATUS[estado.status](estado);
    $('form-mensagem').hidden = !estado.pode_escrever;
    $('encerrado').hidden = estado.pode_escrever;
    if (estado.mensagens.length) {
      caixa.append(...estado.mensagens.map(desenharMensagem));
      ultimaId = estado.mensagens.at(-1).id;
    }
    const abrindo = $('chat').hidden;
    if (abrindo) mostrar('chat');
    if (estado.mensagens.length && (noFim || abrindo)) caixa.scrollTop = caixa.scrollHeight;
  } catch (erro) {
    if (erro.status === 401) {
      continuar = false;
      const estavaNoChat = !$('chat').hidden;
      limparConversa();
      mostrarEntrada(estavaNoChat || location.hash === '#retomar', estavaNoChat ? erro.message : '');
    } else if ($('chat').hidden) {
      continuar = false;
      mostrarEntrada(false, erro.message);
    } else {
      $('chat-status').textContent = 'Sem conexão. Tentando de novo...';
    }
  } finally {
    buscando = false;
  }
  if (continuar && !document.hidden) relogio = setTimeout(atualizar, INTERVALO);
}

function limparConversa() {
  clearTimeout(relogio);
  ultimaId = 0;
  $('mensagens').replaceChildren();
  $('guardar').hidden = true;
  $('codigo').textContent = '';
  $('btn-salvar').removeAttribute('href');
}

function mostrarCodigo({ numero, codigo }) {
  $('codigo').textContent = codigo;
  $('btn-copiar').textContent = 'Copiar';
  $('btn-salvar').href = `https://wa.me/?text=${encodeURIComponent(
    `Meu atendimento na Nova Orbe: ${numero}\nCódigo de acesso: ${codigo}\n${location.origin}/atendimento#retomar`)}`;
  $('guardar').hidden = false;
}

async function enviarMensagem() {
  const campo = $('texto');
  const botao = $('form-mensagem').querySelector('button');
  const texto = campo.value.trim();
  if (!texto || botao.disabled) return;
  const erro = $('form-mensagem').querySelector('.erro-form');
  erro.textContent = '';
  botao.disabled = true;
  try {
    await api('enviar', { texto });
    campo.value = '';
    ajustarAltura(campo);
    $('mensagens').scrollTop = $('mensagens').scrollHeight;
    await atualizar();
  } catch (e) {
    erro.textContent = `${e.message} Sua mensagem não foi enviada.`; // o texto digitado continua no campo
  } finally {
    botao.disabled = false;
    campo.focus();
  }
}

function ajustarAltura(campo) {
  campo.style.height = 'auto';
  campo.style.height = `${campo.scrollHeight + 2}px`;
}

async function sair() {
  await api('sair', {});
  limparConversa();
  history.replaceState(null, '', '/atendimento');
}

// ---------- Eventos ----------
$('aba-novo').addEventListener('click', () => escolherAba(false));
$('aba-retomar').addEventListener('click', () => escolherAba(true));
['celular', 'r-celular'].forEach((id) => $(id).addEventListener('input', (e) => {
  if (e.target.selectionStart === e.target.value.length) formatarCelular(e.target);
}));

$('form-novo').addEventListener('submit', (e) => {
  e.preventDefault();
  enviarFormulario(e.target, 'abrir', async (r) => {
    limparConversa();
    mostrarCodigo(r);
    await atualizar();
  });
});
$('form-retomar').addEventListener('submit', (e) => {
  e.preventDefault();
  enviarFormulario(e.target, 'retomar', async () => {
    limparConversa();
    await atualizar();
  });
});
$('form-mensagem').addEventListener('submit', (e) => {
  e.preventDefault();
  enviarMensagem();
});
$('texto').addEventListener('input', (e) => ajustarAltura(e.target));
$('texto').addEventListener('keydown', (e) => {
  // No computador, Enter envia e Shift+Enter quebra a linha.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    enviarMensagem();
  }
});

$('btn-copiar').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('codigo').textContent);
    $('btn-copiar').textContent = 'Copiado';
  } catch {
    getSelection().selectAllChildren($('codigo'));
    $('btn-copiar').textContent = 'Selecionado, copie';
  }
});
$('btn-guardei').addEventListener('click', () => {
  $('guardar').hidden = true;
  $('codigo').textContent = '';
});
const falhaNoTopo = (erro) => { $('chat-status').textContent = erro.message; };
$('btn-codigo').addEventListener('click', async () => {
  if (await perguntar('Gerar novo código?', 'O código anterior deixa de valer e os outros aparelhos saem da conversa.', 'Gerar código')) {
    api('novo-codigo', {}).then(mostrarCodigo).catch(falhaNoTopo);
  }
});
$('btn-sair').addEventListener('click', async () => {
  if (await perguntar('Sair deste aparelho?', 'Para voltar, você vai precisar do celular e do código de acesso.', 'Sair')) {
    sair().then(() => mostrarEntrada(true)).catch(falhaNoTopo);
  }
});
$('btn-novo').addEventListener('click', () => sair().then(() => mostrarEntrada(false)).catch(falhaNoTopo));

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(relogio);
  else if (!$('chat').hidden) atualizar();
});

// ---------- Início ----------
async function iniciar() {
  const configurar = api('config').then((c) => {
    config = c;
    $('horario').hidden = !c.horario;
    if (c.horario) $('horario').textContent = `Atendimento: ${c.horario}`;
    if (!c.turnstile) return;
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = () => ['form-novo', 'form-retomar'].forEach((id) => prepararRobo($(id)));
    document.head.append(script);
  }).catch(() => {});
  await Promise.all([configurar, atualizar()]);
}
iniciar();
