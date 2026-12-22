export type AuthRole = 'admin' | 'api_key_viewer'

export interface AuthSessionAPIKeySummary {
  id?: string
  display_key: string
  alias?: string
  quota_enabled?: boolean
}

export interface AuthSessionResponse {
  authenticated: boolean
  oidc_login_enabled?: boolean
  ranking_enabled?: boolean
  role?: AuthRole
  api_key?: AuthSessionAPIKeySummary
}

export type AuthManagedSessionKind = 'admin' | 'api_key'
export type AuthManagedSessionSource = 'standard' | 'embed' | 'oidc'

export interface AuthManagedSessionItem {
  id: string
  kind: AuthManagedSessionKind
  role: AuthRole
  source?: AuthManagedSessionSource
  alias?: string
  current?: boolean
  loginAt?: string
  lastSeenAt?: string
  expiresAt?: string
  loginIp?: string
  lastSeenIp?: string
  userAgent?: string
  apiKeyId?: string
  label?: string
  displayKey?: string
}

export interface AuthManagedSessionsResponse {
  items: AuthManagedSessionItem[]
}

export interface StatusResponse {
  running: boolean
  sync_running: boolean
  timezone: string
  cpa_public_url?: string
  cpa_request_log_access_enabled?: boolean
  last_error?: string
  last_warning?: string
  last_status?: string
}

export type QuotaAutoRefreshScheduleUnit = 'minute' | 'hour' | 'day' | 'week'

export interface QuotaAutoRefreshSchedule {
  unit: QuotaAutoRefreshScheduleUnit
  value: number
}

export interface QuotaAutoRefreshSettings {
  enabled: boolean
  schedule: QuotaAutoRefreshSchedule | null
}

export interface VersionResponse {
  version: string
  updateCheckEnabled: boolean
}

export interface UpdateCheckResponse {
  currentVersion: string
  latestVersion: string
  updateAvailable: boolean
  canCompare: boolean
  message: string
}

export interface UsageOverviewUsageSnapshot {
  total_requests: number
  success_count: number
  failure_count: number
  total_tokens: number
}

export interface UsageOverviewSummary {
  rpm: number
  tpm: number
  total_cost: number
	cost_available: boolean
	input_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	reasoning_tokens: number
  daily_average_requests?: number
  daily_average_tokens?: number
  daily_average_cost?: number
  daily_average_range_days?: number
}

export interface UsageOverviewSeries {
  buckets: string[]
  requests: number[]
  tokens: number[]
  rpm: number[]
  tpm: number[]
  cost: number[]
	cache_read_rate: Array<number | null>
}

export type UsageActivityWindow = 'day' | 'week' | 'month' | 'year'

export interface UsageActivityBlock {
  start_time: string
  end_time: string
  success: number
  failure: number
  rate: number
	input_tokens: number
	output_tokens: number
	reasoning_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	total_tokens: number
}

export interface UsageActivityResponse {
  window: UsageActivityWindow
  grain: 'short' | 'medium' | 'long' | 'daily'
  timezone?: string
  total_success: number
  total_failure: number
  success_rate: number
	input_tokens: number
	output_tokens: number
	reasoning_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	total_tokens: number
  rows: number
  columns: number
  bucket_seconds: number
  window_start: string
  window_end: string
  blocks: UsageActivityBlock[]
}

export type OverviewRealtimeWindow = '15m' | '30m' | '60m'

export interface RealtimeTokenVelocityPoint {
  bucket: string
  tokens_per_minute: number
  tokens: number
  cost?: number
}

export interface RealtimeLatencyScatter {
  points: Array<{ ttft_ms: number; latency_ms: number }>
  total_points: number
  p95_ttft_ms: number
  p95_latency_ms: number
  max_ttft_ms: number
  max_latency_ms: number
}

export interface RealtimeUsageTopItem {
  key: string
  label: string
  tokens: number
  input_tokens?: number
  cache_read_tokens?: number
  requests: number
  cost?: number | null
  share: number
}

export interface RealtimeCurrentUsage {
  models: RealtimeUsageTopItem[]
  api_keys: RealtimeUsageTopItem[]
  credentials: RealtimeUsageTopItem[]
  ai_providers: RealtimeUsageTopItem[]
}

