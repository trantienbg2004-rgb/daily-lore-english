import test from 'node:test'
import assert from 'node:assert/strict'
import { isStaleManifestForBuild, refreshCatalog } from '../../src/lib/continuousReader.js'

const BUILD_CATALOG = {
  contentHash: '3884dfddcd38b8dcca75f74cf49de92459263933bf72aa9f4d606a149b213600',
  hash12: '3884dfddcd38',
  total: 11,
  chunks: 2,
  catalogIndex: 'catalog-index-3884dfddcd38.json',
  updatedAt: '2026-12-10T08:05:55.599Z',
  versionedPath: 'wiki-reader/v-3884dfddcd38',
}

function makeManifest({ total, chunks, contentHash, catalogIndex, updatedAt }) {
  return {
    feedType: 'wiki',
    editorialVersion: 2,
    ready: true,
    count: chunks,
    chunks,
    total,
    withVerifiedPhoto: total,
    contentHash,
    catalogIndex,
    indexFile: catalogIndex,
    updatedAt,
    version: `${contentHash}::${chunks}:${total}`,
  }
}

test('isStaleManifestForBuild detects stale 2026-12-04 preview manifest and accepts current or newer production manifests', () => {
  const stale49 = makeManifest({
    total: 49,
    chunks: 27,
    contentHash: '24abeb40b25b0d9b6dd9c4ac56d75ae6abb4a8f7c025bb42ddc4e82a2e97754d',
    catalogIndex: 'catalog-index-24abeb40b25b.json',
    updatedAt: '2026-12-04T08:49:09.575Z',
  })
  assert.equal(isStaleManifestForBuild(stale49, BUILD_CATALOG), true)

  const exact11 = makeManifest({
    total: 11,
    chunks: 2,
    contentHash: BUILD_CATALOG.contentHash,
    catalogIndex: BUILD_CATALOG.catalogIndex,
    updatedAt: BUILD_CATALOG.updatedAt,
  })
  assert.equal(isStaleManifestForBuild(exact11, BUILD_CATALOG), false)

  const newerProd = makeManifest({
    total: 25,
    chunks: 5,
    contentHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    catalogIndex: 'catalog-index-aaaaaaaaaaaa.json',
    updatedAt: '2026-12-15T12:00:00.000Z',
  })
  assert.equal(isStaleManifestForBuild(newerProd, BUILD_CATALOG), false)
})

test('refreshCatalog fails closed against stale preview manifest and loads exact content-addressed versionedPath', async () => {
  const stale49 = makeManifest({
    total: 49,
    chunks: 27,
    contentHash: '24abeb40b25b0d9b6dd9c4ac56d75ae6abb4a8f7c025bb42ddc4e82a2e97754d',
    catalogIndex: 'catalog-index-24abeb40b25b.json',
    updatedAt: '2026-12-04T08:49:09.575Z',
  })
  const fresh11 = makeManifest({
    total: 11,
    chunks: 2,
    contentHash: BUILD_CATALOG.contentHash,
    catalogIndex: BUILD_CATALOG.catalogIndex,
    updatedAt: BUILD_CATALOG.updatedAt,
  })
  const entries11 = Array.from({ length: 11 }, (_, i) => ({
    id: `https://en.wikipedia.org/wiki/V3_Story_${i + 1}`,
    shard: i < 10 ? '0000' : '0001',
    contentType: 'wiki',
  }))

  const fetchedUrls = []
  const fetchImpl = async (url) => {
    fetchedUrls.push(url)
    if (url.includes(`${BUILD_CATALOG.versionedPath}/${BUILD_CATALOG.catalogIndex}`)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          version: 3,
          total: 11,
          contentHash: BUILD_CATALOG.contentHash,
          entries: entries11,
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const fetchManifestImpl = async (_f, _b, _n, feedPath) => {
    if (feedPath === 'wiki-reader') return stale49
    if (feedPath === BUILD_CATALOG.versionedPath) return fresh11
    throw new Error(`Unexpected manifest path ${feedPath}`)
  }

  const res = await refreshCatalog({
    fetchImpl,
    baseUrl: '/',
    pools: [],
    now: 1796890000000,
    fetchManifestImpl,
    buildCatalog: BUILD_CATALOG,
  })

  assert.equal(res.hasAvailable, true)
  assert.equal(res.pools.length, 1)
  assert.equal(res.pools[0].path, 'wiki-reader')
  assert.equal(res.pools[0].assetPath, BUILD_CATALOG.versionedPath)
  assert.equal(res.pools[0].manifest.total, 11)
  assert.equal(res.pools[0].index.length, 11)
  assert.ok(fetchedUrls.some((u) => u.includes('wiki-reader/v-3884dfddcd38/catalog-index-3884dfddcd38.json')))
})

test('refreshCatalog fails closed (does not serve stale 49 V2 stories) when versioned fallback is missing', async () => {
  const stale49 = makeManifest({
    total: 49,
    chunks: 27,
    contentHash: '24abeb40b25b0d9b6dd9c4ac56d75ae6abb4a8f7c025bb42ddc4e82a2e97754d',
    catalogIndex: 'catalog-index-24abeb40b25b.json',
    updatedAt: '2026-12-04T08:49:09.575Z',
  })
  const fetchManifestImpl = async (_f, _b, _n, feedPath) => {
    if (feedPath === 'wiki-reader') return stale49
    throw new Error('404 versioned fallback missing')
  }

  const res = await refreshCatalog({
    fetchImpl: async () => ({ ok: false, status: 404 }),
    baseUrl: '/',
    pools: [],
    now: 1796890000000,
    fetchManifestImpl,
    buildCatalog: BUILD_CATALOG,
  })

  assert.equal(res.hasAvailable, false)
  assert.equal(res.pools.length, 0)
  assert.ok(res.failures.some((f) => /versioned fallback|404/i.test(f)))
})
