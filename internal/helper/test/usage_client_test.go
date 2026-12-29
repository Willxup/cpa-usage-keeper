package test

import (
	"fmt"
	"strings"
	"testing"

	"cpa-usage-keeper/internal/helper"
)

func TestUsageClientExplicitUserAgents(t *testing.T) {
	for _, tc := range []struct{ ua, id, name string }{
		{"CodingProfessionalAgent/1.0.0", "cdpa", "Coding Professional Agent"},
		{"CodingProfessionalAgent/dev", "cdpa", "Coding Professional Agent"},
		{"cdpa/1.0.0", "cdpa", "Coding Professional Agent"},
		{"claude-cli/2.1.0 (external, cli)", "claude-code", "Claude Code"},
		{"claude-cli/2.1.141 (external, sdk-cli)", "claude-code", "Claude Code"},
		{"claude-code/1.0.0", "claude-code", "Claude Code"},
		{"Codex Desktop/0.169.0-alpha.11.1 (Mac OS 27.2.1; arm64) unknown (codex_chatgpt_ios_remote; 1.2026.307)", "codex", "Codex Desktop"},
		{"Codex App/0.170.0 (Mac OS; arm64)", "codex", "Codex"},
		{"codex_cli_rs/0.110.0 (Linux; x86_64) terminal", "codex-cli", "Codex CLI"},
		{"codex-tui/0.153.3 (Mac OS 26.5.1; arm64) iTerm.app/3.6.11 (codex-tui; 0.153.3)", "codex-cli", "Codex CLI"},
		{"codex_exec/0.154.0 (Debian 13.0.0; x86_64) unknown (codex_exec; 0.154.0)", "codex-cli", "Codex CLI"},
		{"codex_vscode/0.160.0 (Mac OS; arm64)", "codex", "Codex"},
		{"codex_sdk_ts/0.160.0 (Linux; x86_64)", "codex", "Codex"},
		{"codex_chatgpt_desktop/0.160.0 (Mac OS; arm64)", "codex", "Codex"},
		{"codex_chatgpt_ios_remote/0.146.0 (Debian 13.0.0; x86_64)", "codex", "Codex"},
		{"codex_atlas/0.160.0 (Mac OS; arm64)", "codex", "Codex"},
		{"antigravity/hub/2.23.0 (darwin/arm64)", "antigravity", "Antigravity"},
		{"antigravity/cli/1.2.0 (aidev_client; os_type=darwin; arch=arm64)", "antigravity", "Antigravity"},
		{"GeminiCLI/0.30.0/gemini-3 (linux; x64)", "gemini-cli", "Gemini CLI"},
		{"GeminiCLI-CodeAssist/0.30.0/gemini-3 (linux)", "gemini-cli", "Gemini CLI"},
		{"QwenCode/0.8.0 (linux; x64)", "qwen-code", "Qwen Code"},
		{"ZCode/3.17.1", "zcode", "ZCode"},
		{"ZCode/ ai-sdk/anthropic/3.0.81", "zcode", "ZCode"},
		{"CodeGeeX/2.20.0", "codegeex", "CodeGeeX"},
		{"WorkBuddy/5.9.4 workbuddy-ai/5.9.4 CLI/2.165.0", "workbuddy", "WorkBuddy"},
		{"CLI/2.165.0 WorkBuddy/5.9.4", "workbuddy", "WorkBuddy"},
		{"CodeBuddy/2.97.5", "codebuddy", "CodeBuddy"},
		{"CLI/1.0.8 CodeBuddy/1.0.8", "codebuddy", "CodeBuddy"},
		{"grok-build/0.3.0 (macos; aarch64)", "grok-build", "Grok Build"},
		{"grok-shell/0.2.119 (macos; aarch64)", "grok-build", "Grok Build"},
		{"grok-pager/1.0.5", "grok-build", "Grok Build"},
		{"grok-pager/0.2.119 grok-shell/0.2.119 (macos; aarch64)", "grok-build", "Grok Build"},
		{"opencode/1.2.21", "opencode", "OpenCode"},
		{"Cline/3.70.0", "cline", "Cline"},
		{"roo-code/3.50.0 (linux) node/24", "roo-code", "Roo Code"},
		{"Continue/1.2.0 (VSCode; vscode)", "continue", "Continue"},
		{"KimiCLI/1.0.0", "kimi-cli", "Kimi CLI"},
		{"pi/0.62.0 (linux; x64)", "pi", "Pi"},
		{"pi (linux 6.12.111+deb13-amd64; x64)", "pi", "Pi"},
		{"pi (browser)", "pi", "Pi"},
		{"pi", "pi", "Pi"},
		{"deepseek-harness/0.1.0 (+https://github.com/deepseek-ai/deepseek-harness) startup/cli", "deepseek-harness", "DeepSeek Harness"},
		{"GitHubCopilotChat/0.35.0", "github-copilot-chat", "GitHub Copilot Chat"},
		{"Zed/0.200.0 (Linux; x86_64)", "zed", "Zed"},
		{"T3 Code/0.167.0 (Debian 13.0.0; x86_64) unknown (T3 Code; 0.1.8)", "t3-code", "T3 Code"},
		{"antigravity/cli/1.5.17 (aidev_client; os_type=linux; arch=amd64; cl=1029496841; auth_method=gateway; host_path=t3-code/0.1.13)", "t3-code", "T3 Code"},
		{"Codex Desktop/0.171.0-alpha.13 (Mac OS 27.2.1; arm64) dumb (T3 Code; 0.1.11)", "t3-code", "T3 Code"},
		{"claude-cli/2.1.0 (external, t3-code)", "t3-code", "T3 Code"},
		{"orca_desktop/0.171.0 (Linux; x86_64) unknown (orca_desktop; 0.0.0)", "orca", "Orca"},
		{"codex_cli_rs/0.171.0 (Linux; x86_64) unknown (orca_desktop; 0.0.0)", "orca", "Orca"},
		{"claude-cli/2.1.0 (external, orca, agent-sdk/1.0)", "orca", "Orca"},
		{"antigravity/cli/1.5.17 (aidev_client; host_path=orca/1; arch=amd64)", "orca", "Orca"},
		{"cindy/0.171.0 (Linux; x86_64) unknown (cindy; 0.0.0)", "cindy", "Cindy"},
		{"Codex Desktop/0.171.0 (Mac OS; arm64) unknown (cindy; 0.0.0)", "cindy", "Cindy"},
		{"Cindy-CodexChatBridge/1", "cindy", "Cindy"},
		{"codex_cli_rs/cindy (darwin; arm64)", "cindy", "Cindy"},
		{"antigravity/cli/1.5.17 (aidev_client; host_path=cindy/1.0)", "cindy", "Cindy"},
		{"antigravity/cli/1.5.17 (aidev_client; host_path=zed/0.0.0)", "antigravity", "Antigravity"},
		{"antigravity/cli/1 (aidev_client; other_host_path=t3-code/1)", "antigravity", "Antigravity"},
		{"antigravity/cli/1 (aidev_client; host_path=t3-code/)", "antigravity", "Antigravity"},
		{"antigravity/cli/1 (aidev_client; host_path=orca-dev/1)", "antigravity", "Antigravity"},
		{"Codex Desktop/1 (Mac OS; arm64) unknown (T3 Code; )", "codex", "Codex Desktop"},
		{"Codex Desktop/1 (Mac OS; arm64) unknown (T3 Code Helper; 1)", "codex", "Codex Desktop"},
		{"codex_cli_rs/cindy-helper (darwin; arm64)", "codex-cli", "Codex CLI"},
		{"claude-cli/2.1.0 (external, sdk-ts, orca)", "claude-code", "Claude Code"},
		{"claude-cli/2.1.0 (external, orca-cli)", "claude-code", "Claude Code"},
	} {
		for _, ua := range []string{tc.ua, strings.ToUpper(tc.ua), "  " + tc.ua + "  "} {
			id, name := helper.UsageClientFromUserAgent(ua)
			if id != tc.id || name != tc.name {
				t.Errorf("%q => %q/%q, want %q/%q", ua, id, name, tc.id, tc.name)
			}
		}
	}
}

