# Demo 场景与模型来源

本目录只参与 Demo 构建。身份、套餐、请求、地址、User-Agent 和额度是确定性合成数据；耗时使用下述数值聚合 profile，DeepSeek 分时价格参考用户的演示配置，其他价格为合成参数，均不宣称是官方报价。`fixture.json` 是上一轮白名单提取样本，保留供提取脚本和安全检查使用，不参与当前场景生成。部分模型的选用于 **2026-11-13** 直接查阅下列官方页面；这不证明每个真实账号、地区、套餐或平台代理当前都有访问权。特别是订阅套餐名称仅表示演示身份使用 Keeper 已支持的字段，并不保证第三方平台的具体套餐和模型授权。

| 上游 | Demo API ID | 官方来源与选择理由 |
| --- | --- | --- |
| OpenAI / Codex | `gpt-6-astra`, `gpt-6.1-sol` | [Astra API 文档](https://developers.openai.com/api/docs/models/gpt-6-astra)、[Sol API 文档](https://developers.openai.com/api/docs/models/gpt-6.1-sol)、[Codex 模型](https://developers.openai.com/codex/models)、[API 更新记录](https://developers.openai.com/api/docs/changelog?latest=20261022)。官方列出 API ID 和 Codex 调用；Sol 于 2026 年发布，具体账号可用性受限制。 |
| Anthropic | `claude-fable-5-2`, `claude-sonnet-5-5` | [Fable 5.2 公告](https://www.anthropic.com/claude-fable-and-mythos-5-2)、[Fable 模型文档](https://platform.claude.com/docs/en/models/fable-5-2/overview)、[Sonnet 模型文档](https://platform.claude.com/docs/en/models/sonnet-5-5/overview)。2026 年系列；Fable 的付费套餐使用受资格和额度限制。未使用只对特定组织开放的 Mythos。 |
| Google | `gemini-4-carbon`, `gemini-4-argon`, `gemini-4-hydrogen` | [模型列表](https://ai.google.dev/gemini-api/docs/models)、[Carbon](https://ai.google.dev/gemini-api/docs/models/gemini-4-carbon)、[Argon](https://ai.google.dev/gemini-api/docs/models/gemini-4-argon)、[Hydrogen](https://ai.google.dev/gemini-api/docs/models/gemini-4-hydrogen)。官方列出稳定 model code，页面标注 2026 年更新。Antigravity 场景仅模拟兼容的 Gemini 系列，不声称每个真实套餐可用。 |
| DeepSeek | `deepseek-v4.1-flash`, `deepseek-v4-pro` | 以用户演示配置中的完整模型 ID 为准；[模型/API 名称](https://api-docs.deepseek.com/quick_start/pricing)与[更新记录](https://api-docs.deepseek.com/updates/?latest=20261017)可供核对，Demo 不承诺该名称的实际供应商可用性。 |
| xAI | `grok-4.7` | [模型文档](https://docs.x.ai/developers/grok-4-7)、[模型卡](https://media.x.ai/v1/website/card4p7-3a96f40b.pdf)。官方 API 名称及 2026-09-21 模型卡。 |
| Alibaba Cloud / Qwen | `qwen4-max-preview` | [模型文档](https://www.alibabacloud.com/help/en/model-studio/qwen4-max-preview)、[文本模型列表](https://www.alibabacloud.com/help/en/model-studio/text-generation-model)。官方列出 API ID；仅 Token Plan 可用，预览期为 2026-11-11 至 11-25（UTC+8），之后会退役，需按官方后续公告更新。 |
| Moonshot / Kimi | `kimi-k3.1-pro` | [K3.1 Pro 快速开始](https://platform.kimi.ai/docs/guide/kimi-k3-1-pro-quickstart.md)、[平台更新](https://platform.kimi.ai/docs/platform-changelog)。官方文档列出 API ID 和 2026 年可用记录。 |

DeepSeek、Qwen 和 Kimi 的 API Key 场景使用 Keeper 已支持的 OpenAI-compatible `openai` 类型，身份名称区分上游；Kimi Code 凭据使用已有的 `kimi-ai` 国际站类型；`claude-paused` 演示支持整条停用的 AI 供应商停用态；`codex-expired` 演示巡检/缓存/刷新的 401 失效凭据（不参与活跃成功流量和实时回放）。所有正常启用身份仅生成其目录内的兼容模型；禁用身份保留目录但不生成用量。自然日各 2,400 条高上下文事件，事件本身求和超过 500M Token；最近 15 分钟预热覆盖全部正常启用身份，历史覆盖 365 天，有界回放与统计、筛选、导出共享事件池。极短的午夜边界会把当天样本压缩在已过去时间内。

## 联合耗时与演示计价

`latency-profile.json` 来源于用户静态 `test/app.db` 中成功、正 TTFT、正 decode gap 和正输出的请求。`scripts/demo/extract_latency_profile.py` 以只读 `mode=ro&immutable=1` 查询 **仅** TTFT、总延迟和输出量，按 TTFT、decode gap 和输出速率三维分桶，只保留至少 20 条的桶，并分别以 50ms、50ms、10 token 取整桶均值；截断 TTFT 120s、decode gap 180s、输出 6000 tokens，丢弃小桶，故它是近似联合分布，不是原始请求或逐条脱敏副本。运行时按桶权重和固定种子重放并小幅扰动；输出随 decode gap 缩放。输入上下文大小与缓存率为独立的展示场景校准（单条约 88.5–96.5%，聚合典型 90–95%），不代表源库缓存分布。替换输入时应先确认数据库是已检查点的静态快照，且不输出任何源库身份或正文：

```bash
python3 scripts/demo/extract_latency_profile.py /path/to/read-only-snapshot.db web/src/demo/latency-profile.json
```

Demo 的自然日、Activity、响应 timezone、UTC ISO `Z` 时间戳及价格分支均统一使用 `UTC`，与访问者浏览器时区无关；不会改变正式 Keeper 时区。`deepseek-v4.1-flash` 基础价格 input/output/cache_read/cache_write 分别为 0.3/1.2/0.006/0，每百万 Token；周一至周五 UTC `01:00–04:00` 和 `06:00–10:00` 使用 0.15/0.6/0.003/0，起点包含、终点不包含。它们是用户库中的演示配置，不是供应商报价。事件创建时按当时配置计价；配置编辑不会追溯修改旧事件，显式重算才更新历史。同步示例和生成价格在数据边界规范小数。

## Activity 根因与契约

正式 `internal/repository/usage_activity_query.go` 固定返回 7 行、52 列和 364 个连续桶，`internal/activity/grain.go` 定义 short/medium/long/daily 边界，前端 `ActivityHeatmapGrid` 也固定按 7×52 布局。前轮 Demo 却返回 `rows: 3`、`columns: 24` 和 72 个 block；组件实际每列排 7 个，故截图只在左边显示约 11 列。前轮还把 block `rate` 当成百分数，而正式服务返回 0–1，空桶为 -1。现只修 Demo 响应，按正式窗口、自然日/DST 和整数秒粒度返回 364 个桶及正确 rate，不改共享样式。

额度历史按真实合成事件的时间划分连续观测，每个有变化的区间至少包含一条事件；`usage`、每百分点均值及直接/跨点标记由区间数据计算。当前额度末值和重置时间与历史对齐。CPA 请求日志能力关闭，相关 Demo 接口显式返回不支持；普通事件导出继续使用内存事件。
