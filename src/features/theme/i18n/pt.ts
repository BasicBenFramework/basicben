import type { Dictionary } from '../../../host/sdk.ts'

/** Portuguese (Brazil) for the theme feature. Merged over the admin's own dictionary. */
const strings: Dictionary = {
  "Public site": "Site público",
  "Who renders it": "Quem o gera",
  "Headless — a separate front end, from the content API": "Headless — um front end separado, a partir da API de conteúdo",
  "This app — the built-in server-rendered theme": "Esta aplicação — o tema integrado renderizado no servidor",
  "Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.": "Desativado: DISABLE_PUBLIC_SITE está definido no servidor, então não há site público, feed nem sitemap.",
  "Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.": "O modo headless mantém a API de conteúdo, os feeds e o sitemap, e este endereço mostra apenas o painel. O tema serve a página inicial, os posts, as páginas, os arquivos e os tipos de conteúdo personalizados como HTML, com tags de SEO completas e oEmbed. Aplica-se de imediato neste servidor e em até 30 segundos nos demais."
}

export default strings