export interface RealtimeRequestLevelPoint {
  bucket: string
  requests_per_minute: number
  requests: number
}

export interface RealtimeCacheLevelPoint {
	bucket: string
	cache_read_rate?: number | null
	cache_read_tokens: number
	cache_creation_tokens: number
	input_tokens: number
}

export interface RealtimeWindowSummary {
  requests: number
  failures: number
  token_requests: number
  cached_requests: number
  total_tokens: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  cost: number | null
}

export interface RealtimeInsights {
  summary: RealtimeWindowSummary
  outcomes: Array<{ bucket: string; requests: number; failures: number }>
}

export interface RealtimeModelSpeedPayload {
  available: boolean
  start?: string
  mid?: string
  end?: string
  series: {
    model: string
    total_tokens: number
    speed_sample_count: number
    first_half: AnalysisModelSpeedSample
    second_half: AnalysisModelSpeedSample
  }[]
}

export interface OverviewRealtimeBlock {
  insights?: RealtimeInsights
  model_speed?: RealtimeModelSpeedPayload
  window: OverviewRealtimeWindow
  timezone?: string
  bucket_seconds: number
  window_start?: string
  window_end?: string
  token_velocity: RealtimeTokenVelocityPoint[]
  latency_scatter?: RealtimeLatencyScatter
  current_usage: RealtimeCurrentUsage
  request_level: RealtimeRequestLevelPoint[]
  cache_level: RealtimeCacheLevelPoint[]
}

export interface UsageComparisonItem {
  token_series?: number[]
  key: string
  label: string
  requests: number
  failures: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  reasoning_tokens: number
  total_tokens: number
  cost: number | null
}

export interface UsageOverviewComparisons {
  buckets?: string[]
  granularity?: 'hourly' | 'daily'
  timezone?: string
  models: UsageComparisonItem[]
  api_keys?: UsageComparisonItem[]
  credentials?: UsageComparisonItem[]
  ai_providers?: UsageComparisonItem[]
}

export interface UsageOverviewResponse {
  comparisons?: UsageOverviewComparisons
  usage: UsageOverviewUsageSnapshot
  summary?: UsageOverviewSummary
  series?: UsageOverviewSeries
  timezone?: string
}

export interface UsageEventTokens {
	input_tokens: number
	output_tokens: number
	reasoning_tokens: number
	cache_read_tokens: number
  cache_creation_tokens: number
  total_tokens: number
}

export interface UsageEvent {
  id?: string
  request_id?: string
  timestamp: string
  api_key?: string
  model: string
  model_alias?: string
  response_model?: string
  reasoning_effort?: string
  service_tier?: string
  effective_service_tier?: string
  response_service_tier?: string
  executor_type?: string
  endpoint?: string
  source: string
  source_raw?: string
  source_type?: string
  auth_index?: string
  isDelete?: boolean
  failed: boolean
  status_code?: number | null
  stream?: boolean | null
  latency_ms: number
  ttft_ms?: number
  speed_tps?: number
  client_ip?: string | null
  x_forwarded_for?: string | null
  user_agent?: string | null
  client?: UsageSession['client']
  tokens: UsageEventTokens
  cost_usd?: number
  cost_available?: boolean
  pricing_style?: PricingStyle
}

export interface UsageSessionSource {
  id: string
  source: string
  source_type: string
  total_tokens: number
  record_count: number
}

export interface UsageSessionModel {
  model: string
  model_alias?: string
  total_tokens: number
  record_count: number
}

export interface UsageSessionHealthBucket {
  success: number
  failure: number
}

export interface UsageSession {
  id: string
  root_session_id: string
  first_activity?: string
  last_activity: string
  api_key: string
  client: { id: string; name: string } | null
  subagent_count?: number
  total_count: number
  success_count: number
  failed_count: number
  health_buckets?: UsageSessionHealthBucket[]
  latency_avg_ms: number | null
  ttft_avg_ms: number | null
  tokens: UsageEventTokens
  cache_read_rate: number | null
  known_cost_usd: number
  unpriced_count: number
  sources: UsageSessionSource[]
  models: UsageSessionModel[]
}

export interface UsageSessionsResponse {
  sessions: UsageSession[]
  total_count: number
  has_more: boolean
  next_cursor?: string
  data_time: string
}

export interface UsageSourceFilterOption {
  value: string
  label: string
  displayName?: string
}

