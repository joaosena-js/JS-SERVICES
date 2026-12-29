# Site da Nova Orbe

Site em HTML, CSS e JavaScript, sem etapa de build. O que entra na branch `main` é publicado pela Vercel em https://novaorbe.vercel.app/.

## Rodar no computador

Na pasta do projeto, com o Node.js instalado:

```
npx serve
```

Abrir o arquivo com dois cliques não funciona bem: os ícones ficam em um arquivo separado e o navegador só os carrega por um servidor. No XAMPP, a página inicial funciona, mas os links para `sobre` e `privacidade` precisam de `.html` no fim.

## Onde fica cada coisa

| Arquivo | Conteúdo |
|---|---|
| `index.html` | Página inicial |
| `sobre.html` | Quem somos, nome, missão, visão e valores |
| `privacidade.html` | Política de Privacidade |
| `404.html` | Página de endereço não encontrado |
| `img/icones.svg` | Logo e ícones. Uso: `<svg aria-hidden="true"><use href="img/icones.svg#nome"></use></svg>` |
| `fonts/` | Montserrat e Michroma (licença SIL Open Font License 1.1) |
| `vercel.json` | Endereços sem `.html` e cabeçalhos de segurança |

## Cuidados ao alterar

- O cabeçalho e o rodapé se repetem nas quatro páginas. Se mudar um link, mude em todas.
- Mudou o endereço do site? Troque `novaorbe.vercel.app` nos arquivos `.html`, no `robots.txt` e no `sitemap.xml`.
- O `vercel.json` só libera scripts do próprio site. Para usar uma ferramenta externa, é preciso liberar o endereço dela em `Content-Security-Policy`.
- O pequeno script no `<head>` tem um código `sha256-` no `vercel.json`. Se o script mudar, o console do navegador mostra o código novo.
- Se o site passar a ter formulário, cookies ou análise de visitas, atualize antes a Política de Privacidade.
