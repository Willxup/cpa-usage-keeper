package test

import (
	"strings"
	"testing"

	"cpa-usage-keeper/internal/helper"
)

func TestUsageClientExplicitUserAgents(t *testing.T) {
	for _, tc := range []struct{ ua, id, name string }{
		{"claude-cli/2.1.0 (external, cli)", "claude-code", "Claude Code"},
		{"codex_cli_rs/0.110.0 (Linux; x86_64) terminal", "codex-cli", "Codex CLI"},
		{"GeminiCLI/0.30.0/gemini-3 (linux; x64)", "gemini-cli", "Gemini CLI"},
		{"GeminiCLI-CodeAssist/0.30.0/gemini-3 (linux)", "gemini-cli", "Gemini CLI"},
		{"opencode/1.2.21", "opencode", "OpenCode"},
		{"Cline/3.70.0", "cline", "Cline"},
		{"roo-code/3.50.0 (linux) node/24", "roo-code", "Roo Code"},
		{"KimiCLI/1.0.0", "kimi-cli", "Kimi CLI"},
		{"pi/0.62.0 (linux; x64)", "pi", "Pi"},
		{"pi", "pi", "Pi"},
		{"deepseek-harness/0.1.0 (+https://github.com/deepseek-ai/deepseek-harness) startup/cli", "deepseek-harness", "DeepSeek Harness"},
		{"GitHubCopilotChat/0.35.0", "github-copilot-chat", "GitHub Copilot Chat"},
		{"Zed/0.200.0 (Linux; x86_64)", "zed", "Zed"},
	} {
		for _, ua := range []string{tc.ua, strings.ToUpper(tc.ua), "  " + tc.ua + "  "} {
			id, name := helper.UsageClientFromUserAgent(ua)
			if id != tc.id || name != tc.name {
				t.Errorf("%q => %q/%q", ua, id, name)
			}
		}
	}
}

func TestUsageClientDoesNotGuessSDKsOrProductMentions(t *testing.T) {
	for _, ua := range []string{"", "OpenAI/JS 6.0", "OpenAI/Python 2.0", "Anthropic/JS 0.60", "Fn/JS", "axios/1", "node", "python-httpx/0.28", "connect-es/1.6.1", "ktor-client/3", "Mozilla/5.0", "api/1", "pip/1", "pi extra", "pi/", "codex/1", "GitHubCopilotCLI/1", "CloudCodeVSCode/1", "GeminiCLI-/1", "https://pi.dev/pi/1", "Mozilla/5.0 (claude-cli/2.0)", "OpenAI/JS (+https://github.com/deepseek-ai/deepseek-harness)", "opencode note/1", "Cursor", "Antigravity", "Windsurf"} {
		id, name := helper.UsageClientFromUserAgent(ua)
		if id != "" || name != "" {
			t.Errorf("must not guess %q => %q/%q", ua, id, name)
		}
	}
}
