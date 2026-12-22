# Bring intentic.dev and the editor together

Proposal based on the 16 December 2026 checkout, `b9a3b1c022`. Scope covers the public Astro site and the visual assets it shares with the editor.

**Keep the temple at the entrance. Once a visitor starts learning how Intentic works, draw it the way the editor does.** Start with Automations on the feature index, the homepage tour and the feature detail page. Then use the access map to test whether the same choices hold up for a much denser diagram.

## Where the designs diverged

The editor changed direction on 3 December. [Sanctum](../../_editor/web/src/skins/sanctum.css) now separates surfaces with light and tone, uses quiet labels and reserves cast bronze for the strongest action. The [site guide](../../_site/site/DESIGN.md) still specifies square stone tiles, gold edges, decorative wells around icons and tracked capitals throughout. Following that guide exactly would preserve much of the mismatch.

I compared the local Astro site with the real editor running demo fixtures in Chromium at 1440 and 390 CSS pixels in both Light and Sanctum, with reduced motion. The findings below cover representative pages and static states. Accessibility and reader comprehension still need separate testing.

| Evidence | Decision |
| --- | --- |
| The app's Map groups people, tokens, roles and resources in quiet rows. The [homepage map](../../_site/site/src/components/figures/AccessMapFigure.astro) uses a hatched enclosure, inset rooms, a vault, chips and ornamental corners. | Use the app's hierarchy, role marks and connection states. Keep the smaller example and the ability to trace access in either direction. |
| Automations on the old feature index (retired 2026-12-21) used the kit's three nodes. The [full figure](../../_site/site/src/components/figures/AutomateFigure.astro) has its own icon table and five keyframes. At 390px it truncates GitHub / GitLab, IMAP and Discord / Slack. The last also truncates at 1440px. | Make the same event, check and session recognizable in both sizes. Wrap sources and show the skip path. |
| The editor draws Automations as a clock with a returning arrow. [Architecture](../../_site/site/src/components/figures/ArchitectureFigure.astro) uses a lightning bolt. [Big Picture](../../_site/site/src/components/figures/BigPictureFigure.astro) assigned sample sandboxes their own hues. | Give each subject one glyph. Identify sandboxes by name and mark. Reserve additional colors for comparisons with a key or direct labels. |
| The homepage uses `IntroBand` and `TrustCards`. About uses `Band` and `FeatureTile` for the same claims. [about.ts](../../_site/site-content/src/about.ts) maintains long and short versions. [PageHero](../../_site/site/src/components/content/PageHero.astro) also sets its own width and heading scale. | Give each claim one source, keep its evidence link and vary the layout by reading task. Align page edges and heading sizes. |
| [The palette check](../../_site/site/scripts/check-desk-palette.mjs) passes. Both dark accents resolve to #c9a05c. In Light, the site resolves `--color-accent` to brand 700 and the editor to 800. The site already uses 800 for some text. | Compare roles in context. Use the editor's ink for active text and keep a separate mark color where appropriate. A global orange replacement would change the brand and unrelated controls. |
| The dev-only [site kit](../../_site/site/src/pages/kit/%5B...kit%5D.astro) returns HTTP 200 with a render error. Its [intro](../../_site/site/src/components/kit/samples.ts) has 23 words against a limit of 20. The production build omits this route. | Repair the examples first. Test that the last example renders, even when the response reports success. |

A scan of `_site/site/src` found six production Astro files directly importing kit components, including the newer benchmark work. Of 13 Astro files under `components/figures`, ten contain local styles, nine define keyframes and none directly imports the kit. These are counts of source files. One template can serve many pages, and local geometry can be entirely appropriate.

## What should look the same

