package helper

import "strings"

// UsageClientFromUserAgent 只识别入口 UA 的明确产品标记；这是自报身份，不是认证。
// 规则来源：Claude Code issues/72879；Codex default_client.rs@687a119；
// Gemini contentGenerator.ts@4fa64e7；OpenCode v1.2.21 session/llm.ts；
// Cline request-headers.ts@4cdfb19；Roo openai-native.ts@b867ec9；
// Kimi constant.py@9ab1286；Pi identity.ts@4afe78d；DSH attribution.ts@39163dd。
// Copilot Chat/Zed 仅有公开请求样本：github.com/coder/aibridge/issues/20。
func UsageClientFromUserAgent(userAgent string) (id, name string) {
	ua := strings.ToLower(strings.TrimSpace(userAgent))
	if ua == "pi" {
		return "pi", "Pi"
	}
	for _, client := range []struct{ prefix, id, name string }{
		{"claude-cli/", "claude-code", "Claude Code"},
		{"codex_cli_rs/", "codex-cli", "Codex CLI"},
		{"geminicli/", "gemini-cli", "Gemini CLI"},
		{"opencode/", "opencode", "OpenCode"},
		{"cline/", "cline", "Cline"},
		{"roo-code/", "roo-code", "Roo Code"},
		{"kimicli/", "kimi-cli", "Kimi CLI"},
		{"pi/", "pi", "Pi"},
		{"deepseek-harness/", "deepseek-harness", "DeepSeek Harness"},
		{"githubcopilotchat/", "github-copilot-chat", "GitHub Copilot Chat"},
		{"zed/", "zed", "Zed"},
	} {
		if strings.HasPrefix(ua, client.prefix) && len(ua) > len(client.prefix) {
			return client.id, client.name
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
