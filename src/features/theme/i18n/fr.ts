import type { Dictionary } from '../../../host/sdk.ts'

/** French for the theme feature. Merged over the admin's own dictionary. */
const strings: Dictionary = {
  "Public site": "Site public",
  "Who renders it": "Qui le génère",
  "Headless — a separate front end, from the content API": "Headless — un front end séparé, via l’API de contenu",
  "This app — the built-in server-rendered theme": "Cette application — le thème intégré rendu côté serveur",
  "Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.": "Désactivé : DISABLE_PUBLIC_SITE est défini sur le serveur, il n’y a donc ni site public, ni flux, ni plan du site.",
  "Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.": "Le mode headless conserve l’API de contenu, les flux et le plan du site, et cette adresse n’affiche que l’administration. Le thème sert la page d’accueil, les articles, les pages, les archives et les types de contenu personnalisés en HTML, avec toutes les balises SEO et oEmbed. S’applique immédiatement sur ce serveur et en 30 secondes ailleurs."
}

export default strings
