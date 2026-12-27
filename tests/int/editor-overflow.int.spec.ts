import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import postcss, { type AtRule, type Rule } from 'postcss'
import { afterEach, describe, expect, it } from 'vitest'

const stylesheet = readFileSync(resolve(process.cwd(), 'src/app/(payload)/custom.scss'), 'utf8')
const section = stylesheet.split('/* editor-ux-start */')[1]?.split('/* editor-ux-end */')[0] ?? ''
const root = postcss.parse(section)
const rule = (selector: string): Rule => root.nodes.find((node): node is Rule => node.type === 'rule' && node.selector.includes(selector))!
const media = (width: number): AtRule => root.nodes.find((node): node is AtRule => node.type === 'atrule' && node.params === `(max-width: ${width}px)`)!
const inMedia = (width: number, selector: string): Rule => media(width).nodes!.find((node): node is Rule => node.type === 'rule' && node.selectors.some((part) => part.trim().endsWith(selector) || (selector.startsWith('[') && part.includes(selector))))!
const declaration = (node: Rule, prop: string) => node.nodes.find((child) => child.type === 'decl' && child.prop === prop)

afterEach(() => { document.body.innerHTML = '' })

describe('shared editor overflow and mobile tabs', () => {
  it('neutralizes only Lexical’s hidden offscreen helpers without hiding visible controls', () => {
    const hidden = rule('.link-editor')
    expect(hidden.selector).toContain('.collection-edit--pages')
    expect(hidden.selector).toContain('.collection-edit--posts')
    expect(hidden.selector).toContain('.collection-edit--products')
    expect(hidden.selector).toContain('.draggable-block-menu')
    expect(hidden.selector).toContain('.inline-toolbar-popup')
    expect(declaration(hidden, 'transform')).toMatchObject({ value: 'none', important: true })
    expect(declaration(hidden, 'display')).toBeUndefined()
    expect(declaration(hidden, 'visibility')).toMatchObject({ value: 'hidden' })
    expect(declaration(hidden, 'pointer-events')).toMatchObject({ value: 'none' })

    document.body.innerHTML = '<div class="collection-edit--products"><div class="rich-text-lexical"><div class="editor"><div class="link-editor" style="opacity: 0; transform: translate(-10000px, -10000px)"></div><button class="draggable-block-menu" style="opacity: 1; transform: translate(-8px, 20px)"></button></div></div></div>'
    const selectors = hidden.selectors
    expect(selectors.some((selector) => document.querySelector('.link-editor')!.matches(selector))).toBe(true)
    expect(selectors.some((selector) => document.querySelector('.draggable-block-menu')!.matches(selector))).toBe(false)
  })

  it('provides mobile tab spacing, scrolling and a directional overflow cue', () => {
    const wrap = inMedia(768, '.tabs-field__tabs-wrap')
    expect(declaration(wrap, 'overflow-x')).toMatchObject({ value: 'auto' })
    expect(declaration(wrap, 'scrollbar-width')).toMatchObject({ value: 'thin' })
    expect(declaration(wrap, 'scroll-snap-type')).toMatchObject({ value: 'x proximity' })
    expect(declaration(inMedia(768, '.tabs-field__tabs'), 'gap')).toMatchObject({ value: '16px' })
    const button = inMedia(768, '.tabs-field__tab-button')
    expect(declaration(button, 'margin-inline')).toMatchObject({ value: '0' })
    expect(declaration(button, 'min-height')).toMatchObject({ value: '44px' })
    expect(declaration(inMedia(480, '::after'), 'pointer-events')).toMatchObject({ value: 'none' })
    expect(inMedia(480, '[dir=\'rtl\']').selector).toContain('[dir=\'RTL\']')
  })
})
