import type { Dictionary } from '../../../host/sdk.ts'

/** Japanese for the theme feature. Merged over the admin's own dictionary. */
const strings: Dictionary = {
  "Public site": "公開サイト",
  "Who renders it": "表示の担当",
  "Headless — a separate front end, from the content API": "ヘッドレス：別のフロントエンドがコンテンツ API から表示",
  "This app — the built-in server-rendered theme": "このアプリ：内蔵のサーバーレンダリングテーマ",
  "Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.": "オフ：サーバーで DISABLE_PUBLIC_SITE が設定されているため、公開サイト、フィード、サイトマップはありません。",
  "Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.": "ヘッドレスではコンテンツ API、フィード、サイトマップはそのままで、このアドレスには管理画面だけが表示されます。テーマはホーム、投稿、ページ、アーカイブ、カスタムコンテンツタイプを HTML で配信し、SEO タグと oEmbed も備えます。このサーバーではすぐに、その他では 30 秒以内に反映されます。"
}

export default strings
