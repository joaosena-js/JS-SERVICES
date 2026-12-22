// ---------------------------------------------------------
// PAINEL DO ATENDENTE
// Os textos dos clientes entram como texto (textContent),
// nunca como HTML. As permissões valem no servidor (/api/painel).
// ---------------------------------------------------------
const $ = (id) => document.getElementById(id);
const INTERVALO = 5000;

const TIPOS = { planilha: 'Planilha', documento: 'Documento', apresentacao: 'Apresentação', material_grafico: 'Material gráfico', outro: 'Outro' };
const STATUS = {
  aguardando_atendimento: 'Aguardando atendimento', em_atendimento: 'Em atendimento',
  aguardando_cliente: 'Aguardando cliente', encerrado: 'Encerrado',
};
const RESULTADOS = { aceito: 'Orçamento aceito', nao_aceito: 'Orçamento não aceito', sem_resposta: 'Sem resposta do cliente', fora_do_escopo: 'Fora do escopo' };
const EVENTOS = {
  aberto: 'Atendimento aberto', retomado: 'Cliente entrou com o código', assumido: 'Atendimento assumido',
  atendente_respondeu: 'Atendente respondeu', cliente_respondeu: 'Cliente respondeu', encerrado: 'Atendimento encerrado',
  encerrado_inatividade: 'Encerrado por falta de resposta', reaberto: 'Reaberto pelo cliente', codigo_trocado: 'Código de acesso trocado',
};
const VAZIOS = {
  fila: 'Ninguém aguardando atendimento.', meus: 'Nenhum atendimento com você agora.',
  aguardando_cliente: 'Nenhuma conversa aguardando o cliente.', encerrados: 'Nenhum atendimento encerrado.',
};

let aba = 'fila';
let aberta = null; // id do atendimento na tela
let atual = null; // últimos dados do atendimento na tela
let ultimaId = 0;
let relogio = null;
let pedido = 0; // descarta respostas antigas quando a pessoa troca de tela
let fator = null;
const rascunhos = new Map();

async function api(acao, corpo) {
  let resposta;
  try {
    resposta = await fetch(`/api/painel/${acao}`, corpo === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
  } catch {
    throw new Error('Sem conexão. Confira a internet e tente de novo.');
  }
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    throw Object.assign(new Error(dados.erro || 'O painel está indisponível agora.'), { status: resposta.status, etapa: dados.etapa });
  }
  return dados;
}

function criar(tag, texto, classe) {
  const e = document.createElement(tag);
  if (texto !== undefined) e.textContent = texto;
  if (classe) e.className = classe;
  return e;
}

// ---------- Login ----------
async function mostrarLogin(etapa, aviso = '') {
  clearTimeout(relogio);
  pedido++;
  fecharConversa();
  $('lista').replaceChildren();
  ['carregando', 'painel', 'quem'].forEach((id) => { $(id).hidden = true; });
  $('login').hidden = false;
  $('form-senha').hidden = etapa !== 'senha';
  $('form-fator').hidden = etapa === 'senha';
  $('cadastro').hidden = etapa !== 'cadastro';
  const form = $(etapa === 'senha' ? 'form-senha' : 'form-fator');
  form.querySelector('.erro-form').textContent = aviso;
  if (etapa === 'cadastro') {
    try {
      const novo = await api('cadastrar-fator', {});
      fator = novo.fator;
      $('qr').src = novo.qr;
      $('chave').textContent = novo.chave;
    } catch (erro) {
      form.querySelector('.erro-form').textContent = erro.message;
    }
  }
  form.querySelector('input').focus();
}

function tratarFalha(erro, onde) {
  if (erro.status === 401) mostrarLogin(erro.etapa || 'senha');
  else onde.textContent = erro.message;
}

async function enviarLogin(form, acao, corpo, aoConcluir) {
  const botao = form.querySelector('button');
  const aviso = form.querySelector('.erro-form');
  botao.disabled = true;
  aviso.textContent = '';
  try {
    const r = await api(acao, corpo);
    form.reset();
    await aoConcluir(r);
  } catch (erro) {
    if (erro.etapa) mostrarLogin(erro.etapa, erro.message);
    else aviso.textContent = erro.message;
  } finally {
    botao.disabled = false;
  }
}

$('form-senha').addEventListener('submit', (e) => {
  e.preventDefault();
  enviarLogin(e.target, 'entrar', { email: $('email').value, senha: $('senha').value }, (r) => mostrarLogin(r.etapa));
});
$('form-fator').addEventListener('submit', (e) => {
  e.preventDefault();
  enviarLogin(e.target, 'confirmar-fator', { codigo: $('codigo').value, fator }, () => {
    fator = null;
    $('qr').removeAttribute('src');
    $('chave').textContent = '';
    return atualizar();
  });
});
$('btn-sair').addEventListener('click', async () => {
  await api('sair', {}).catch(() => {});
  mostrarLogin('senha');
});

