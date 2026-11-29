import { TagController } from '../../controllers/TagController.ts'
import { authOrToken } from '../../middleware/api-auth.ts'
import { requireCapability } from '@basicbenframework/core/auth/permissions'
import type { Router } from '../../host/index.ts'

export default (router: Router) => {
  // Public routes
  router.get('/api/tags', TagController.index)
  router.get('/api/tags/slug/:slug', TagController.showBySlug)
  router.get('/api/tags/:id', TagController.show)

  // Admin routes: a session, or an API token holding content:write acting as
  // its owner — the capability check after it applies either way.
  router.post('/api/tags', authOrToken('content:write'), requireCapability('tag.manage'), TagController.store)
  router.put('/api/tags/:id', authOrToken('content:write'), requireCapability('tag.manage'), TagController.update)
  router.delete('/api/tags/:id', authOrToken('content:write'), requireCapability('tag.manage'), TagController.destroy)
}
