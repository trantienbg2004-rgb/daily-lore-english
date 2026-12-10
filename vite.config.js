import fs from 'node:fs'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

function readBuildCatalogMeta() {
  try {
    const manifestPath = path.resolve(process.cwd(), 'public', 'wiki-reader', 'manifest.json')
    if (!fs.existsSync(manifestPath)) return null
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const hash = String(m.contentHash || '').trim()
    if (!hash || !Number.isInteger(m.total) || m.total < 1) return null
    return {
      contentHash: hash,
      hash12: hash.slice(0, 12),
      total: m.total,
      chunks: m.chunks,
      catalogIndex: m.catalogIndex || '',
      updatedAt: m.updatedAt || '',
      versionedPath: `wiki-reader/v-${hash.slice(0, 12)}`,
    }
  } catch {
    return null
  }
}

function sagaCatalogProvenancePlugin(buildCatalog) {
  return {
    name: 'saga-catalog-provenance',
    closeBundle() {
      if (!buildCatalog?.versionedPath) return
      const distWiki = path.resolve(process.cwd(), 'dist', 'wiki-reader')
      if (!fs.existsSync(path.join(distWiki, 'manifest.json'))) return
      const versionedDir = path.resolve(process.cwd(), 'dist', buildCatalog.versionedPath)
      fs.rmSync(versionedDir, { recursive: true, force: true })
      fs.mkdirSync(versionedDir, { recursive: true })
      for (const name of fs.readdirSync(distWiki)) {
        if (name === 'manifest.json' || /^catalog-index-[0-9a-f]{12}\.json$/.test(name) || /^\d{4,}\.json$/.test(name)) {
          fs.copyFileSync(path.join(distWiki, name), path.join(versionedDir, name))
        }
      }
    },
  }
}

const buildCatalog = readBuildCatalogMeta()

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), sagaCatalogProvenancePlugin(buildCatalog)],
  define: {
    __SAGA_BUILD_CATALOG__: JSON.stringify(buildCatalog),
  },
  build: {
    // Keep @media (min-width: ...) syntax intact for Safari iOS 15.8.8 (no MQ4 range syntax).
    cssTarget: 'safari15',
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
  },
})