export interface UsageEventsResponse {
  events: UsageEvent[]
  total_count: number
  page: number
  page_size: number
  total_pages: number
  next_cursor?: string
  has_more?: boolean
  live_cursor?: string
  range_start?: string
  range_end?: string
  end_exclusive?: boolean
  snapshot_at?: string
}

export interface ErrorEvent {
  /** Keeper 本地事件主键，仅用于列表 key 与 cursor 稳定排序。 */
  id: string
  /** CPA 生成 Error Event 的时间，不是 Keeper 接收时间。 */
  timestamp: string
  /** CPA result.provider；缺失表示上游未提供。 */
  provider?: string
  /** CPA result.model；缺失表示上游未提供。 */
  model?: string
  /** CPA Error.HTTPStatus；上游无状态时当前契约为 500。 */
  status_code: number
  /** 原始 body 删除当前 Identity API Key、清理控制字符并限制长度后的展示摘要。 */
  body_summary: string
  /** 表示 body_summary 是否因 API 长度上限被截断。 */
  body_truncated: boolean
  /** CPA Error.Code；缺失表示上游没有结构化错误码。 */
  code?: string
  /** 错误发生时 CPA 是否认为该错误可重试。 */
  retryable: boolean
  /** 错误发生时 CPA 给出的凭证级下一次允许重试时间。 */
  credential_retry_after?: string
  /** 错误发生时 CPA 给出的模型级下一次允许重试时间。 */
  model_retry_after?: string
}

export interface ErrorEventsResponse {
  /** 当前 Identity 的 Error Event 游标页；body_summary 已删除真实 API Key。 */
  events: ErrorEvent[]
  /** 下一页 cursor；没有更多数据时缺失。 */
  next_cursor?: string
  /** 是否仍有下一页，前端不依赖总数查询。 */
  has_more: boolean
}

export interface UsageEventRequestLogSection {
  title: string
  content: string
}

export interface UsageEventRequestLogResponse {
  event_id: string
  request_id?: string
  filename?: string
  available: boolean
  previewable?: boolean
  too_large?: boolean
  downloadable?: boolean
  sections: UsageEventRequestLogSection[]
}

export interface UsageEventModelFilterOptionsResponse {
  models: string[]
}

export interface UsageEventSourceFilterOptionsResponse {
  sources: UsageSourceFilterOption[]
}

export type UsageEventImportSkipReason =
  | 'missing_required'
  | 'invalid_time'
  | 'future_time'
  | 'invalid_tokens'
  | 'invalid_field'
  | 'duplicate'

// 被跳过的文件行，行号与表格软件中看到的一致。
export interface UsageEventImportSkippedRow {
  row: number
  reason: UsageEventImportSkipReason
}

export interface UsageEventsImportResponse {
  total_rows: number
  imported_count: number
  skipped_count: number
  // 按行号升序最多列出前 100 行，其余只计入 skipped_count。
  skipped_rows: UsageEventImportSkippedRow[]
  // 已有部分记录写入后，后续写入失败；重新导入同一文件时已写入记录会按重复跳过。
  incomplete?: boolean
}

export type UsageIdentityAuthType = 1 | 2

export type UsageIdentityModelsRange = 'today' | '7d' | '30d'

export interface UsageIdentityModelTotals {
  request_count: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  total_tokens: number
  cost_usd: number
  unavailable_cost_count: number
  cost_available: boolean
}

export interface UsageIdentityModel extends UsageIdentityModelTotals {
  model: string
}

export interface UsageIdentityModelsResponse {
  identity_id: string
  range: UsageIdentityModelsRange
  timezone: string
  range_start: string
  range_end: string
  models: UsageIdentityModel[]
  summary: UsageIdentityModelTotals
}

export interface UsageCredentialHealthBucket {
  start_time: string
  end_time: string
  success: number
  failure: number
  rate: number
}

export interface UsageCredentialHealth {
  window_seconds: number
  bucket_seconds: number
  window_start: string
  window_end: string
  total_success: number
  total_failure: number
  success_rate: number
  /** 窗口内 canonical input_tokens 合计，缓存率的分母。 */
  input_tokens: number
  /** 窗口内 canonical cache_read_tokens 合计，缓存率的分子。 */
  cache_read_tokens: number
  buckets: UsageCredentialHealthBucket[]
}

