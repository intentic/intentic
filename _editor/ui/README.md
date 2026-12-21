# ui

The design system every editor surface mounts, holding the Vue components, composables, icons, theme tokens, translations and the product's one markdown engine.

```mermaid
flowchart LR
    source["Markdown source<br/>files, chat, notes"] --> split["splitFigureSegments<br/>figures.ts"]
    split -->|"prose"| render["renderMarkdown<br/>marked, DOMPurify, Shiki"]
    split -->|"dag · bars · stats · mermaid"| figure["MarkdownFigure.vue<br/>charts, Mermaid"]
    render --> ui(["ui<br/>Markdown.vue"])
    figure --> ui
    ui --> surfaces["Editor, desktop launcher,<br/>share page, extensions"]
```

- **Where it runs.** In the browser, as TypeScript source with no build of its own. [web](../web), the launcher in
  [desktop-app](../desktop-app) and [share-view](../share-view) compile it in, and
  [extension-ui](../../_shared/extension-ui) hands extensions a curated slice. `installUi` is the one install call:
  vue-i18n, the PrimeVue preset with its CSS layer order (Tailwind utilities last), the global `Icon`, and the
  `v-tooltip`, `v-longpress`, `v-action` and `v-middleclick` directives.
- **Hover labels.** `v-tooltip` takes a string of a word or two, or a `Tip` (`src/lib/tooltip.ts`): a compact card
  of a short title, an optional status dot and key cap, label/figure rows and one short note. A sentence belongs in
  neither. The `tooltip-words` check holds every label it can resolve to that length, and `tipText` gives a card's
  words as one line for an accessible name. A label gives way to a panel the reader opened: none shows on a popup
  trigger whose popup is up (`aria-haspopup` with `aria-expanded="true"`), and `holdTooltips` quiets every label but
  a panel's own while that panel is up.
- **Phones.** Components that hold a menu or a row of buttons pick their phone layout themselves, from `useDevice`,
  so callers don't have to. `ResponsiveOverlay` is an anchored panel on a desktop and a `BottomSheet` on a phone.
  A form or a note in one takes `padded` (the same 16px inset on both) and, when its anchor does not name it,
  `titled` (its `header` heads the desktop panel as it heads the sheet), rather than padding or titling itself and
  hiding the copy on a phone.
  `OverflowActions` is a row of icon buttons on a desktop and one ⋯ on a phone, opening an `ActionSheet` (the touch
  equivalent of `ContextMenu`). A `BottomSheet` goes by a drag down from its handle, or from its content once that
  is scrolled to the top, or by a flick. `SwipeRow` lets a thumb swipe a row aside to take its one action (a board
  card's archive, a queued message's take-back). That action always has a press of its own as well.
  `FloatingAction` is a phone screen's one create button. When the title and the
  actions don't fit on one line, `PageHeader` and `Row` put the actions on a line of their own. They never cut the
  title short or let the actions run off the edge.
- **Styling.** `src/styles/index.css` is the one stylesheet import. `theme.ts` points PrimeVue's `--p-*` tokens at
  the CSS variables behind the Tailwind utilities, so light and dark switch at runtime on `[data-mode="dark"]`.
  Class recipes live in `ui` (`src/lib/ui.ts`), each a `tailwind-variants` recipe: the call names its variants
  (`ui.iconButton({ size: "lg", tone: "danger" })`, `ui.textButton({ tone: "quiet", size: "xs" })`, `ui.chip({ on })`)
  and passes layout classes after them, which merge last so layout wins. A size, an ink or a radius is a variant,
  never an override; the `recipes` check refuses one passed as a class. The old one-argument shape (`ui.x("classes")`)
  and the retired names (`linkButton`, `textAction`, `inputSm`, `inputInline`, `sectionLabelSm`) still work, because
  installed extensions call them through the host.
