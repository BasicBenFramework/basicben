/**
 * The admin navigates without reloading, and its tables page on the server.
 *
 * Both were the same kind of problem: something correct-looking that quietly
 * did far more work than it needed to. Every sidebar click was a plain anchor,
 * so the browser threw the app away and fetched it again — a white flash, the
 * bundle re-parsed, every request re-issued. Every listing fetched the whole
 * table, so the query, the JSON and the DOM grew with the content.
 *
 * These are source checks. The behaviour itself was verified in a browser:
 * clicking a sidebar link kept a `window` marker alive and left the navigation
 * count at one, which is only possible without a document load.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(ROOT, path), 'utf-8')

/** Every .tsx under src/client, recursively. */
function clientFiles(dir = 'src/client', found = []) {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`

    if (entry.isDirectory()) clientFiles(path, found)
    else if (entry.name.endsWith('.tsx')) found.push(path)
  }

  return found
}

describe('navigation does not reload the document', () => {
  test('no component renders a bare anchor to an internal route', () => {
    // External links stay plain anchors — there is nothing for the router to
    // do with them, and Link would pass them through anyway. Only an href
    // pointing back into this app is a reload waiting to happen.
    //
    // The one exception is Link itself, which is where the anchor lives.
    const internalAnchor = /<a\s[^>]*href=(["']\/(?!\/)|\{)/

    const offenders = clientFiles()
      .filter((file) => file !== 'src/client/components/Link.tsx')
      .filter((file) => internalAnchor.test(read(file)))

    assert.deepStrictEqual(
      offenders,
      [],
      'these render <a> to an internal route; use Link so the router handles the click'
    )
  })

  test('Link keeps the anchor rather than becoming a button', () => {
    const link = read('src/client/components/Link.tsx')

    // A button loses the status bar, "copy link address", open-in-new-tab and
    // the fact that assistive technology announces it as a link.
    assert.match(link, /<a href=\{href\}/)
  })

  test('Link leaves the browser its own shortcuts', () => {
    const link = read('src/client/components/Link.tsx')

    // Swallowing these would take away behaviour an anchor is expected to have:
    // cmd/ctrl for a new tab, shift for a window, middle-click likewise.
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
      assert.ok(link.includes(key), `Link must not intercept ${key} clicks`)
    }

    assert.match(link, /event\.button !== 0/, 'only the primary button should be intercepted')
    assert.match(link, /defaultPrevented/, 'a click already handled upstream should be left alone')
  })

  test('Link passes external links through untouched', () => {
    const link = read('src/client/components/Link.tsx')

    assert.match(link, /href\.startsWith\('\/'\)/)
    assert.match(link, /!href\.startsWith\('\/\/'\)/, 'protocol-relative URLs are external')
  })
})

describe('the sidebar does not flicker on the way between screens', () => {
  const layout = read('src/client/layouts/AdminLayout.tsx')
  const controller = read('src/controllers/AdminController.ts')

  /**
   * The path, label and section of every item in a hard-coded menu, in order.
   *
   * Cut from `= [` rather than the first bracket: the client's list is typed
   * `MenuItem[]`, and slicing at that `]` reads an empty menu and passes by
   * comparing nothing to nothing. Fields are read by name rather than by
   * position, because the server carries an icon between the label and the
   * section and the client does not.
   */
  const menuIn = (source, marker) => {
    const list = source.slice(source.indexOf(marker))
    const body = list.slice(list.indexOf('= ['))

    return [...body.slice(0, body.indexOf(']')).matchAll(/\{([^}]*)\}/g)].map(([, entry]) => {
      const field = (name) => (entry.match(new RegExp(`${name}: '([^']*)'`)) || [, ''])[1]

      return `${field('path')} ${field('label')} ${field('section') || '(top)'}`
    })
  }

  test('the client fallback and the server menu are the same list', () => {
    // A fallback that differs from the answer is not a fallback, it is a
    // flicker: the sidebar draws one, the request lands, and whatever only the
    // server knew about appears a moment later. Profile did exactly that.
    assert.deepStrictEqual(
      menuIn(layout, 'const CORE_MENU'),
      menuIn(controller, 'const CORE_MENU'),
      'the two menus disagree — an item in one and not the other blinks on every navigation'
    )
    assert.ok(menuIn(layout, 'const CORE_MENU').length > 10, 'the core menu was not found')
    // Features' pages are added to both by the same function, from the
    // manifests of the features the site enabled.
    for (const source of [layout, controller]) {
      assert.match(source, /function defaultMenu\(\)(?:: MenuItem\[\])? \{\s*return withFeaturePages\(CORE_MENU, enabledManifests\(\)\)/)
    }
  })

  test("a feature's page goes in its section, and before Account when its section is new", async () => {
    const { withFeaturePages } = await import('../src/host/menu.ts')
    const core = [
      { path: '/admin', label: 'Dashboard' },
      { path: '/admin/posts', label: 'Posts', section: 'Content' },
      { path: '/admin/settings', label: 'Settings', section: 'Site' },
      { path: '/admin/health', label: 'Health', section: 'Site' },
      { path: '/profile', label: 'Profile', section: 'Account' }
    ]
    const placed = withFeaturePages(core, [{ pages: [
      { path: '/admin/a', label: 'A', section: 'Site' },
      { path: '/admin/b', label: 'B', section: 'Shop' },
      { path: '/admin/c', label: 'C', section: 'Content', capability: 'post.edit' }
    ] }]).map((item) => item.path)
    assert.deepStrictEqual(placed, ['/admin', '/admin/posts', '/admin/c', '/admin/settings', '/admin/health', '/admin/a', '/admin/b', '/profile'])
    assert.strictEqual(core.length, 5, 'the core list was changed in place')
  })

  test('the fetched menu survives the next screen', () => {
    // Every admin page renders its own AdminLayout, so navigation remounts it.
    // Without something outside the component the state resets to the fallback
    // and the request starts again, on every click.
    assert.match(layout, /^let lastMenu: MenuItem\[\] \| null = null$/m)
    assert.match(layout, /useState<MenuItem\[\]>\(\(\) => lastMenu \?\? defaultMenu\(\)\)/)
    assert.match(layout, /lastMenu = data\.menu/)
  })

  test('the sections group by name, so a hook joins one rather than repeating it', () => {
    // Adjacency grouping would give an appended { section: 'Content' } a second
    // Content heading at the bottom of the sidebar.
    assert.match(layout, /groups\.find\(\(group\) => group\.title === item\.section\)/)
  })

  test('a heading becomes a divider when the rail collapses', () => {
    // There is no room for a word on a 56px rail, and links with nothing
    // between them read as one list again. Both the toggle and the
    // narrow-screen breakpoint have to do it — the media query collapses the
    // sidebar without touching the toggle's state.
    const styles = read('src/client/admin.css')
    assert.match(styles, /\.admin-sidebar\.closed \.admin-nav-section-label \{ display: none; \}/)
    assert.match(styles, /\.admin-sidebar \.admin-nav-section-label,/)
  })

  test('every menu path has an icon of its own', () => {
    // An unmapped path falls back to the emoji the server supplies, which is
    // the look these icons were drawn to replace — so a new item is visibly
    // not one of the others.
    const icons = read('src/client/components/admin/AdminIcons.tsx')
    const mapped = icons.slice(icons.indexOf('const byPath'))
    const known = new Set(
      [...mapped.slice(0, mapped.indexOf('}')).matchAll(/'([^']+)':/g)].map(([, path]) => path)
    )

    for (const entry of menuIn(layout, 'const CORE_MENU')) {
      const [path] = entry.split(' ')
      assert.ok(known.has(path), `${path} has no icon, so it renders the server's emoji`)
    }
  })

  test("every feature page brings its own icon", async () => {
    const manifests = Object.values((await import('../src/features.manifest.ts')).default)
    for (const page of manifests.flatMap((m) => m.pages ?? [])) {
      assert.match(page.iconPath ?? '', /^M[\d\s.,MLHVCSQTAZmlhvcsqtaz-]+$/, `${page.path} has no SVG path`)
    }
  })
})

