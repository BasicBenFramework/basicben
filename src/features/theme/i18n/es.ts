import type { Dictionary } from '../../../host/sdk.ts'

/** Spanish for the theme feature. Merged over the admin's own dictionary. */
const strings: Dictionary = {
  "Public site": "Sitio público",
  "Who renders it": "Quién lo genera",
  "Headless — a separate front end, from the content API": "Headless — un front end aparte, desde la API de contenido",
  "This app — the built-in server-rendered theme": "Esta aplicación — el tema integrado generado en el servidor",
  "Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.": "Desactivado: DISABLE_PUBLIC_SITE está definido en el servidor, así que no hay sitio público, feed ni mapa del sitio.",
  "Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.": "Headless mantiene la API de contenido, los feeds y el mapa del sitio, y esta dirección solo muestra el panel de administración. El tema sirve la página de inicio, las entradas, las páginas, los archivos y los tipos de contenido personalizados como HTML, con etiquetas SEO completas y oEmbed. Se aplica al instante en este servidor y en 30 segundos en los demás."
}

export default strings