export interface UsageSubscriptionInfo {
  provider: string
  plan: string
  tierId?: string
  tierName?: string
}

export interface UsageIdentityPeriodStats {
  total_requests: number
  success_count: number
  failure_count: number
  input_tokens: number
  cache_read_tokens: number
  total_tokens: number
}

export type UsageSubscriptionBillingInterval = 'day' | 'month' | 'year'
export type UsageSubscriptionRenewedBy = 'manual' | 'auto'

// 认证文件在 Keeper 本地维护的订阅计费信息；本期开始和提醒时间点由后端按项目时区派生。
export interface UsageSubscriptionBilling {
  auto_renew: boolean
  interval: UsageSubscriptionBillingInterval
  interval_count: number
  current_period_start: string
  current_period_end: string
  remind_at: string
  urgent_at: string
  last_renewed_at: string | null
  last_renewed_by: UsageSubscriptionRenewedBy | null
}

// 编辑弹框提交的完整设置；到期时间是项目时区墙钟时间 `YYYY-MM-DD HH:mm:ss`，由后端按项目时区解析。
export interface UsageSubscriptionBillingInput {
  auto_renew: boolean
  interval: UsageSubscriptionBillingInterval
  interval_count: number
  current_period_end: string
}

// 续订前状态，撤销时原样提交给后端做条件恢复。
export interface UsageSubscriptionBillingSnapshot {
  current_period_end: string
  anchor_day: number
  last_renewed_at: string | null
  last_renewed_by: UsageSubscriptionRenewedBy | null
}

export interface UsageSubscriptionBillingRenewResponse {
  identity: UsageIdentity
  undo: UsageSubscriptionBillingSnapshot
}

export interface UsageIdentity {
  id: string
  name: string
  alias?: string | null
  displayName?: string
  auth_type: UsageIdentityAuthType
  auth_type_name: string
  identity: string
  type: string
  provider: string
  prefix: string
  file_name?: string
  file_path?: string
  priority?: number
  disabled: boolean
  note?: string
  plugin_quota_supported?: boolean
  siwc_bind_supported?: boolean | null
  siwc_bound?: boolean | null
  use_siwc?: boolean | null
  siwc_status?: string | null
  siwc_expires_at?: string | null
  subscription?: UsageSubscriptionInfo
  subscription_billing?: UsageSubscriptionBilling | null
  active_start?: string
  active_until?: string
  total_requests: number
  success_count: number
  failure_count: number
	input_tokens: number
	output_tokens: number
	reasoning_tokens: number
	cache_read_tokens: number
	total_tokens: number
  last_aggregated_usage_event_id: string
  first_used_at?: string
  last_used_at?: string
  stats_updated_at?: string
  stats_reset_at?: string
  period_stats?: UsageIdentityPeriodStats
  credential_health?: UsageCredentialHealth
  is_deleted: boolean
  created_at: string
  updated_at: string
  deleted_at?: string
}

export interface UsageIdentitiesResponse {
  identities: UsageIdentity[]
}

export interface UsageIdentityTypeCount {
  type: string
  count: number
}

export interface UsageIdentitiesPageResponse {
  identities: UsageIdentity[]
  total_count: number
  page: number
  page_size: number
  total_pages: number
  type_counts?: UsageIdentityTypeCount[]
}

export interface UsageQuotaWindow {
  duration?: number
  unit?: string
  seconds?: number
}

export interface UsageQuotaRow {
  displayLimit?: string
  expiresAt?: string
  usageBreakdown?: { product: string; usedPercent?: number }[]
  key: string
  label?: string
  scope?: string
  metric?: string
  groupKey?: string
  groupLabel?: string
  groupDescription?: string
  used?: number
  limit?: number
  remaining?: number
  usedPercent?: number
  remainingFraction?: number
  allowed?: boolean
  limitReached?: boolean
  window?: UsageQuotaWindow
  resetAt?: string
  resetAfterSeconds?: number
  window_usage_tokens?: number
  window_usage_cost?: number
}

export interface UsageQuotaCheckResponse {
  id: string
  quota: UsageQuotaRow[]
  subscription?: UsageSubscriptionInfo
  rateLimitResetCreditsAvailableCount?: number | null
  claudeResetGrants?: ClaudeResetGrantStatus
}

