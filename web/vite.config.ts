import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Prevent dev server crash on abrupt client disconnects (mobile devices)
process.on('uncaughtException', (err) => {
  if ('code' in err && err.code === 'ECONNRESET') return
  console.error(err)
  process.exit(1)
})

// Include the exact production assets in the worker, so a new build also
// triggers a worker update. Integrity detects HTML returned for a missing asset.
const offlineShell: Plugin = {
  name: 'doit-offline-shell',
  apply: 'build',
  writeBundle({ dir }, bundle) {
    if (!dir) this.error('The offline shell needs a build directory')
    const files = ['index.html', 'manifest.json', 'icon-192.png', 'icon-512.png',
      ...Object.keys(bundle).filter(name => name.startsWith('assets/')).sort()]
    const assets = files.map(name => {
      const hash = createHash('sha256').update(readFileSync(join(dir, name))).digest('base64')
      return [`/${name}`, `sha256-${hash}`]
    })
    const manifest = JSON.stringify(assets)
    const version = createHash('sha256').update(manifest).digest('hex').slice(0, 16)
    const worker = readFileSync('public/sw.js', 'utf8')
    writeFileSync(join(dir, 'sw.js'), `const SHELL = ${manifest}\nconst CACHE_NAME = 'doit-shell-${version}'\n${worker}`)
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineShell],
  server: {
    proxy: {
      '/api': { target: 'http://localhost:8080', ws: true },
      '/auth': 'http://localhost:8080',
    },
  },
})
