# The intentic.dev design system

The site is drawn in the editor's own design language: its palette, type, radii, surfaces, buttons and icons. The homepage adds a temple photograph behind its first screen, the lotus beside the wordmark and a working demo. A visitor following an automation or tracing access should recognise the same people, tools, actions and states in the editor.

## Principles

1. **Answer one question at a time.** Use a real screen for what a visitor will see, a diagram for a relationship that spans screens, and a table or chart for a comparison.
2. **The editor is the source of truth.** Follow the [UI kit](../../_editor/ui/README.md), [Light roles](../../_editor/ui/src/styles/semantic-colors.css) and [Sanctum](../../_editor/web/src/skins/sanctum.css) for palette, surfaces, hierarchy, symbols and state. Allow more space for reading on the site, never a second look. Sanctum dropped its carved look (gold rules round panels, engraved headings, tracked gold capitals) on 2026-12-03, and the site follows it.
3. **Elevation is light, not lines.** Group related details with space, type and small changes in tone. A card is a plate lit along its top with a soft drop, never a gold-ruled box. Add a border only where the boundary matters. No cut corners, cartouches, finials or turned corners: the bronze download button is the one ornament left, as it is in the app.
4. **Show the answer at rest.** Keep prices, prerequisites, branches and outcomes visible. A Tip can hold supporting detail. Motion can trace a path a visitor can already follow without it.

The [site kit](src/pages/kit/%5B...kit%5D.astro) shows current components and real examples. The [migration plan](../../docs/marketing/site-design-plan.md) records how the site moved onto the editor's design.

## Words

Visitors read the heading and one tight sentence. They skip a second sentence and anything set small ([the text audit](../../docs/marketing/site-text-audit.md), 2026-12-21).

[Copy budgets](src/lib/design/copy-budgets.ts) apply to the marketing kit. Each component checks its slots during rendering, in words and, for a lede, a line and a caption, in sentences. A long string or a second sentence fails the render in development and the build for public pages. Shorten it, draw it, or move it into a Tip or the linked page. Docs prose keeps its own reading measure, and so does a long-form page's head: a guide's question or a comparison's summary passes `prose` to `PageHero`, which sets it wider and does not count its words.

| Slot | Ceiling (aim) | What it is |
| --- | --- | --- |
| eyebrow | 3 (2) | Names the band's subject. Never a sentence. |
| heading | 10 (7) | The band's claim, at most two lines at display size. |
| lede | 16 (12), one sentence | The sentence under the heading. |
| title | 4 (3) | A tile, node or step name. |
| line | 12 (8), one sentence | The line under a title. |
| label | 4 (2) | A stat's label, a chip, a node's mono sub-label. |
| action | 4 (2) | A button or a link. Starts with a verb. |
| caption | 14 (10), one sentence | The line under an exhibit. |
| tipTitle | 3 (2) | A Tip's heading. Same limit as the app's tooltip title. |
| tipBody | 40 (25) | The detail the surface left out. |
| tipRow | 2 (1) | The label of one of a Tip's label/value rows. |

- Keep shared claims and product examples in `@intentic/site-content`. A term with a Tip counts toward its sentence. Labels include a stat's prefix, suffix or word value.
- Use a measured value with a source when one is available. Start an action with a verb. A reader should be able to predict what pressing it does.
- Put each explanation in one place. A Tip is optional. Do not repeat a visible sentence in an info button.
- One home per fact. A price, a size or a pitch shown on its own page is linked from the others, not restated. A chip that would repeat on every row of a list says nothing.
- No sentence under 14px. Small type is for labels of four words or fewer, figures and mono literals. A footnote either goes, becomes a Tip, or becomes a label.
- Steps are a title and a line of eight words or fewer. The full procedure lives in the docs.
- Search pages (comparisons, guides, facts) fold instead of cutting: secondary prose goes in a native `<details>`, which the HTML and the Markdown mirror keep.
- Measure a page with `node _site/site/scripts/audit-words.mjs --origin=<dev server> --marketing --long`: the words it shows, how many are under 15px, and its blocks of more than one sentence.

## Grounds

Start with a plain canvas for reading, diagrams and product controls. A different ground can mark a change in the story. The page itself is the app's window: Sanctum's canvas with its one light from the top left and its grain, the plain canvas in daylight (`--role-window-light`, `--role-window-grain`).

