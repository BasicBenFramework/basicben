# Theme

The reference public site, rendered on the server, and the oEmbed provider.

Off by default, which is what headless means: **Settings → Public site**
(`public_theme` = `ssr`) turns it on and off at run time, with no redeploy —
every site keeps `theme` in its features and the one `vercel.json`.
`PUBLIC_THEME=ssr` or `off` pins it from the environment. With
`DISABLE_PUBLIC_SITE=true` none of its routes exist.

It registers itself as the site's public renderer (`host.publicSite`), which
is how the core knows whether this host has pages: robots.txt, the admin's
"View site" link and `public_site` in `GET /api/site` all ask it.

It serves the home page, posts at `/blog/:slug`, pages and custom types at
their route bases, category, tag, author and taxonomy archives, and
`/oembed`. Pages are plain HTML with canonical links, Open Graph and
Twitter tags, JSON-LD, feed and oEmbed discovery, and the site's code
injection. Templates escape every interpolation unless it is marked safe
(`html.ts`).

It reads content only through `PublicContent`, so it shows exactly what the
content API shows: live posts, and restricted bodies withheld the way the
access policy decides. A withheld entry shows its excerpt and a notice.

## Removing it

Delete this folder, run `node scripts/generate-features.js`. The CMS
then runs headless: the content API, feeds, sitemap and the admin are core
and carry on. A stored `public_theme` setting is left in the database,
unused. The theme must stay last in a site's `features` list: its `/:slug` and
`/:base/:slug` routes would catch anything mounted after them.
