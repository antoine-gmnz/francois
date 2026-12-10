# Provider marks — official brand-kit files only

`src/ui/ProviderMark.tsx` paints these through a CSS mask (`currentColor`), so
they are bundled same-origin by Vite and **never fetched at runtime**
(`webview-hardening`). The Figma frame "T1 · Provider marks" (`363:36574`) holds
hand-drawn stand-ins — **none of them is in this folder, and none may be added.**
`src/ui/provider-mark.test.ts` fails if a file appears here that is not listed in
`OFFICIAL_MARKS` (`src/ui/provider-mark.ts`).

Use is nominative: the mark only identifies which vendor a session runs on, is
always smaller than Francois' own mark, is never altered, recoloured or merged
into our branding, and implies no endorsement or partnership.

## Shipped

| file | provider | source | sha256 |
|---|---|---|---|
| `openai.svg` | OpenAI (Blossom) | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg` from the official kit `https://cdn.openai.com/brand/openai-logos.zip` linked from <https://openai.com/brand/> ("Download logos"), retrieved 2026-12-10, byte-identical | `75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a` |

OpenAI terms relied on (<https://openai.com/brand/>, "How to use our Logos" and
"Usage terms", read 2026-12-10):

- Do: "Use the logo only when it directly relates to OpenAI services." · "Use the
  logo exactly as provided and acknowledge that it belongs to OpenAI."
- Don't: "Use the logo without permission or outside OpenAI's terms." · "Misrepresent
  your relationship with OpenAI, imply endorsement, or confuse users about
  sponsorship." · "DON'T add any colors to the Blossom."
- "Do not feature our Marks more prominently than your own company's name or marks."

The kit ships the Blossom in black and in white; the mask paints it in the
neutral `--text-primary` of each theme (never a brand or state colour), which is
the monochrome treatment the kit itself provides. The OpenAI name and Blossom
logo are trademarks of OpenAI.

## Not shipped — generic monogram instead

| provider | why |
|---|---|
| Claude | Anthropic's trademark guidelines (<https://www.anthropic.com/legal/trademark-guidelines>, eff. 2024-08-01): "You may only use our trademarks as specifically permitted by us and only in materials we approve beforehand." No nominative-use permission is published. |
| Codex | OpenAI's brand kit has no Codex mark; only the OpenAI Blossom is official. |
| Grok | xAI's brand guidelines (<https://x.ai/legal/brand-guidelines>) could not be read (HTTP 403), so neither the asset nor its terms are confirmable. |
| Gemini | Google requires formal approval for its logos (<https://about.google/brand-resource-center/brand-elements>); no Gemini kit for third-party apps. |

To ship one later: obtain the vendor's file and written terms, drop it here
byte-identical as `<provider>.svg`, add its row above, and add the provider to
`OFFICIAL_MARKS`. Claude's terracotta and Gemini's gradient would then need an
`<img>` path rather than the mask, since a mask paints a single colour.