| Ground | What it is | Where it goes |
| --- | --- | --- |
| Plate | The temple photograph under a scrim well (`.plate`, `PageBackdrop`). | A page's first screen and the homepage's last band, where to start. Nowhere else. |
| Wall | The room's light: one warm pool from the top left (`.wall`), rising out of the band above and settling before the band below. | A marketing section with little text. Never two walls running. |
| Lamp | A warm pool of light behind the exhibit (`--role-lamp`, `.lamp-pool` outside a Band). | One featured figure or live shot per page, away from the plate, with plain bands either side. |
| Plinth | A strip one step of tone off the canvas, no rules (`.plinth`). | A row of stats, or one measured figure. |
| Plain | The canvas. | Docs, tables, FAQ, legal pages and detailed diagrams. |

Use `Band` for spacing and the separator between sections. Every band names its ground in `data-ground` (`Band` does it), and `check-kit.mjs` reads them: it fails on two walls running, a second lamp, a lamp beside a wall, a plate mid-page or a wall on a band that does not say it is one. A plinth has its own rules and shorter `--plinth-pad`. The footer is Sanctum's shadow step (`--color-ground`) and carries no light. A panel, a figure or a card never brings a glow or a tint of its own: the reader's own card is `.card-picked`. [site-visual-audit.md](../../docs/marketing/site-visual-audit.md) holds the measured grounds in both schemes.

## Materials and depth

The site uses the app's elevation tokens, answered per scheme (Sanctum's values in `global.css`, the light scheme's in `desk.css`): `--ui-lip`, `--ui-edge`, `--ui-edge-line`, `--ui-drop-sm`/`--ui-drop`/`--ui-drop-lg`, `--ui-card-shadow` and `--ui-card-shadow-lit`, `--ui-plate`/`--ui-plate-shadow`, `--ui-hover-wash`, `--ui-room-light`, `--ui-well` and the overlay's `--ui-overlay-fill`/`-line`/`-shadow`. Radii are the app's scale (`--radius-xs` to `--radius-2xl`, `--ui-radius` for a card). Keep columns flush and reserve a deeper drop for a selected item or a floating control. Use one focus mark and make it visible in both themes.

| Site treatment | Recipe | Where it belongs |
| --- | --- | --- |
| Card | `.card`, or the card fill with `--ui-card-shadow` and `--ui-radius` | A tile, a panel, one of several. A pressable one takes `--ui-card-shadow-lit` under the pointer, never a lift. |
| Frame | `.frame` (the card at `--radius-xl`) or `Window` | One exhibit, such as a product capture. |
| Plate | `--ui-plate` with `--ui-plate-shadow` | A glyph's tile, a small control inside a card, the picked row: the page you are on in the docs rail (`.nav-picked`), a menu, the bar and the phone's menu. Its title is full ink and its glyph the accent; no accent edge, no gold word. The section being read in "On this page" is a position, not a pick, so it takes the hover wash. |
| Overlay | `--ui-overlay-fill`, its hairline and `--ui-overlay-shadow` | The nav menus, the download picker and Tips. |
| Well | `--role-code-fill` or `--ui-well` | A command or editable field. |
| Picked | `.card-picked`: `--role-picked-fill` ringed in `--role-picked-ring` | The reader's own system, the step they are on, a comparison's verdict. |

Use [house.css](../../_shared/entry-css/house.css) for the bronze shared with the entry screens and the app's loud button. [global.css](src/styles/global.css) defines the palette and base styles, [system.css](src/styles/system.css) the kit's roles, and [desk.css](src/styles/desk.css) the light overrides. Keep the app's reset, layout and theme selectors in the app.

## Actions

Match the editor's [button tiers](../../_editor/ui/src/components/primitives/button.ts) by purpose. Choose at most one prominent next step per section.

| Editor tier | Site use |
| --- | --- |
| Loud | The main conversion, such as downloading Intentic: the cast bronze `btn-primary`, cut-corner in the dark scheme (Sanctum's loud button) and rounded in the light one (the app's gilded button). |
| Accent | Complete a task, confirm a choice or resolve a blocker. |
| Boring | Run an optional tool or take an alternative path: `.btn`, Sanctum's basalt plate in the dark and the neutral wash in the light. |
| Quiet | Go back, dismiss, show details or navigate with a text link. |

Keep destinations as links. Use buttons for changes on the page. A linked tile with a Tip needs separate, reachable targets for the link and its info button.

## Type

