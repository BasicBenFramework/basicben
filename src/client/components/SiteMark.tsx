import { Logo } from './Logo.tsx'
import type { SiteBrand } from '../hooks/useSite.ts'

/**
 * The site's logo (Settings → Site Identity), or BasicBen's mark until one is
 * set. Sized by `className`, which should keep the image's proportions
 * (`object-fit: contain`).
 */
export function SiteMark({ site, className }: { site: SiteBrand | null; className?: string }) {
  if (site?.logo_url) {
    return <img src={site.logo_url} alt="" className={className} />
  }
  return <Logo className={className} />
}
