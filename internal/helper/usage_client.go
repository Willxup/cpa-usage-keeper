package helper

import "strings"

// UsageClientFromUserAgent 只识别入口 UA 的明确产品标记；这是自报身份，不是认证。
// 规则来源：Claude Code issues/72879；Codex default_client.rs & exec/lib.rs & PR#4894；
// Gemini contentGenerator.ts@4fa64e7；Antigravity Hub/CLI wire fingerprint；
// Qwen Code buildHeaders；Z.ai ZCode desktop/CLI headers；WorkBuddy/CodeBuddy 实测与 CLI 头；
// Coding Professional Agent version.ts；Grok Shell CLIProxyAPI 接入测试；OpenCode v1.2.21 session/llm.ts；
// Cline request-headers.ts@4cdfb19；Roo openai-native.ts@b867ec9；Continue PR#8532；
// Kimi constant.py@9ab1286；Pi identity.ts；DSH attribution.ts@39163dd；
// Copilot Chat/Zed 公开请求样本：github.com/coder/aibridge/issues/20。
func UsageClientFromUserAgent(userAgent string) (id, name string) {
	ua := strings.ToLower(strings.TrimSpace(userAgent))
	if ua == "pi" {
		return "pi", "Pi"
	}
	if strings.HasPrefix(ua, "pi (") && strings.HasSuffix(ua, ")") && len(ua) > len("pi ()") {
		return "pi", "Pi"
	}
	for _, client := range []struct{ prefix, id, name string }{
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
	} {
		if strings.HasPrefix(ua, client.prefix) && len(ua) > len(client.prefix) {
			return client.id, client.name
		}
	}
	// 兼容官方双段前置包装（如 "CLI/1.0.8 CodeBuddy/1.0.8"、"grok-pager/0.2.119 grok-shell/0.2.119"）。
	if first, rest, ok := strings.Cut(ua, " "); ok {
		rest = strings.TrimSpace(rest)
		if hasNonEmptyProductVersion(first, "cli/") {
			if hasNonEmptyProductVersion(rest, "codebuddy/") {
				return "codebuddy", "CodeBuddy"
			}
			if hasNonEmptyProductVersion(rest, "workbuddy/") {
				return "workbuddy", "WorkBuddy"
			}
		}
		if hasNonEmptyProductVersion(first, "grok-pager/") && hasNonEmptyProductVersion(rest, "grok-shell/") {
			return "grok-build", "Grok Build"
		}
	}
	// OpenAI Codex 官方第一方桌面/应用 originator 统一采用 "Codex <Surface>/<version>"。
	if strings.HasPrefix(ua, "codex ") {
		surface, version, ok := strings.Cut(strings.TrimPrefix(ua, "codex "), "/")
		if ok && strings.TrimSpace(surface) != "" && strings.TrimSpace(version) != "" {
			return "codex", "Codex"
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

func hasNonEmptyProductVersion(segment, prefix string) bool {
	if !strings.HasPrefix(segment, prefix) {
		return false
	}
	version, _, _ := strings.Cut(strings.TrimPrefix(segment, prefix), " ")
	return strings.TrimSpace(version) != ""
}
