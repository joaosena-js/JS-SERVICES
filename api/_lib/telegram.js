// Aviso ao atendente. Leva só o número e o tipo do pedido, sem dados pessoais.
// Se falhar, o atendimento continua valendo.
export async function avisarAtendente(texto) {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat } = process.env;
  if (!token || !chat) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: texto }),
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) console.error('Telegram respondeu', r.status);
  } catch (erro) {
    console.error('Telegram não respondeu:', erro.name);
  }
}

export const formatarNumero = (numero) => `NO-${String(numero).padStart(4, '0')}`;
