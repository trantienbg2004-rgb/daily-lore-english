import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  EDITORIAL_PROFILE_LORE_CARDS_V3,
  readWikiCatalog,
  rewriteWikiCatalog,
} from './wiki/catalog.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function pruneLegacyArticles({
  root = ROOT,
  minV3 = 25,
  dryRun = false,
  confirm = false,
} = {}) {
  const threshold = Math.max(1, Math.floor(Number(minV3) || 25))
  const { stories } = await readWikiCatalog(root)
  const v3Stories = stories.filter(s => s.editorialProfile === EDITORIAL_PROFILE_LORE_CARDS_V3)
  const legacyStories = stories.filter(s => s.editorialProfile !== EDITORIAL_PROFILE_LORE_CARDS_V3)

  if (v3Stories.length < threshold || legacyStories.length === 0) {
    console.log(`[prune] Keep legacy articles: v3=${v3Stories.length}/${threshold}, legacy=${legacyStories.length}`)
    return {
      pruned: false,
      v3Count: v3Stories.length,
      legacyCount: legacyStories.length,
      removedIds: [],
    }
  }

  const removedIds = legacyStories.map(s => s.id)
  if (dryRun) {
    console.log(`[prune] DRY-RUN would remove ${legacyStories.length} legacy article(s), keeping ${v3Stories.length} ${EDITORIAL_PROFILE_LORE_CARDS_V3} article(s).`)
    return {
      pruned: false,
      dryRun: true,
      v3Count: v3Stories.length,
      legacyCount: legacyStories.length,
      removedIds,
    }
  }

  if (!confirm) {
    console.log(`[prune] Auto-prune is disabled by default; keeping all ${legacyStories.length} legacy article(s) (pass --confirm-prune / confirm:true for controlled manual prune).`)
    return {
      pruned: false,
      reason: 'manual-confirmation-required',
      v3Count: v3Stories.length,
      legacyCount: legacyStories.length,
      removedIds: [],
    }
  }

  await rewriteWikiCatalog(root, v3Stories)
  console.log(`[prune] Removed ${legacyStories.length} legacy article(s), kept ${v3Stories.length} ${EDITORIAL_PROFILE_LORE_CARDS_V3} article(s): ${removedIds.join(', ')}`)
  return {
    pruned: true,
    v3Count: v3Stories.length,
    legacyCount: legacyStories.length,
    removedIds,
  }
}

function parseArgs(argv = process.argv.slice(2)) {
  let dryRun = false
  let confirm = false
  let minV3 = 25
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') dryRun = true
    else if (arg === '--confirm-prune') confirm = true
    else if (arg.startsWith('--min-v3=')) {
      const val = Number(arg.slice('--min-v3='.length))
      if (Number.isFinite(val) && val > 0) minV3 = Math.floor(val)
    } else if (arg === '--min-v3' && argv[i + 1]) {
      const val = Number(argv[++i])
      if (Number.isFinite(val) && val > 0) minV3 = Math.floor(val)
    }
  }
  return { dryRun, confirm, minV3 }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs()
  await pruneLegacyArticles(opts)
}
