import { SettingsController } from '../../controllers/SettingsController.ts'
import { auth } from '../../middleware/auth.ts'
import { requireCapability } from '@basicbenframework/core/auth/permissions'
import type { Router } from '../../host/index.ts'

export default (router: Router) => {
  // Public site info
  router.get('/api/site', SettingsController.getSiteInfo)

  // Admin routes (authenticated)
  router.get('/api/settings', auth, requireCapability('settings.manage'), SettingsController.index)
  router.get('/api/settings/group/:group', auth, requireCapability('settings.manage'), SettingsController.byGroup)
  router.get('/api/settings/:key', auth, requireCapability('settings.manage'), SettingsController.get)
  router.put('/api/settings', auth, requireCapability('settings.manage'), SettingsController.update)
  router.put('/api/settings/:key', auth, requireCapability('settings.manage'), SettingsController.set)
  router.delete('/api/settings/:key', auth, requireCapability('settings.manage'), SettingsController.delete)
  router.put('/api/site', auth, requireCapability('settings.manage'), SettingsController.updateSiteInfo)
}
