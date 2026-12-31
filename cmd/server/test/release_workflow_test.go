package test

import (
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

type releaseWorkflow struct {
	On   map[string]yaml.Node `yaml:"on"`
	Jobs map[string]struct {
		Uses  string         `yaml:"uses"`
		If    string         `yaml:"if"`
		Needs yaml.Node      `yaml:"needs"`
		With  map[string]any `yaml:"with"`
		Steps []struct {
			Run  string            `yaml:"run"`
			Uses string            `yaml:"uses"`
			With map[string]string `yaml:"with"`
		} `yaml:"steps"`
	} `yaml:"jobs"`
}

func TestReleaseDownloadsOnlyCurrentBinaryPackages(t *testing.T) {
	workflow := readReleaseWorkflow(t, "release-binaries.yml")
	const tag = "v1.15.12"
	for _, jobID := range []string{"publish-release", "update-homebrew-tap"} {
		t.Run(jobID, func(t *testing.T) {
			downloads := 0
			for _, step := range workflow.Jobs[jobID].Steps {
				if !strings.HasPrefix(step.Uses, "actions/download-artifact@") {
					continue
				}
				downloads++
				pattern := strings.ReplaceAll(step.With["pattern"], "${{ github.ref_name }}", tag)
				if pattern == "" || step.With["name"] != "" || step.With["artifact-ids"] != "" {
					t.Fatal("release downloads must filter artifacts by the current version's binary package names")
				}
				check := func(name string, want bool) {
					t.Helper()
					matched, err := path.Match(pattern, name)
					if err != nil || matched != want {
						t.Errorf("pattern %q matches %q = %t, want %t (err=%v)", pattern, name, matched, want, err)
					}
				}
				for _, platform := range []string{"linux", "darwin", "windows"} {
					for _, arch := range []string{"amd64", "arm64"} {
						check("cpa-usage-keeper-"+tag+"-"+platform+"-"+arch, true)
					}
				}
				for _, unrelated := range []string{
					"willxup~cpa-usage-keeper~build123.dockerbuild",
					"cpa-usage-keeper-v1.15.11-darwin-arm64",
					"frontend-test-results",
				} {
					check(unrelated, false)
				}
			}
			if downloads != 1 {
				t.Fatalf("expected one filtered download, got %d", downloads)
			}
		})
	}
}

func readReleaseWorkflow(t *testing.T, name string) releaseWorkflow {
	t.Helper()
	path := filepath.Join("..", "..", "..", ".github", "workflows", name)
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var workflow releaseWorkflow
	if err := yaml.Unmarshal(content, &workflow); err != nil {
		t.Fatalf("decode %s: %v", name, err)
	}
	return workflow
}

func TestCIHasNoBranchPushTrigger(t *testing.T) {
	workflow := readReleaseWorkflow(t, "ci.yml")
	if _, ok := workflow.On["push"]; ok {
		t.Fatal("CI must not rerun on branch pushes after a PR merge")
	}
	for _, event := range []string{"pull_request", "workflow_dispatch", "workflow_call"} {
		if _, ok := workflow.On[event]; !ok {
			t.Errorf("CI is missing %s", event)
		}
	}
}

func TestReleasePublishersWaitForOneFullCI(t *testing.T) {
	workflow := readReleaseWorkflow(t, "release.yml")
	var push struct {
		Branches []string `yaml:"branches"`
		Tags     []string `yaml:"tags"`
	}
	trigger := workflow.On["push"]
	if err := trigger.Decode(&push); err != nil {
		t.Fatal(err)
	}
	if len(push.Branches) != 0 || len(push.Tags) != 1 || push.Tags[0] != "v*" {
		t.Fatalf("release must only trigger for version tags: %+v", push)
	}
	ciCalls := 0
	for _, job := range workflow.Jobs {
		if job.Uses == "./.github/workflows/ci.yml" {
			ciCalls++
		}
	}
	if ci := workflow.Jobs["ci"]; ciCalls != 1 || ci.Uses != "./.github/workflows/ci.yml" || ci.With["full"] != true {
		t.Fatal("release must run exactly one complete CI matrix")
	}
	// 构建可以与 CI 并行，但发布必须同时等待 CI 和对应构建。
	for name, build := range map[string]string{"release-docker.yml": "build-docker", "release-binaries.yml": "build-binaries"} {
		if job := workflow.Jobs[build]; job.Uses != "./.github/workflows/"+build+".yml" {
			t.Errorf("release must build through %s.yml, got %q", build, job.Uses)
		}
		publisher := readReleaseWorkflow(t, name)
		if _, callable := publisher.On["workflow_call"]; !callable || len(publisher.On) != 1 {
			t.Errorf("%s has a trigger that can bypass release CI", name)
		}
		calls := 0
		for id, job := range workflow.Jobs {
			if job.Uses != "./.github/workflows/"+name {
				continue
			}
			calls++
			var dependencies []string
			if err := job.Needs.Decode(&dependencies); err != nil || !slices.Contains(dependencies, "ci") || !slices.Contains(dependencies, build) {
				t.Errorf("publisher %s must depend on CI and %s success, got %v", id, build, dependencies)
			}
			if job.If != "" {
				t.Errorf("publisher %s must not override the default success condition", id)
			}
		}
		if calls != 1 {
			t.Errorf("expected one call to %s, got %d", name, calls)
		}
	}
}

// 构建在 CI 结束前运行，因此不得创建 Release、写入镜像标签或获得仓库写权限。
func TestReleaseBuildsDoNotPublish(t *testing.T) {
	for _, name := range []string{"build-docker.yml", "build-binaries.yml"} {
		content, err := os.ReadFile(filepath.Join("..", "..", "..", ".github", "workflows", name))
		if err != nil {
			t.Fatal(err)
		}
		for _, forbidden := range []string{"contents: write", "action-gh-release", "imagetools create"} {
			if strings.Contains(string(content), forbidden) {
				t.Errorf("%s runs before CI passes and must not contain %q", name, forbidden)
			}
		}
	}
	for _, job := range readReleaseWorkflow(t, "build-docker.yml").Jobs {
		for _, step := range job.Steps {
			if !strings.HasPrefix(step.Uses, "docker/build-push-action@") {
				continue
			}
			if step.With["tags"] != "" || step.With["push"] != "" || !strings.Contains(step.With["outputs"], "push-by-digest=true") {
				t.Error("release images must be pushed by digest without tags before CI passes")
			}
		}
	}
}

func TestCIGateRejectsIncompleteReleaseChecks(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash is required to exercise the GitHub Actions gate")
	}
	workflow := readReleaseWorkflow(t, "ci.yml")
	gate := workflow.Jobs["ci-gate"]
	if len(gate.Steps) != 1 || gate.Steps[0].Run == "" {
		t.Fatal("missing CI gate script")
	}
	runGate := func(t *testing.T, full bool, results [4]string, wantPass bool) {
		t.Helper()
		command := exec.Command(bash, "-e", "-c", strings.ReplaceAll(gate.Steps[0].Run, "\r\n", "\n"))
		fullValue := "false"
		if full {
			fullValue = "true"
		}
		command.Env = append(os.Environ(),
			"FULL_CHECK="+fullValue,
			"CHANGES_RESULT="+results[0],
			"BACKEND_RESULT="+results[1],
			"FRONTEND_RESULT="+results[2],
			"CONTAINER_RESULT="+results[3],
		)
		output, err := command.CombinedOutput()
		if (err == nil) != wantPass {
			t.Fatalf("full=%t results=%v: want pass=%t, err=%v\n%s", full, results, wantPass, err, output)
		}
	}
	for _, full := range []bool{false, true} {
		runGate(t, full, [4]string{"success", "success", "success", "success"}, true)
		for i, job := range []string{"changes", "backend", "frontend", "container"} {
			for _, result := range []string{"failure", "cancelled", "skipped"} {
				t.Run(job+"/"+result+"/full="+map[bool]string{false: "false", true: "true"}[full], func(t *testing.T) {
					results := [4]string{"success", "success", "success", "success"}
					results[i] = result
					runGate(t, full, results, !full && i > 0 && result == "skipped")
				})
			}
		}
	}
}
