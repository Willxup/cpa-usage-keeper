import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url))

const USAGE_SUBFEATURES = new Set([
  'pricing',
  'models',
  'analysis',
  'model-speed',
  'credentials',
  'ranking',
])

const ALLOWED_BUSINESS_GLOBAL_PREFIXES = [
  ':global([data-theme=',
  ':global(.app-frame',
  ':global(canvas)',
  ':global(.card',
  ':global(.keeper-card-',
] as const

const FORBIDDEN_BUSINESS_STYLE_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: ':global(.btn', pattern: /:global\(\.btn(?![a-zA-Z0-9_-])/g },
  { label: ':global(.modal-', pattern: /:global\(\.modal-/g },
  { label: ':global(.input', pattern: /:global\(\.input(?![a-zA-Z0-9_-])/g },
  { label: ':global(.form-group', pattern: /:global\(\.form-group(?![a-zA-Z0-9_-])/g },
  { label: ':global(.empty-state', pattern: /:global\(\.empty-state(?![a-zA-Z0-9_-])/g },
  { label: ':global(.loading-spinner', pattern: /:global\(\.loading-spinner(?![a-zA-Z0-9_-])/g },
  { label: ':global { ... } block', pattern: /:global\s*\{/g },
  { label: "button[aria-haspopup='listbox']", pattern: /button\[aria-haspopup=['"]listbox['"]\]/g },
]

// 已由 toast、StatusChip 和 LoadState 取代的自绘提示。
const RETIRED_FEEDBACK_CLASSES = /\.(?:errorBox|error-box|credentialInlineError|updateCheckToast|copyNotice)(?![\w-])/g

function toPosix(pathValue: string): string {
  return pathValue.replaceAll('\\', '/')
}

function isTestPath(srcRelativePosix: string): boolean {
  return (
    srcRelativePosix.startsWith('test/')
    || srcRelativePosix.includes('/test/')
    || /\.test\.[cm]?[jt]sx?$/.test(srcRelativePosix)
  )
}

function collectFiles(directory: string, predicate: (srcRelativePosix: string) => boolean): string[] {
  const results: string[] = []
  function visit(currentDir: string) {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        visit(fullPath)
      } else {
        const rel = toPosix(relative(SRC_ROOT, fullPath))
        if (predicate(rel)) {
          results.push(fullPath)
        }
      }
    }
  }
  visit(directory)
  return results.sort()
}

// 剥离 SCSS 注释并保留换行位置，避免注释文本干扰静态门禁同时保持准确行号。
function stripScssCommentsPreservingLines(source: string): string {
  let out = ''
  let i = 0
  let quote: '"' | "'" | null = null
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < source.length) {
        out += next
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' '
        i += 1
      }
      if (i < source.length) {
        out += '  '
        i += 2
      }
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' '
        i += 1
      }
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function lineNumberAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i += 1) {
    if (text[i] === '\n') line += 1
  }
  return line
}

function extractGlobalExpressions(source: string): Array<{ expression: string; line: number }> {
  const results: Array<{ expression: string; line: number }> = []
  const marker = ':global('
  let searchFrom = 0
  while (searchFrom < source.length) {
    const start = source.indexOf(marker, searchFrom)
    if (start === -1) break
    let depth = 0
    let end = start + marker.length - 1
    for (let i = start + marker.length - 1; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1
      else if (source[i] === ')') {
        depth -= 1
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }
    results.push({
      expression: source.slice(start, end),
      line: lineNumberAt(source, start),
    })
    searchFrom = end > start ? end : start + marker.length
  }
  return results
}

function resolveImportToSrcRelative(importerFile: string, specifier: string): string | null {
  if (specifier.startsWith('@/')) {
    return toPosix(specifier.slice(2))
  }
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const resolved = resolve(dirname(importerFile), specifier)
    return toPosix(relative(SRC_ROOT, resolved))
  }
  return null
}

function usageSubfeatureOf(srcRelativePosix: string): string | null {
  const match = /^components\/usage\/([^/]+)\//.exec(srcRelativePosix)
  if (!match) return null
  return USAGE_SUBFEATURES.has(match[1]) ? match[1] : null
}

function extractModuleSpecifiers(sourceFile: ts.SourceFile): Array<{ specifier: string; line: number }> {
  const imports: Array<{ specifier: string; line: number }> = []
  function visit(node: ts.Node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.moduleSpecifier.getStart(sourceFile))
      imports.push({ specifier: node.moduleSpecifier.text, line: line + 1 })
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteral(node.arguments[0])
    ) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.arguments[0].getStart(sourceFile))
      imports.push({ specifier: node.arguments[0].text, line: line + 1 })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return imports
}

function jsxTagNameText(tagName: ts.JsxTagNameExpression): string {
  if (ts.isIdentifier(tagName)) return tagName.text
  if (ts.isPropertyAccessExpression(tagName)) {
    return `${jsxTagNameText(tagName.expression as ts.JsxTagNameExpression)}.${tagName.name.text}`
  }
  return tagName.getText()
}

function getStaticJsxStringAttribute(
  attributes: ts.JsxAttributes,
  attributeName: string,
): string | null {
  for (const prop of attributes.properties) {
    if (!ts.isJsxAttribute(prop) || prop.name.getText() !== attributeName || !prop.initializer) {
      continue
    }
    if (ts.isStringLiteral(prop.initializer)) {
      return prop.initializer.text
    }
    if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
      const expr = prop.initializer.expression
      if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        return expr.text
      }
    }
  }
  return null
}

