import type { Dictionary } from '../../../host/sdk.ts'

/** Simplified Chinese for the theme feature. Merged over the admin's own dictionary. */
const strings: Dictionary = {
  "Public site": "公开站点",
  "Who renders it": "由谁渲染",
  "Headless — a separate front end, from the content API": "无头：由独立前端通过内容 API 渲染",
  "This app — the built-in server-rendered theme": "本应用：内置的服务端渲染主题",
  "Off: DISABLE_PUBLIC_SITE is set on the server, so there is no public site, feed or sitemap.": "已关闭：服务器设置了 DISABLE_PUBLIC_SITE，因此没有公开站点、订阅源或站点地图。",
  "Headless keeps the content API, feeds and sitemap, and this address shows only the admin. The theme serves the home page, posts, pages, archives and custom content types as HTML, with full SEO tags and oEmbed. Applies at once on this server and within 30 seconds everywhere else.": "无头模式保留内容 API、订阅源和站点地图，此地址只显示管理后台。主题以 HTML 提供首页、文章、页面、归档和自定义内容类型，并包含完整的 SEO 标签和 oEmbed。在本服务器上立即生效，其他实例 30 秒内生效。"
}

export default strings