// ---------- Fila ----------
function espera(data) {
  const minutos = Math.max(0, Math.floor((Date.now() - new Date(data)) / 60000));
  if (minutos < 1) return 'agora';
  if (minutos < 60) return `${minutos} min`;
  if (minutos < 1440) return `${Math.floor(minutos / 60)} h`;
  return `${Math.floor(minutos / 1440)} d`;
}

function desenharLista(lista) {
  const foco = document.activeElement?.dataset?.id;
  $('lista').replaceChildren(...lista.map((a) => {
    const botao = criar('button');
    botao.type = 'button';
    botao.dataset.id = a.id;
    if (a.id === aberta) botao.setAttribute('aria-current', 'true');
    const demora = aba === 'fila' || aba === 'meus';
    const tempo = criar('span', espera(a.ultima_mensagem_em),
      demora && Date.now() - new Date(a.ultima_mensagem_em) > 30 * 60000 ? 'demora' : '');
    tempo.title = demora ? 'Tempo sem resposta nossa' : 'Última mensagem';
    const detalhe = aba === 'encerrados' ? RESULTADOS[a.resultado] : TIPOS[a.tipo_servico];
    botao.append(criar('strong', `${a.nome} ${a.sobrenome}`), tempo,
      criar('span', `${a.numero}, ${detalhe}`), criar('span', aba === 'aguardando_cliente' ? a.atendente : ''),
      criar('span', a.resumo || 'Sem mensagem do cliente ainda', 'resumo'));
    const item = criar('li');
    item.append(botao);
    return item;
  }));
  if (foco) $('lista').querySelector(`[data-id="${foco}"]`)?.focus();
  $('vazio').hidden = lista.length > 0;
  $('vazio').textContent = $('busca').value.trim() ? 'Nada encontrado nesta aba.' : VAZIOS[aba];
}

$('lista').addEventListener('click', (e) => {
  const botao = e.target.closest('button');
  if (botao) abrirConversa(botao.dataset.id);
});
document.querySelectorAll('[data-aba]').forEach((botao) => botao.addEventListener('click', () => {
  aba = botao.dataset.aba;
  document.querySelectorAll('[data-aba]').forEach((b) => b.setAttribute('aria-selected', String(b === botao)));
  atualizar();
}));
let esperaBusca;
$('busca').addEventListener('input', () => {
  clearTimeout(esperaBusca);
  esperaBusca = setTimeout(atualizar, 300);
});

// ---------- Conversa ----------
const hora = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const formatarCelular = (c) => `(${c.slice(0, 2)}) ${c.slice(2, 7)}-${c.slice(7)}`;
const linkWhats = (texto) => `https://wa.me/55${atual.celular}?text=${encodeURIComponent(texto)}`;

function fecharConversa() {
  if (aberta) rascunhos.set(aberta, $('texto').value);
  aberta = null;
  atual = null;
  ultimaId = 0;
  $('aberta').hidden = true;
  $('escolha').hidden = false;
  $('painel').classList.remove('com-conversa');
  $('mensagens').replaceChildren();
}

function abrirConversa(id) {
  if (id === aberta) return;
  fecharConversa();
  aberta = id;
  $('texto').value = rascunhos.get(id) || '';
  $('erro-acao').textContent = '';
  atualizar();
}

function desenharMensagem(m) {
  const item = criar('div', undefined, `msg ${m.autor === 'atendente' ? 'minha' : m.autor}`);
  const quando = criar('time', hora.format(new Date(m.em)));
  quando.dateTime = m.em;
  item.append(criar('p', m.texto), quando);
  return item;
}

function desenharConversa(c) {
  atual = c;
  const caixa = $('mensagens');
  const abrindo = $('aberta').hidden;
  const noFim = caixa.scrollHeight - caixa.scrollTop - caixa.clientHeight < 80;
  $('escolha').hidden = true;
  $('aberta').hidden = false;
  $('painel').classList.add('com-conversa');

  $('c-nome').textContent = `${c.nome} ${c.sobrenome}`;
  $('c-status').textContent = [c.numero, STATUS[c.status], c.meu ? 'com você' : c.atendente && `com ${c.atendente}`,
    c.resultado && RESULTADOS[c.resultado]].filter(Boolean).join(', ');
  const livre = c.meu || !c.atendente;
  $('btn-whats').hidden = !c.meu;
  $('btn-codigo').hidden = !livre;
  $('btn-encerrar').hidden = !livre || c.status === 'encerrado';
  $('area-assumir').hidden = c.status !== 'aguardando_atendimento';
  $('form-mensagem').hidden = !c.meu || c.status === 'encerrado';
  $('btn-whats').href = linkWhats(`Olá, ${c.nome}! Aqui é da Nova Orbe. Respondemos seu atendimento ${c.numero}. `
    + `Para continuar, acesse ${location.origin}/atendimento#retomar com seu celular e o código de acesso.`);

  const dados = [['Celular', formatarCelular(c.celular)], ['E-mail', c.email || 'Não informado'],
    ['Pedido', TIPOS[c.tipo_servico]], ['Aberto em', hora.format(new Date(c.criado_em))]];
  $('c-dados').replaceChildren(...dados.flatMap(([n, v]) => [criar('dt', n), criar('dd', v)]));
  $('c-eventos').replaceChildren(...c.eventos.map((e) => criar('li', `${hora.format(new Date(e.em))}  ${EVENTOS[e.tipo] || e.tipo}`)));

  if (c.mensagens.length) {
    caixa.append(...c.mensagens.map(desenharMensagem));
    ultimaId = c.mensagens.at(-1).id;
    if (abrindo || noFim) caixa.scrollTop = caixa.scrollHeight;
  }
  if (abrindo) ajustarAltura();
}