One face, the app's: Public Sans for everything from the hero to the smallest label, JetBrains Mono for literals. Baloo 2 (`--font-mark`) sets the wordmark and nothing else, as `AppBrand` does in the app.

| Step | Face | Token | What it sets |
| --- | --- | --- | --- |
| display-1 | Public Sans semibold, tracked -0.03em | `--text-display-1` | The hero headline. Home pages only. |
| display-2 | Public Sans semibold, tracked -0.022em | `--text-display-2` | A band's heading, an inner page's h1. |
| display-3 | Public Sans semibold | `--text-display-3` | An exhibit's title, a stat's value, a price. |
| title | Public Sans semibold (h3–h6) | `--text-title` | A tile's title. |
| lede | Public Sans, muted | `--text-lede` | The sentence under a heading. |
| note | Public Sans | `--text-note` | A tile's line, a Tip's body, a caption. |
| eyebrow | Public Sans semibold, sentence case, the accent's ink | `.eyebrow` | An optional section label, as the app names a section. |
| mono | JetBrains Mono | `text-2xs` to `text-sm` | Commands, paths, routes and literal values. |

Use `--role-display-ink` for display headings. `SectionHead` owns the measure (24ch for headings and `--container-copy` for a lede) and vertical spacing. Keep the ember full stop to the hero and close. Labels are sentence case: no tracked capitals anywhere a reader reads words. Read weights from the theme: the dark scheme writes a step lighter, as the app does.

## Colour

- **Focus and selection** use one accent per look. Sanctum uses gold. Light uses the editor's darker orange for text. Check the actual role at the point of use. Today the site's light `--color-accent` resolves to brand 700, while the editor's accent ink uses 800. The light site already uses 800 for `--color-gold-bright`. Keep the lighter mark colour separate from readable text.
- **Brand** uses gold and ember for the lotus, featured frame and the warmth of a highlight. A glow alone cannot tell a reader what is selected or whether something worked.
- **Text** uses `content`, `muted` and `subtle` in descending order of emphasis. Status uses the corresponding success, warning, danger or info role with a word or mark.
- **Charts** use `--series-1` to `--series-5` on `--role-track`. For Intentic versus a control, pair ember with lapis. Label each series and keep values and units readable. Identify sandboxes by name and mark.
- Add a missing role in the token files with its Light and Sanctum values. Check the two rendered examples alongside each other.

## Icons

Use the editor's [icon set](../../_editor/ui/src/icons/iconSets.ts) and [SVG paths](../../_editor/ui/src/icons/glyph.ts) as the reference for product subjects. Automations is the clock with a returning arrow. Preserve the path, including any circles. Use line icons for diagrams and controls, sized to the text beside them. A repeated icon should help someone recognise the same thing elsewhere.

The site's [registry](src/lib/navIcons.ts) supplies both `Glyph` renderings, and both draw in `currentColor`. The line version sits beside words. The niche version sets the glyph on the app's tile plate (`--ui-plate`) in the accent's ink, for a tile, a menu row or a node; its row lights it with `--niche-lit`. Avoid introducing a local icon table for a diagram. Keep provider marks from `PROVIDER_BRAND_PATHS` and system marks from `desktop-downloads.ts` and `download/glyphs.ts` (`BRAND`) intact. Every other download and setup glyph is the editor's, named in the same map as the diagrams' ([diagram-glyphs.ts](src/lib/diagram-glyphs.ts)). Chrome (search, a menu button, GitHub and its star, Discord, a link that leaves the site) is the editor's icon by its own name through `AppIcon.astro`; markup a component cannot hold takes a subject's glyph from `glyphSvg`. `Point` and `Bullet` mark a list the app's way: its check for a thing that holds, its quiet dot for a plain item, a number on a small plate for a step. The lotus is the brand's, beside the wordmark and at the close.

## Detail on demand

A [Tip](src/components/kit/Tip.astro) answers a secondary question. Use a dotted term for a definition, an info button after the lede for a section, or the tile itself for a detail about that tile.

