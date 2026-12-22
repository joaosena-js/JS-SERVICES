# Configuração do chat de atendimento

O site continua estático. As pastas novas são `api/` (funções na Vercel), `supabase/migrations/` (banco) e `testes/`.
O navegador nunca acessa o banco: tudo passa pelas funções em `api/`.

## Endereços

| Página | Quem usa |
| --- | --- |
| `/atendimento` | Cliente: novo pedido e conversa |
| `/atendimento#retomar` | Cliente: volta com celular e código |
| `/painel` | Atendente: senha e código do aplicativo autenticador |
| `/privacidade` | Público |

## Variáveis de ambiente

Ficam em Vercel > projeto `novaorbe` > Settings > Environment Variables. Depois de alterar, é preciso fazer um novo deploy.

| Nome | Obrigatória | Onde obter |
| --- | --- | --- |
| `SUPABASE_URL` | Sim | Supabase > Project Settings > Data API |
| `SUPABASE_PUBLISHABLE_KEY` | Sim | Supabase > Project Settings > API Keys |
| `SUPABASE_SECRET_KEY` | Sim, como Sensitive | Supabase > Project Settings > API Keys, chave `sb_secret_...` |
| `HORARIO_ATENDIMENTO` | Não | Texto livre mostrado ao cliente |
| `TURNSTILE_SITE_KEY` e `TURNSTILE_SECRET_KEY` | Não, mas recomendadas ao publicar | Cloudflare > Turnstile |
| `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` | Não | Bot criado no @BotFather |

A chave secreta dá acesso total ao banco. Nunca a coloque no código, no GitHub ou em mensagens.
Trocar essa chave é seguro: apenas zera a contagem de tentativas por endereço IP.

## Criar um atendente

1. Supabase > Authentication > Users > Add user > Create new user. Marque Auto Confirm User.
2. No SQL Editor, libere a conta no painel, trocando o e-mail e o nome:

   ```sql
   insert into public.atendentes (id, nome)
   select id, 'Nome que o cliente verá' from auth.users where email = 'email@exemplo.com';
   ```

3. Entre em `/painel`. No primeiro acesso, o painel mostra o QR Code do aplicativo autenticador.
4. Em Authentication > Sign In / Providers, desligue Allow new users to sign up.

Para retirar o acesso: `update public.atendentes set ativo = false where nome = '...';`

## Testar no computador

Com Node 22 ou mais novo, na pasta do projeto:

```
npm install
npm test
npm run local
```

`npm run local` abre o site em http://localhost:3000 com banco em memória e dados fictícios. Ele não usa o XAMPP nem o banco real.
Painel de teste: `um@teste.com`, senha `senha-de-teste`, código `123456`.

## Rotina diária

O próprio Supabase executa às 4h de Manaus: encerra conversas sem resposta do cliente há 7 dias e apaga os dados pessoais 6 meses após o encerramento.
