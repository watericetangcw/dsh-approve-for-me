// Canonical build: lib/index.js (host half) and lib/client.js (client half,
// wrapped in the window.__ModuleLoader__.load factory). The client bundle's
// react and @deepseek-ai/* imports resolve through the factory's `require`.
import { build } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (name) => readFileSync(resolve(root, 'scripts', name), 'utf8')

mkdirSync(resolve(root, 'lib'), { recursive: true })

const common = {
  bundle: true,
  minify: false,
  sourcemap: false,
  logLevel: 'info',
  target: ['node22'],
  packages: 'external',
}

await build({
  ...common,
  entryPoints: [resolve(root, 'src/host.ts')],
  outfile: resolve(root, 'lib/index.js'),
  format: 'esm',
  platform: 'node',
})

const bundle = await build({
  ...common,
  entryPoints: [resolve(root, 'src/client.tsx')],
  outfile: resolve(root, 'lib/client.bundle.js'),
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  target: ['es2020'],
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'],
  write: false,
})

const wrapped = read('client.banner.txt') + bundle.outputFiles[0].text.trimEnd() + '\n' + read('client.footer.txt')
writeFileSync(resolve(root, 'lib/client.js'), wrapped)

console.log('build ok: lib/index.js + lib/client.js')
