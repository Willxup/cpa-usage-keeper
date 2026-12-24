# Brand icon assets

Every brand, product and client logo lives in this directory and is registered once in [`web/src/lib/brands/registry.ts`](../../lib/brands/registry.ts), together with its name, avatar style (background, scale, inversion, outline) and the aliases, model rules or client IDs that resolve to it. `ProviderBrandIcon` renders every logo; its SCSS only holds the shared shapes and the theme-dependent outline rules.

- **Brands** own a logo and take part in model, credential and source matching.
- **Products** (for example Doubao Work, OpenCode Zen Free, ZCode, Claude Code, Codex CLI, Gemini CLI) keep their own names and credential filters but reuse their brand's logo.
- **Clients** own an avatar or mark and are only matched by session or ranking reporting client IDs.

Prefer Lobe Icons for brand avatars. Use another asset only if the brand is missing, and document its source and license here.

The following SVG additions are vendored from [Lobe Icons](https://github.com/lobehub/lobe-icons/tree/8b7bbc433d38437fa2b0cca58ae896917162b812), revision `8b7bbc433d38437fa2b0cca58ae896917162b812`, under the included [MIT license](LICENSE.lobe-icons):

| Local asset | Upstream path | Avatar background / foreground / scale |
| --- | --- | --- |
| `cohere.svg` | `packages/static-svg/icons/cohere.svg` | `#39594D` / white / `0.6` |
| `deepseek.svg` | `packages/static-svg/icons/deepseek.svg` | `#4D6BFE` / white / `0.75` |
| `hunyuan.svg` | `packages/static-svg/icons/hunyuan.svg` | `#0053E0` / white / `0.75` |
| `minimax.svg` | `packages/static-svg/icons/minimax.svg` | `#E2167E` → `#FE603C` / white / `0.75` |
| `mistral.svg` | `packages/static-svg/icons/mistral.svg` | `#FA520F` / white / `0.75` |
| `muse.svg` | `packages/static-svg/icons/muse.svg` | white / `#0082FB` / `0.75` |
| `qwen.svg` | `packages/static-svg/icons/qwen.svg` | `#082DFF` / white / `0.6` |
| `stepfun.svg` | `src/Stepfun/components/Inner.tsx` | white / black / `0.65` |
| `xiaomimimo.svg` | `packages/static-svg/icons/xiaomimimo.svg` | black / white / `0.7` |
| `zai.svg` | `packages/static-svg/icons/zai.svg` | black / white / `0.6` |
| `workbuddy.svg` | `packages/static-svg/icons/workbuddy.svg` | WorkBuddy radial gradient / white / `1` |
| `qoder-color.svg` | `packages/static-svg/icons/qoder-color.svg` | black / white and green / `0.7` |
| `trae-color.svg` | `packages/static-svg/icons/trae-color.svg` | black / `#32F08C` / `0.65` |
| `doubao-color.svg` | `packages/static-svg/icons/doubao-color.svg` | white / multicolor / `0.75` |
| `opencode.svg` | `packages/static-svg/icons/opencode.svg` | black / white / `0.75` |

Avatar values and variants follow each brand’s upstream `src/<brand>/style.ts` and `components/Avatar.tsx`; the registry records them and `ProviderBrandIcon` applies them to the shared circular container. External SVG images cannot inherit the surrounding text color, so `muse.svg` uses `#0082FB` in place of `currentColor`.
The Qoder avatar uses `#fff` in place of `currentColor`, keeping its green accent unchanged. StepFun uses the avatar’s inner glyph serialized as a standalone SVG, not the already-framed monochrome icon.

Muse is the Meta Muse model family, distinct from the existing generic Meta icon. GLM model entries and ZCode credentials use the Z.ai brand icon.
Doubao models and Doubao Work share `doubao-color.svg`.
OpenCode Zen Free uses the OpenCode avatar. Reusing artwork does not alias credential types or filters: products keep their own filter keys and names.

## Session clients

`t3-code.svg`, `orca.svg`, and `cindy.svg` are original Keeper client avatars (a T3 monogram, a swimming orca, and a C with a prompt chevron). They are not official logos or vendored brand assets. Each includes its own circular background, so the registry adds no background, scale or outline, and they are used only in the request and session lists.

The following unchanged SVGs are vendored from Lobe Icons revision
[`34270bc208d7122778dc00b30bd460f97ea03216`](https://github.com/lobehub/lobe-icons/tree/34270bc208d7122778dc00b30bd460f97ea03216), under the same included MIT license:

| Local asset | Upstream path | Avatar background / foreground / scale |
| --- | --- | --- |
| `cline.svg` | `packages/static-svg/icons/cline.svg` | `#323B43` / white / `0.6` |
| `roocode.svg` | `packages/static-svg/icons/roocode.svg` | black / white / `0.75` |
| `pi.svg` | `packages/static-svg/icons/pi.svg` | black / white / `0.65` |
| `githubcopilot.svg` | `packages/static-svg/icons/githubcopilot.svg` | black / white / `0.75` |
| `codebuddy.svg` | `packages/static-svg/icons/codebuddy.svg` | `radial-gradient(#2ea99d, #6c4dff)` / white / `1` |

Avatar values follow upstream `src/{Cline,RooCode,Pi,GithubCopilot,CodeBuddy}/style.ts`.
Upstream Pi metadata identifies **Pi Agent / https://pi.dev**; GithubCopilot identifies
GitHub Copilot, not Microsoft Copilot. The GitHub Copilot brand also matches CPA's built-in
`copilot` credential type and model owner. DeepSeek Harness reuses the existing DeepSeek
brand. Zed has no matching resource in this pinned Lobe tree and uses Keeper's generic
branch icon while retaining its recognized client name. No external icon library is installed.

`cdpa.svg` preserves the vector path and viewBox of the official [Coding Professional Agent logo](https://github.com/router-for-me/CodingProfessionalAgent/blob/4463e1f3949f95a94f47069844555a6716fb938d/plugins/bundled/cpa.core.home/renderer/components/CodingLogo.tsx), distributed under its [MIT license](LICENSE.cdpa). Keeper displays the monochrome mark in white on a black avatar at `0.75` scale.

Coding Professional Agent, Cline, Roo Code, Pi and CodeBuddy are agent tools without models or credentials, so they are registered as clients rather than brands.

## Ranking reporting clients

These marks are shown at 12px next to ranking participants, without the circular avatar crop.

| Local asset | Source | License |
| --- | --- | --- |
| `keeper.svg` | Keeper's own logo (`web/src/assets/keeper-icon.svg`), cropped to a square viewBox | Keeper |
| `easy-cliproxyapi.webp` | [EasyCLIProxyAPI](https://github.com/router-for-me/EasyCLIProxyAPI) `src-tauri/icons/icon.png`, downsampled | MIT, Copyright (c) 2026 Router-For.ME |
| `oh-my-cpa.svg`, `oh-my-cpa-dark.svg` | [Oh-My-CPA](https://github.com/WizisCool/oh-my-cpa) `web/public/favicon.svg`, with its light and dark fills split into two files | MIT, Copyright (c) 2026 JUNZE |

The full MIT notices for EasyCLIProxyAPI and Oh-My-CPA are in [`web/public/third-party-notices.txt`](../../../public/third-party-notices.txt). The EasyCLIProxyAPI raster is drawn at 11px with 2.5px corners inside the 12px mark; Oh-My-CPA switches to the dark file under the dark theme.