describe('UI architecture guardrails', () => {
  it('forbids business CSS modules from piercing base UI or modal internals', () => {
    const styleFiles = collectFiles(
      SRC_ROOT,
      (rel) => rel.endsWith('.module.scss') && !rel.startsWith('components/ui/'),
    )
    expect(styleFiles.length).toBeGreaterThan(0)

    const violations: string[] = []
    for (const filePath of styleFiles) {
      const rel = toPosix(relative(SRC_ROOT, filePath))
      const stripped = stripScssCommentsPreservingLines(readFileSync(filePath, 'utf8'))

      for (const { label, pattern } of FORBIDDEN_BUSINESS_STYLE_PATTERNS) {
        pattern.lastIndex = 0
        for (const match of stripped.matchAll(pattern)) {
          const line = lineNumberAt(stripped, match.index ?? 0)
          violations.push(`${rel}:${line} forbidden override (${label}): ${match[0]}`)
        }
      }

      for (const { expression, line } of extractGlobalExpressions(stripped)) {
        const allowed = ALLOWED_BUSINESS_GLOBAL_PREFIXES.some((prefix) => expression.startsWith(prefix))
        if (!allowed) {
          violations.push(`${rel}:${line} non-allowlisted :global() selector: ${expression}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('forbids reverse page stylesheet imports, direct UI module imports, and cross-subfeature stylesheet coupling', () => {
    const sourceFiles = collectFiles(
      SRC_ROOT,
      (rel) => /\.[tj]sx?$/.test(rel) && !rel.endsWith('.d.ts') && !isTestPath(rel),
    )
    expect(sourceFiles.length).toBeGreaterThan(0)

    const violations: string[] = []
    for (const filePath of sourceFiles) {
      const importerRel = toPosix(relative(SRC_ROOT, filePath))
      const content = readFileSync(filePath, 'utf8')
      const sourceFile = ts.createSourceFile(
        filePath,
        content,
        ts.ScriptTarget.Latest,
        true,
        filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      )

      for (const { specifier, line } of extractModuleSpecifiers(sourceFile)) {
        if (!specifier.endsWith('.module.scss')) continue
        const targetRel = resolveImportToSrcRelative(filePath, specifier)
        if (!targetRel) continue

        if (importerRel.startsWith('components/usage/') && targetRel.startsWith('pages/')) {
          violations.push(`${importerRel}:${line} reverse import of page stylesheet: ${specifier}`)
        }

        if (!importerRel.startsWith('components/ui/') && targetRel.startsWith('components/ui/')) {
          violations.push(`${importerRel}:${line} direct import of UI primitive stylesheet: ${specifier}`)
        }

        const importerSubfeature = usageSubfeatureOf(importerRel)
        const targetSubfeature = usageSubfeatureOf(targetRel)
        if (importerSubfeature && targetSubfeature && importerSubfeature !== targetSubfeature) {
          violations.push(
            `${importerRel}:${line} cross-subfeature stylesheet import (${importerSubfeature} -> ${targetSubfeature}): ${specifier}`,
          )
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('forbids wrapping Select inside native <label> or <FormField as="label"> in TSX AST', () => {
    const tsxFiles = collectFiles(
      SRC_ROOT,
      (rel) => rel.endsWith('.tsx') && !isTestPath(rel),
    )
    expect(tsxFiles.length).toBeGreaterThan(0)

    let scannedSelectCount = 0
    const violations: string[] = []

    for (const filePath of tsxFiles) {
      const rel = toPosix(relative(SRC_ROOT, filePath))
      const content = readFileSync(filePath, 'utf8')
      const sourceFile = ts.createSourceFile(
        filePath,
        content,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      )

      const selectIdentifiers = new Set<string>(['Select'])
      const formFieldIdentifiers = new Set<string>(['FormField'])

      for (const stmt of sourceFile.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
        const target = resolveImportToSrcRelative(filePath, stmt.moduleSpecifier.text)
        const bindings = stmt.importClause?.namedBindings
        if (!target || !bindings || !ts.isNamedImports(bindings)) continue
        const isUiSelect = target === 'components/ui/Select' || target === 'components/ui'
        const isUiFormField = target === 'components/ui/FormField' || target === 'components/ui'
        for (const elem of bindings.elements) {
          const importedName = elem.propertyName?.text ?? elem.name.text
          if (isUiSelect && importedName === 'Select') {
            selectIdentifiers.add(elem.name.text)
          }
          if (isUiFormField && importedName === 'FormField') {
            formFieldIdentifiers.add(elem.name.text)
          }
        }
      }

      const forbiddenAncestors: Array<{ kind: string; line: number }> = []

      function visit(node: ts.Node) {
        if (ts.isJsxSelfClosingElement(node)) {
          const tag = jsxTagNameText(node.tagName)
          if (selectIdentifiers.has(tag)) {
            scannedSelectCount += 1
            if (forbiddenAncestors.length > 0) {
              const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              const nearest = forbiddenAncestors[forbiddenAncestors.length - 1]
              violations.push(
                `${rel}:${line + 1} <${tag}> is wrapped inside ${nearest.kind} (opened at line ${nearest.line})`,
              )
            }
          }
          ts.forEachChild(node, visit)
          return
        }

        if (ts.isJsxElement(node)) {
          const opening = node.openingElement
          const tag = jsxTagNameText(opening.tagName)
          const { line } = sourceFile.getLineAndCharacterOfPosition(opening.getStart(sourceFile))

          if (selectIdentifiers.has(tag)) {
            scannedSelectCount += 1
            if (forbiddenAncestors.length > 0) {
              const nearest = forbiddenAncestors[forbiddenAncestors.length - 1]
              violations.push(
                `${rel}:${line + 1} <${tag}> is wrapped inside ${nearest.kind} (opened at line ${nearest.line})`,
              )
            }
          }

          ts.forEachChild(opening, visit)

          let pushed = false
          if (tag === 'label') {
            forbiddenAncestors.push({ kind: '<label>', line: line + 1 })
            pushed = true
          } else if (
            formFieldIdentifiers.has(tag)
            && getStaticJsxStringAttribute(opening.attributes, 'as') === 'label'
          ) {
            forbiddenAncestors.push({ kind: `<${tag} as="label">`, line: line + 1 })
            pushed = true
          }

          for (const child of node.children) {
            visit(child)
          }

          if (pushed) {
            forbiddenAncestors.pop()
          }
          return
        }

        ts.forEachChild(node, visit)
      }

      visit(sourceFile)
    }

    expect(scannedSelectCount).toBeGreaterThan(0)
    expect(violations).toEqual([])
  })

  it('keeps feedback in the shared toast viewport and toolbar', () => {
    const violations: string[] = []
    const styleFiles = collectFiles(SRC_ROOT, (rel) => rel.endsWith('.scss'))
    expect(styleFiles.length).toBeGreaterThan(0)
    for (const filePath of styleFiles) {
      const rel = toPosix(relative(SRC_ROOT, filePath))
      const stripped = stripScssCommentsPreservingLines(readFileSync(filePath, 'utf8'))
      for (const match of stripped.matchAll(RETIRED_FEEDBACK_CLASSES)) {
        violations.push(`${rel}:${lineNumberAt(stripped, match.index ?? 0)} retired feedback style: ${match[0]}`)
      }
      if (rel !== 'components/ui/ToastViewport.module.scss') {
        for (const match of stripped.matchAll(/var\(--keeper-z-toast|\$z-notification/g)) {
          violations.push(`${rel}:${lineNumberAt(stripped, match.index ?? 0)} toast layer outside ToastViewport: ${match[0]}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('enforces single global stylesheet preload order and forbids deprecated global style imports', () => {
    const mainPath = resolve(SRC_ROOT, 'main.tsx')
    const mainContent = readFileSync(mainPath, 'utf8')
    const mainSource = ts.createSourceFile(
      mainPath,
      mainContent,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    )
    const mainImports = extractModuleSpecifiers(mainSource).map((entry) => entry.specifier)

    const globalIdx = mainImports.indexOf('./styles/global.scss')
    const uiIdx = mainImports.indexOf('./components/ui')
    const startupIdx = mainImports.indexOf('./StartupGate')

    expect(globalIdx).toBeGreaterThanOrEqual(0)
    expect(uiIdx).toBeGreaterThan(globalIdx)
    expect(startupIdx).toBeGreaterThan(uiIdx)

    const forbiddenMainStyleImports = mainImports.filter((specifier) => (
      /(?:^|\/)(?:reset|variables|themes|layout|components)(?:\.scss)?$/.test(specifier)
      || /(?:^|\/)index\.css$/.test(specifier)
    ))
    expect(forbiddenMainStyleImports).toEqual([])

    expect(existsSync(resolve(SRC_ROOT, 'index.css'))).toBe(false)
    expect(existsSync(resolve(SRC_ROOT, 'styles/layout.scss'))).toBe(false)

    const sourceFiles = collectFiles(
      SRC_ROOT,
      (rel) => /\.[tj]sx?$/.test(rel) && !rel.endsWith('.d.ts') && !isTestPath(rel),
    )
    const deprecatedImports: string[] = []
    for (const filePath of sourceFiles) {
      const rel = toPosix(relative(SRC_ROOT, filePath))
      const sourceFile = ts.createSourceFile(
        filePath,
        readFileSync(filePath, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      )
      for (const { specifier, line } of extractModuleSpecifiers(sourceFile)) {
        const target = resolveImportToSrcRelative(filePath, specifier)
        if (!target) continue
        if (target === 'index.css' || target === 'styles/layout.scss') {
          deprecatedImports.push(`${rel}:${line} imports deprecated stylesheet: ${specifier}`)
        }
        if (rel !== 'main.tsx' && target === 'styles/global.scss') {
          deprecatedImports.push(`${rel}:${line} duplicates global stylesheet entrypoint: ${specifier}`)
        }
      }
    }
    expect(deprecatedImports).toEqual([])
  })
})
