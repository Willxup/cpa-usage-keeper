package helper

import (
	"regexp"
	"strings"
	"sync"
)

const (
	usageClientCacheLimit     = 512
	usageClientCacheMaxKeyLen = 512
)

type usageClientCacheEntry struct {
	id   string
	name string
}

// usageClientCache 缓存高频重复 User-Agent 的识别结果，避免列表与 SSE 重复扫描前缀表和正则表达式。
var (
	usageClientCacheMu sync.RWMutex
	usageClientCache   = make(map[string]usageClientCacheEntry, 64)
)

var usageClientPrefixes = [...]struct{ prefix, id, name string }{
	{"codingprofessionalagent/", "cdpa", "Coding Professional Agent"},
	{"cdpa/", "cdpa", "Coding Professional Agent"},
	{"claude-cli/", "claude-code", "Claude Code"},
	{"claude-code/", "claude-code", "Claude Code"},
	{"codex desktop/", "codex", "Codex Desktop"},
	{"codex_cli_rs/", "codex-cli", "Codex CLI"},
	{"codex-tui/", "codex-cli", "Codex CLI"},
	{"codex_exec/", "codex-cli", "Codex CLI"},
	{"codex_vscode/", "codex", "Codex"},
	{"codex_sdk_ts/", "codex", "Codex"},
	{"codex_chatgpt_desktop/", "codex", "Codex"},
	{"codex_chatgpt_ios_remote/", "codex", "Codex"},
	{"codex_atlas/", "codex", "Codex"},
	{"antigravity/", "antigravity", "Antigravity"},
	{"geminicli/", "gemini-cli", "Gemini CLI"},
	{"qwencode/", "qwen-code", "Qwen Code"},
	{"zcode/", "zcode", "ZCode"},
	{"zcode-cli/", "zcode", "ZCode"},
	{"codegeex/", "codegeex", "CodeGeeX"},
	{"workbuddy/", "workbuddy", "WorkBuddy"},
	{"workbuddy-ai/", "workbuddy", "WorkBuddy"},
	{"codebuddy/", "codebuddy", "CodeBuddy"},
	{"codebuddy-code/", "codebuddy", "CodeBuddy"},
	{"grok-build/", "grok-build", "Grok Build"},
	{"grok-shell/", "grok-build", "Grok Build"},
	{"grok-pager/", "grok-build", "Grok Build"},
	{"opencode/", "opencode", "OpenCode"},
	{"cline/", "cline", "Cline"},
	{"roo-code/", "roo-code", "Roo Code"},
	{"continue/", "continue", "Continue"},
	{"kimicli/", "kimi-cli", "Kimi CLI"},
	{"pi/", "pi", "Pi"},
	{"deepseek-harness/", "deepseek-harness", "DeepSeek Harness"},
	{"githubcopilotchat/", "github-copilot-chat", "GitHub Copilot Chat"},
	{"zed/", "zed", "Zed"},
	{"t3 code/", "t3-code", "T3 Code"},
	{"orca_desktop/", "orca", "Orca"},
	{"cindy/", "cindy", "Cindy"},
	{"cindy-codexchatbridge/", "cindy", "Cindy"},
}

// UsageClientFromUserAgent 只识别入口 UA 的明确产品标记；这是自报身份，不是认证。
// 规则来源：Claude Code issues/72879；Codex default_client.rs & exec/lib.rs & PR#4894；
// Gemini contentGenerator.ts@4fa64e7；Antigravity Hub/CLI wire fingerprint；
// Qwen Code buildHeaders；Z.ai ZCode desktop/CLI headers；WorkBuddy/CodeBuddy 实测与 CLI 头；
// Coding Professional Agent version.ts；Grok Shell CLIProxyAPI 接入测试；OpenCode v1.2.21 session/llm.ts；
// Cline request-headers.ts@4cdfb19；Roo openai-native.ts@b867ec9；Continue PR#8532；
// Kimi constant.py@9ab1286；Pi identity.ts；DSH attribution.ts@39163dd；
// Copilot Chat/Zed 公开请求样本：github.com/coder/aibridge/issues/20。
func UsageClientFromUserAgent(userAgent string) (id, name string) {
	if userAgent == "" {
		return "", ""
	}
	if len(userAgent) <= usageClientCacheMaxKeyLen {
		usageClientCacheMu.RLock()
		entry, hit := usageClientCache[userAgent]
		usageClientCacheMu.RUnlock()
		if hit {
			return entry.id, entry.name
		}
	}
	id, name = resolveUsageClientFromUserAgent(userAgent)
	if len(userAgent) <= usageClientCacheMaxKeyLen {
		key := strings.Clone(userAgent)
		usageClientCacheMu.Lock()
		if len(usageClientCache) >= usageClientCacheLimit {
			clear(usageClientCache)
		}
		usageClientCache[key] = usageClientCacheEntry{id: id, name: name}
		usageClientCacheMu.Unlock()
	}
	return id, name
}