export interface ClaudeResetGrant {
  id: string
  label?: string
  resetsTotal: number
  resetsLeft: number
  startsAt?: string
  endsAt?: string
  clears: string[]
  paused: boolean
  usableNow: boolean
  useRequiresLimit: boolean
}

export interface ClaudeResetGrantStatus {
  eligible: boolean
  ineligibleReason?: string
  atLimit: boolean
  grants: ClaudeResetGrant[]
  nextGrantId?: string
  weeklyResetsAt?: string
  cooldownUntil?: string
  availableCount: number
}

export interface ClaudeResetGrantsResponse {
  authIndex: string
  status: ClaudeResetGrantStatus | null
  selectedGrantId?: string
  organizationId?: string
}

export interface UsageQuotaUpstreamResponse {
  method: string
  url: string
  status_code: number
  header?: Record<string, string[]>
  body: string
}

export type UsageQuotaResetSelection =
  | { creditId: string }
  | { grantId: string; organizationId: string }

export interface UsageQuotaResetResponse {
  authIndex: string
  code?: string
  windowsReset?: number
  recoveryFailed?: boolean
}

export interface UsageQuotaResetCredit {
  id: string
  status: string
  grantedAt?: string
  expiresAt: string
}

export interface UsageQuotaResetCreditsResponse {
  authIndex: string
  availableCount: number | null
  credits: UsageQuotaResetCredit[]
}

export interface UsageQuotaCacheItem {
  display_status?: ViewerQuotaAccount['status']
  fresh_until?: string
  auth_index: string
  file_name?: string
  status: 'completed' | 'failed'
  quota?: UsageQuotaCheckResponse
  error?: string
  http_status_code?: number
  expires_at?: string
  refreshed_at?: string
  upstream_responses?: UsageQuotaUpstreamResponse[]
}

export interface UsageQuotaCacheResponse {
  server_time?: string
  scheduled_refresh_enabled?: boolean | null
  items: UsageQuotaCacheItem[]
}

// CodexQuotaHistoryWindow 以渠道窗口角色为稳定键，并携带可选模型池标签与最新周期标题。
export interface CodexQuotaHistoryWindow {
  window_role: string
  group_key?: string
  group_label?: string
  window_kind?: 'five_hour' | 'weekly' | 'monthly'
  window_seconds: number
  has_current_cycle: boolean
  last_observed_at: string
}

// CodexQuotaHistoryUsage 是周期摘要与百分比变化区间共同复用的动态用量。
export interface CodexQuotaHistoryUsage {
  requests: number
  successful_requests: number
  failed_requests: number
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  total_tokens: number
  total_cost_usd: number
  cost_available: boolean
}

// CodexQuotaHistoryTransition 只表示真实观察到的相邻百分比变化；跨档不会补中间点。
export interface CodexQuotaHistoryTransition {
  from_remaining_percent: number
  to_remaining_percent: number
  percentage_points: number
  is_direct: boolean
  interval_started_at: string
  interval_ended_at: string
  usage_ready?: boolean
  usage: CodexQuotaHistoryUsage
  tokens_per_point: number
  cost_per_point: number
  cost_per_point_available: boolean
}

// plan 是生效值，automatic 保留原始快照。自动识别为混合时，只有人工指定才能给出有效套餐。
export interface QuotaCyclePlan {
  plan: string | null
  automatic: string | null
  overridden: boolean
  mixed: boolean
}

// CodexQuotaHistoryCycle 同时提供周期真实边界、Keeper 观察边界、周期总量和效率区间。
export interface CodexQuotaHistoryCycle {
  id: number
  subscription_plan: QuotaCyclePlan
  status: 'current' | 'completed'
  window_seconds: number
  window_started_at: string
  reset_at: string
  effective_started_at: string
  effective_ended_at: string
  first_observed_at: string
  last_observed_at: string
  first_remaining_percent: number | null
  last_remaining_percent: number | null
  observation_count: number
  usage_ready?: boolean
  cost_stale?: boolean
  usage: CodexQuotaHistoryUsage
  transitions: CodexQuotaHistoryTransition[]
}

