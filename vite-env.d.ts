/// <reference types="vite/client" />

// Injected by `define` in vite.config.ts from DISABLE_REGISTRATION. A
// constant rather than a runtime lookup, so the routes it guards are dropped
// from the bundle when registration is off. Whether there is a public site is
// asked of the server at run time (`public_site` in GET /api/site), since it
// is a setting.
declare const __DISABLE_REGISTRATION__: boolean

// The site's `features` from basicben.config.js, checked by enabledFeatureNames
// in vite.config.ts. src/main.tsx loads only these features' admin halves.
declare const __BASICBEN_FEATURES__: string[]