- Keep to a three-word title, a body of up to 40 words, optional label/value rows and at most one link. Use tabular figures for values.
- Use the app's overlay: rounded, its edge a hairline of light, a small arrow pointing at the trigger. Limit the width to `--tip-width`. Let the Tip flip above its trigger near the bottom and leave 8px at the viewport edges.
- Open on keyboard focus, tap or hover. The pointer waits `--tip-intent` (80ms) and has `--tip-grace` (150ms) to travel into the card. Keep these delays under reduced motion. A pointer-opened card closes when its trigger scrolls away. A focused card follows its trigger.
- Close on Escape, a second tap, a tap outside or when another Tip opens. A button with `popovertarget` opens the card in the top layer and keeps tap and dismissal available without the script.
- Keep the detail in HTML. The Markdown mirror drops buttons, so a term sits outside its button with the button laid over it. Put a tile's info button after its title in reading order.

## Motion

| Token | Value | For |
| --- | --- | --- |
| `--ease-smooth` | `cubic-bezier(.22, 1, .36, 1)` | Every transition. The app's curve. |
| `--ease-settle` | a small overshoot | A glyph or node settling into place. Never text. |
| `--motion-quick` | 150ms | Hover, press. |
| `--motion-base` | 200ms | A Tip opening, a tab switching. |
| `--motion-reveal` | 600ms | A band arriving (`.fade-in`). |
| `--motion-draw` | 1400ms | A figure's wires drawing themselves. |
| `--motion-count` | 1600ms | A stat counting up. |
| `--motion-cycle` | 7s | One loop of a figure that shows something repeating. |
| `--motion-stagger` | 80ms | Between siblings that arrive together. |
| `--motion-loop` | `running` | A loop's play state, `paused` under reduced motion. |

Prefer a still view. A pulse may show how an event reaches an agent. If it repeats, give the reader a way to pause it. The kit's [motion helpers](src/components/kit/motion.ts) start work when a third of a figure is visible and pause it off screen. Keep text and layout still. Reserve space for changing digits. Use transforms, opacity, colour or stroke offset.

Under reduced motion `system.css` sets movement durations to zero and `--motion-loop` to `paused`. Check the result with scripts disabled as well. A count shows its final value and a diagram shows the complete relationship.

## Figures and diagrams

| Question | Example and composition |
| --- | --- |
| What will I see? | The homepage demo or a `ProductShot` from the real editor, matched to the reader's theme. |
| When does it happen, and who is there? | A lane per job across named hours, people as avatars at the moments they act (`DayFigure`). It turns into a timeline per job when its container narrows. |
| What happens next? | `Flow` for a sequence. Label each exit of a decision next to its cause. In Automations, exit 0 starts a session and a nonzero exit skips it. State that the check is optional. |
| Who has access? | Compare the homepage map with [MapStage](../../_editor/web/src/features/sandbox/map/MapStage.vue). Show who gets in, the workspace and what it reaches. Keep direct access distinct from access through a role. |
| How much? | Labelled bars or a table. Retain the source, method and date on benchmark figures with `Signature` and the shareable `ResultPoster`. |
| Where does each part belong? | Use named groups for containment: `FigureGroup` draws the editor's ground, a wall or a lane, each headed by its glyph and name, as on Architecture and Sandboxing. Keep a custom scene such as Worksite when position makes the concept clearer. |

Follow the editor's [explainer parts](../../_editor/web/src/components/explainerAtoms.ts). A node is a named thing, an arrow shows direction, a lane groups related items and a subdued alternative stays legible. On the access map a dashed wire means indirect access. Use words for optional steps.

### Figure grammar

Every diagram, chart and scene on the site, homepage to docs, is drawn from one set of parts. A new figure is composed from them. It never brings its own palette, line weights, type or frame.

| Part | HTML | SVG (`.fig-svg`, [figure.css](src/styles/figure.css)) | Roles ([system.css](src/styles/system.css)) |
| --- | --- | --- | --- |
| Node: a named thing | `FigureNode` (tones `lit`, `success`, `quiet`) | `.fig-node` | `--role-node-fill`, `--role-node-line`, `--role-node-radius` |
| Box: a key, a field, a step's button | `FigureBox` | `.fig-node` | the node's, at `text-xs` |
| Group: containment | `FigureGroup` (`zone`, `wall`, `lane`; `lit` on any) | `.fig-lane` | `--role-group-*` |
| Wire: direction, and what travels it | `FigureWire`; `.wire-run` with `.wire-words` beside it | `.fig-wire`, `.fig-head` | `--role-edge`, `--role-edge-weight` (1.15px); lit `--role-edge-lit` at `--role-edge-weight-lit` (1.5px); quiet `--role-edge-dash` |
| Lane name | `.lane` in `DocsFigure` | `.fig-text-lane` | `text-xs`, medium, `--color-subtle`, sentence case |
| Series | bars on `--role-track` | — | `--series-1` to `--series-5` |
| Glyph | `DiagramGlyph` | `glyphSvg` | `currentColor` |
| Work on a clock: an agent running, and the hours nobody is there | bars and the night panel in `DayFigure` | — | `--role-work` with `--role-work-ink`; `--role-night` with `--role-night-ink` |

