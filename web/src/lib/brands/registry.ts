import antigravityIcon from '@/assets/icons/antigravity.svg'
import cdpaIcon from '@/assets/icons/cdpa.svg'
import cindyIcon from '@/assets/icons/cindy.svg'
import claudeIcon from '@/assets/icons/claude.svg'
import clineIcon from '@/assets/icons/cline.svg'
import codeBuddyIcon from '@/assets/icons/codebuddy.svg'
import codexIcon from '@/assets/icons/codex.svg'
import cohereIcon from '@/assets/icons/cohere.svg'
import deepseekIcon from '@/assets/icons/deepseek.svg'
import devinIcon from '@/assets/icons/devin.svg'
import doubaoIcon from '@/assets/icons/doubao-color.svg'
import easyCliProxyApiIcon from '@/assets/icons/easy-cliproxyapi.webp'
import geminiIcon from '@/assets/icons/gemini.svg'
import githubCopilotIcon from '@/assets/icons/githubcopilot.svg'
import grokIcon from '@/assets/icons/grok.svg'
import hunyuanIcon from '@/assets/icons/hunyuan.svg'
import keeperIcon from '@/assets/icons/keeper.svg'
import kimiIcon from '@/assets/icons/kimi.svg'
import metaIcon from '@/assets/icons/meta.svg'
import minimaxIcon from '@/assets/icons/minimax.svg'
import mistralIcon from '@/assets/icons/mistral.svg'
import museIcon from '@/assets/icons/muse.svg'
import ohMyCpaDarkIcon from '@/assets/icons/oh-my-cpa-dark.svg'
import ohMyCpaIcon from '@/assets/icons/oh-my-cpa.svg'
import openCodeIcon from '@/assets/icons/opencode.svg'
import openaiIcon from '@/assets/icons/openai.svg'
import orcaIcon from '@/assets/icons/orca.svg'
import piIcon from '@/assets/icons/pi.svg'
import qoderIcon from '@/assets/icons/qoder-color.svg'
import qwenIcon from '@/assets/icons/qwen.svg'
import rooCodeIcon from '@/assets/icons/roocode.svg'
import stepfunIcon from '@/assets/icons/stepfun.svg'
import t3CodeIcon from '@/assets/icons/t3-code.svg'
import traeIcon from '@/assets/icons/trae-color.svg'
import vertexIcon from '@/assets/icons/vertex.svg'
import workbuddyIcon from '@/assets/icons/workbuddy.svg'
import xiaomiMiMoIcon from '@/assets/icons/xiaomimimo.svg'
import zaiIcon from '@/assets/icons/zai.svg'

/**
 * brand：有自己的 Logo，参与模型、凭证与来源识别。
 * product：产品或渠道，沿用所属品牌的 Logo，保留自己的名称与凭证筛选项。
 * client：有自己的头像，只按会话或排行上报客户端识别，不参与模型和凭证匹配。
 */
export type BrandKind = 'brand' | 'product' | 'client'

export interface BrandLogoStyle {
  readonly src: string
  /** 深色主题改用的图片；只有双色标记需要。 */
  readonly darkSrc?: string
  readonly background?: string
  /** 图片相对容器的缩放；自带底色的客户端头像不缩放。 */
  readonly scale?: number
  /** 单色图标反白后放在深色底上。 */
  readonly invert?: boolean
  /** 内描边：light 只在浅色主题显示（白底头像），dark 只在深色主题显示（黑底头像）。 */
  readonly outline?: 'light' | 'dark'
  /** mark 是排行上报客户端的小方标，不裁成圆形；radius 作用在图片上。 */
  readonly shape?: 'mark'
  readonly radius?: string
}

