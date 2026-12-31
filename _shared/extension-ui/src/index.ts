// The UI kit extensions render with: a curated slice of the app design system (@intentic/ui) plus the PrimeVue
// primitives extension views use. Host-provided at runtime, mapped into the import map so third-party and in-repo
// bundles share the same component instances.

// Documents `<Row>`/`<RowGroup>`/`<SplitView>` together, here rather than by name: extensionUiNames.test.ts parses
// this block for names and would misread an attached comment as one.
export {
    // `useAgentRunPick` takes `api.models` as an argument, so the kit itself stays free of the extension API.
    AgentRunButton,
    type AgentRunAllowance,
    type AgentRunAttempt,
    type AgentRunBooking,
    type AgentRunChoice,
    type AgentRunPicker,
    type ModelPicking,
    useAgentRunPick,
    // Use over PrimeVue's Popover in a popped-out panel: Popover measures against the opener's window and can open
    // off-screen, unclosable.
    AnchoredOverlay,
    Avatar,
    // A click handler returning a promise auto-locks the button and shows a wait state; `vAction` is the same for a
    // raw `<button v-action="run">`, imported explicitly since an unresolved directive silently does nothing.
    Button,
    vAction,
    BarChart,
    BottomSheet,
    // Renders a platform's brand; falls back to a monogram when no connector for it is installed.
    BrandMark,
    Card,
    // Use over raw `navigator.clipboard`: in a popped-out panel it belongs to the unfocused opener, so a direct write
    // rejects.
    clipboardOf,
    // A row that is both a link and a control: modifier clicks (Ctrl/⌘/Shift/Alt) fall through to the browser, a plain
    // click acts.
    browserOwnsClick,
    appLink,
    // Opens a freshly minted preview hostname in a tab once it is ready.
    openForwardedPort,
    // `ChangeStatusMark` is fixed-width, so a column of paths stays aligned whatever status letter lands in it.
    ChangeStatusMark,
    type ChangeStatus,
    // The kit's recipes: a variant is chosen by name (`ui.iconButton({ size: "lg", tone: "danger" })`), never by
    // overriding the recipe's own classes.
    ui,
    type IconButtonVariants,
    type TextButtonVariants,
    type InputVariants,
    type ChipVariants,
    type SectionLabelVariants,
    type ButtonTier,
    type ButtonTone,
    Code,
    // The editable counterpart to `Code`: syntax-coloured text with a caret in it.
    CodeField,
    ConfirmDialog,
    ContextMenu,
    // A row's own presses: icon buttons with a pointer, folded behind one ⋯ into a sheet on a phone. `ActionSheet` is
    // that sheet on its own, the touch twin of `ContextMenu`.
    OverflowActions,
    ActionSheet,
    type ActionItem,
    CopyButton,
    // A lone URL to read, copy or open; `editable` turns the same box into an address bar.
    AddressField,
    // One of the sandbox's addresses as its owner reads it, on their own domain when it has one; for a link of your own,
    // as `AddressField` does for the one it shows.
    shownAddress,
    // A sandbox known by its address alone, as something recorded it: its logo, with its name on a hover, and a plain glyph
    // for one the reader does not know. `sandboxFaceOf` is its name and logo for words of your own, undefined for such a one;
    // read it inside a render or a computed, since the account's list may land after your view.
    SandboxMark,
    sandboxFaceOf,
    type SandboxFace,
    StatusTally,
    type TallyItem,
    DagEditor,
    DagGraph,
    type DagEdge,
    type DagNode,
    DiffStat,
    // An expandable row; don't reuse `(i)` as its toggle glyph, `<InfoHint>` already uses `(i)` for a hover card.
    DisclosureRow,
    FilterBar,
    Icon,
    type IconName,
    ImageView,
    // For explaining, not confirming, or laying out label→value facts; keeps the value column aligned across rows.
    InfoDialog,
    InfoHint,
    InfoTable,
    // The app's one rename: the name in place with its pencil, the field in the same box, and its failure; never a
    // field of an extension's own beside the name.
    InlineRename,
    // What a file is by its name (category, label, whether it is ever text), the table the shell's own surfaces read.
    type FileFormat,
    formatOf,
    Markdown,
    // An editable markdown document (author-facing), unlike `Markdown`'s read-only render.
    MarkdownDocument,
    MarkdownFigure,
    // For a dialog that is neither a confirm nor an explainer; clamps width to the viewport, unlike a raw PrimeVue
    // Dialog.
    Modal,
    type NavGroup,
    NavRail,
    // `NoteEditor` is the chrome, `useNoteDraft` the lifecycle, kept separate since a note's look past the frame
    // differs by pane.
    NoteEditor,
    type NoteDraft,
    type NoteDraftOptions,
    useNoteDraft,
    // A keyed store of drafts that must outlive the pane showing them; deleting a key (`undefined`) is what a picker's
    // "Unsaved" reads.
    useKeyedDraft,
    // `NoticeStack` holds failures from several async actions; `Notice` is the single one, for the common one-at-a-time
    // case.
    type NoticeModel,
    type NoticeTone,
    type NoticeAction,
    Notice,
    NoticeStack,
    Page,
    PageAction,
    PageHeader,
    // For a screen that is a bar of its own (its name and its way out in one row): the bar the phone app draws over a page
    // goes while it stands.
    useOwnPageBar,
    // Deprecated: RoleFace, under its name before personas were renamed roles (names.mjs).
    PersonaFace,
    ScrollFrame,
    // Also reachable via `Picker`'s `face` option: hand it a role and the picker draws it.
    RoleFace,
    type RoleLike,
    Picker,
    ProjectChip,
    type PickerGroup,
    type PickerOption,
    type PickerOptions,
    ProgressRing,
    // The same share as a bar, in the accent or a state's tone.
    Meter,
    // How a view scopes what it shows to one repository: in <SplitView>'s #actions after <ProjectChip>, bound to the
    // URL's `?repo=` through `api.route`, left out when the host bound the view to a repository. Never a rail column.
    RepoPicker,
    type RepoPickerAll,
    // Deprecated (2026-10-15): the repository column `RepoPicker` replaced. It left the kit on 2026-10-12 with no
    // version moving, and every extension still importing it stopped loading, so it is back for them alone; removable
    // from extension API 3.0.0 (`extensionUiDeprecated` in names.mjs).
    RepoRail,
    type RepoRailAll,
    type RepoRailGroup,
    type RepoRailRow,
    // Prose typeset as a document (`ProseField`) and a pane the reader can resize (`ResizeSeam`).
    ProseField,
    ResizeSeam,
    // Use over `AnchoredOverlay` for a menu: anchored on desktop, a thumb-reachable sheet on a phone, one open flag.
    ResponsiveOverlay,
    Row,
    // A list is a <RowGroup>: the one section header over the rows' card, on which <RowNote> says what is none of its
    // rows. A label over things that are not rows is a <Section>; the header alone (a panel's title) is
    // <SectionHeader>. None of them can carry a count, a caption or a fill, and their spacing is the tier's.
    RowGroup,
    RowNote,
    Section,
    SectionHeader,
    SearchBar,
    SegmentedControl,
    // One answer of a few where each needs its line of meaning; short words that say it all are a `SegmentedControl`.
    ChoiceRows,
    // A day off a month's grid and a typed time of day with its list: never the browser's own date and time popups.
    DatePicker,
    TimeField,
    // Both together, one moment on the reader's own clock; `localInputOf` and `instantOf` below turn its text into an
    // instant and back.
    MomentField,
    seriesColor,
    sinceOf,
    // Deprecated (2026-10-20) with SkeletonSnapshot and vSkeletonSource: <Await> holds all three.
    useLoadingReveal,
    // Renders real `<Row>`s rather than divs, so its height matches what replaces it and the page doesn't jump.
    SkeletonRows,
    // A region's wait: `<Await :of="query.loaded" imprint="ext-id.list">`, where `loaded` is what `api.sandbox.query`
    // returns. Nothing for a moment, then the region as it last looked in this sandbox (its `#fallback` until seen once),
    // the answer in the default slot, or the failure in words. Prefix the name with the extension's id, since every
    // extension's imprints share the sandbox's store. A view's first wait is its host's: every read joins it.
    Await,
    // Deprecated (2026-10-20): <Await>'s insides, kept so extensions built against them still link.
    SkeletonSnapshot,
    vSkeletonSource,
    // A side view's own tools (`api.sideViews`), in the side panel's one bar beside its tab; never a bar of its own under it.
    SideBarTools,
    SplitView,
    StatStrip,
    StatusBadge,
    // A state as its mark and its word, outside a badge. The mark alone is `ui.dot({ tone })`.
    StandsAs,
    type StatusVariant,
    StepSection,
    // A hairline with a word in it ("or" between two ways); and what a file is dropped on.
    Divider,
    DropZone,
    timeWindows,
    type TimeWindow,
    timeWindowWords,
    // Whether the enclosing `<SplitView>` has folded to compact; outside a split it falls back to device width.
    useCompact,
    useDevice,
    // Arrow/Home/End/Enter navigation over a list, with wrap-around and scroll-into-view handled.
    useListNavigation,
    // A ticking clock (`useNow`) and a busy/error flag for one mutation at a time (`useAsyncAction`).
    useNow,
    // Drops an answer a newer request has superseded: `const current = begin(); …; if (!current()) return;`.
    useLatest,
    // The thrown thing's message, or a fallback when it has none.
    messageOr,
    // Deprecated (2026-10-06): the old name of `messageOr`, kept so extensions built against it still link; removable
    // from extension API 3.0.0 (`extensionUiDeprecated` in names.mjs).
    messageOr as errorMessage,
    noticeFrom,
    noticeOf,
    useAsyncAction,
    // Whether the element itself is narrow, not the window; views render into a resizable pane.
    useNarrow,
    // Remembers a rail's last pick across reopening a tile, which otherwise opens at the view's bare address.
    useRailMemory,
    // A ref still what its reader left it at when they come back to the view: a filter for the working day, a place over a
    // weekend, a look for good (`Keep`). For what the view does not say in its address, which the shell brings back itself.
    type Keep,
    useRemembered,
    // What is typed into a form and not saved, there again when its writer comes back. Never a password, a key or a token:
    // a form holding one draws <LeaveAsk :when> inside it, which asks before the page or the dialog is left.
    type KeptForm,
    LeaveAsk,
    leftOpen,
    useKeptForm,
    // One long text edited over the saved one: follows a change made elsewhere until it is typed in, and is kept as a form is.
    useTrimmedDraft,
    // Resets the page scrollport to top when a rail selection changes; the other half of `scroll="page"`.
    useScrollReset,
    // Height the next pinned element must clear, for a page-scrolling view stacking pinned bars.
    type StickyTop,
    useStickyTop,
    useTheme,
} from "@intentic/ui";
// Also reachable as `@intentic/extension-ui/format`, without the components attached.
export {
    formatBytes,
    formatClock,
    formatCompact,
    formatCount,
    formatDate,
    formatDateLong,
    formatDateTime,
    formatDayMonth,
    formatDayMonthTime,
    formatDuration,
    formatElapsed,
    formatMoney,
    formatPercent,
    formatTime,
    formatTimestamp,
    formatTokens,
    formatWeekdayTime,
    formatWhen,
    freshness,
    instantOf,
    localInputOf,
    timeAgo,
} from "./format.js";
// Also reachable as `@intentic/extension-ui/tone`: the one tone vocabulary (ink, dot, wash, tint, plate, hover, and a
// diff's three marks), so an extension's "danger" is the shell's; and how a fix stance (the contract's `fixStance`) is
// drawn and said, so a chip beside a failed row wears the icon, tint and words of the same state on the shell's surfaces.
export {
    type DiffMark,
    diffMark,
    type FixStanceLook,
    fixStanceLook,
    fixStanceWords,
    type Signal,
    type TintWeight,
    type Tone,
    toneDot,
    toneFill,
    toneHover,
    toneInk,
    tonePlate,
    toneRim,
    toneTint,
    toneWash,
} from "./tone.js";
// Also reachable as `@intentic/extension-ui/diff`: the edit scripts a viewer marks two versions of a file with.
export { diffSequence, pairEdits, similarity, wordDiff } from "./diff.js";
// Also reachable as `@intentic/extension-ui/worker`: work moved off the page, with the page as its fallback.
export { createWorkerCall, serveWorkerCall, WorkerCallError } from "./worker.js";
// The extension's own words. `extensionT(id)` is the translator for the catalog the host mounted from the module's
// `messages` export; `activeLocale` is the language on screen, for a contribution that formats something itself.
// The `Locale` type comes off `@intentic/extension-ui/i18n`, not from here: this file's re-exports become runtime
// bindings on the host bridge, and a type has none.
// `extensionI18n` is the one-call form of the same translator. `registerExtensionMessages` stays off: mounting a
// catalog is the host's job, and on the bridge it would let one extension overwrite another's words.
export { activeLocale, extensionI18n, extensionT } from "./i18n.js";
// Types only, so an extension can build a figure straight from facts it holds instead of round-tripping through
// markdown. The parser and document splitter stay in `<Markdown>`, not here.
export type {
    BarsFigure,
    BarsFigureItem,
    DagFigure,
    DagFigureEdge,
    DagFigureNode,
    Figure,
    FigureAccent,
    MermaidFigure,
    StatsFigure,
    StatsFigureItem,
} from "@intentic/ui/markdown";
// Raw PrimeVue primitives kept deliberately few: prefer `Picker`/`ui.input()`/`Modal` over
// `Select`/`InputText`/`Dialog`.
// `Popover` stays only where `AnchoredOverlay`/`ResponsiveOverlay` don't yet cover a menu shape.
export type { MenuItem } from "primevue/menuitem";
// PrimeVue's names and look, the kit's own components: a list draws one a row, and a phone's back closes a popover.
export { Checkbox, Popover, ToggleSwitch } from "@intentic/ui";
