import { createContext } from 'react'
import type { fetchUsageIdentityModels, fetchCodexQuotaHistory, fetchUsageEvents, fetchErrorEvents } from '@/lib/api'

// 同一个抽屉内的分页、重试与历史切换都必须沿用打开它的权限范围。
export interface CredentialDetailReads {
  models: typeof fetchUsageIdentityModels
  history: typeof fetchCodexQuotaHistory
  requests: typeof fetchUsageEvents
  errors: typeof fetchErrorEvents
}

export const ViewerDetailReads = createContext<CredentialDetailReads | null>(null)
