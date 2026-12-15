# Provider icon assets

The following SVG additions are vendored from [Lobe Icons](https://github.com/lobehub/lobe-icons/tree/8b7bbc433d38437fa2b0cca58ae896917162b812), revision `8b7bbc433d38437fa2b0cca58ae896917162b812`, under the included [MIT license](LICENSE.lobe-icons):

| Local asset | Upstream path | Avatar background / foreground / scale |
| --- | --- | --- |
| `deepseek.svg` | `packages/static-svg/icons/deepseek.svg` | `#4D6BFE` / white / `0.75` |
| `muse.svg` | `packages/static-svg/icons/muse.svg` | white / `#0082FB` / `0.75` |
| `qwen.svg` | `packages/static-svg/icons/qwen.svg` | `#082DFF` / white / `0.6` |
| `zai.svg` | `packages/static-svg/icons/zai.svg` | black / white / `0.6` |

Avatar values follow upstream `src/{DeepSeek,Muse,Qwen,ZAI}/style.ts`. `ProviderBrandIcon.module.scss` applies the shared circular container, background, scale, and white foreground inversion. The Muse SVG replaces `currentColor` with upstream `AVATAR_COLOR` (`#0082FB`) because external SVG images cannot inherit the surrounding text color. The other three SVGs are unchanged.

Muse is the Meta Muse model family, distinct from the existing generic Meta icon. GLM model entries use the Z.ai brand icon.

## Session clients

`t3-code.svg`, `orca.svg`, and `cindy.svg` are original Keeper client avatars (a T3 monogram, a swimming orca, and a C with a prompt chevron). They are not official logos or vendored brand assets. Each includes its own circular background and is used only in the request and session lists.

The following unchanged SVGs are vendored from Lobe Icons revision
[`34270bc208d7122778dc00b30bd460f97ea03216`](https://github.com/lobehub/lobe-icons/tree/34270bc208d7122778dc00b30bd460f97ea03216), under the same included MIT license:

| Local asset | Upstream path | Avatar background / foreground / scale |
| --- | --- | --- |
| `opencode.svg` | `packages/static-svg/icons/opencode.svg` | black / white / `0.75` |
| `cline.svg` | `packages/static-svg/icons/cline.svg` | `#323B43` / white / `0.6` |
| `roocode.svg` | `packages/static-svg/icons/roocode.svg` | black / white / `0.75` |
| `pi.svg` | `packages/static-svg/icons/pi.svg` | black / white / `0.65` |
| `githubcopilot.svg` | `packages/static-svg/icons/githubcopilot.svg` | black / white / `0.75` |
| `workbuddy.svg` | `packages/static-svg/icons/workbuddy.svg` | `radial-gradient(#94d378, #01c886)` / white / `1` |
| `codebuddy.svg` | `packages/static-svg/icons/codebuddy.svg` | `radial-gradient(#2ea99d, #6c4dff)` / white / `1` |

Avatar values follow upstream `src/{OpenCode,Cline,RooCode,Pi,GithubCopilot,WorkBuddy,CodeBuddy}/style.ts`.
Upstream Pi metadata identifies **Pi Agent / https://pi.dev**; GithubCopilot identifies
GitHub Copilot, not Microsoft Copilot. DeepSeek Harness reuses the existing DeepSeek
brand. Zed has no matching resource in this pinned Lobe tree and uses Keeper's generic
branch icon while retaining its recognized client name. No external icon library is installed.

`cdpa.svg` preserves the vector path and viewBox of the official [Coding Professional Agent logo](https://github.com/router-for-me/CodingProfessionalAgent/blob/4463e1f3949f95a94f47069844555a6716fb938d/plugins/bundled/cpa.core.home/renderer/components/CodingLogo.tsx), distributed under its [MIT license](LICENSE.cdpa). Keeper displays the monochrome mark in white on a black avatar at `0.75` scale.