async function atualizar() {
  clearTimeout(relogio);
  const meu = ++pedido;
  const q = new URLSearchParams({ aba, busca: $('busca').value.trim() });
  if (aberta) {
    q.set('conversa', aberta);
    q.set('depois', ultimaId);
  }
  try {
    const e = await api(`estado?${q}`);
    if (meu !== pedido) return;
    ['carregando', 'login'].forEach((id) => { $(id).hidden = true; });
    $('painel').hidden = false;
    $('quem').hidden = false;
    $('quem-nome').textContent = e.atendente;
    document.querySelectorAll('[data-aba] b').forEach((b) => { b.textContent = e.totais[b.parentElement.dataset.aba] || ''; });
    const novos = e.totais.fila + e.totais.meus; // tudo que espera uma ação nossa
    document.title = `${novos ? `(${novos}) ` : ''}Painel de atendimento | Nova Orbe`;
    desenharLista(e.lista);
    if (e.conversa) desenharConversa(e.conversa);
    else if (aberta) fecharConversa();
  } catch (erro) {
    if (meu !== pedido) return;
    if (erro.status === 401) return void mostrarLogin(erro.etapa || 'senha');
    if ($('painel').hidden) $('carregando').textContent = erro.message;
    else $('quem-nome').textContent = 'Sem conexão. Tentando de novo...';
  }
  if (!document.hidden) relogio = setTimeout(atualizar, INTERVALO);
}

async function agir(botao, acao, corpo, aoConcluir) {
  if (botao.disabled) return;
  botao.disabled = true;
  $('erro-acao').textContent = '';
  try {
    const r = await api(acao, corpo);
    aoConcluir?.(r);
    await atualizar();
  } catch (erro) {
    tratarFalha(erro, $('erro-acao'));
    if (erro.status === 409) await atualizar();
  } finally {
    botao.disabled = false;
  }
}

function ajustarAltura() {
  const campo = $('texto');
  campo.style.height = 'auto';
  campo.style.height = `${campo.scrollHeight + 2}px`;
}

function responder() {
  const texto = $('texto').value.trim();
  if (!texto) return;
  const id = aberta;
  agir($('form-mensagem').querySelector('button'), 'responder', { id, texto }, () => {
    rascunhos.delete(id);
    if (aberta !== id) return;
    $('texto').value = '';
    ajustarAltura();
    $('mensagens').scrollTop = $('mensagens').scrollHeight;
  });
}

$('btn-voltar').addEventListener('click', () => { fecharConversa(); atualizar(); });
$('btn-assumir').addEventListener('click', (e) => agir(e.target, 'assumir', { id: aberta }));
$('form-mensagem').addEventListener('submit', (e) => { e.preventDefault(); responder(); });
$('texto').addEventListener('input', ajustarAltura);
$('texto').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    responder();
  }
});

$('btn-encerrar').addEventListener('click', () => {
  const id = aberta;
  const dialogo = $('dlg-encerrar');
  dialogo.returnValue = 'nao';
  dialogo.showModal();
  dialogo.addEventListener('close', () => {
    if (dialogo.returnValue === 'sim') agir($('btn-encerrar'), 'encerrar', { id, resultado: $('resultado').value });
  }, { once: true });
});

$('btn-codigo').addEventListener('click', () => {
  $('cod-valor').hidden = true;
  $('cod-valor').textContent = '';
  $('cod-enviar').hidden = true;
  $('cod-gerar').hidden = false;
  $('dlg-codigo').showModal();
});
$('cod-gerar').addEventListener('click', (e) => agir(e.target, 'novo-codigo', { id: aberta }, ({ codigo }) => {
  $('cod-valor').textContent = codigo;
  $('cod-valor').hidden = false;
  $('cod-gerar').hidden = true;
  $('cod-enviar').hidden = false;
  $('cod-enviar').href = linkWhats(`Olá, ${atual.nome}! Seu novo código de acesso ao atendimento ${atual.numero} é ${codigo}. `
    + `Entre em ${location.origin}/atendimento#retomar com este celular e o código.`);
}));

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(relogio);
  else if (!$('painel').hidden) atualizar();
});

atualizar();
