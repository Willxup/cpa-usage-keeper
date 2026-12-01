package test

import (
	"cpa-usage-keeper/internal/config"
	"strings"
	"testing"
)

func TestRankingSwitch(t *testing.T) {
	for _, value := range []string{"", "true", "false", "invalid"} {
		t.Run(value, func(t *testing.T) {
			file := writeAuthConfig(t, "AUTH_ENABLED=false\n")
			t.Setenv("RANKING_ENABLED", value)
			cfg, err := config.Load(config.LoadOptions{EnvFile: file})
			if value == "invalid" {
				if err == nil || !strings.Contains(err.Error(), "RANKING_ENABLED") {
					t.Fatalf("expected invalid switch, got %v", err)
				}
				return
			}
			if err != nil || cfg.RankingEnabled != (value != "false") {
				t.Fatalf("incorrect ranking switch %q: %v", value, err)
			}
		})
	}
}
