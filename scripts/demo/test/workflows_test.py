import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


class DemoWorkflowTest(unittest.TestCase):
    def test_release_waits_for_published_binaries_and_allows_any_v2_plus_stable_line(self):
        text = (ROOT / '.github/workflows/release.yml').read_text(encoding='utf-8')
        self.assertIn('uses: ./.github/workflows/release-policy.yml', text)
        self.assertIn('needs: [binaries, demo-policy]', text)
        self.assertIn("if: ${{ !cancelled() && needs.binaries.outputs.publish_result == 'success' && needs.demo-policy.outputs.latest == 'true'", text)
        self.assertNotIn('needs.binaries.result', text)
        self.assertIn("!startsWith(github.ref_name, 'v1.')", text)
        self.assertNotIn("startsWith(github.ref_name, 'v2.')", text)
        self.assertIn('tag: ${{ github.ref_name }}', text)

        binaries = (ROOT / '.github/workflows/release-binaries.yml').read_text(encoding='utf-8')
        call, jobs = binaries.split('\njobs:', 1)
        self.assertIn('    outputs:\n      publish_result:', call)
        self.assertIn('value: ${{ jobs.publish-release.outputs.result }}', call)
        publish = jobs.split('\n  publish-release:', 1)[1].split('\n    steps:', 1)[0]
        self.assertIn('    outputs:\n      result: ${{ job.status }}', publish)

    def test_pages_upload_and_deploy_share_the_run_attempt_artifact(self):
        text = (ROOT / '.github/workflows/demo.yml').read_text(encoding='utf-8')
        config, steps = text.split('    steps:', 1)
        self.assertIn('PAGES_ARTIFACT_NAME: github-pages-${{ github.run_attempt }}', config)
        upload = steps.split('actions/upload-pages-artifact@', 1)[1].split('      - name:', 1)[0]
        deploy = steps.split('actions/deploy-pages@', 1)[1]
        self.assertIn('          name: ${{ env.PAGES_ARTIFACT_NAME }}', upload)
        self.assertIn('          artifact_name: ${{ env.PAGES_ARTIFACT_NAME }}', deploy)

    def test_deployment_accepts_v2_plus_semver_and_rejects_v1_or_prereleases(self):
        text = (ROOT / '.github/workflows/demo.yml').read_text(encoding='utf-8')
        call_inputs, dispatch_inputs = text.split('  workflow_dispatch:', 1)
        self.assertIn('required: true', call_inputs)
        self.assertIn('required: false', dispatch_inputs.split('      confirm_rollback:', 1)[0])
        for expected in ('workflow_call:', 'workflow_dispatch:', 'confirm_rollback:', 'runs-on: ubuntu-24.04', 'contents: read', 'pages: write', 'id-token: write',
                         'group: keeper-demo-pages', 'cancel-in-progress: false',
                         '.scripts["build:demo"]', '.draft == false and .prerelease == false', 'AUTOMATIC:', 'CONFIRM_ROLLBACK:',
                         'actions/upload-pages-artifact@', 'actions/deploy-pages@', 'name: github-pages'):
            self.assertIn(expected, text)
        self.assertIn("ref: ${{ inputs.tag != '' && format('refs/tags/{0}', inputs.tag) || 'refs/heads/main' }}", text)
        self.assertIn("Validate published stable v2+ tag\n        if: ${{ github.event_name != 'workflow_dispatch' || inputs.tag != '' }}", text)
        self.assertIn("Check newest release or explicit rollback immediately before deployment\n        if: ${{ inputs.tag != '' }}", text)
        self.assertLess(text.index('Check newest release or explicit rollback immediately before deployment'), text.index('actions/deploy-pages@'))
        self.assertIn('sort -V | tail -n 1', text)

        bash_match = re.search(r'\[\[\s*"\$TAG"\s*=~\s*(\^v[^\s]+)\s*\]\]', text)
        self.assertIsNotNone(bash_match)
        pattern = bash_match.group(1)
        for valid in ('v2.0.0', 'v2.9.3', 'v3.0.0', 'v4.12.5', 'v10.0.1'):
            res = subprocess.run(['bash', '-c', f'[[ "$1" =~ {pattern} ]]', '_', valid], check=False)
            self.assertEqual(res.returncode, 0, valid)
        for invalid in ('v0.9.0', 'v1.0.0', 'v1.19.4', 'v02.1.0', 'v2.1', 'v2.1.0-rc.1', 'v3.0.0-beta.1', 'main'):
            res = subprocess.run(['bash', '-c', f'[[ "$1" =~ {pattern} ]]', '_', invalid], check=False)
            self.assertNotEqual(res.returncode, 0, invalid)

    def test_ci_runs_extractor_demo_build_and_isolation(self):
        text = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        for expected in ('scripts/demo/**', '.github/workflows/demo.yml', 'scripts/demo/test', 'Asia/Shanghai', 'America/Los_Angeles', 'run build:demo', '--production web/dist --demo web/dist-demo'):
            self.assertIn(expected, text)

    def test_demo_routes_and_check_share_navigation_sources(self):
        routes_text = (ROOT / 'scripts/demo/routes.mjs').read_text(encoding='utf-8')
        check_text = (ROOT / 'scripts/demo/check.py').read_text(encoding='utf-8')
        for source in ('web/src/lib/usageNavigation.ts', 'web/src/features/key-viewer/navigation.ts', 'USAGE_TAB_PATHS', 'KEY_VIEWER_PAGE_PATHS'):
            self.assertIn(source, routes_text)
            self.assertIn(source, check_text)


if __name__ == '__main__':
    unittest.main()
