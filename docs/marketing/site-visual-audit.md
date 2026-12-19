# intentic.dev: section grounds and figures, audited

Audit of the 18 December 2026 checkout, after the site moved onto the editor's materials (`banner-cxgj`). It covers 77 routes, including every docs page, in both schemes at 1440px. For each one it records the computed background of every section-level element and every large painted panel, samples the painted gutters pixel by pixel, and captures every figure (55 per scheme). The rules that came out of it are in [DESIGN.md](../../_site/site/DESIGN.md) under "Grounds" and "Figure grammar".

## The grounds in use

| Ground | Dark (Sanctum) | Light | Where |
| --- | --- | --- | --- |
| Canvas | `#0f0d0a`, the window's light from the top left and Sanctum's grain | `#f5ede7`, plain, as the app's body | Every page |
| Plate | The temple photograph under a scrim well | Its daylight drawing | A page's first screen, the home page's close |
| Wall | A warm pool from a band's top left | A white pool | Marketing bands with little text |
| Lamp | An ember-to-gold pool behind one exhibit | A warmer patch of paper | One exhibit per page |
| Plinth | `#181512`, the card at 55% | `#f5e7dd` | The benchmarks' stats strip |
| Footer | `#0b0a08`, Sanctum's shadow step | `#f2ebe5` | Every page |
| Card, frame | `#201c19`, lit by the room | `#fdf9f6` | Tiles and exhibits |
| Code well | `#100f0d`, Sanctum's terminal | `#f7f4ef`, the app's light terminal | Commands and code |

The plate, canvas, card and code well match the app. The defects were in how the grounds were combined.

## What was wrong, and what changed

| Finding | Measured | Change |
| --- | --- | --- |
| Every wall drew a line across the page where its band began: the pool was brightest exactly at the band's top edge. | A step of up to 9 luminance levels (dark) at each join. Visible in both schemes. | The pool rises out of the band above and settles before the band below (a feathered mask). Inside the bands, the largest step fell from 7.3 to 3.2 levels in dark, which is the grain's own tile, and from 5.6 to 2.0 in light. Where a plate ends there is still a step, on purpose. |
| The home page lit 8 bands of 11 with a wall, the FAQ ledger included, and put its lamp between two walls. | `plate → wall ×4 → lamp → wall ×4 → plate` | The bands alternate: `plate → wall → plain → wall → plain → lamp → plain → wall → plain → plain → plate`. |
| /benchmarks/ lit two lamps, each beside a wall, and laid a wall over its first-screen plate. | `plate+wall → plinth → lamp → wall → lamp → wall` | One lamp, quiet neighbours, no wall on the plate. |
| The footer carried a wall on every page. | 72 of 72 pages | The footer is the flat shadow step. |
| Dark cards were lit with the body's light recipe, not Sanctum's `--ui-room-light`. The body lacked Sanctum's grain. The light body carried a pool of white that the app's body does not. | Recipes compared with `sanctum.css` and `semantic-colors.css` | `--ui-room-light` is Sanctum's. The body draws `--role-window-light` and `--role-window-grain`, both `none` in the light scheme. |
| Private glows: a blurred ember disc behind the portrait and one in a panel's corner on /about/, plus one behind each of the developer diagrams and the extensions figure. | 5 radial glows, at 12% to 26% | The portrait stands in the lamp (`.lamp-pool`). The rest are gone. |
| Six ember tints marked "yours" or "featured": 0.03, 0.05, 0.06, 6%, 12% and 15% of the brand ramp. | /compare/, ProductFigure, the docs figures, the Discord mock | One role, `--role-picked-fill` with `--role-picked-ring` (`.card-picked`), or the figure's `lit` tone. |
| Figure frames in three recipes: `bg-canvas/40`, `bg-canvas/60` and `bg-overlay/40`, each with its own border. The site's canvas made the fill invisible. | 7 figures | A figure stands on its band. Containment comes from `FigureGroup`. |
| The changelog's "Breaking" badge used Tailwind's red, which the site's theme does not define. | No colour rendered | The danger role. |

Kept on purpose: the hero's own lamp behind the live demo (`focused-hero.css`), the plinth and the footer's shadow step.

## The figures