| Decision | Owner and implementation |
| --- | --- |
| Text, surfaces and state | Use the [editor's roles](../../_editor/ui/src/styles/semantic-colors.css) for canvas, raised surface, text, muted text, focus, selection and status. Match Light and Sanctum for product explanations. Body and labels use Public Sans. Use mono for commands, paths and literal data. An active selection and a successful result need distinct words or marks. |
| Product symbols | Use the existing [ICONS](../../_editor/ui/src/icons/iconSets.ts) and [glyphBody](../../_editor/ui/src/icons/glyph.ts) exports via `@intentic/ui/icons` and `@intentic/ui/glyph` in Astro frontmatter. Declare the dependency and check the build graph. Keep a typed map for site names, for example agent to robot. Keep provider logos intact. Use plain glyphs in diagrams. |
| Site identity | Keep the temple photograph, lotus and live demo at the entrance. Display type is the app's Public Sans at marketing sizes (Lora was retired on 18 December, step 7 below). Use ordinary app surfaces everywhere, featured exhibits included. Give dense docs a quiet reading ground. Preserve comfortable marketing type sizes, wide margins, prose measure and touch access to detail. |
| Actions | Map the editor's loud, accent, boring and quiet tiers to the site's primary conversion, current task, alternative and text link. Keep navigation as links. One visually dominant next step per section. Preserve platform detection, link destinations and visible pricing conditions. |

Keep Astro in charge of static HTML and Vue in charge of the app. A site-wide import of the editor stylesheet would bring its reset, density and skin selectors along with the useful values. Both already consume [house.css](../../_shared/entry-css/house.css). Extend that arrangement only for stable shared values, with a small CSS file alongside it if needed. Let each side map its theme selector to those values. Keep site layout and display type in [system.css](../../_site/site/src/styles/system.css). Where sharing would require pulling in the app, compare computed roles in browser tests. Introduce no client framework or general graph engine for this work.

## How to choose a visual

Choose the question first. Use one composition per answer, with the same labels, strokes, surfaces and interaction cues throughout.

| Visitor question | Form | Keep specific to the subject |
| --- | --- | --- |
| What will I see? | Real demo or a [captured view](../../_site/site/src/components/ProductShot.astro) | One recognizable task and its outcome. Use the same theme as the page. |
| What happens next? | [Flow](../../_site/site/src/components/kit/Flow.astro) for a sequence, a labeled fork for a decision | HTML steps and outcomes in reading order. Change direction when the container narrows. |
| Who can reach it? Where does it run? | Grouped map with named boundaries and SVG connectors behind HTML labels | Direction, direct versus delegated access, local versus hosted ownership. Preserve the underlying model and test it separately from rendering. |
| How much or how often? | Labeled bars, meter or table | Keep benchmark values, units, comparison series, methodology, source and signature. Give colors a data meaning independent of focus. |
| How do these concepts fit together? | A single scene when location matters, otherwise a labeled comparison | Keep the Worksite drawing where the analogy teaches the model (the home page's Temple drawing was retired on 2026-12-22: the live demo above it had already shown the product). Apply the same type, line weight, caption and still-state rules. |

Take the node, subdued alternative, outcome, lane and arrow meanings from [the editor's explainers](../../_editor/web/src/components/explainerAtoms.ts). In Astro, split the existing Flow's node and connector styling out for reuse. A named group means containment. A directed line means a relationship or sequence. Label a branch at its departure. On the access map reserve dashes for indirect reach. Use words for optional steps. Highlight only the path being inspected. Prefer a complete still view with optional replay. A reader should understand it before touching it.

For the pilot, show a nightly sweep. A schedule reaches the optional command. Exit 0 starts a session on its own branch. A nonzero exit records a skip. With no check configured the event starts a session directly. Both outcomes stay visible while the reader traces one. On phones, stack the trigger list, command and outcomes in that order.

## Rollout

Each row is a separately reviewable change. Keep existing routes, data and tracking. Remove the superseded rendering and its unused rules as each consumer moves.

| Order | Work | Evidence to move on |
| --- | --- | --- |
| 1. Restore the reference | Shorten the broken kit sample, render every section, add a dev smoke test and capture current views. Revise DESIGN.md where it conflicts with the current app. Put the same real examples in the site kit and beside the app references for review. | Both kits render. Baselines include homepage, features, Automate, About, Download, Pricing, benchmarks, Architecture, Big Picture, Sandboxing, Between Sandboxes, Network and Worksite. |
| 2. Prove the shared choices | Add role aliases and glyph mapping scoped to the pilot. Use [automate.ts](../../_site/site-content/src/automate.ts) for the compact example, the tour and the full hero. Keep a simple ordered Flow for the card. Compose the full fork with the same parts. | All six sources fit. A reader can tell what starts a run, whether the check is required, and what happens on both exits. No nested actions in the linked card. No second icon table or independent animation loop. |
| 3. Prove the map | Compare [MapStage](../../_editor/web/src/features/sandbox/map/MapStage.vue) with the homepage map using the same focus case. Keep [access-lighting](../../_site/site/src/lib/access-map/access-lighting.ts) and the static sample. Simplify the boundaries and keys. Stack by available width and retain a readable relationship summary when wires disappear. | Select a person, then a resource. The reachable set, reverse lookup and direct or delegated distinction survive keyboard, touch and narrow layouts. Share pieces with a second real use. Keep map routing local. |
| 4. Migrate page families | Start with Trust and About. Move shared intros and actions onto Band and SectionHead, retaining PageHero's slots and jump links. Follow with features, setup and download, pricing, comparison and guide templates. Review nav, footer and the entry screens at the joins. | One source per trust claim, consistent edges, no repeated corner treatment on tiles. Downloads, pairing, sign-in links and the hero poster still work. |
| 5. Migrate documentation by diagram type | Start with Architecture and Sandboxing. Then move Big Picture and its peeks, Between Sandboxes and Network one scene at a time. Review docs, API and developer tables together. At 390px the Architecture page extends to 399px because of its layer table. Fix that separately from the SVG. | No page overflow. Key labels stay readable. The HTML, text alternative and Markdown mirror describe the same relationships. Verify chart and share-card output before retiring old values. |
| 6. Retire duplicates | Remove unused selectors, icon dictionaries and obsolete guide examples after the last reference. Keep an inventory of remaining special drawings in the kit with the reason each exists. | A new example can be composed in the kit without another palette, icon set or timing loop. Review new exceptions against an existing example. |
| 7. Wear the editor's materials | Steps 1 to 6 shared the editor's components, glyphs and diagrams but kept the site's carved materials. Move the tokens and shared classes onto the app's: Sanctum's stone and the light paper, the app's radius scale and elevation tokens (lip, edge, drop, plate, overlay), its button tiers, Public Sans for display, sentence-case labels, glyphs on the app's tile plate, the app's overlay for menus and Tips, its check, dot and numbered plate for list marks. Remove turned corners, finials, cartouche frames, gold double rules and the wall's grid. | Each page reads as the editor's at 1440 and 390 in both schemes. Desk palette, kit, alignment and unit checks, the type check and the build pass. |

## Checks for each change

- Run `pnpm -C _site/site test`, `pnpm -C _site/site typecheck` and `pnpm -C _site/site build` from the repository. Confirm browser checks ran. Exercise the dev kit separately and ensure it stays out of the production output. Include affected editor tests when touching shared files.
- Capture both themes at 1440, 768 and 390px. Check reflow at 320px and 200% text zoom. Freeze dynamic content and motion for screenshots. Test normal motion separately. Assert label bounds, meaningful paths, and no new client runtime. Compare generated CSS and JS against the baseline.
- With scripts off or reduced motion enabled, keep the full answer visible. Check focus, Escape, tap, contrast and the accessibility tree. Give complex visuals a short name and a complete equivalent in nearby HTML. Keep the latter in search and Markdown output.
- Ask a first-time reader to trace a skipped automation and identify who reaches one resource through a role. Record where they hesitate before applying the pattern elsewhere. Treat these as proposed tests.

## How to prevent drift

Keep [DESIGN.md](../../_site/site/DESIGN.md) as the site reference and the two live kits as visual examples. Add a check for newly introduced duplicate product glyphs and unapproved color literals in migrated components. Start with changed files and exclude provider artwork, data series and geometry. Review screenshots when a shared role changes, including the editor entry screens if the shared materials change. Judge success by whether a visitor can recognize an agent and trace its actions across views.

## Research behind the choices

[USWDS's adoption model](https://designsystem.digital.gov/maturity-model/) supports incremental adoption. [Atlassian's tokens](https://atlassian.design/foundations/tokens/design-tokens) explain why a semantic role can stay stable when a theme changes. [GOV.UK's contribution criteria](https://design-system.service.gov.uk/community/contribution-criteria/) call for evidence of reuse and a check for existing equivalents before adding a component.

The checks follow W3C guidance on [complex diagrams](https://www.w3.org/WAI/tutorials/images/complex/), [reflow and its spatial exceptions](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html), [hover and focus](https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html) and [controlling motion](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html).
