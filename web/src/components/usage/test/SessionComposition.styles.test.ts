import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync(new URL('../SessionComposition.module.scss', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const triggerBlock = () => {
  const start = styles.indexOf('.trigger {')
  expect(start).toBeGreaterThanOrEqual(0)
  const end = styles.indexOf('\n.more {', start)
  expect(end).toBeGreaterThan(start)
  return styles.slice(start, end)
}

describe('SessionComposition trigger styles', () => {
  it('avoids boxed frame padding, border, and wrapper background on normal, hover, and expanded states', () => {
    const block = triggerBlock()

    const baseBlock = block.slice(0, block.indexOf('&:hover,'))
    expect(baseBlock).toContain('padding: 0;')
    expect(baseBlock).toContain('margin: 0;')
    expect(baseBlock).toContain('border: 0;')
    expect(baseBlock).toContain('background: transparent;')
    expect(baseBlock).not.toContain('border-color:')
    expect(baseBlock).not.toContain('min-height: 28px')

    const hoverExpanded = block.slice(block.indexOf('&:hover,'), block.indexOf('&:focus-visible'))
    expect(hoverExpanded).toContain('.name {')
    expect(hoverExpanded).toContain('color: var(--primary-color);')
    expect(hoverExpanded).toContain('.more {')
    expect(hoverExpanded).not.toMatch(/^\s{4}background:/m)
    expect(hoverExpanded).not.toMatch(/^\s{4}border-color:/m)

    expect(block).toMatch(/&:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--primary-color\);/)
  })
})
