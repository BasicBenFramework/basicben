import type { Dictionary } from '../../../host/sdk.ts'

/** German for the theme feature. Merged over the admin's own dictionary. */
const strings: Dictionary = {
  "Public site": "Öffentliche Website",
  "Who renders it": "Wer sie rendert",
  "Headless — a separate front end, from the content API": "Headless – ein separates Frontend, über die Content-API",
  "This app — the built-in server-rendered theme": "Diese App – das integrierte serverseitig gerenderte Theme",
  "Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.": "Aus: DISABLE_PUBLIC_SITE ist auf dem Server gesetzt, daher gibt es keine öffentliche Website, keinen Feed und keine Sitemap.",
  "Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.": "Headless behält die Content-API, Feeds und Sitemap, und unter dieser Adresse ist nur der Adminbereich erreichbar. Das Theme liefert Startseite, Beiträge, Seiten, Archive und eigene Inhaltstypen als HTML aus, mit vollständigen SEO-Tags und oEmbed. Gilt sofort auf diesem Server und innerhalb von 30 Sekunden überall sonst."
}

export default strings