// CodexQuotaHistoryResponse 一次请求驱动当前周期图表和包含进行中周期的最近 90 天完整列表。
export interface CodexQuotaHistoryResponse {
  provider: string
  subscription_plan_options?: string[]
  generated_at: string
  range_start: string
  windows: CodexQuotaHistoryWindow[]
  selected_window: CodexQuotaHistoryWindow | null
  cycles: CodexQuotaHistoryCycle[]
}

export interface CredentialsManagementResponse {
  names: string[]
  affected: number
}

export interface UsageQuotaRefreshTaskResponse {
  authIndex: string
  file_name?: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  quota?: UsageQuotaCheckResponse
  upstream_responses?: UsageQuotaUpstreamResponse[]
  error?: string
  http_status_code?: number
  refreshed_at?: string
  expiresAt?: string
}

export type UsageQuotaInspectionResultStatus = 'normal' | 'limit_reached' | 'unauthorized_401' | 'payment_required_402' | 'other_failed'

export interface UsageQuotaInspectionResult {
  auth_index: string
  name: string
  type: string
  file_name?: string
  status: UsageQuotaInspectionResultStatus
  error?: string
  http_status_code?: number
  refreshed_at?: string
}

export interface UsageQuotaInspectionStatusResponse {
  total: number
  cached: number
  running: boolean
  completed: boolean
  completed_at?: string
  normal: number
  limit_reached: number
  unauthorized_401: number
  payment_required_402: number
  unauthorized_401_402: number
  other_failed: number
  unknown: number
  results: UsageQuotaInspectionResult[]
}

export interface UsageQuotaRefreshTaskRef {
  authIndex: string
}

export interface UsageQuotaRefreshRejectedAuthIndex {
  authIndex: string
  error: 'not_found' | 'not_credential' | 'unsupported' | 'duplicate' | 'duplicate_request' | 'invalid'
}

export interface UsageQuotaRefreshResponse {
  tasks: UsageQuotaRefreshTaskRef[]
  rejected: UsageQuotaRefreshRejectedAuthIndex[]
  accepted: number
  skipped: number
  limit: number
}

export interface AnalysisTokenUsageBucket {
	bucket: string
	input_tokens: number
	output_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	reasoning_tokens: number
  total_tokens: number
  requests: number
  cost_usd: number
  cost_available: boolean
}

export interface AnalysisModelUsageSeries {
  model: string
  total_tokens: number[]
  requests: number[]
}

export interface AnalysisModelUsagePayload {
  buckets: string[]
  series: AnalysisModelUsageSeries[]
}

export interface AnalysisModelSpeedSample {
  speed_tps_sum: number
  speed_sample_count: number
  mean_tps: number | null
}

export interface AnalysisModelSpeedPayload {
  range_start?: string
  range_end?: string
  buckets: { start: string; end: string }[]
  series: {
    model: string
    total_tokens: number
    speed_sample_count: number
    samples: AnalysisModelSpeedSample[]
  }[]
}

export interface AnalysisCompositionItem {
  key: string
  label: string
  total_tokens: number
  requests: number
  percent: number
	input_tokens: number
	output_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	reasoning_tokens: number
  cost_usd: number
  cost_available: boolean
}

export interface AnalysisHeatmapCell {
  api_key: string
  model: string
	input_tokens: number
	output_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	reasoning_tokens: number
  total_tokens: number
  requests: number
  cost_usd: number
  cost_available: boolean
  intensity: number
}

export interface AnalysisHeatmapPayload {
  api_keys: string[]
  api_key_labels: Record<string, string>
  models: string[]
  cells: AnalysisHeatmapCell[]
}

/** 分析范围内已存总费用（USD）与可用性，不包含按 Token 类别拆分的金额。 */
export interface AnalysisCostSummary {
  total_cost_usd: number
  cost_available: boolean
}

export interface AnalysisModelEfficiencyItem {
  model: string
  requests: number
	input_tokens: number
	output_tokens: number
	cache_read_tokens: number
	cache_creation_tokens: number
	reasoning_tokens: number
  total_tokens: number
  cost_usd: number
  cost_available: boolean
  cost_per_request_usd: number
  output_tokens_per_request: number
	cache_read_rate: number
}

export interface AnalysisLatencyPoint {
  ttft_ms: number
  latency_ms: number
}

