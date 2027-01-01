package test

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// 编译参数、runner、Go 版本或缓存路径不一致时，CI 仍会通过，只是退回冷编译，因此需要显式校验。
func TestWarmCacheMatchesBackendCI(t *testing.T) {
	type job struct {
		Env      map[string]string `yaml:"env"`
		Strategy struct {
			Matrix map[string][]string `yaml:"matrix"`
		} `yaml:"strategy"`
		Steps []struct {
			Uses string            `yaml:"uses"`
			With map[string]string `yaml:"with"`
		} `yaml:"steps"`
	}
	read := func(name, jobID string) (map[string]string, []string, map[string]string, map[string]string) {
		t.Helper()
		content, err := os.ReadFile(filepath.Join("..", "..", "..", ".github", "workflows", name))
		if err != nil {
			t.Fatal(err)
		}
		var workflow struct {
			Jobs map[string]job `yaml:"jobs"`
		}
		if err := yaml.Unmarshal(content, &workflow); err != nil {
			t.Fatalf("decode %s: %v", name, err)
		}
		selected := workflow.Jobs[jobID]
		var setupGo, cache map[string]string
		var hasSetupGo, hasCache bool
		for _, step := range selected.Steps {
			if strings.HasPrefix(step.Uses, "actions/setup-go@") && !hasSetupGo {
				setupGo = step.With
				hasSetupGo = true
			}
			if strings.HasPrefix(step.Uses, "actions/cache") && !hasCache {
				cache = step.With
				hasCache = true
			}
		}
		if !hasSetupGo {
			t.Fatalf("%s/%s has no Go setup step", name, jobID)
		}
		if !hasCache {
			t.Fatalf("%s/%s has no Go cache step", name, jobID)
		}
		return selected.Env, selected.Strategy.Matrix["runs-on"], setupGo, cache
	}
	ciEnv, ciRunners, ciSetupGo, ciCache := read("ci.yml", "backend")
	warmEnv, warmRunners, warmSetupGo, warmCache := read("warm-cache.yml", "go")
	if !reflect.DeepEqual(ciEnv, warmEnv) ||
		!reflect.DeepEqual(ciRunners, warmRunners) ||
		!reflect.DeepEqual(ciSetupGo, warmSetupGo) ||
		!reflect.DeepEqual(ciCache, warmCache) {
		t.Fatalf("warm-cache.yml must match the backend job:\nci:   %v %v %v %v\nwarm: %v %v %v %v", ciEnv, ciRunners, ciSetupGo, ciCache, warmEnv, warmRunners, warmSetupGo, warmCache)
	}
}
