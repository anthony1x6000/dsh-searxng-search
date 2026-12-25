// ponytail: the smallest check that fails if the mapping or URL-gating breaks.
// Run: `node --experimental-strip-types plugins/searxng-search/selfcheck.ts`.
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isLocalBaseURL,
  mapSearxngResponse,
  mapSearxngResult,
  name,
  resolveEnsureOptions,
  searxngScopeUnit,
  SEARXNG_DEFAULT_CONTAINER,
  SEARXNG_DEFAULT_DETACH,
  SEARXNG_DEFAULT_IMAGE,
  SEARXNG_PROVIDER_ID,
} from './index.ts'

assert.deepStrictEqual(
  mapSearxngResult({ url: 'https://a.test/', title: ' A ', content: ' excerpt ', publishedDate: '2026-01-01' }),
  { url: 'https://a.test/', title: 'A', snippet: 'excerpt', publishedAt: '2026-01-01' },
)
assert.strictEqual(mapSearxngResult({ title: 'no url' }), undefined)
assert.deepStrictEqual(mapSearxngResult({ url: 'https://b.test/', title: null as never }), { url: 'https://b.test/' })
assert.deepStrictEqual(mapSearxngResponse({}).sources, [])
assert.deepStrictEqual(
  mapSearxngResponse({ results: [{ url: 'https://a.test/', content: 'one' }, { content: 'dropped' }] }),
  { sources: [{ url: 'https://a.test/', snippet: 'one' }], truncated: false },
)
assert.throws(
  () => mapSearxngResponse({ results: [], unresponsive_engines: [['duckduckgo', 'timeout'], ['bing', 'CAPTCHA']] }),
  /2 engine\(s\) failed: duckduckgo \(timeout\), bing \(CAPTCHA\)/u,
)
assert.deepStrictEqual(
  mapSearxngResponse({ results: [{ url: 'https://a.test/' }], unresponsive_engines: [['bing', 'timeout']] }),
  { sources: [{ url: 'https://a.test/' }], truncated: false },
)

assert.strictEqual(isLocalBaseURL('http://127.0.0.1:8888'), true)
assert.strictEqual(isLocalBaseURL('http://localhost:8888'), true)
assert.strictEqual(isLocalBaseURL('http://[::1]:8888'), true)
assert.strictEqual(isLocalBaseURL('https://searx.example.org/'), false)
assert.strictEqual(isLocalBaseURL('not a url'), false)

assert.deepStrictEqual(resolveEnsureOptions({}), {
  containerName: SEARXNG_DEFAULT_CONTAINER,
  containerCLI: 'podman',
  startTimeoutMs: 60_000,
  autoCreate: true,
  image: SEARXNG_DEFAULT_IMAGE,
  port: 8888,
  dataDir: `${process.env.HOME}/.local/share/searxng`,
  detach: SEARXNG_DEFAULT_DETACH,
})
assert.deepStrictEqual(
  resolveEnsureOptions({ containerName: 'sxng', containerCLI: 'docker', startTimeoutMs: 5_000 }),
  {
    containerName: 'sxng',
    containerCLI: 'docker',
    startTimeoutMs: 5_000,
    autoCreate: true,
    image: SEARXNG_DEFAULT_IMAGE,
    port: 8888,
    dataDir: `${process.env.HOME}/.local/share/searxng`,
    detach: SEARXNG_DEFAULT_DETACH,
  },
)
assert.strictEqual(resolveEnsureOptions({ startTimeoutMs: -1 }).startTimeoutMs, 60_000)
assert.strictEqual(resolveEnsureOptions({ port: 99999 }).port, 8888)
assert.strictEqual(resolveEnsureOptions({ autoCreate: false }).autoCreate, false)
assert.strictEqual(resolveEnsureOptions({ detach: false }).detach, false)

// Env opt-outs accept the documented `false` as well as `0`, case-insensitively.
for (const [envName, field] of [
  ['SEARXNG_AUTO_CREATE', 'autoCreate'],
  ['SEARXNG_DETACH', 'detach'],
] as const) {
  const previous = process.env[envName]
  try {
    process.env[envName] = 'false'
    assert.strictEqual(resolveEnsureOptions({})[field], false, `${envName}=false must disable ${field}`)
    process.env[envName] = ' FALSE '
    assert.strictEqual(resolveEnsureOptions({})[field], false, `${envName}=FALSE must disable ${field}`)
    process.env[envName] = '0'
    assert.strictEqual(resolveEnsureOptions({})[field], false, `${envName}=0 must disable ${field}`)
    process.env[envName] = '1'
    assert.strictEqual(resolveEnsureOptions({})[field], true, `${envName}=1 must keep ${field} enabled`)
  } finally {
    if (previous === undefined) delete process.env[envName]
    else process.env[envName] = previous
  }
}