export interface AnalysisLatencyDensityCell {
  ttft_min_ms: number
  ttft_max_ms: number
  latency_min_ms: number
  latency_max_ms: number
  count: number
  intensity: number
}

export interface AnalysisLatencyDiagnostics {
  supported?: boolean
  unsupported_reason?: 'range_outside_recent_30_days'
  points: AnalysisLatencyPoint[]
  density: AnalysisLatencyDensityCell[]
  total_points: number
  sampled: boolean
  p95_ttft_ms: number
  p95_latency_ms: number
  max_ttft_ms: number
  max_latency_ms: number
}

export interface AnalysisResponse {
  granularity: 'hourly' | 'daily'
  timezone: string
  range_start?: string
  range_end?: string
  token_usage: AnalysisTokenUsageBucket[]
  model_speed?: AnalysisModelSpeedPayload
  model_usage?: AnalysisModelUsagePayload
  api_key_composition: AnalysisCompositionItem[]
  model_composition: AnalysisCompositionItem[]
  credentials_composition: AnalysisCompositionItem[]
  ai_provider_composition: AnalysisCompositionItem[]
  heatmap: AnalysisHeatmapPayload
  cost_summary: AnalysisCostSummary
  model_efficiency: AnalysisModelEfficiencyItem[]
}

export interface SubscriptionQuotaCycleItem {
  id: number
  status: 'current' | 'completed' | string
  effective_started_at: string
  effective_ended_at: string
  reset_at: string
  used_percent: number | null
  usage_ready: boolean
  cost_stale: boolean
  cost_incomplete: boolean
  settled_points: number
  tokens_per_point: number | null
  cost_per_point_usd: number | null
}

export interface SubscriptionQuotaPoolItem {
  group_key: string
  group_label: string
  usage_ready: boolean
  cost_stale: boolean
  cost_incomplete: boolean
  settled_points: number
  settled_tokens: number
  settled_cost_usd: number
  tokens_per_point: number | null
  cost_per_point_usd: number | null
  avg_used_percent: number | null
  current_used_percent: number | null
  cycles: SubscriptionQuotaCycleItem[]
}

export interface SubscriptionQuotaAccountItem {
  identity_id: string
  display_name: string
  provider: string
  subscription: UsageSubscriptionInfo
  pools: SubscriptionQuotaPoolItem[]
}

export interface SubscriptionQuotaAnalysisResponse {
  generated_at: string
  timezone: string
  items: SubscriptionQuotaAccountItem[]
}

export interface CpaApiKeyDisplayItem {
  sourceType: 'native' | 'plugin'
  accessProvider: string
  id: string
  keyAlias: string
  displayKey: string
  label: string
  lastSyncedAt: string | null
}

export interface CpaApiKeySettingsItem extends CpaApiKeyDisplayItem {
  apiKey?: string
}

export interface CpaApiKeyOption {
  id: string
  label: string
}

export interface CpaApiKeysResponse {
  items: CpaApiKeyDisplayItem[]
}

export interface CpaApiKeySettingsResponse {
  items: CpaApiKeySettingsItem[]
  hideApiKeyPlaintext: boolean
}

export interface CpaApiKeyOptionsResponse {
  options: CpaApiKeyOption[]
}

export type PricingStyle = 'openai' | 'claude'

export type PricingCacheWriteTier = 'short' | 'long'

// 完整模型配置与后端保存合同一致；条件只携带当前 type 允许的字段。
export interface PricingBasePrices {
  input: number
  output: number
  cache_read: number
  cache_write: number
  cache_write_long?: number | null
}

export interface PricingConditionalMultiplier {
  key: string
  value: string
  multiplier: number
}

export type PricingContextCondition =
  | { type: 'all' }
  | { type: 'gt' | 'lte'; threshold: number }
  | { type: 'range'; min: number; max: number }

export type PricingPeriodCondition =
  | { type: 'all' }
  | { type: 'window'; start: string; end: string }

export type PricingDaysCondition = 'all' | 'weekday' | 'weekend'

export interface PricingPriceBranch {
  id: string
  name: string
  days?: PricingDaysCondition
  context: PricingContextCondition
  period: PricingPeriodCondition
  prices: PricingBasePrices
}

export interface ModelPricingConfig {
  model: string
  pricing_style: PricingStyle
  base_prices: PricingBasePrices
  cache_write_default_tier?: PricingCacheWriteTier | null
  model_multiplier: number
  conditional_multipliers: PricingConditionalMultiplier[]
  branches: PricingPriceBranch[]
}