func TestUsageClientDoesNotGuessSDKsOrProductMentions(t *testing.T) {
	for _, ua := range []string{"", "OpenAI/JS 6.0", "OpenAI/Python 2.0", "Anthropic/JS 0.60", "Fn/JS", "axios/1", "node", "python-httpx/0.28", "connect-es/1.6.1", "ktor-client/3", "Mozilla/5.0", "cdpa/", "CodingProfessionalAgent/", "cpa/1", "Mozilla/5.0 (CodingProfessionalAgent/dev)", "api/1", "pip/1", "pi extra", "pi ()", "pi/", "pi-cpa-diagnostic", "codex/1", "Codex /1", "Codex Desktop/", "antigravity/", "CLI/1.0.0", "CLI/1.0.0 CodeBuddy/", "grok-pager/", "GitHubCopilotCLI/1", "CloudCodeVSCode/1", "GeminiCLI-/1", "https://pi.dev/pi/1", "Mozilla/5.0 (claude-cli/2.0)", "OpenAI/JS (+https://github.com/deepseek-ai/deepseek-harness)", "opencode note/1", "Cursor", "Antigravity", "Windsurf",
		"Mozilla/5.0 (T3 Code; 1.0)", "OpenAI/JS (host_path=orca/1)", "Orca", "orca_desktop/", "cindy/", "Cindy-CodexChatBridge/", "Cindy-Project-Icon",
	} {
		id, name := helper.UsageClientFromUserAgent(ua)
		if id != "" || name != "" {
			t.Errorf("must not guess %q => %q/%q", ua, id, name)
		}
	}
}

func TestUsageClientBoundedCacheHitEvictionAndLongUserAgent(t *testing.T) {
	// 反复命中同一 User-Agent 应返回一致结果，并覆盖长字符串与超容重置路径。
	for i := 0; i < 3; i++ {
		id, name := helper.UsageClientFromUserAgent("claude-cli/2.1.0 (external, cli)")
		if id != "claude-code" || name != "Claude Code" {
			t.Fatalf("cached lookup mismatch: %q/%q", id, name)
		}
	}
	longUA := "pi/" + strings.Repeat("a", 600)
	if id, name := helper.UsageClientFromUserAgent(longUA); id != "pi" || name != "Pi" {
		t.Fatalf("long UA mismatch: %q/%q", id, name)
	}
	// 超过 512 项唯一容量触发有界重置后，已知与未知 UA 仍返回正确结果。
	for i := 0; i < 600; i++ {
		ua := fmt.Sprintf("pi/1.0.%d", i)
		if id, name := helper.UsageClientFromUserAgent(ua); id != "pi" || name != "Pi" {
			t.Fatalf("overflow UA %q mismatch: %q/%q", ua, id, name)
		}
	}
	if id, name := helper.UsageClientFromUserAgent("OpenAI/JS 6.0"); id != "" || name != "" {
		t.Fatalf("negative cache mismatch: %q/%q", id, name)
	}
}
