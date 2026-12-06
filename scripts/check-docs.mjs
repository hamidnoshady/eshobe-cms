#!/usr/bin/env node
/**
 * Documentation link and anchor check.
 *
 * The docs tree is part of the product: a theme author follows it from a clean
 * checkout, and a moved page that leaves a dead link is a support ticket. This
 * script is dependency-free on purpose and runs from `pnpm lint` (which CI
 * already executes on every PR), so a broken link fails before a build.
 *
 * It checks:
 *   - every relative file target exists (markdown, image, directory);
 *   - every `#fragment` on a local markdown target matches a heading slug;
 *   - and it ignores fenced code blocks and inline code, where `[…](…)` is
 *     sample text rather than a link.
 *
 * External URLs are not fetched: CI must stay offline and fork-safe. A broken
 * external URL is a separate, periodic concern.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP = new Set(['node_modules', '.git', '.next', '.pnpm-store', 'playwright-report', 'test-results'])

const files = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name.endsWith('.md')) files.push(full)
  }
}
walk(root)

const stripCode = (text) =>
  text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '')

/** GitHub's heading slug, close enough for this repository's headings. */
const slug = (heading) =>
  heading
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-')

const headings = new Map()
const headingsOf = (file) => {
  if (headings.has(file)) return headings.get(file)
  const text = readFileSync(file, 'utf8')
  const set = new Set()
  for (const line of text.split('\n')) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line)
    if (match) set.add(slug(match[2]))
  }
  headings.set(file, set)
  return set
}

const errors = []
const linkPattern = /(!?)\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g

for (const file of files) {
  const text = stripCode(readFileSync(file, 'utf8'))
  let match
  while ((match = linkPattern.exec(text)) !== null) {
    let target = match[2]
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
    if (/^(https?:|mailto:|tel:|data:)/i.test(target)) continue

    const [pathPart, fragment] = target.split('#')
    const cleanPath = decodeURIComponent(pathPart.split('?')[0])
    const resolved = cleanPath ? resolve(dirname(file), cleanPath) : file

    if (cleanPath) {
      try {
        statSync(resolved)
      } catch {
        errors.push(`${relative(root, file)} -> ${target} (missing target)`)
        continue
      }
    }

    if (!fragment) continue
    if (statSync(resolved).isDirectory() || !resolved.endsWith('.md')) continue
    if (!headingsOf(resolved).has(fragment)) {
      errors.push(`${relative(root, file)} -> ${target} (missing anchor #${fragment})`)
    }
  }
}

if (errors.length) {
  console.error(`Documentation check failed: ${errors.length} problem(s).`)
  for (const error of errors) console.error(`  ${error}`)
  process.exit(1)
}

console.log(`Documentation check passed: ${files.length} markdown files.`)
