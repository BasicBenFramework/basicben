import { CategoryController } from '../../controllers/CategoryController.ts'
import { authOrToken } from '../../middleware/api-auth.ts'
import { requireCapability } from '@basicbenframework/core/auth/permissions'
import type { Router } from '../../host/index.ts'

export default (router: Router) => {
  // Public routes
  router.get('/api/categories', CategoryController.index)
  router.get('/api/categories/tree', CategoryController.tree)
  router.get('/api/categories/slug/:slug', CategoryController.showBySlug)
  router.get('/api/categories/:id', CategoryController.show)

  // Admin routes: a session, or an API token holding content:write acting as
  // its owner — the capability check after it applies either way.
  router.post('/api/categories', authOrToken('content:write'), requireCapability('category.manage'), CategoryController.store)
  router.put('/api/categories/:id', authOrToken('content:write'), requireCapability('category.manage'), CategoryController.update)
  router.delete('/api/categories/:id', authOrToken('content:write'), requireCapability('category.manage'), CategoryController.destroy)
}
