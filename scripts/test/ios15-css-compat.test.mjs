import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

const BANNED_IOS15_PATTERNS = [
  { name: 'cqh', regex: /\bcqh\b|\d+cqh\b/i },
  { name: 'cqw', regex: /\bcqw\b|\d+cqw\b/i },
  { name: 'cqi', regex: /\bcqi\b|\d+cqi\b/i },
  { name: 'cqb', regex: /\bcqb\b|\d+cqb\b/i },
  { name: 'cqmin', regex: /\bcqmin\b|\d+cqmin\b/i },
  { name: 'cqmax', regex: /\bcqmax\b|\d+cqmax\b/i },
  { name: 'container-type', regex: /\bcontainer-type\s*:/i },
  { name: 'container-name', regex: /\bcontainer-name\s*:/i },
  { name: '@container', regex: /@container\b/i },
  { name: '@property', regex: /@property\b/i },
  { name: 'mq4-range', regex: /\(\s*(?:width|height)\s*[<>]=?/i },
  { name: ':has(', regex: /:has\s*\(/i },
]

// TODO: remove dead file src/styles/page-frame.css in cleanup PR (not imported in production bundle).
const DEAD_EXCLUDED_FILES = new Set(['src/styles/page-frame.css'])

async function walkFiles(dir, extFilter) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(full, extFilter)))
    } else if (extFilter(entry.name)) {
      out.push(full)
    }
  }
  return out
}

test('iOS 15 Safari CSS compatibility: zero occurrences of cqh/cqw/cqi/cqb/cqmin/cqmax/container-type/container-name/:has( in src/', async () => {
  const srcRoot = path.resolve('src')
  const files = await walkFiles(srcRoot, name => /\.(css|jsx?|mjs)$/i.test(name))
  assert.ok(files.length > 0, 'Expected source files under src/')

  const violations = []
  for (const file of files) {
    const rel = path.relative(process.cwd(), file).replace(/\\/g, '/')
    if (DEAD_EXCLUDED_FILES.has(rel)) continue
    const content = await fs.readFile(file, 'utf8')
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const { name, regex } of BANNED_IOS15_PATTERNS) {
        if (regex.test(line)) {
          violations.push(`${rel}:${i + 1} [${name}] -> ${line.trim()}`)
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found iOS 15-incompatible CSS/selector features in src/:\n${violations.join('\n')}`
  )
})