- **Tone means one thing everywhere.** `lit` is the path being traced or the thing that is the reader's own. `success` is the outcome they want, `danger` a check that fails, `quiet` (dashed, no fill) an alternative, something missing or optional. The words say it too.
- **No colour of a figure's own.** No literal, no Tailwind palette step, no alpha of the brand ramp (`bg-primary-600/[0.05]`). Need a role that is missing? Add it to system.css with its desk.css answer.
- **Line.** Wires at the app map's weights, never scaled by a viewBox (`vector-effect: non-scaling-stroke`). Nodes have a 1px edge. Radii are the node's and the group's, never a pill or a square corner.
- **Type.** Node titles `--text-title` at medium weight, labels mono `text-2xs` in `--color-subtle`, lane names as above. No tracked capitals and no `uppercase` in a figure.
- **Ground.** A figure stands on its band's ground with no frame of its own. Containment comes from a group. A figure that is the band's one exhibit can sit on `.frame`. A wall, a lamp or a glow belongs to the band (`Band`), never inside a figure.
- **Still.** The complete answer shows at rest. Motion uses the motion tokens and pauses with `--motion-loop`. A figure has no `@keyframes` of its own.

The special drawings (the worksite, the shared agent, brand marks and the rest) keep their own shapes, listed with the reason each one exists in the kit's Drawings section (`specialDrawings` in [samples.ts](src/components/kit/samples.ts)). They still read the roles above for colour and line. [figure-grammar.test.ts](src/lib/design/figure-grammar.test.ts) holds every visual file on the site to these rules. Its exemptions are that list, so a new exception is a new row with a reason, reviewed against the nearest drawing already there.

