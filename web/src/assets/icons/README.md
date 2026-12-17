# Provider icon assets

The following SVG additions are vendored from [Lobe Icons](https://github.com/lobehub/lobe-icons/tree/8b7bbc433d38437fa2b0cca58ae896917162b812), revision `8b7bbc433d38437fa2b0cca58ae896917162b812`, under the included [MIT license](LICENSE.lobe-icons):

| Local asset | Upstream path | Avatar background / foreground / scale |
| --- | --- | --- |
| `cohere.svg` | `packages/static-svg/icons/cohere.svg` | `#39594D` / white / `0.6` |
| `deepseek.svg` | `packages/static-svg/icons/deepseek.svg` | `#4D6BFE` / white / `0.75` |
| `doubao.svg` | `packages/static-svg/icons/doubao-color.svg` | white / full color / `0.75` |
| `hunyuan.svg` | `packages/static-svg/icons/hunyuan.svg` | `#0053E0` / white / `0.75` |
| `minimax.svg` | `packages/static-svg/icons/minimax.svg` | `#E2167E` → `#FE603C` / white / `0.75` |
| `mistral.svg` | `packages/static-svg/icons/mistral.svg` | `#FA520F` / white / `0.75` |
| `muse.svg` | `packages/static-svg/icons/muse.svg` | white / `#0082FB` / `0.75` |
| `qwen.svg` | `packages/static-svg/icons/qwen.svg` | `#082DFF` / white / `0.6` |
| `stepfun.svg` | `src/Stepfun/components/Inner.tsx` | white / black / `0.65` |
| `xiaomimimo.svg` | `packages/static-svg/icons/xiaomimimo.svg` | black / white / `0.7` |
| `zai.svg` | `packages/static-svg/icons/zai.svg` | black / white / `0.6` |

Avatar values and variants follow each brand’s upstream `style.ts` and `components/Avatar.tsx`. `ProviderBrandIcon.module.scss` applies the shared circular container, background, scale, and white foreground inversion. The Muse SVG replaces `currentColor` with upstream `AVATAR_COLOR` (`#0082FB`) because external SVG images cannot inherit the surrounding text color. StepFun uses the avatar’s inner glyph serialized as a standalone SVG, not the already-framed monochrome icon. The other SVGs are unchanged.

Muse is the Meta Muse model family, distinct from the existing generic Meta icon. GLM model entries use the Z.ai brand icon.
