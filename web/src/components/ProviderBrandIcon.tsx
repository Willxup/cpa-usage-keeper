import antigravityIcon from '@/assets/icons/antigravity.svg'
import cdpaIcon from '@/assets/icons/cdpa.svg'
import claudeIcon from '@/assets/icons/claude.svg'
import clineIcon from '@/assets/icons/cline.svg'
import codeBuddyIcon from '@/assets/icons/codebuddy.svg'
import codexIcon from '@/assets/icons/codex.svg'
import cohereIcon from '@/assets/icons/cohere.svg'
import deepseekIcon from '@/assets/icons/deepseek.svg'
import devinIcon from '@/assets/icons/devin.svg'
import doubaoIcon from '@/assets/icons/doubao-color.svg'
import geminiIcon from '@/assets/icons/gemini.svg'
import githubCopilotIcon from '@/assets/icons/githubcopilot.svg'
import grokIcon from '@/assets/icons/grok.svg'
import hunyuanIcon from '@/assets/icons/hunyuan.svg'
import kimiIcon from '@/assets/icons/kimi.svg'
import metaIcon from '@/assets/icons/meta.svg'
import minimaxIcon from '@/assets/icons/minimax.svg'
import mistralIcon from '@/assets/icons/mistral.svg'
import museIcon from '@/assets/icons/muse.svg'
import openCodeIcon from '@/assets/icons/opencode.svg'
import openaiIcon from '@/assets/icons/openai.svg'
import piIcon from '@/assets/icons/pi.svg'
import qoderIcon from '@/assets/icons/qoder-color.svg'
import qwenIcon from '@/assets/icons/qwen.svg'
import rooCodeIcon from '@/assets/icons/roocode.svg'
import stepfunIcon from '@/assets/icons/stepfun.svg'
import traeIcon from '@/assets/icons/trae-color.svg'
import vertexIcon from '@/assets/icons/vertex.svg'
import workbuddyIcon from '@/assets/icons/workbuddy.svg'
import xiaomiMiMoIcon from '@/assets/icons/xiaomimimo.svg'
import zaiIcon from '@/assets/icons/zai.svg'
import styles from './ProviderBrandIcon.module.scss'

export const PROVIDER_BRAND_ICON_KEYS = [
  'antigravity',
  'cdpa',
  'claude',
  'cline',
  'codebuddy',
  'codex',
  'cohere',
  'deepseek',
  'devin',
  'doubao',
  'doubaowork',
  'gemini',
  'githubcopilot',
  'hunyuan',
  'kimi',
  'meta',
  'minimax',
  'mistral',
  'muse',
  'opencode',
  'opencode-zen-free',
  'openai',
  'pi',
  'qoder',
  'qwen',
  'roocode',
  'stepfun',
  'trae',
  'vertex',
  'workbuddy',
  'xai',
  'xiaomimimo',
  'zai',
] as const

export type ProviderBrandIconKey = typeof PROVIDER_BRAND_ICON_KEYS[number]

export interface ProviderBrandIconProps {
  providerType: string | null | undefined
  size: number | string
  ariaLabel?: string
  className?: string
}

// 映射明确的供应商品牌及别名；模型页先解析模型家族，再与其他页面共用这些图标。
const providerBrandIconKeyByType: Readonly<Record<string, ProviderBrandIconKey>> = {
  antigravity: 'antigravity',
  cdpa: 'cdpa',
  claude: 'claude',
  cline: 'cline',
  codebuddy: 'codebuddy',
  codex: 'codex',
  cohere: 'cohere',
  deepseek: 'deepseek',
  devin: 'devin',
  doubao: 'doubao',
  doubaowork: 'doubaowork',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  'gemini-interactions': 'gemini',
  githubcopilot: 'githubcopilot',
  hunyuan: 'hunyuan',
  kimi: 'kimi',
  'kimi-ai': 'kimi',
  'kimi.ai': 'kimi',
  'kimi.com': 'kimi',
  meta: 'meta',
  minimax: 'minimax',
  mistral: 'mistral',
  muse: 'muse',
  opencode: 'opencode',
  'opencode-zen-free': 'opencode-zen-free',
  openai: 'openai',
  pi: 'pi',
  qoder: 'qoder',
  qwen: 'qwen',
  roocode: 'roocode',
  stepfun: 'stepfun',
  trae: 'trae',
  vertex: 'vertex',
  workbuddy: 'workbuddy',
  xai: 'xai',
  xiaomimimo: 'xiaomimimo',
  mimo: 'xiaomimimo',
  zai: 'zai',
  zcode: 'zai',
  'z.ai': 'zai',
  'z-ai': 'zai',
  zhipu: 'zai',
  glm: 'zai',
  chatglm: 'zai',
}

// 品牌 SVG 的来源见 assets/icons/README.md；统一使用圆形 Avatar。
const providerBrandIconUrlByKey: Readonly<Record<ProviderBrandIconKey, string>> = {
  antigravity: antigravityIcon,
  cdpa: cdpaIcon,
  claude: claudeIcon,
  cline: clineIcon,
  codebuddy: codeBuddyIcon,
  codex: codexIcon,
  cohere: cohereIcon,
  deepseek: deepseekIcon,
  devin: devinIcon,
  doubao: doubaoIcon,
  doubaowork: doubaoIcon,
  gemini: geminiIcon,
  githubcopilot: githubCopilotIcon,
  hunyuan: hunyuanIcon,
  kimi: kimiIcon,
  meta: metaIcon,
  minimax: minimaxIcon,
  mistral: mistralIcon,
  muse: museIcon,
  opencode: openCodeIcon,
  'opencode-zen-free': openCodeIcon,
  openai: openaiIcon,
  pi: piIcon,
  qoder: qoderIcon,
  qwen: qwenIcon,
  roocode: rooCodeIcon,
  stepfun: stepfunIcon,
  trae: traeIcon,
  vertex: vertexIcon,
  workbuddy: workbuddyIcon,
  xai: grokIcon,
  xiaomimimo: xiaomiMiMoIcon,
  zai: zaiIcon,
}

export function providerBrandIconKey(providerType: string | null | undefined): ProviderBrandIconKey | undefined {
  const normalized = providerType?.trim().toLowerCase()
  return normalized && Object.hasOwn(providerBrandIconKeyByType, normalized) ? providerBrandIconKeyByType[normalized] : undefined
}

export function ProviderBrandIcon({ providerType, size, ariaLabel, className }: ProviderBrandIconProps) {
  const iconKey = providerBrandIconKey(providerType)
  if (!iconKey) {
    return null
  }

  const rootClassName = `${styles.providerBrandIcon} ${styles.providerBrandIconAvatar} ${className ?? ''}`.trim()
  const accessibleLabel = ariaLabel?.trim() || undefined

  return (
    <span
      className={rootClassName}
      data-provider-brand-icon={iconKey}
      data-provider-brand-icon-tone="avatar"
      style={{ width: size, height: size }}
      role={accessibleLabel ? 'img' : undefined}
      aria-label={accessibleLabel}
      aria-hidden={accessibleLabel ? undefined : true}
    >
      <img className={styles.providerBrandIconAsset} src={providerBrandIconUrlByKey[iconKey]} alt="" />
    </span>
  )
}