export interface PricingModelsResponse {
  models: ModelPricingConfig[]
  config_revision: number
}

export interface PricingModelOptionsResponse {
  models: string[]
}

export interface SavePricingModelResponse {
  model: string
  config_revision: number
}

export interface DeletePricingModelResponse {
  config_revision: number
}

export interface PricingFieldError {
  path: string
  code: string
  branch_ids?: string[]
}

export interface PricingErrorResponse {
  code: string
  message: string
  fields?: PricingFieldError[]
}

export type PricingRecalculationStatus = 'running' | 'completed' | 'failed'
export type PricingRecalculationStage = 'preparing' | 'events' | 'updating_stats' | 'finalizing'

export interface PricingRecalculationTask {
  task_id: string
  status: PricingRecalculationStatus
  stage: PricingRecalculationStage
  start_at: string
  end_at: string
  config_revision: number
  processed_count: number
  total_count: number | null
  updated_at: string
  error: { code: string; message: string } | null
}

// 后端按部署时区给出可选小时边界；前端不自行按浏览器时区重算。
export interface PricingRecalculationOptions {
  timezone: string
  earliest_start: string | null
  latest_start: string | null
  step_seconds: number
  max_days: number
  config_revision: number
}

export interface StartPricingRecalculationRequest {
  start_at: string
  config_revision: number
}

export interface StartPricingRecalculationResponse {
  started: boolean
  task: PricingRecalculationTask
}

export type PricingSyncSource = 'models-dev' | 'litellm'

export interface PricingSyncFetchMatch {
  model: string
  matched_model: string
  provider: string
  pricing_style: PricingStyle
  base_prices: PricingBasePrices
  cache_write_unquoted?: boolean
}

export interface PricingSyncFetchResponse {
  source: PricingSyncSource
  matches: PricingSyncFetchMatch[]
  unmatched_models: string[]
}

// 同步只提交四项默认价及来源风格，已存倍率和分支由服务端保留。
export interface PricingSyncApplyItem {
  model: string
  base_prices: PricingBasePrices
  pricing_style: PricingStyle
  cache_write_unquoted?: boolean
}

export interface PricingSyncApplyRequest {
  source: PricingSyncSource
  items: PricingSyncApplyItem[]
}

export interface PricingSyncApplyResponse {
  models: ModelPricingConfig[]
  config_revision: number
}

export type UsageRollingHourTimeRange = `${number}h`

export type UsageRollingDayTimeRange = `${number}d`

export type KeyOverviewTimeRange = UsageRollingHourTimeRange | UsageRollingDayTimeRange | 'today' | 'yesterday'

export type UsageTimeRange = KeyOverviewTimeRange | 'custom'

export type UsageCustomRangeUnit = 'hour' | 'day'

export interface UsageCustomRange {
	unit: UsageCustomRangeUnit
	start: string
	end: string
}

export interface UsageRangeRequest {
	range: UsageTimeRange
	unit?: UsageCustomRangeUnit
	start?: string
	end?: string
}

export type UsageActivityRequest = UsageRangeRequest | {
	window: UsageActivityWindow | 'today' | 'yesterday'
}

export interface UsageFilterWindow {
  startMs?: number
  endMs?: number
  windowMinutes?: number
}

// Display-only shared subscriptions; no auth-file identity or raw provider data.
export interface ViewerQuotaRow {
  id: string
  label: string
  metric?: string
  used?: number
  remaining?: number
  limit?: number
  remaining_percent?: number
  used_percent?: number
  reset_at?: string
  window_seconds?: number
  limit_reached?: boolean
}
export interface ViewerQuotaAccount {
  id: string
  label: string
  provider: string
  status: 'available' | 'cached' | 'stale' | 'unavailable'
  updated_at?: string
  fresh_until?: string
  subscription?: { plan: string; tier?: string }
  rows: ViewerQuotaRow[]
  history?: { start: string; end: string; reset_at: string; points: { at: string; remaining_percent: number }[] }[]
}
export interface ViewerQuotaResponse {
  accounts: ViewerQuotaAccount[]
  server_time: string
  scheduled_refresh_enabled: boolean
}
