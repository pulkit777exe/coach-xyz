#!/usr/bin/env node
// Dependency-free architecture guard for the three deployable tiers.
//
//   node scripts/architectureCheck.mjs
//
// Checks:
//   1. Relative/alias imports never escape their app tier (no web -> server,
//      server -> engine, engine -> web source imports).
//   2. The TypeScript and Python module graphs are acyclic (cycles hide
//      initialization-order bugs and block clean extraction).
//   3. Server source reads environment variables through `lib/env.ts` (with
//      documented injection seams for explicit-env modules).
//   4. Engine `core` does not import HTTP `routes` (layering direction).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const fail = (message) => failures.push(message)

const SKIP_DIRS = new Set(['node_modules', '.next', '.venv', '__pycache__', 'dist', 'coverage', '.git'])
const TIERS = [
  { name: 'server', dir: join(ROOT, 'server', 'src'), exts: ['.ts', '.tsx'] },
  { name: 'web', dir: join(ROOT, 'web-next'), exts: ['.ts', '.tsx'] },
  { name: 'engine', dir: join(ROOT, 'engine'), exts: ['.py'] },
]

const walk = (dir, exts, out = []) => {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(join(dir, entry.name), exts, out)
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

const tierOf = (file) => {
  const rootRel = relative(ROOT, file)
  if (rootRel === 'contracts' || rootRel.startsWith(`contracts${sep}`) || rootRel === 'scripts' || rootRel.startsWith(`scripts${sep}`)) {
    return 'shared'
  }
  for (const tier of TIERS) {
    const rel = relative(tier.dir, file)
    if (!rel.startsWith('..') && !rel.includes(`..${sep}`)) return tier.name
  }
  return null
}

const resolveTs = (fromFile, spec) => {
  const bases = []
  if (spec.startsWith('.')) {
    bases.push(resolve(dirname(fromFile), spec))
  } else if (spec.startsWith('@/')) {
    bases.push(resolve(ROOT, 'web-next', spec.slice(2)))
  } else {
    return null
  }
  for (const base of bases) {
    for (const candidate of [
      base,
      ...['.ts', '.tsx', '.js', '.jsx', '.json'].map((ext) => base + ext),
      ...['.ts', '.tsx', '.js', '.jsx'].map((ext) => join(base, 'index' + ext)),
    ]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    }
  }
  return null
}

const resolvePy = (fromFile, dots, modulePath) => {
  const fromDir = dirname(fromFile)
  let base
  if (dots > 0) {
    base = fromDir
    for (let i = 1; i < dots; i += 1) base = dirname(base)
  } else {
    base = join(ROOT, 'engine')
  }
  const parts = modulePath ? modulePath.split('.').filter(Boolean) : []
  const target = join(base, ...parts)
  for (const candidate of [target + '.py', join(target, '__init__.py')]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

const stripComments = (text, kind) => {
  if (kind === 'py') return text.replace(/#.*$/gm, '')
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const graph = new Map()
for (const tier of TIERS) {
  for (const file of walk(tier.dir, tier.exts)) {
    const raw = readFileSync(file, 'utf8')
    const text = stripComments(raw, file.endsWith('.py') ? 'py' : 'ts')
    const deps = new Set()
    if (file.endsWith('.py')) {
      const lines = text.split('\n')
      for (let idx = 0; idx < lines.length; idx += 1) {
        const isTopLevel = !/^\s/.test(lines[idx])
        let line = lines[idx]
        // Join simple parenthesized multi-line relative imports.
        if (/^\s*from\s+\.+\S*\s+import\s*\(/.test(line) && !line.includes(')')) {
          while (idx + 1 < lines.length && !line.includes(')')) {
            idx += 1
            line += ' ' + lines[idx]
          }
        }
        const m = line.match(/^\s*from\s+(\.*)([A-Za-z_][\w.]*)?\s+import\s+\(?([^)#]+)\)?/)
        if (m) {
          const [, dots, modulePath, names] = m
          const depth = dots.length
          if (depth > 0 && modulePath) {
            const target = resolvePy(file, depth, modulePath)
            if (target && isTopLevel) deps.add(target)
          } else if (depth > 0 && !modulePath) {
            for (const rawName of names.split(',')) {
              const name = rawName.trim().split(/\s+as\s+/)[0]
              if (!name || name === '*') continue
              const target = resolvePy(file, depth, name)
              if (target && isTopLevel) deps.add(target)
            }
          } else if (modulePath) {
            const target = resolvePy(file, 0, modulePath)
            if (target && isTopLevel) deps.add(target)
            if (tier.name === 'engine' && file.includes(`${sep}core${sep}`) && /^routes(\.|$)/.test(modulePath)) {
              fail(`${relative(ROOT, file)}: engine core must not import routes (${modulePath})`)
            }
          }
        }
        const abs = line.match(/^\s*import\s+(routes(?:\.[\w.]+)?)\b/)
        if (abs && file.includes(`${sep}core${sep}`)) {
          fail(`${relative(ROOT, file)}: engine core must not import routes (${abs[1]})`)
        }
      }
    } else {
      const specs = []
      for (const m of text.matchAll(/(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\sfrom\s*)?['"]([^'"]+)['"]/g)) {
        specs.push(m[1])
      }
      for (const m of text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(m[1])
      for (const spec of specs) {
        const target = resolveTs(file, spec)
        if (!target) continue
        const targetTier = tierOf(target)
        if (targetTier !== tierOf(file) && targetTier !== 'shared') {
          fail(`${relative(ROOT, file)}: imports across tier boundary via ${spec}`)
          continue
        }
        deps.add(target)
      }
    }
    graph.set(file, [...deps])
  }
}

// Environment seam: server source uses env helpers except documented seams.
const ENV_ALLOWLIST = new Set([
  join(ROOT, 'server', 'src', 'lib', 'env.ts'),
  join(ROOT, 'server', 'src', 'lib', 'featureFlags.ts'),
  join(ROOT, 'server', 'src', 'lib', 'mailer.ts'),
])
for (const file of walk(join(ROOT, 'server', 'src'), ['.ts'])) {
  if (ENV_ALLOWLIST.has(file)) continue
  const text = stripComments(readFileSync(file, 'utf8'), 'ts')
  if (/\bprocess\.env\b/.test(text)) {
    fail(`${relative(ROOT, file)}: read environment through lib/env helpers instead of process.env`)
  }
}

// Cycle detection (DFS with colors).
const color = new Map()
const stack = []
const reportedCycles = new Set()
const visit = (node) => {
  color.set(node, 1)
  stack.push(node)
  for (const dep of graph.get(node) ?? []) {
    const state = color.get(dep) ?? 0
    if (state === 0) visit(dep)
    else if (state === 1) {
      const idx = stack.indexOf(dep)
      const cycle = [...stack.slice(idx), dep].map((file) => relative(ROOT, file))
      const key = [...cycle].sort().join('|')
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key)
        fail(`cyclic dependency: ${cycle.join(' -> ')}`)
      }
    }
  }
  stack.pop()
  color.set(node, 2)
}
for (const node of graph.keys()) {
  if ((color.get(node) ?? 0) === 0) visit(node)
}

if (failures.length > 0) {
  console.error('Architecture check failed:')
  for (const message of failures) console.error(` - ${message}`)
  process.exit(1)
}
console.log(
  `Architecture check passed (${graph.size} modules, ${reportedCycles.size} cycles, tier boundaries + env seam clean)`,
)
