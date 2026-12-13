// CPA 类型保持原样；此映射仅用于认证文件界面的品牌展示。
const META_CREDENTIAL_BRAND = {
  iconType: 'muse',
  name: 'Muse',
  filterLabelKey: 'usage_stats.credentials_filter_muse',
} as const

export function credentialBrandOverride(type: string | null | undefined) {
  switch (type?.trim().toLowerCase()) {
    case 'meta': return META_CREDENTIAL_BRAND
    case 'doubaowork': return { iconType: 'doubaowork', name: 'Doubao Work', filterLabelKey: 'usage_stats.credentials_filter_doubaowork' }
    case 'opencode-zen-free': return { iconType: 'opencode-zen-free', name: 'OpenCode Zen Free', filterLabelKey: 'usage_stats.credentials_filter_zen_free' }
    case 'qoder': return { iconType: 'qoder', name: 'Qoder', filterLabelKey: 'usage_stats.credentials_filter_qoder' }
    case 'trae': return { iconType: 'trae', name: 'Trae', filterLabelKey: 'usage_stats.credentials_filter_trae' }
    case 'workbuddy': return { iconType: 'workbuddy', name: 'WorkBuddy', filterLabelKey: 'usage_stats.credentials_filter_workbuddy' }
    case 'zcode': return { iconType: 'zai', name: 'ZCode', filterLabelKey: 'usage_stats.credentials_filter_zcode' }
    default: return undefined
  }
}