describe("the admin's vertical rhythm", () => {
  const layout = read('src/client/admin.css')

  test('a grid is spaced beneath like a card is', () => {
    // The stats row sat flush against the card below it, because only cards
    // carried a bottom margin. Two numbers down one page is one too many.
    const grid = layout.slice(layout.indexOf('.admin-grid {'))

    const gridGap = grid.slice(0, grid.indexOf('}')).match(/margin-bottom: (\d+px)/)?.[1]
    const cardGap = layout.match(/\.admin-card \{[^}]*margin-bottom: (\d+px)/)?.[1]
    assert.ok(gridGap, 'a grid carries a bottom margin')
    assert.strictEqual(gridGap, cardGap)
  })

  test('cards inside a grid are spaced by the gap, not by both', () => {
    // Only direct children: the editor's sidebar is a column of stacked cards
    // inside a grid cell, and those still need their own margins.
    assert.match(layout, /\.admin-grid > \.admin-card \{ margin-bottom: 0; \}/)
  })

  test('a column of buttons in a card is a class, not four inline copies', () => {
    assert.match(layout, /\.admin-stack \{ display: flex; flex-direction: column; gap: 8px; \}/)
    assert.doesNotMatch(
      read('src/client/pages/admin/Dashboard.tsx'),
      /flexDirection: 'column'/,
      'the dashboard is still hand-spacing its button columns'
    )
  })
})