- **The window's top bar.** No component draws it. Every column that runs the window's height (a board, a sidebar, a pane
  of tabs, the chat) starts with a `.view-header`, and side by side those read as one bar:
  each column fills its own segment (or leaves it empty), and `utilities.css` draws, once, what makes them one: the
  height (`--bar-height`), and for chrome over something else (a row of tabs, a toolbar over a web page) a ground and a
  line under it, an inset shadow a selected tab's rule covers. A segment that is its column's own head (the board's
  filter, the chat's title, an empty segment) is `.view-header-blend`: no ground, no line, held to the
  rest by the height alone. A segment's controls are h-7 or lower so they share a centre line. A skin tunes
  `--view-header-fill` and `--view-header-rule`. A page is no column with a bar: the bar holds no view's name.
- **A view's head.** Every view that names itself over its page (no index beside it, or a pane too narrow for one, and
  every phone page) draws `PageHeader`, the same one whether `SplitView` draws it or the view does: the way back, the
  name at a page title's size and `#info` on the left, `#actions` (a repository picker, a filter, the one call to
  action) at the right end of the same line, a description under them, and always the same distance above the body. It
  is the page's first row and scrolls with it. `SplitView` with an index names the screen at the index's head instead,
  a page's padding below the top, and puts its description and `#actions` over the body on that same line, so the
  controls keep the top-right corner either way. A page of an area (`splitArea.ts`: the Inbox and its sources' boards)
  docks the area's places in that column, headed by the area's name, and names itself over its body with `PageHeader`;
  its own index folds above the body. Narrow, it is headed by the area's name with the places folded to one control.
- **Chips and tags.** A chip presses; its sizes are decided once, in `utilities.css`: `ui.chip({ size })` is `sm`
  20px (a list header's fold, a viewer toolbar's toggle, a token in a field), `md` 26px by default (the dense control's
  height, as `<Button size="small">` and the `sm` field are, so the three share a toolbar's line) or `lg` 32px (a phone
  bar's filter, a chip floating over content). `lead` is a chip that opens on a mark (an avatar, a face) and `trail`
  one that ends in its own ×. A call site states no padding, height, gap, type size or radius on it (the `recipes`
  check). _2026-10-20: about sixty call sites each re-spelled a chip's box, from `px-2 py-px` at a lane's tail to a
  36px quick-bar pill._
- **A tag only says, and has no box.** `<StatusBadge>` is the one tag: a state, a verdict or a source beside the thing
  it describes, drawn as the tone's glyph and quiet words in the type of its line (`xs` in a row, `sm` beside a
  section's header). The glyph is the tone's mark (a dot; a sign for a warning or a failure) or, with `icon`, the
  thing's own (`download` for "Installed", `pause` for "Paused"); the words wear the tone only for what went wrong and
  what is new; it reads in sentence case, `verbatim` keeping an identifier's. `loud` draws the plate the counts wear,
  for the one state on an item that asks the reader to act. A tag beside a row's name goes in the row's description
  line, so the name stands alone (`EnginesCard.vue`). The `recipes` check refuses a tag drawn by hand: the retired
  `ui-status-pill`, or a tone's wash on a padded box. _2026-12-20: the pill was a full-round 10% wash, spelled by the
  badge, ~25 hand-written spans, `toneWash` word boxes and a corner chip's class string, in three radii, three weights
  and two cases; it looked like the filter chip beside it, browned on the dark skins and outweighed the name it
  qualified._
- **Primitives, never their copies.** The section label's look (sentence case, semibold, muted, with the
  `ui-section-label` hook a skin can target) is `SectionHeader`'s alone: a
  menu's group heading, a drawer's sub-label and a card's eyebrow are `<SectionHeader density="dense">` (or a
  `Section` around what they head), and words inside a row take no uppercase. A tab strip is `SegmentedControl`, a
  search field `SearchBar` (whose `focus("end")` puts the caret after a prefix), an expanding row `DisclosureRow`, a
  day `DatePicker` and a time of day `TimeField` (never `type="date"`, `"time"` or `"datetime-local"`, whose popups are
  the browser's own; their arithmetic is `src/lib/clock.ts`). An anchored panel opened from inside another counts as
  inside it, so a picker in a popover neither closes it nor shares its Escape (`overlayNest.ts`). The
  `substitutes` check refuses each drawn by hand; a place the primitive cannot draw (a browser's page tabs, a commit
  graph's rows) says why with `allow(substitutes)`.
- **Agents work the controls, not the pixels.** `Picker`, `SegmentedControl`, `Modal` (with `ConfirmDialog`'s confirm
  and cancel) and `DisclosureRow` register with `useAgentControl` (`src/composables/agentControls.ts`): a kind, an element, what
  the control holds, its choices, and the actions an agent may take, each declaring what it takes (nothing, a flag or a
  choice). A dev build arms the record before mounting and serves it as the `editor_controls` and `editor_act` WebMCP
  tools (web's `shell/agentControlTools.ts`), so an agent changes a setting in one call through the component's own
  model rather than a snapshot and a click per step. Unarmed, as in production, registering is one comparison and keeps
  nothing. A control is named by its `aria-label`, its label or the title of the row it sits in, so a picker in a
  settings row needs no name of its own; a dialog offers its actions only while it is open. A new kit control with a
  value or a popup registers the same way.
- **Tones.** `src/lib/tone.ts` is the one tone vocabulary (`success`, `warning`, `danger`, `info`, `neutral`,
  `primary`) and the only file that spells a tone at a strength: `toneInk`, `toneDot`, `toneWash` (a glyph's disc),
  `toneTint(tone, "strong" | "soft")` (a tinted box's rim and fill), `tonePlate` (a count), `toneHover`, and
  `diffMark` for a diff's added, removed and changed marks. `<Notice>`, `<StatusBadge>`, the count badge and row tones
  draw from it; the `tones` check refuses a `bg-danger/10` written anywhere else. A tone writes in its ink
  (`text-danger`) but paints in its area roles (`semantic-colors.css`): `bg-danger-tint` under a glyph's disc, a tinted box
  or a hover, and `bg-danger-plate` with `text-plate-content` for a count or a loud tag. Light makes tints pastels and plates
  white-on-fill, because its inks sit near 50% lightness for reading and turn muddy as a wash. Dark answers both from
  its inks. `text-accent` is the accent as an ink (a tick, a selected glyph, a filling ring). It stays legible on
  paper, where the `primary-500` it replaced was 2.4:1. `<Button>` takes `tier` (`loud`,
  `accent`, `boring`, `quiet`) and `tone` rather than PrimeVue's `severity`/`text` (`src/components/primitives/button.ts`).
  **A row has two heights per tier, and its group picks one** (`row.ts`: `heightBare` for a one-line row,
  `heightDescribed` for a row with a description under its name; compact 48px / 64px, comfortable 56px / 72px, the
  dense rail 32px / 48px). Once any row of a `RowGroup` is described, every row in it stands at the described height,
  so a bare row beside described ones matches them and a list of bare rows stays tight. A row never states a height of
  its own. Text cannot raise it: a plain title keeps to one line and a plain description to one from `md` up (two on a
  phone), each ending in an ellipsis with the rest on hover; a `#title` or `#description` slot keeps to one line itself
  and puts anything longer in `#below`. Only a row that draws more than a row (a `#below` block, an open drawer, a
  control that takes a line of its own on a phone) is taller.
- **One section header.** `SectionHeader` is the label over a part of a view, sized by its tier (`row.ts`: a page's,
  or a rail's under `dense`), with `#info` beside the label and `#actions` at the line's end. `RowGroup` is it over the
  rows' card, `Section` is it over anything else (cards, a grid, a form), and `NavRail` draws it per group. None can
  carry a count, a caption or a fill, and the room under it is the tier's. A sentence a reader needs goes on the
  group's surface as a `RowNote`. `ui.sectionLabel()` is its look, called by nothing else in this repository. `RowGroup`'s `lead` slot holds something about the whole group that is none of its rows (the
  Pipelines board's failing-branch card), drawn between the label and the rows so it never reads as one more row. `ColorPicker size="sm"` fits a settings row. Its eight swatches (`SWATCHES` in `lib/themeColor.ts`) are earth pigments
  anchored on Ember, laid out stone first and then once around the wheel (clay, ember, ochre, moss, teal, slate, plum),
  each quieter the further its hue is from the warm stone around it, and `nearestSwatch` lands any stored colour on one of them.
  `DisclosureRow` uses `ui-row-open` for one quiet surface behind its header and details, and nothing else wears it:
  an expanding row is a `DisclosureRow`. `ui-row-select-on` is reserved for selection, the icon rail's current tile
  included (with `ui-row-select-horizontal`). The translucent `--ui-row-open-wash` token uses
  the theme's text color at 3%, preserving the enclosing surface and its texture rather than painting over them.
- **Elevation is light, not lines; a picked thing stands on the plate** (2026-12-03, softened 2026-12-17, every look). A raised surface (a card, a
  menu, a dialog, the composer, a filled button, the pill that is on) catches a lit lip along its top edge, is set off
  by a hairline of light rather than a drawn rule, and casts a soft, wide drop in the room's tint. Every pick (a row, a
  rail tile, an on chip, a segmented pill, an on glyph button) stands on one neutral plate lifted by a soft shade, its
  glyph in the accent and its title a little heavier; pointing (hover, press, the keyboard's cursor) is a wash and adds
  nothing to a pick (utilities.css, "ONE WAY TO SAY"). The plate wore an accent hatch and an accent hairline until
  2026-12-16, which read as heavy. A picked session card keeps the hairline over a faint wash of the accent and wears
  no hatch, which read as noise across a card's whole face (web `src/styles.css`). A field is a soft well whose focus is the rim in the accent with
  a halo outside it. The sandbox switcher's tile is a neutral plate, since a logo brings its own colours. A card
  (`.ui-card`) and a section's card of rows (`<RowGroup>`) take their light from the room, one source at the window's
  top left and fixed to the window, rather than a face sized to the card, which lit a tall card's first row above the
  rows under it (2026-12-04). The web app's page casts a soft shade onto the rail it lies on, edged by a hairline of
  light. These are tokens in `src/styles/semantic-colors.css` (`--ui-lip`, `--ui-edge`, `--ui-edge-line`,
  `--ui-drop-sm`/`--ui-drop`/`--ui-drop-lg`, `--ui-face`, `--ui-room-light`, `--ui-card-shadow`, `--ui-rail-cast`,
  `--ui-well-shadow`, `--ui-plate`, `--ui-plate-shadow`),
  answered per scheme and re-answered by each skin in its own light. A surface reads them; it never spells a shadow
  of its own.
- **What floats is glass** (2026-12-21, every look). A menu, a picker, a popover, a context menu, a dialog, a tooltip
  and a phone's sheet keep their own fill, thinned, over the page blurred past reading, so what lies under one shows as
  colour and light and never as words (`src/styles/glass.css`; how much stays is `--ui-glass-density`,
  `--ui-glass-dialog-density` and `--ui-glass-tip-density`, the blur `--ui-glass-blur`). A surface in the page's flow
  stays opaque: on the plain canvas glass reads as the same paper. A glass surface must not sit inside an element with a
  filter, a mask, a clip-path, a blur of its own or an opacity under 1, including an animation that holds its last
  frame: that element becomes the blur's whole world and the page shows through sharp. So the dialog's scrim blurs from
  a layer under the dialog, and the overlays' fade-in fills backwards only. Asking the system for less transparency
  makes every one opaque again.
- **One signal colour.** Each look has one colour for emphasis, and it is the accent ramp (`primary-*`, `text-accent`,
  `primary-fill`). That colour marks where you are (the current nav row's and rail tile's glyph on its plate, the
  active tab's underline, the current outline entry), what is picked or on (a check, a picked row, an on chip or toggle, a
  ticked box, the effort rungs), where focus is, and the primary action (Send). Light and Dark use orange, the same
  for everyone: there is no personal accent (removed 2026-11-24) and no per-sandbox colour (removed 2026-12-04; a
  sandbox is told apart by its logo). Sanctum replaces the whole accent ramp with its gold (`skins/sanctum.css`), so a
  component that names `primary-500` is gold there without a rule of its own. The site and the entry screens use the
  same gold. Ember, the site's orange, is decoration in those looks (the wordmark, the lotus, the full stop, a
  figure's glow, the warmth a site link takes under the pointer). It never marks a state. Status meanings get the status colours (`success`, `warning`, `danger`, `info`), never the
  accent. The mark carries the state: the plate under a row or tile with its glyph in the accent, the 1px hairline on a card, 2px for a tab, 1px for
  an outline entry. The label next to it can
  get brighter, but it never changes hue. A new emphasis uses the accent ramp. Don't add a second colour for it, and
  don't write a skin rule for one component.
- **Motion.** One module, `src/motion/` (`@intentic/ui/motion`), with its stylesheet `src/styles/motion.css`.
  `useMotion` writes `data-motion="reduced"` on `<html>` when the OS asks for less motion; the app has no setting of
  its own over it. Under that attribute every duration token is
  0ms and every transition stops, so a component never checks reduced motion itself. Moves played from script ask
  `lessMotion()`: the tray fold and the column FLIP (`fold.ts`) and the row reveal (`reveal.ts`, `useRowReveal`),
  which plays a list's `[data-reveal]` rows in reading order when it shows, and `dismissRows`, which plays rows out in
  the same order, quicker, before a press removes them (the chat rail's Clear). Looping glyphs take their pace from
  `loops.ts`. The CSS recipes are `ui-grow-x`, `ui-grow-y` and `ui-grow-wipe` (a figure growing from its
  baseline; `Meter`, `BarChart` and the hours meter opt in with `grow`) and `ui-enter` (the workspace arriving).
  Gestures share `swipe.ts`: which way a touch is going, how fast it was going when it let go, how far a drag past an
  end stretches, and whether a release commits. What a release does next is a spring from `spring.ts`, solved once and
  played by the compositor as a `linear()` easing, so the release's speed carries into the motion with no per-frame
  script.
  Motion is for the few views where it shows something: the board and the chat's lanes, the usage charts, the
  sandbox's disk breakdown and the hours on Billing, the workspace.
- **Icons.** Every glyph is a native SVG drawing in `src/icons/`. The [patches](patches) route PrimeVue, Mermaid and
  Monaco icons to them, and a suite in web keeps third-party icon packages out of the lockfile.
  Attention and warnings use `exclamation-circle`; legacy `exclamation-triangle` and `exclamation` names resolve
  to that same drawing. Attention badges use the glyph itself as their circular plate. Use `check` for a completed
  action or selection, `check-circle` for a completed status, and `times` for closing or dismissing, not for errors.
- **Glyphs beside words** (2026-12-17). A glyph that labels words has its middle on the middle of their capitals,
  placed from the baseline the letters are painted on, never from a box's centre (`.ui-icon` in
  `src/styles/utilities.css`). Chromium and WebKit round a face's ascent and descent to whole pixels and floor the
  half-leading, so at the 110% base the letters sit up to 1.2px above the middle of their own line, by a different
  amount at each size and text-size rung, and a glyph centred on the line (`flex items-center`) sits that much low.
  So:
  - a glyph among words in a line (inline) is lifted from their baseline by half their cap height;
  - a glyph in a **baseline row** (`flex items-baseline`) is set from the row's baseline by the same rule, which also
    lines it up with the first line of words that wrap. A baseline row puts its line at its top, so it is content-sized
    and its holder centres it. A box that keeps a height of its own (a 28px tab, a 36px tap target) stays
    `items-center` and holds one `<span class="flex items-baseline">` around its glyphs and words. `<Button>` does this
    for a label of glyphs and words (a `<span>` of words counts), and for a `label` prop beside an `#icon` glyph or
    the spinner; `SegmentedControl` sets every pill's content as one; a `ui.chip()` of a glyph and words lays its
    height as padding around one baseline line, so its size is unchanged;
  - a glyph in a centred row is centred on the row's box: right for a glyph with no words (an icon button), about a
    pixel low beside words.

  Never place a glyph by a typed offset (`mt-px`, `translate-y-px`, `align-[-0.1em]`), and never start an
  `inline-flex` box with a glyph where it sits on a line of words: the box takes its baseline from its first item, a
  glyph has none, and the box rides the line by the glyph's bottom edge (a pill with a glyph stood 5px taller than one
  without, its label 2px above the "Next" beside it). `mark-alignment` refuses both in a template, and
  `pnpm -C _tools/e2e e2e:alignment --origin=<demo>` measures what renders.
- **Markdown.** `renderMarkdown` turns untrusted markdown into sanitized HTML with Shiki-coloured code blocks. Each
  surface adds its own pass through the `decorate` hook, such as the editor's file links. A page that calls
  `highlightInWorker()` (the editor does) colours code in a worker (`highlightWorker.ts`), one block at a time, with
  the page's own thread as the fallback. `src/markdown/` also holds
  the editing half (blocks, edits, undo history) every markdown-writing surface shares. The `./markdown` export
  holds no `.vue` files and no import-time DOM access, so node tests can load it.
- **Figures.** A fenced block in `dag`, `bars` or `stats` carries JSON, and a `mermaid` block carries Mermaid
  source. `MarkdownFigure.vue` draws each one with the kit's own charts and palette. A fence that does not parse
  renders as an ordinary code block. `MarkdownParts.vue` draws a rendered document's prose runs and figures in order,
  inside whatever `.md-prose` box the caller owns: `Markdown.vue` and chat's answer, plan and document cards all use it.
- **Messages in place of content.** `Notice` is the one message box, a quiet card whose glyph alone wears the tone (four sizes, an `#actions` slot for the
  view's own buttons). `EmptyState` is the centred block a pane or page shows instead of its content: nothing yet, a
  read that failed, a wait. Both are on the design kit page.
- **Dialogs.** `Modal` is the one dialog, and `ConfirmDialog` and `InfoDialog` are built on it. Every dialog follows
  one layout: a title (`header`), then a `description` under it saying what the dialog is for or what its action
  will do, then the body, then a `#footer` of answers. The footer reads left to right: Cancel (`tier="quiet"`), any
  second answer, and the commit last. Footer buttons take the default size. A link or a hint that isn't an answer
  goes first in the footer, with `mr-auto`. `#icon` puts a mark before the title. A confirm puts its question in
  `header` and the consequence in `description`, and leaves the body for the list it acts on.
  A dialog is already a card, so nothing inside it draws another one. `Modal`, `Card`, a group's own card and the
  overlays tell their contents they sit on a surface (`overlays/surfaceGround.ts`; `SurfaceGround` for a box a view
  draws itself). A `RowGroup` there draws its rows and their hairlines with no surface, its rows start where the
  surface's text does, and a `Card` draws no box. Group things inside a dialog with space, a section label
  or a rule. A status message is a `Notice` (`success` is one of its tones), and a choice is a row with a hover wash,
  not a bordered tile.
  `src/styles/dialog.css` draws the rest. It dims and slightly blurs the page behind the dialog, so the page stays
  recognisable. The dialog itself is the lightest surface in dark mode and Sanctum. A rule appears at the body's top
  or bottom edge once there is content scrolled past it. On a phone the dialog is a sheet along the bottom edge, and
  the back gesture closes it. _2026-10-12: dialogs used to run on PrimeVue's own Aura colours. That meant pure white
  on warm paper in light mode, the same fill as the cards behind them in dark mode, and a near-black box in Sanctum.
  A focus ring also landed on × every time a dialog opened._
- **Lazy chunks.** Every dynamic import in the editor goes through `loadChunk` (`@intentic/ui/chunk`). A chunk a
  redeploy removed reloads the page once onto where the reader is. That page's reload stays spent for five minutes,
  whatever else loads meanwhile, so a chunk that is still missing afterwards fails visibly instead of looping.
  `installChunkRecovery` catches the preload failures Vite reports for imports nobody wrapped.
- **Reloads the app starts.** Every one goes through `noteReload` (`@intentic/ui/reload-reason`), which leaves the
  reason for the next load and answers whether the reload may go ahead. A reload nobody pressed for (a dead chunk, a
  self-heal, the desktop opener's fallback) is refused after three in a minute in the same tab, and the caller's own
  failure shows instead. A reload the reader pressed for is never refused. `pageLeaving` says whether the page is on
  its way out, so that a request the page cut while leaving is not reported as the sandbox going away.
- **Loading placeholders.** A region that is not here yet is drawn by `<Await :of="loaded" imprint="name">`
  (`src/components/feedback/Await.vue`) from its read's `Loaded` (`@intentic/extension-api`: waiting, ready, failed or
  idle), and by nothing else. It draws nothing for a fast answer, then the region exactly as it last looked in this
  sandbox (its `#fallback` until it has been seen once), then the answer. It takes that look only from the answer on
  screen once the reads inside it have answered, and remembers an answer that shows nothing as nothing. It holds the
  look while reads made inside the region as it first draws are still out (for 2.5 s at most); a region with no look
  remembered yet holds nothing, so the regions inside draw their own placeholders, and a look that comes in from disk
  after the region has drawn does not cover it again. It says a wait that has run past five seconds with a way to ask
  again, except a read held until the sandbox answers (`held`), whose wait the shell already names and times: there it
  keeps its place and says nothing, and its own wait starts when it is asked. It says a failure in words.
  _2026-12-03: every section of Settings opened on a sleeping sandbox ticked "Still loading · Try again" beside the
  shell's "Starting…", and a section whose look arrived a moment after its code drew, went under its skeleton, then
  drew again._ A region that has drawn waits again only when it is about something else: a new
  `imprint` with a new answer. A new name alone (a hub's route view, remembered per path, moving to another section)
  only changes what its look is remembered under, so the hub's rail and title stay while the section waits in its own
  body. _2026-10-20: re-holding there drew the whole hub outline over the mounted hub on every move to a section not yet
  seen._ Every daemon read (`useSandboxQuery`, `api.sandbox.query`, an extension's own
  `useQuery`) joins the region it is read in, and the route, hub-section and extension-view hosts are `<Await>`s, so a
  view's first load is covered without the view asking. The editor's `viewWait.guard.test.ts` refuses a view that wires
  the parts below itself. _2026-10-20: each view used to wire them with a loading flag of its own. Every one it got
  wrong was a skeleton for ever, no skeleton, or another view's, fixed one view at a time while the next view broke._
  Inside it, `v-skeleton-source="name"` on the content takes its imprint once it has settled (`src/lib/skeleton/skeletonImprint.ts`):
  the same elements, classes and page width (`data-width`), each line of text a bar as wide as that line was, and each icon, picture, field and
  button a block of its measured size. No words are kept. `<SkeletonSnapshot of="name">` draws that imprint, and
  draws its slot (the region's `#fallback`, usually `SkeletonRows`) until one exists. Badges and painted marks with
  nothing in them (a status dot, a meter's fill) become neutral blocks, so a stale colour never reads as current. An
  SVG bigger than an icon (a graph's edges, a chart) keeps its space and draws nothing, and inline transforms are kept,
  since they are where a graph's nodes and a virtual list's rows sit. The imprint is taken again whenever the source
  resizes or its content changes, once it has been quiet for half a second. A source may be a `display: contents`
  wrapper, so a run of grid items is imprinted while a live item beside them stays live. The store
  (`src/lib/skeleton/skeletonStore.ts`) is memory, read synchronously so the first frame already has the imprint, and is
  keyed by a scope the app supplies. The editor's scope is the active sandbox, and its persistence is IndexedDB
  (`_editor/web/src/lib/skeletonPersistence.ts`). A scope that has never drawn a view draws the newest look any other
  scope has of it while it waits (the store's `lends`): a view's own name, or a page's (`route:`, `hub:`, `ext:`, the
  sandbox's path segment taken out), never one item's (a diff, a conversation's turns), and never a look of nothing.
  So a sandbox opened for the first time waits in the shape of pages the account has seen elsewhere, not the fallback. _2026-10-04: fixed placeholder counts ("three rows") were
  replaced by imprints, because a list of twelve drawn as three jumps the page when it lands. A per-view count kept
  from the data was rejected: it gets the number of rows right but not their widths, wrapping or controls._
  The `#fallback` is what people see most, more often than the imprint: on every first visit to a view, in every new
  sandbox, and on every cold read after a deploy, which drops the query cache but keeps the imprints. A view that has
  been seen once usually paints from the query cache and shows no placeholder at all. A fallback follows these rules:
  - Everything the region draws whatever the answer says is drawn for real, outside the `<Await>` or ahead of the part
    that needs the data: titles with fixed words, tabs, toolbars, filter fields, buttons with fixed labels, explanatory
    sentences. Where such chrome carries a count from the data, only the count is a bar. The same holds for the wait
    on a section's code: a hub section with such a frame (Access's and Extensions' tabs) is imported by its hub as it
    is, and lazy-loads its tabs' bodies instead (`_editor/web/src/workbench/hub/lazySection.ts`), each naming as its
    outline the component its own first read draws. _2026-12-15: both drew the generic outline of row cards, with
    no tabs, in place of a tab strip over people cards and a tile catalogue._
  - What depends on the answer is drawn with the containers and components the answer uses: rows as `SkeletonRows`
    inside the same `RowGroup`, with `lead`, `description` and `control` matching the slots the real rows fill;
    cards in the same card classes and grid; sections under their real headers. A chart or meter is a block of its
    real height.
  - It promises the shape a typical answer has (its sections, whether rows carry descriptions and controls) and the
    shortest list worth promising.
  - It adds no level of DOM the answer does not have, and nothing that watches or times anything.
  - Every `<Await>` that guards a region has an `imprint`, so the second wait draws the region as it last looked. One
    without a name draws its fallback on every wait.

  `_tools/e2e/skeletons/fidelity.mts` checks these against the demo. It holds the reads or the code a surface waits on,
  finds every placeholder on screen in an empty browser, and scores each one against the content that replaces it.
- **Workers.** `createWorkerCall` and `serveWorkerCall` (`@intentic/ui/worker-call`, re-exported to extensions as
  `@intentic/extension-ui/worker`) are the two halves of one call a dedicated worker answers, with the page as the
  fallback when no worker runs or one dies. A caller whose work is sometimes cheap checks that first and runs it
  inline, as `tableDiffClient.ts` in the editor does.
- **Translations.** `@intentic/ui/i18n` is the only i18n import path. It registers the kit's own words and loads one
  chunk per language. `staticCopy()` lists every loaded message that renders as written and `copyTemplates()` every one
  whose only syntax is placeholders, which is how session replay tells the app's wording from workspace text
  (`_editor/web/src/app/replayText.ts`).
- **Tests and preview.** The kit's suites live in `_editor/web/src/design-system`. The editor's dev server shows
  every component variant at `/kit`.
- **Accessibility.** Named avatars expose one image label; idle avatars keep readable initials. Search controls have
  24px targets. Off switches have visible tracks and handles in all three looks, with contrast measured in the demo suite.
  Segmented controls use one tab stop and support Left/Right, Home and End to select and focus a tab.
  Modals move focus inside before their entrance animation finishes, retain the caller's chosen field,
  and return focus to the opener when dismissed. The demo accessibility suite exercises the modal on desktop and mobile.
- **Role marks.** Pass a role's stable ID and optional display name to `RoleFace`. The two built-in
  IDs draw a full stack and an empty layer in every language. A recognised specialty supplies its own
  silhouette, such as a pen nib for design or a compass for planning. Repository names and other
  unrecognised titles get a small isometric construction. All three interface sizes draw the same mark.

## Generating a role mark

Open `/kit#assistants` in the dev editor, enter a role name and use **Download SVG** to save the mark in
the current look. The ID defaults to the slug a new role would receive. Enter an existing role's ID to
reproduce its pigment and column heights after a rename. The sample roles load into the same controls.

[roleMark.ts](src/components/brand/roleMark.ts) generates paths on a 32-unit square. Each drawing has
a continuous body with a lit upper-left facet and a shaded facet. The renderer mixes the ID's pigment
with the skin's text colour. [roleSpecialty.ts](src/components/brand/roleSpecialty.ts) reads the most
specific job word from the name, so a UX Writer gets a quill and a UX Expert gets a nib.

Browser storage has one door, `@intentic/ui/storage` (`lib/browserStorage.ts`), for the kit and the editor alike:
reads and writes that never throw (site data off, a full quota), JSON read back through a schema so another build's
value reads as absent, and every key declared in its scope. No setting is the browser's: every preference
(`definePreference`, every key under `ui-`) and every `settingKey` or `settingKeys` family (a rail's last pick, a
board's folds) is the signed-in account's, kept in its partition and kept there across sign-out; only
`clearAccountStorage(id, { settings: true })`, for a deleted account, removes them. A `deviceKey` is a fact about the
browser that nobody chose (which account it points at, which link brought it) and outranks the `ui-` namespace. An
`accountKey`, `accountKeys` family or `sandboxKeys` family, and anything registered with `onAccountCleared`, goes
with `clearAccountStorage`.

A browser can be signed in to several accounts, so each account's keys sit in a partition of their own,
`intentic@<accountId>/<key>`. Callers read and write the same names as before. The partition a page opens is read from
the device key `intentic.signedInAs` on first use, `openAccountPartition` moves the browser to another account (and
adopts account keys no partition holds yet), `clearAccountStorage(id)` clears one account, `clearEveryAccountStorage`
all of them, and `sealAccountWrites` stops a page whose account has gone from writing any more account keys. The editor
decides when the account changes (`_editor/web/src/lib/accounts/accountBoundary.ts`).

## Layout

| Directory | Holds |
| --- | --- |
| `components/` | Components by role: primitives, layout, forms, rows, overlays, feedback, charts, markdown, brand, sandbox |
| `composables/` | Shared reactive state: theme, text size, device, drafts, list navigation, preferences, the shared clock, polling, resize gestures |
| `motion/` | Whether the interface moves, looping glyphs, folds, rows arriving and leaving, swipes and springs |
| `markdown/` | The markdown engine: render, figures, frontmatter, code blocks, block editing, history |
| `styles/` | Tokens, motion, colour scales, the PrimeVue skin; `opt-in/` for prose and the extension class surface |
| `icons/` | Native SVG glyph sets and file-type icons |
| `lib/` | Class recipes, formatting, paths, overlay placement, clipboard, browser storage, press handling |
| `i18n/` | vue-i18n setup and the kit's own strings per language |

## Key files

- [src/index.ts](src/index.ts) — the barrel apps import components and composables from.
- [src/plugin.ts](src/plugin.ts) — `installUi`, called once from an app's `main.ts`.
- [src/markdown/render.ts](src/markdown/render.ts) — the sanitizing renderer, its parts form and the streaming variant.
- [src/markdown/figures.ts](src/markdown/figures.ts) — figure fence kinds, their JSON shapes and `splitFigureSegments`.
- [src/styles/index.css](src/styles/index.css) — the whole stylesheet, in import order.
- [src/lib/ui.ts](src/lib/ui.ts) — the class recipes and their variants.
- [src/lib/tone.ts](src/lib/tone.ts) — the tone vocabulary and the only place a tone gets a strength.
- [src/components/primitives/button.ts](src/components/primitives/button.ts) — the `<Button>` tiers and how each maps onto PrimeVue.

## Commands

```sh
pnpm --filter @intentic/ui typecheck
pnpm --filter @intentic/web test   # runs the kit's suites
```