A docs page draws each picture as its own component, in a folder named for the page (`src/components/figures/network/`). It is built from `DocsFigure` (the frame, its name, and its text equivalent as a screen-reader caption the Markdown mirror keeps), `FigureNode`, `FigureBox` (the explainer's box, with quiet, success, danger and lit tones) and `FigureWire` (the arrow, drawn in CSS, turning down when the figure narrows). Any number a picture shows is worked out in a tested module under `src/lib/`, such as `src/lib/network/`.

- Give a figure a short name and a complete equivalent in HTML. A list works for steps. For a map, explain who can reach what. Preserve that information in the Markdown mirror.
- `Flow` takes two to seven nodes. It turns vertical when its container narrows. Keep its caption within 14 words. A compact Flow inside a link has no Tips or buttons. Its caption can remain available to screen readers alone.
- Draw a sandbox as its name beside `SandboxMark`: the tile the app's rail gives a logo, with the sandbox's initial. Give no sandbox a colour of its own.
- Stack in reading order on phones. Keep names legible when wires disappear. If a reader can trace a path, support focus and touch as well as pointing. A press can hold the selection while the reader follows it.
- A docs, API or developer table follows the editor's [prose tables](../../_editor/ui/src/styles/opt-in/prose.css): as wide as its words, each cell wrapping on words within 34em. It scrolls inside itself only when a column holds a token that cannot wrap. The page never scrolls sideways at 320px.

## Band compositions

Choose the composition that best answers the question.

| Composition | Shape | Usual ground |
| --- | --- | --- |
| Stage | The head above, one exhibit at full shell width. | Plain or lamp |
| Split | The head and up to three points on one side (5/12), the exhibit on the other (7/12). | Plain or wall |
| Grid | The head above, then 3, 4 or 6 tiles. | Wall or plain |
| Strip | 3 or 4 stats in a row. | Plinth |
| Ledger | The head and collapsible FAQ or comparison rows. | Plain |
| Close | A display-2 heading and one action. | Plate |

Use `--band-pad` above and below and `--band-gap` between the head and the exhibit. Align sections to `--shell-max`, including gutters: `Band` does it for a band, `PageHero` for a page's head, and a hand-built section uses `max-w-(--shell-max)` with the `--shell-gutter` padding, as the nav and footer do. Keep one primary action per band. It can repeat in the hero, setup instructions and close.

On phones, stack the head, exhibit and action in reading order. Tiles drop to two columns below 64rem and one below 40rem. An odd last tile spans the row. A strip of stats keeps two columns.

## The kit

[The components](src/components/kit/) are available to Astro pages. The last column lists places to use them as the site migrates.

| Component | What it is | What it replaces |
| --- | --- | --- |
| `Band` | Section ground, spacing and separator. | Hand-made `<section class="band">` blocks with a `.wall`. |
| `SectionHead` | Eyebrow (a back link with `eyebrowHref`, or an `eyebrow` slot), heading, lede, the (i) Tip, one action. | Hand-built band intros. |
| `PageHero` (`content/`) | An inner page's head: `SectionHead` at level 1 in the band shell, then jump links and the default slot (actions, a short answer). An `aside` slot stands a picture beside it, or with `split="even"` an exhibit as wide as the head. | Hand-built `page-hero` sections. |
| `PageNext` (`content/`) | The foot of a page in a set: the next feature, comparison or guide, the loud conversion and the boring alternative. | Three hand-built "Next" sections. |
| `ExitCards` (`content/`) | The ways on from a page as cards that are links: a glyph, where it goes, one line. `OtherMachines` fills it with the machines a page is not about. | /download/'s hand-built row. |
| `FaqList` (`content/`) | The Ledger's rows: questions as native disclosures, one open at a time, anchors kept. | `ComparisonFaq`, pricing's open grid of answers. |
| `Glyph` | A line icon, or the glyph on the app's tile plate. | `NavNiche` outside the nav, inline SVG icons. |
| `Tip` | The hover card. | Paragraphs under cards, small-print notes. |
| `FeatureTile` | Glyph, title, line, optional Tip and link. A measured figure (a `Stat`) goes in its slot, under the line. | The download page's tiles. |
| `TileGrid` | Lays out tiles (2, 3 or 4 columns) or a strip of stats. | Hand-written grids with their own breakpoints. |
| `Stat` | A number that counts up, its label, an optional meter. | `/about/`'s stat strip, "It builds itself", the pricing figures. |
| `Flow` | Ordered steps joined by wires, with an optional pulse. | The automation card, setup steps. |

The kit's Drawings section lists every drawing the site still makes itself (the worksite, the ornaments, brand marks, charts, bent lines and the rest) with the reason the editor's parts do not draw it. [diagram-glyphs.test.ts](src/lib/diagram-glyphs.test.ts) fails on a file that draws shapes and is not on that list: compose the new example from the editor's parts, or review it against the nearest drawing there and add it with its reason.

Run `pnpm -C _site/site dev` from the repository root and open `/kit/`. The section links jump to examples, tokens and copy budgets. Compare the compact Automations flow with the paired editor capture and the full diagram below. Compare the homepage access map with the editor map. The editor kit is at `/demo/kit`. Switch the system colour scheme for the other look.

The route exists only during development. `pnpm -C _site/site test` renders it with [check-kit.mjs](scripts/check-kit.mjs) and verifies each section, both editor captures and the last Flow. The same check looks for the day, the review and the access map on the homepage and for the automation diagram on `/docs/automations/`. The production build gets no paths for the kit.

The trust claims are `trustClaims` in `site-content/src/about.ts`, one wording each with its evidence link. The homepage lists them as a ledger of rows beside the creator's name; `/about/` sets them as tiles with the detail behind a Tip and the commit count in its tile. [trust-claims.test.ts](src/lib/design/trust-claims.test.ts) fails on a second wording, and `check-kit.mjs` checks that both pages link the same evidence without corners. Benchmarks and the homepage measurement section share Band, SectionHead and Stat.

## Before a band ships

- [ ] The example answers one question. It uses the editor's names, glyphs and states.
- [ ] The copy fits. Prices, requirements and outcomes remain visible without opening a Tip.
- [ ] There is one clear next step where needed. Ornament marks at most one exhibit.
- [ ] Keyboard and touch reach the same details. Focus stays visible and Escape dismisses overlays.
- [ ] The figure makes sense with motion reduced and with scripts off.
- [ ] Compare both themes at 1440, 768 and 390px. Check reflow at 320px and enlarged text at 200%.

Keep the [landing blueprint](../../docs/marketing/landing-blueprint.md) for the hero, navigation and temple imagery. Keep long-form documentation readable. Apply copy budgets only to the kit's slots.