export interface BrandDefinition {
  readonly kind: BrandKind
  readonly name: string
  /** 只有需要翻译的名称才登记 i18n 键。 */
  readonly nameKey?: string
  /** 自有 Logo，或产品借用的品牌标识。 */
  readonly logo: BrandLogoStyle | string
  /** CPA 凭证与来源 type；模型 owner 也按它识别。 */
  readonly types?: readonly string[]
  /** 只用于模型 owner 的别名。 */
  readonly owners?: readonly string[]
  /** 只在认证文件语境改判的 type。 */
  readonly credentialTypes?: readonly string[]
  /** 模型 ID 最后一段的家族前缀；边界避免把 gptish、o365 等自定义别名误归类。 */
  readonly model?: RegExp
  /** 排行榜目录归一后的模型名，只在 Ranking 识别。 */
  readonly rankingModels?: readonly string[]
  /** 后端 usage_client 识别出的会话客户端 ID。 */
  readonly sessionClients?: readonly string[]
  /** 排行榜上报客户端标识。 */
  readonly rankingClients?: readonly string[]
}

// 每个品牌、产品与客户端只在这里登记一次；图片来源与许可见 assets/icons/README.md。
// 别名一律小写；品牌必须有明确依据，不按相似名字推断。
export const BRAND_DEFINITIONS = {
  antigravity: {
    kind: 'brand', name: 'Antigravity',
    logo: { src: antigravityIcon, background: '#fff', scale: 0.7, outline: 'light' },
    types: ['antigravity'], sessionClients: ['antigravity'],
  },
  claude: {
    kind: 'brand', name: 'Claude',
    logo: { src: claudeIcon, background: '#d97757', scale: 0.75, invert: true },
    types: ['claude'], owners: ['anthropic'], model: /^claude(?:[-_.:]|\d|$)/,
  },
  codex: {
    kind: 'brand', name: 'Codex',
    logo: { src: codexIcon, background: '#fff', scale: 0.7, outline: 'light' },
    types: ['codex'], sessionClients: ['codex'],
  },
  cohere: {
    kind: 'brand', name: 'Cohere',
    logo: { src: cohereIcon, background: '#39594d', scale: 0.6, invert: true },
    types: ['cohere'], model: /^command-a(?:[-_.:]|$)/,
  },
  deepseek: {
    kind: 'brand', name: 'DeepSeek',
    logo: { src: deepseekIcon, background: '#4d6bfe', scale: 0.75, invert: true },
    types: ['deepseek'], model: /^deepseek(?:[-_.:]|\d|$)/,
  },
  devin: {
    kind: 'brand', name: 'Devin',
    logo: { src: devinIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    types: ['devin'],
  },
  doubao: {
    kind: 'brand', name: 'Doubao',
    logo: { src: doubaoIcon, background: '#fff', scale: 0.75, outline: 'light' },
    types: ['doubao'], model: /^doubao(?:[-_.:]|\d|$)/,
  },
  gemini: {
    kind: 'brand', name: 'Gemini',
    logo: { src: geminiIcon, background: '#fff', scale: 0.8, outline: 'light' },
    types: ['gemini', 'gemini-cli', 'gemini-interactions'], owners: ['google', 'google-ai'], model: /^gemini(?:[-_.:]|\d|$)/,
  },
  // CPA 内置 GitHub Copilot 渠道的凭证类型与模型 owned_by 都是 copilot。
  githubcopilot: {
    kind: 'brand', name: 'GitHub Copilot',
    logo: { src: githubCopilotIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    types: ['copilot', 'githubcopilot'],
  },
  hunyuan: {
    kind: 'brand', name: 'Hunyuan',
    logo: { src: hunyuanIcon, background: '#0053e0', scale: 0.75, invert: true },
    types: ['hunyuan'], model: /^(?:hunyuan(?:[-_.:]|\d|$)|hy4(?:[-_.:]|$))/,
  },
  kimi: {
    kind: 'brand', name: 'Kimi',
    logo: { src: kimiIcon, background: '#000', scale: 0.6, outline: 'dark' },
    types: ['kimi', 'kimi-ai', 'kimi.ai', 'kimi.com'], model: /^(?:kimi|moonshot)(?:[-_.:]|\d|$)/,
  },
  meta: {
    kind: 'brand', name: 'Meta',
    logo: { src: metaIcon, background: '#0866ff', scale: 0.9, invert: true },
    types: ['meta'], model: /^(?:meta[-_])?llama(?:[-_.:]|\d|$)/,
  },
  minimax: {
    kind: 'brand', name: 'MiniMax',
    logo: { src: minimaxIcon, background: 'linear-gradient(to right, #e2167e, #fe603c)', scale: 0.75, invert: true },
    types: ['minimax'], model: /^minimax(?:[-_.:]|\d|$)/,
  },
  mistral: {
    kind: 'brand', name: 'Mistral',
    logo: { src: mistralIcon, background: '#fa520f', scale: 0.75, invert: true },
    types: ['mistral'], model: /^(?:mistral|mixtral|codestral|ministral|devstral|pixtral|magistral|voxtral)(?:[-_.:]|\d|$)/,
  },
  // CPA 的 meta 认证文件是 Meta 的 Muse 登录，凭证页按 Muse 展示；来源与 AI 供应商仍是 Meta。
  muse: {
    kind: 'brand', name: 'Muse',
    logo: { src: museIcon, background: '#fff', scale: 0.75, outline: 'light' },
    types: ['muse'], credentialTypes: ['meta'], model: /^muse(?:[-_.:]|\d|$)/,
  },
  opencode: {
    kind: 'brand', name: 'OpenCode',
    logo: { src: openCodeIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    types: ['opencode'], sessionClients: ['opencode'],
  },
  openai: {
    kind: 'brand', name: 'OpenAI',
    logo: { src: openaiIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    types: ['openai'], model: /^(?:(?:gpt|chatgpt|codex)(?:[-_.:]|\d|$)|o[134](?:[-_.:]|$))/,
    // 排行榜目录把 gpt-chat-latest 归一为 chat-latest；本地同名自定义模型不归 OpenAI。
    rankingModels: ['chat-latest'],
  },
  qoder: {
    kind: 'brand', name: 'Qoder',
    logo: { src: qoderIcon, background: '#000', scale: 0.7, outline: 'dark' },
    types: ['qoder'],
  },
  qwen: {
    kind: 'brand', name: 'Qwen',
    logo: { src: qwenIcon, background: '#082dff', scale: 0.6, invert: true },
    types: ['qwen'], model: /^qwen(?:[-_.:]|\d|$)/,
  },
  stepfun: {
    kind: 'brand', name: 'StepFun',
    logo: { src: stepfunIcon, background: '#fff', scale: 0.65, outline: 'light' },
    types: ['stepfun'], model: /^step-\d/,
  },
  trae: {
    kind: 'brand', name: 'Trae',
    logo: { src: traeIcon, background: '#000', scale: 0.65, outline: 'dark' },
    types: ['trae'],
  },
  vertex: {
    kind: 'brand', name: 'Vertex AI',
    logo: { src: vertexIcon, background: '#4285f4', scale: 0.6, invert: true },
    types: ['vertex'],
  },
  workbuddy: {
    kind: 'brand', name: 'WorkBuddy',
    logo: { src: workbuddyIcon, background: 'radial-gradient(66.67% 66.67% at 87.5% 102.08%, #94d378 0%, #01c886 100%)', scale: 1, invert: true },
    types: ['workbuddy'], sessionClients: ['workbuddy'],
  },
  xai: {
    kind: 'brand', name: 'xAI',
    logo: { src: grokIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    types: ['xai'], owners: ['x-ai', 'x.ai'], model: /^grok(?:[-_.:]|\d|$)/,
  },
  xiaomimimo: {
    kind: 'brand', name: 'Xiaomi MiMo',
    logo: { src: xiaomiMiMoIcon, background: '#000', scale: 0.7, invert: true, outline: 'dark' },
    types: ['xiaomimimo', 'mimo'], model: /^mimo(?:[-_.:]|\d|$)/,
  },
  // ZCode 渠道提供的是 GLM 模型，模型目录按 owner 归到 Z.ai；凭证页仍是独立的 ZCode。
  zai: {
    kind: 'brand', name: 'Z.ai',
    logo: { src: zaiIcon, background: '#000', scale: 0.6, invert: true, outline: 'dark' },
    types: ['zai', 'z.ai', 'z-ai', 'zhipu', 'glm', 'chatglm'], owners: ['zcode'], model: /^(?:chat)?glm(?:[-_.:]|\d|$)/,
  },

  doubaowork: { kind: 'product', name: 'Doubao Work', nameKey: 'brands.doubaowork', logo: 'doubao', types: ['doubaowork'] },
  'opencode-zen-free': { kind: 'product', name: 'OpenCode Zen Free', logo: 'opencode', types: ['opencode-zen-free'] },
  zcode: { kind: 'product', name: 'ZCode', logo: 'zai', types: ['zcode'], sessionClients: ['zcode'] },
  'claude-code': { kind: 'product', name: 'Claude Code', logo: 'claude', sessionClients: ['claude-code'] },
  'codex-cli': { kind: 'product', name: 'Codex CLI', logo: 'codex', sessionClients: ['codex-cli'] },
  codegeex: { kind: 'product', name: 'CodeGeeX', logo: 'zai', sessionClients: ['codegeex'] },
  'deepseek-harness': { kind: 'product', name: 'DeepSeek Harness', logo: 'deepseek', sessionClients: ['deepseek-harness'] },
  'gemini-cli': { kind: 'product', name: 'Gemini CLI', logo: 'gemini', sessionClients: ['gemini-cli'] },
  'github-copilot-chat': { kind: 'product', name: 'GitHub Copilot Chat', logo: 'githubcopilot', sessionClients: ['github-copilot-chat'] },
  'grok-build': { kind: 'product', name: 'Grok Build', logo: 'xai', sessionClients: ['grok-build'] },
  'kimi-cli': { kind: 'product', name: 'Kimi CLI', logo: 'kimi', sessionClients: ['kimi-cli'] },
  'qwen-code': { kind: 'product', name: 'Qwen Code', logo: 'qwen', sessionClients: ['qwen-code'] },

  cdpa: {
    kind: 'client', name: 'Coding Professional Agent',
    logo: { src: cdpaIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    sessionClients: ['cdpa'],
  },
  cline: {
    kind: 'client', name: 'Cline',
    logo: { src: clineIcon, background: '#323b43', scale: 0.6, invert: true },
    sessionClients: ['cline'],
  },
  codebuddy: {
    kind: 'client', name: 'CodeBuddy',
    logo: { src: codeBuddyIcon, background: 'radial-gradient(66.67% 66.67% at 87.5% 102.08%, #2ea99d 0%, #6c4dff 100%)', scale: 1, invert: true },
    sessionClients: ['codebuddy'],
  },
  pi: {
    kind: 'client', name: 'Pi',
    logo: { src: piIcon, background: '#000', scale: 0.65, invert: true, outline: 'dark' },
    sessionClients: ['pi'],
  },
  roocode: {
    kind: 'client', name: 'Roo Code',
    logo: { src: rooCodeIcon, background: '#000', scale: 0.75, invert: true, outline: 'dark' },
    sessionClients: ['roo-code'],
  },
  // 工作台客户端头像自带圆形底色，不缩放也不描边。
  't3-code': { kind: 'client', name: 'T3 Code', logo: { src: t3CodeIcon }, sessionClients: ['t3-code'] },
  orca: { kind: 'client', name: 'Orca', logo: { src: orcaIcon }, sessionClients: ['orca'] },
  cindy: { kind: 'client', name: 'Cindy', logo: { src: cindyIcon }, sessionClients: ['cindy'] },
  // 排行榜上报客户端显示为 12px 小方标。
  keeper: { kind: 'client', name: 'Keeper', logo: { src: keeperIcon, shape: 'mark' }, rankingClients: ['keeper', 'cpa-usage-keeper'] },
  // 栅格应用图标在 12px 标记里显示为 11px、2.5px 圆角的方块。
  'easy-cliproxyapi': {
    kind: 'client', name: 'EasyCLIProxyAPI',
    logo: { src: easyCliProxyApiIcon, shape: 'mark', scale: 11 / 12, radius: '2.5px' },
    rankingClients: ['easy-cliproxyapi', 'ecpa'],
  },
  'oh-my-cpa': {
    kind: 'client', name: 'Oh-My-CPA',
    logo: { src: ohMyCpaIcon, darkSrc: ohMyCpaDarkIcon, shape: 'mark' },
    rankingClients: ['oh-my-cpa'],
  },
} as const satisfies Record<string, BrandDefinition>

export type BrandId = keyof typeof BRAND_DEFINITIONS