// The scope wrapper is the fix for the cgroup trap: conmon/pasta must start as
// a sibling of the DSH service, so the name has to be a valid, deterministic
// `.scope` unit for any container name (systemd rejects anything else).
assert.strictEqual(searxngScopeUnit('searxng'), 'dsh-searxng-searxng.scope')
assert.strictEqual(searxngScopeUnit('my/cool name!'), 'dsh-searxng-my-cool-name-.scope')
assert.strictEqual(searxngScopeUnit(''), 'dsh-searxng-searxng.scope')
assert.strictEqual(searxngScopeUnit('///'), 'dsh-searxng-searxng.scope')
for (const containerName of ['searxng', 'a b', 'x'.repeat(200)]) {
  assert(
    /^dsh-searxng-[A-Za-z0-9_.-]+\.scope$/u.test(searxngScopeUnit(containerName)),
    `scope unit must stay valid for container name ${JSON.stringify(containerName)}`,
  )
}

// Packaging asserts: `dsh plugin add` only mounts what the manifest declares,
// so the manifest, the shipped files, and the bundle layer are checked here.
const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'package.json'), 'utf8')) as {
  name: string
  files: string[]
  dsh?: { bundle?: { patch?: string } }
}
assert.strictEqual(manifest.name, 'dsh-searxng-search', 'package name is the module row reference')
const patchRel = manifest.dsh?.bundle?.patch
assert(typeof patchRel === 'string' && patchRel.length > 0, 'package.json must declare dsh.bundle.patch')
const patchPath = join(import.meta.dirname, patchRel)
const patch = readFileSync(patchPath, 'utf8')
for (const shipped of [patchRel.replace(/^\.\//u, ''), 'lib/index.js']) {
  assert((manifest.files as string[]).includes(shipped), `files must ship ${shipped}`)
  assert.doesNotThrow(() => readFileSync(join(import.meta.dirname, shipped), 'utf8'), `${shipped} must exist`)
}
assert(patch.includes(`name: '${manifest.name}'`), 'bundle layer must reference the module by package name')
assert(!patch.includes('./index.ts'), 'bundle layer must not reference source paths')
assert(patch.includes('searchProvider: searxng-local'), 'bundle layer must pin the local provider')
assert(patch.includes('fetchProvider: http'), 'a web row override must restate every key it owns')

// The committed build artifact is what installed profiles load: import it and
// exercise the provider surface (no network; `available()` is a local check).
const built = await import('./lib/index.js') as typeof import('./index.ts')
assert.strictEqual(built.name, name, 'built artifact must export the plugin name')
assert.strictEqual(built.SEARXNG_PROVIDER_ID, SEARXNG_PROVIDER_ID, 'built artifact must export the provider id')
assert.strictEqual(typeof built.apply, 'function', 'built artifact must export apply')
assert.strictEqual(typeof built.mapSearxngResult, 'function', 'built artifact must export the mapping')
assert.strictEqual(
  built.SEARXNG_DEFAULT_DETACH,
  SEARXNG_DEFAULT_DETACH,
  'built artifact must export the detach default',
)
assert.strictEqual(typeof built.searxngScopeUnit, 'function', 'built artifact must export the scope helper')
assert.strictEqual(built.searxngScopeUnit('searxng'), searxngScopeUnit('searxng'))
assert.deepStrictEqual(
  built.mapSearxngResult({ url: 'https://a.test/', content: ' excerpt ' }),
  { url: 'https://a.test/', snippet: 'excerpt' },
)
const builtAutoCreateEnv = process.env.SEARXNG_AUTO_CREATE
try {
  process.env.SEARXNG_AUTO_CREATE = 'false'
  assert.strictEqual(
    built.resolveEnsureOptions({}).autoCreate,
    false,
    'built artifact must honor SEARXNG_AUTO_CREATE=false',
  )
} finally {
  if (builtAutoCreateEnv === undefined) delete process.env.SEARXNG_AUTO_CREATE
  else process.env.SEARXNG_AUTO_CREATE = builtAutoCreateEnv
}
console.log('searxng-search selfcheck: ok')