func resolveUsageClientFromUserAgent(userAgent string) (id, name string) {
	ua := strings.ToLower(strings.TrimSpace(userAgent))
	if ua == "pi" {
		return "pi", "Pi"
	}
	if strings.HasPrefix(ua, "pi (") && strings.HasSuffix(ua, ")") && len(ua) > len("pi ()") {
		return "pi", "Pi"
	}
	for _, client := range usageClientPrefixes {
		if strings.HasPrefix(ua, client.prefix) && len(ua) > len(client.prefix) {
			return usageClientWithWorkbench(ua, client.id, client.name)
		}
	}
	// 兼容官方双段前置包装（如 "CLI/1.0.8 CodeBuddy/1.0.8"）。
	if first, rest, ok := strings.Cut(ua, " "); ok && hasNonEmptyProductVersion(first, "cli/") {
		rest = strings.TrimSpace(rest)
		if hasNonEmptyProductVersion(rest, "codebuddy/") {
			return "codebuddy", "CodeBuddy"
		}
		if hasNonEmptyProductVersion(rest, "workbuddy/") {
			return "workbuddy", "WorkBuddy"
		}
	}
	// OpenAI Codex 官方第一方桌面/应用 originator 统一采用 "Codex <Surface>/<version>"。
	if strings.HasPrefix(ua, "codex ") {
		surface, version, ok := strings.Cut(strings.TrimPrefix(ua, "codex "), "/")
		if ok && strings.TrimSpace(surface) != "" && strings.TrimSpace(version) != "" {
			return usageClientWithWorkbench(ua, "codex", "Codex")
		}
	}
	// Gemini 的 clientName 是产品前缀的一部分；不把 CloudCodeVSCode 分支猜成 CLI。
	if strings.HasPrefix(ua, "geminicli-") {
		client, version, ok := strings.Cut(strings.TrimPrefix(ua, "geminicli-"), "/")
		if ok && client != "" && version != "" {
			return "gemini-cli", "Gemini CLI"
		}
	}
	return "", ""
}

// 仅在对应 Agent 的身份字段里查找工作台：Codex 的 clientInfo 后缀、
// Antigravity CLI 的 ACP 宿主、Claude Code 的第二个入口字段。
// 来源：T3 Code@7da7ba43 与入口实测、Orca@e3f3ed41、Cindy@55f7503b。
var (
	codexWorkbench       = regexp.MustCompile(` \((t3 code|orca_desktop|cindy);\s*[^\s;()]+\)$`)
	antigravityWorkbench = regexp.MustCompile(`(?:\(|;)\s*host_path=(t3-code|orca|cindy)/[^\s;/()]+\s*[;)]`)
	claudeWorkbench      = regexp.MustCompile(`^claude-(?:cli|code)/\S+ \((?:external|internal),\s*(t3-code|orca)\s*[,)]`)
)

func usageClientWithWorkbench(ua, id, name string) (string, string) {
	var match []string
	switch id {
	case "codex", "codex-cli":
		if strings.HasPrefix(ua, "codex_cli_rs/cindy (") {
			return "cindy", "Cindy"
		}
		match = codexWorkbench.FindStringSubmatch(ua)
	case "antigravity":
		if strings.HasPrefix(ua, "antigravity/cli/") {
			match = antigravityWorkbench.FindStringSubmatch(ua)
		}
	case "claude-code":
		match = claudeWorkbench.FindStringSubmatch(ua)
	}
	if match != nil {
		switch match[1] {
		case "t3 code", "t3-code":
			return "t3-code", "T3 Code"
		case "orca_desktop", "orca":
			return "orca", "Orca"
		case "cindy":
			return "cindy", "Cindy"
		}
	}
	return id, name
}

func hasNonEmptyProductVersion(segment, prefix string) bool {
	if !strings.HasPrefix(segment, prefix) {
		return false
	}
	version, _, _ := strings.Cut(strings.TrimPrefix(segment, prefix), " ")
	return strings.TrimSpace(version) != ""
}
