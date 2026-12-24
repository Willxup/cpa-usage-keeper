// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BRANDS } from '@/lib/brands'
import { ProviderBrandIcon } from '../ProviderBrandIcon'
import styles from '../ProviderBrandIcon.module.scss'

const claude = BRANDS.get('claude')

describe('ProviderBrandIcon', () => {
  it.each([...BRANDS.values()].filter((brand) => brand.logo.shape !== 'mark'))('renders the shared avatar for $id', (brand) => {
    const html = renderToStaticMarkup(<ProviderBrandIcon brand={brand} size={30} />)
    expect(html).toContain(`data-provider-brand-icon="${brand.logo.id}"`)
    expect(html).toContain('data-provider-brand-icon-tone="avatar"')
    expect(html.match(/<img/g)).toHaveLength(1)
  })

  it('applies the registry avatar style to the shared container', () => {
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(<ProviderBrandIcon brand={BRANDS.get('codex')} size={30} />), 'text/html')
    const root = doc.querySelector<HTMLElement>('[data-provider-brand-icon]')!
    expect(root.style.background).toBe('#fff')
    expect(root.style.getPropertyValue('--provider-brand-icon-scale')).toBe('0.7')
    expect(root.getAttribute('data-provider-brand-icon-outline')).toBe('light')
    expect(doc.querySelector('img')?.classList.contains(styles.providerBrandIconInvert)).toBe(false)

    const inverted = renderToStaticMarkup(<ProviderBrandIcon brand={claude} size={30} />)
    expect(inverted).toContain(styles.providerBrandIconInvert)
    expect(inverted).not.toContain('data-provider-brand-icon-outline')
  })

  it('renders products with the logo of their brand', () => {
    expect(renderToStaticMarkup(<ProviderBrandIcon brand={BRANDS.get('doubaowork')} size={30} />)).toContain('data-provider-brand-icon="doubao"')
    expect(renderToStaticMarkup(<ProviderBrandIcon brand={BRANDS.get('zcode')} size={30} />)).toContain('data-provider-brand-icon="zai"')
  })

  it('renders a decorative icon with an explicit context size by default', () => {
    const html = renderToStaticMarkup(<ProviderBrandIcon brand={claude} size={30} />)

    expect(html).toContain('data-provider-brand-icon="claude"')
    expect(html).toContain('style="width:30px;height:30px;')
    expect(html).toContain('aria-hidden="true"')
    expect(html).not.toContain('role="img"')
    expect(html).not.toContain('aria-label=')
  })

  it('exposes the provider type when the icon is the only type indicator', () => {
    const html = renderToStaticMarkup(<ProviderBrandIcon brand={claude} size={30} ariaLabel=" Claude " />)

    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="Claude"')
    expect(html).not.toContain('aria-hidden=')
  })

  it('accepts a relative size for framed contexts', () => {
    const html = renderToStaticMarkup(<ProviderBrandIcon brand={claude} size="100%" />)

    expect(html).toContain('style="width:100%;height:100%;')
  })

  it('renders nothing for an unrecognized brand', () => {
    expect(renderToStaticMarkup(<ProviderBrandIcon brand={undefined} size={30} />)).toBe('')
  })
})
