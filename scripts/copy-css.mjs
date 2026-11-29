/**
 * Copy every stylesheet under src/ to the same place under lib/.
 *
 * tsc emits the JavaScript and leaves the `import './admin.css'` lines as they
 * are, so the files they name have to be put beside the output by hand; a
 * site's Vite build then bundles them from node_modules like any other CSS.
 * Run by `npm run build:lib`; `scripts/dev.mjs` imports `copyCss` to repeat it
 * as files change.
 */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = join(import.meta.dirname, '..')
const SRC = join(ROOT, 'src')
const LIB = join(ROOT, 'lib')

/** Every .css file under src/, as absolute paths. */
export function cssFiles(dir = SRC, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) cssFiles(path, found)
    else if (entry.name.endsWith('.css')) found.push(path)
  }
  return found
}

/** Copy one file (or, with none given, all of them) from src/ to lib/. */
export function copyCss(file) {
  for (const source of file ? [file] : cssFiles()) {
    const target = join(LIB, relative(SRC, source))
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) copyCss()
