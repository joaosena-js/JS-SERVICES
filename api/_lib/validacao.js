// ---------------------------------------------------------
// VALIDAÇÃO DOS DADOS RECEBIDOS
// ---------------------------------------------------------
import { ErroHttp } from './http.js';

export const TIPOS = {
  planilha: 'Planilha',
  documento: 'Documento',
  apresentacao: 'Apresentação',
  material_grafico: 'Material gráfico',
  outro: 'Outro',
};
export const RESULTADOS = ['aceito', 'nao_aceito', 'sem_resposta', 'fora_do_escopo'];

// Remove caracteres de controle invisíveis, mantendo quebra de linha.
export function limparTexto(valor) {
  return typeof valor === 'string'
    ? valor.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ').trim()
    : '';
}

const umaLinha = (valor) => limparTexto(valor).replace(/\s+/g, ' ');

// Aceita (92) 98888-7777, 92988887777 e +55 92 98888-7777. Guarda 11 dígitos.
export function normalizarCelular(valor) {
  let digitos = String(valor ?? '').replace(/\D/g, '');
  if (digitos.length === 13 && digitos.startsWith('55')) digitos = digitos.slice(2);
  return /^[1-9][1-9]9\d{8}$/.test(digitos) ? digitos : '';
}

export function validarMensagem(valor) {
  const texto = limparTexto(valor);
  if (!texto) throw new ErroHttp(400, 'Escreva uma mensagem.');
  if (texto.length > 2000) throw new ErroHttp(400, 'A mensagem pode ter até 2.000 caracteres.');
  return texto;
}

export function validarId(valor) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(valor ?? ''))) {
    throw new ErroHttp(400, 'Atendimento inválido.');
  }
  return valor;
}

export function lerDepois(valor) {
  return /^\d{1,15}$/.test(valor || '') ? Number(valor) : 0;
}

export function validarAbertura(corpo) {
  const dados = {
    nome: umaLinha(corpo.nome),
    sobrenome: umaLinha(corpo.sobrenome),
    celular: normalizarCelular(corpo.celular),
    email: umaLinha(corpo.email).toLowerCase(),
    tipo: String(corpo.tipo ?? ''),
    detalhe: limparTexto(corpo.detalhe),
  };
  const campos = {};
  if (!dados.nome || dados.nome.length > 60) campos.nome = 'Informe seu nome.';
  if (!dados.sobrenome || dados.sobrenome.length > 80) campos.sobrenome = 'Informe seu sobrenome.';
  if (!dados.celular) campos.celular = 'Informe um celular com DDD, como (92) 98888-7777.';
  if (dados.email && (dados.email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(dados.email))) {
    campos.email = 'Confira o e-mail ou deixe em branco.';
  }
  if (!Object.hasOwn(TIPOS, dados.tipo)) campos.tipo = 'Escolha uma opção.';
  if (dados.detalhe.length > 2000) campos.detalhe = 'Use até 2.000 caracteres.';
  if (Object.keys(campos).length) throw new ErroHttp(400, 'Confira os campos destacados.', { campos });
  return dados;
}
