import type { CSSProperties } from 'react'
import type { Brand } from '@/lib/brands'
import styles from './ProviderBrandIcon.module.scss'

export interface ProviderBrandIconProps {
  brand: Brand | undefined
  size: number | string
  ariaLabel?: string
  className?: string
}

// 品牌、产品与客户端统一走这里渲染；背景、缩放、反色和描边类型来自品牌注册表，SCSS 只保留通用外形。
export function ProviderBrandIcon({ brand, size, ariaLabel, className }: ProviderBrandIconProps) {
  if (!brand) {
    return null
  }

  const { logo } = brand
  const mark = logo.shape === 'mark'
  const rootClassName = [styles.providerBrandIcon, mark ? styles.providerBrandIconMark : styles.providerBrandIconAvatar, className].filter(Boolean).join(' ')
  const assetClassName = [styles.providerBrandIconAsset, logo.invert ? styles.providerBrandIconInvert : ''].filter(Boolean).join(' ')
  const assetStyle = logo.radius ? { borderRadius: logo.radius } : undefined
  const accessibleLabel = ariaLabel?.trim() || undefined

  return (
    <span
      className={rootClassName}
      data-provider-brand-icon={logo.id}
      data-provider-brand-icon-tone={mark ? 'mark' : 'avatar'}
      data-provider-brand-icon-outline={logo.outline}
      style={{ width: size, height: size, background: logo.background, '--provider-brand-icon-scale': logo.scale } as CSSProperties}
      role={accessibleLabel ? 'img' : undefined}
      aria-label={accessibleLabel}
      aria-hidden={accessibleLabel ? undefined : true}
    >
      <img className={logo.darkSrc ? `${assetClassName} ${styles.providerBrandIconLightAsset}` : assetClassName} style={assetStyle} src={logo.src} alt="" />
      {logo.darkSrc ? <img className={`${assetClassName} ${styles.providerBrandIconDarkAsset}`} style={assetStyle} src={logo.darkSrc} alt="" /> : null}
    </span>
  )
}
