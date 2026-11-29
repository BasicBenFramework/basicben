/**
 * The admin's index.html: one source for everything that serves it.
 *
 * Core's SPA fallback serves it for the admin's paths, and the theme serves it
 * for the paths the SPA owns while it renders everything else. Both read
 * through this one source — core's FileSource, the static directory on disk by
 * default — so a host with no disk can hand the server the file another way
 * (`setAppShellSource` in server/platform.ts) and both follow.
 */
import { fileSource } from '@basicbenframework/core/server'

type ShellSource = ReturnType<typeof fileSource>

/** Where the built admin is: dist/client in production, public/ in development. */
export function staticDir(): string {
  return process.env.NODE_ENV === 'production' ? 'dist/client' : 'public'
}

let source: ShellSource | null = null

export function appShellSource(): ShellSource {
  source ??= fileSource(staticDir())
  return source
}

/** Replace the source. Before the server is imported, so the SPA fallback uses it too. `null` restores the default. */
export function setAppShellSource(next: ShellSource | null): void {
  source = next
}

/** The shell's HTML, or null when the build has not produced one. */
export async function readAppShell(): Promise<string | null> {
  const body = await appShellSource().read('index.html')
  if (body === null || body === undefined) return null
  return typeof body === 'string' ? body : new TextDecoder().decode(body)
}