| Family | Where | Before | After |
| --- | --- | --- | --- |
| Kit scenes: Architecture, Sandboxing, Big Picture, Between Sandboxes, Network (23), Automate, Flow | Docs, home, features | Already on FigureNode, FigureBox, FigureGroup and FigureWire. Group and danger tints were inline mixes. | Unchanged, now reading `--role-group-*` and `--role-node-danger-*`. |
| Access map, download's join | Home, /download/ | Bent SVG wires at 1.15, 1.25 and 1.5 | Wires at the app map's weights, from `--role-edge-weight*`. |
| Developer diagrams: lifecycle, publishing ×2, the extension's shape | /developers/, /developers/publish/, /extensions/ | Hand-placed SVG. Tracked capitals, pill chips, 2px gold strokes, ember fills, a glow and a wall inside the frame. | Rebuilt from the kit's parts in `figures/developers/` (Lifecycle, PublishRoute, PublishShape, ExtensionShape), with no shapes of their own. The lifecycle replaces the chip row on /extensions/. /developers/ now says six steps, the number the cycle draws. |
| ProductFigure, the fan-out, the reference architecture | /features/*, /docs/architecture/, /docs/reference-architecture/ | Tailwind grids. Square corners, eyebrows as node names, ad-hoc tints. | Composed from the kit's parts: one scene a file in `figures/product/`, and the two docs scenes in `figures/architecture/`. |
| Charts: FieldChart, PairedBars, RunsPlot, NetworkCounts | /benchmarks/, home, /docs/network/ | On `--series-*` and `--role-track`. A gold hover tint on rows. | The app's hover wash. |
| Discord mock | /features/connect/ | Brand tints, uppercase "APP" tag | The chip and the well. |
| Special drawings: the temple, the worksite, the shared agent | Home, /docs/worksite/ | Their own shapes and choreography, paused under reduced motion | Kept, listed with reasons in the kit. Worksite's transitions use the motion tokens. |

## How it stays unified

- **One vocabulary.** The figure roles (`--role-node-*`, `--role-group-*`, `--role-edge*`, `--series-*`) in `system.css`, answered for daylight in `desk.css`. The same names reach SVG through `figure.css` (`.fig-svg`, `.fig-wire`, `.fig-node`, `.fig-lane`, `.fig-text*`).
- **One set of parts.** `DocsFigure`, `FigureNode`, `FigureBox`, `FigureGroup`, `FigureWire`, `Flow`, `DiagramGlyph`, `SandboxMark`. DESIGN.md's "Figure grammar" table maps each meaning to its part. The migration added what the scenes kept inventing: a `lit` node for "yours", a `lit` group on any ground, and `.wire-run` with `.wire-words` for a labelled wire. In daylight the zone is mixed from ink, because the overlay mix did not show on paper. The design kit (`/kit/`, in development only) shows each part once.
- **A test over every visual file.** [figure-grammar.test.ts](../../_site/site/src/lib/design/figure-grammar.test.ts) covers every file under `figures/`, `benchmarks/`, `landing/`, `download/` and `devices/`, the kit's Flow, Stat and tiles, and every inline `<figure>` on a page. It fails on a raw colour, a palette step the theme lacks, an alpha of the brand ramp, a frame or glow of a figure's own, or tracked capitals. Outside the special drawings it also fails on a keyframe, a stroke weight, an SVG paint, a duration or a curve. The exemptions are `specialDrawingFiles` in the kit.
- **A check on the rhythm.** `check-kit.mjs` renders home, /about/, /pricing/, /download/, /benchmarks/ and /features/ and reads each band's `data-ground`. It fails on two walls running, more than one lamp, a lamp beside a wall, a plate mid-page, a wall on a band that is not one, or a lit footer.

## Left for later

- `hover:border-primary-600/40` on `.card` (/compare/, /docs/, /about/, a feature's guide link) changes the colour of a border the card does not have, so it does nothing. The card already answers the pointer with `--ui-card-shadow-lit`.
- The home page's bands still use `IntroBand` and `home.css`'s own shell (84rem, 5.5rem padding, its own h2 size) rather than `Band` and `SectionHead`. Their grounds now follow the rules. Their layout is a separate migration.
- Lists set on `bg-card` (`/download/`'s strip, the API operations) are not lit by the room as `.card` is.
- The plate's lower edge still steps, by up to 7 levels in dark, where the first screen's scrim gives way to the canvas. That is the plate's own design and was left alone.