describe('admin listings page on the server', () => {
  test('the window is clamped, so no caller can ask for the whole table', () => {
    const pagination = read('src/models/pagination.ts')

    assert.match(pagination, /MAX_PER_PAGE = 100/)
    assert.match(pagination, /Math\.min\(MAX_PER_PAGE/)
  })

  test('bad input falls back instead of erroring', () => {
    const pagination = read('src/models/pagination.ts')

    // A listing is not the place to argue about input: a malformed page number
    // should show page one, not a 422.
    assert.match(pagination, /Math\.max\(1,/)
  })

  test('total_pages is computed once, not by every caller', () => {
    const pagination = read('src/models/pagination.ts')

    assert.match(pagination, /Math\.ceil\(total \/ perPage\)/)
  })

  test('the queries order by a total, not a partial, ordering', () => {
    // created_at alone is not unique — rows land in the same second routinely.
    // An unspecified order is untidy until you paginate it, and then
    // LIMIT/OFFSET can serve a row on two pages and never serve another.
    // Both listings join now — a post carries its author, a page its featured
    // image — so the columns are table-qualified and the match allows either
    // spelling. What is being checked is the ordering, not the prefix.
    for (const [file, table] of [['src/models/Post.ts', 'posts'], ['src/models/Page.ts', 'pages']]) {
      const source = read(file)
      const paged = source.match(/[`'][^`']*LIMIT \? OFFSET \?/)

      assert.ok(paged, `${file} should have a windowed query`)
      assert.match(
        paged[0],
        new RegExp(`ORDER BY (?:${table}\\.)?created_at DESC, (?:${table}\\.)?id DESC`),
        `${file}: paginating an unstable order skips and duplicates rows`
      )
    }
  })

  test('counts survive Postgres returning bigints as strings', () => {
    for (const file of ['src/models/Post.ts', 'src/models/Page.ts']) {
      assert.match(read(file), /Number\(counted\?\.total\)/, `${file} must coerce the count`)
    }
  })

  test('both listings return meta alongside their rows', () => {
    for (const file of ['src/controllers/PostController.ts', 'src/controllers/PageController.ts']) {
      const source = read(file)

      assert.match(source, /paginationFrom\(req\.query/)
      assert.match(source, /meta\(page, perPage, total\)/)
    }
  })

  test('deleting a row reloads the page rather than splicing it out', () => {
    // The view is a window on the server's ordering, so dropping a row locally
    // leaves the page one short and hides whatever should have moved up.
    for (const file of ['src/client/pages/admin/Posts.tsx', 'src/client/pages/admin/Pages.tsx']) {
      const source = read(file)

      assert.doesNotMatch(
        source,
        /set(Posts|Pages)\(\w+\.filter\(/,
        `${file} still splices the deleted row out of local state`
      )
    }
  })
})
