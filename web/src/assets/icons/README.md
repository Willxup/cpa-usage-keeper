# Provider icon assets

Prefer Lobe Icons for provider avatars. Use a plugin asset only if the brand is missing, and document its source and license here.

The following SVG additions are vendored from [Lobe Icons](https://github.com/lobehub/lobe-icons/tree/8b7bbc433d38437fa2b0cca58ae896917162b812), revision `8b7bbc433d38437fa2b0cca58ae896917162b812`, under the included [MIT license](LICENSE.lobe-icons):

| Local asset | Upstream path | Avatar background / foreground / scale |
| --- | --- | --- |
| `deepseek.svg` | `packages/static-svg/icons/deepseek.svg` | `#4D6BFE` / white / `0.75` |
| `muse.svg` | `packages/static-svg/icons/muse.svg` | white / `#0082FB` / `0.75` |
| `qwen.svg` | `packages/static-svg/icons/qwen.svg` | `#082DFF` / white / `0.6` |
| `zai.svg` | `packages/static-svg/icons/zai.svg` | black / white / `0.6` |
| `workbuddy.svg` | `packages/static-svg/icons/workbuddy.svg` | WorkBuddy radial gradient / white / `1` |
| `qoder-color.svg` | `packages/static-svg/icons/qoder-color.svg` | black / white and green / `0.7` |
| `trae-color.svg` | `packages/static-svg/icons/trae-color.svg` | black / `#32F08C` / `0.65` |
| `doubao-color.svg` | `packages/static-svg/icons/doubao-color.svg` | white / multicolor / `0.75` |
| `opencode.svg` | `packages/static-svg/icons/opencode.svg` | black / white / `0.75` |

Avatar values follow each upstream `src/<brand>/style.ts` and `components/Avatar.tsx`. `ProviderBrandIcon.module.scss` applies the shared circular container, background, scale, and white foreground inversion. External SVG images cannot inherit the surrounding text color, so `muse.svg` uses `#0082FB` in place of `currentColor`.
The Qoder avatar uses `#fff` in place of `currentColor`, keeping its green accent unchanged.

Muse is the Meta Muse model family, distinct from the existing generic Meta icon. GLM model entries and ZCode credentials use the Z.ai brand icon.
Doubao Work uses the Doubao avatar.
OpenCode Zen Free uses the OpenCode avatar. Reusing artwork does not alias credential types or filters.
