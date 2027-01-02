import { defineAsyncComponent } from "vue";
import type DagEditorView from "./components/charts/DagEditor.vue";
import type DagGraphView from "./components/charts/DagGraph.vue";
import { loadChunk } from "./lib/loadChunk.js";
export { clipboardOf, COPIED_MS, type Copied, readClipboard, useCopied, writeClipboard } from "./lib/clipboard.js";
// `browserOwnsClick` is the check a navigational row/tile/menu item runs before also doing app work on a click;
// `appLink` applies the matching anchor attributes for surfaces with no router.
export { appLink, browserOwnsClick } from "./lib/link.js";
export { provideShownAddress, shownAddress } from "./lib/address/shownAddress.js";
export { provideSandboxFaces, type SandboxFace, sandboxFaceOf } from "./lib/address/sandboxFace.js";
export { provideAddressShare, type SharedAddress, useAddressShare } from "./lib/address/shareAddress.js";
export { provideTabHandOff, tabHandOff } from "./lib/address/heldTab.js";
// Waiting for a freshly minted preview hostname, and the tab-opening dance for a forwarded port.
export {
    openForwardedPort,
    parseLoopbackLink,
    type PreviewProbe,
    type ProbeOptions,
    probePreview,
    probePreviewOnce,
} from "./lib/address/portPreview.js";
export {
    type ChipVariants,
    type DiscVariants,
    type DotVariants,
    type IconButtonVariants,
    type InputVariants,
    type MenuRowVariants,
    type Recipe,
    type RegionVariants,
    type SectionLabelVariants,
    type TextButtonVariants,
    type TokenVariants,
    ui,
} from "./lib/ui.js";
export {
    type DiffMark,
    diffMark,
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
} from "./lib/tone.js";
export { default as AgentRunButton } from "./components/sandbox/AgentRunButton.vue";
export { provideAgentRunFace } from "./components/sandbox/agentRunFace.js";
export {
    type AgentRunAllowance,
    type AgentRunAttempt,
    type AgentRunBooking,
    type AgentRunChoice,
    type AgentRunPicker,
    type ModelPicking,
    NEW_CHAT_RUN,
    useAgentRunPick,
} from "./composables/useAgentRunPick.js";
export { type FixStanceLook, fixStanceLook, type FixStanceSpoken, fixStanceWords } from "./composables/fixStanceLook.js";
export { default as AnchoredOverlay } from "./components/overlays/AnchoredOverlay.vue";
export { default as CoachMark } from "./components/overlays/CoachMark.vue";
// The product's own mark: the lotus alone, or the lotus with the wordmark.
export { default as AppBrand } from "./components/brand/AppBrand.vue";
export { default as Avatar } from "./components/brand/Avatar.vue";
export { type Cross, placeAnchored, type Placement, type Side } from "./lib/anchorPlacement.js";
// What `v-tooltip` takes: a one- or two-word label, or a `Tip` card of headline, figures and key cap. `holdTooltips`
// quiets every hint but a panel's own while that panel is up.
export { holdTooltips, type Tip, type TipRow, type TipTone, type TipWay, type TooltipValue, tipOnHover, vTooltip } from "./lib/tooltip.js";
export { tipText } from "./lib/tipText.js";
export { default as BarChart } from "./components/charts/BarChart.vue";
export { default as LineChart } from "./components/charts/LineChart.vue";
export { figureNumber } from "./components/charts/figureNumber.js";
export { default as BottomSheet } from "./components/layout/BottomSheet.vue";
// A phone screen's one creating press, floating over its bottom-right corner.
export { default as FloatingAction } from "./components/layout/FloatingAction.vue";
// A form with a secret in it asks before it is left, by any way out: <LeaveAsk :when> inside the form; `mayLeave` is the
// router's question before a page goes. Everything else a form holds is kept instead (`useKeptForm`).
export { default as LeaveAsk } from "./components/overlays/LeaveAsk.vue";
export { leaveBackWith, leaveUnasked, mayLeave } from "./composables/leaveAsk.js";
export { type KeptForm, leftOpen, useKeptForm } from "./composables/useKeptForm.js";
// One long text edited over the saved one, for a surface with a Save of its own.
export { type TrimmedDraft, useDraft, useTrimmedDraft } from "./composables/useDraft.js";
// For the app's router: a pick that closes a sheet navigates only once the sheet's history entry is gone.
export { closeOverlays, overlayBackSettled, overlayEntries, useBackDismiss } from "./composables/useBackDismiss.js";
// <Avatar> for things rather than people: the logo, then glyph, then initials fallback ladder.
export { default as BrandMark } from "./components/brand/BrandMark.vue";
// PrimeVue's Button wrapped so a press whose handler returns a promise locks the button and shows a working state
// once the wait outlasts a beat. `v-action` gives hand-styled elements the same behaviour.
export { default as Button } from "./components/primitives/Button.vue";
// The switch and the tick box, drawn in PrimeVue's classes by the kit's own components: use these, never
// `primevue/toggleswitch` or `primevue/checkbox`, which cost ten times as much on every row that holds one.
export { default as Checkbox } from "./components/forms/Checkbox.vue";
export { default as ToggleSwitch } from "./components/forms/ToggleSwitch.vue";
export { type ButtonLook, type ButtonTier, type ButtonTone, primeLook } from "./components/primitives/button.js";
export { vAction } from "./lib/pressAction.js";
export { default as Card } from "./components/layout/Card.vue";
// Git's status letter and the +/- line-count badge for a changed file row, shipped together since they're always
// drawn together.
export { default as ChangeStatusMark } from "./components/feedback/ChangeStatusMark.vue";
export { type ChangeStatus } from "./components/feedback/changeStatus.js";
export { countBadgePlate, countBadgeText } from "./components/feedback/countBadge.js";
export { default as DiffStat } from "./components/charts/DiffStat.vue";
export { default as Code } from "./components/primitives/Code.vue";
// Editable counterpart to <Code>: same styling, with a caret.
export { default as CodeField } from "./components/forms/CodeField.vue";
// One answer of a few that changes how something behaves, each with a line of what it means; pills are for how a surface is shown.
export { default as ChoiceRows } from "./components/forms/ChoiceRows.vue";
export { CHOICE_MARK, type ChoiceRow } from "./components/forms/choiceRows.js";
export { default as ConfirmDialog } from "./components/overlays/ConfirmDialog.vue";
export { default as ContextMenu } from "./components/overlays/ContextMenu.vue";
// What belongs in a menu, and the three shapes that keep one short: verbs side by side, a list behind one row, groups.
// <MenuQuickStrip> draws the side-by-side verbs where they live inside a panel rather than a <ContextMenu>.
export { foldRows, menuGroups, menuPresses, QUICK_MOST, quickOf, quickRow } from "./components/overlays/menuModel.js";
export { default as MenuQuickStrip } from "./components/overlays/MenuQuickStrip.vue";
// A row's or card's own presses: icon buttons with a pointer, one ⋯ and a sheet of them on a phone. <ActionSheet> is
// that sheet on its own, the touch twin of <ContextMenu>.
export { default as OverflowActions } from "./components/overlays/OverflowActions.vue";
export { default as ActionSheet } from "./components/overlays/ActionSheet.vue";
export { type ActionItem } from "./components/overlays/actionItem.js";
export { default as CopyButton } from "./components/primitives/CopyButton.vue";
// One address on one line, editable (a browser's address bar) or read-only (a link to copy or open), in the same box.
export { default as AddressField } from "./components/forms/AddressField.vue";
export { type TallyItem, default as StatusTally } from "./components/charts/StatusTally.vue";
// THE TWO GRAPH COMPONENTS ARE FETCHED WHEN FIRST DRAWN. Each carries Vue Flow and dagre (~190 KB of JS), and exported
// eagerly from this barrel they rode into every startup of the app — the extension host republishes the whole kit —
// though a graph is drawn only on a workflow, pipeline or dependency view. Neither exposes anything through a template
// ref, so the async wrapper is a drop-in; `loadChunk` gives it the same stale-deploy recovery as a lazy route.
// `defineAsyncComponent` drops a generic component's signature, which would leave callers' events and slots untyped.
export const DagEditor =
    // SAFETY: the wrapper renders the component it loads with the props, events and slots it is given.
    defineAsyncComponent(() => loadChunk(() => import("./components/charts/DagEditor.vue"))) as typeof DagEditorView;
export const DagGraph =
    // SAFETY: the wrapper renders the component it loads with the props, events and slots it is given.
    defineAsyncComponent(() => loadChunk(() => import("./components/charts/DagGraph.vue"))) as typeof DagGraphView;
// <Row> plus the expand chevron, ARIA state, open tint and indented rail: the app's one expandable record row.
export { default as DisclosureRow } from "./components/rows/DisclosureRow.vue";
export { default as Divider } from "./components/layout/Divider.vue";
// Row's tier constants (padding, gaps, tones), plus `useRowDensity`: a tier is declared once on <RowGroup> and
// read by every row on that surface. Needed only for a row that can't be expressed as a <Row>.
export { ROW_BLOCK_PAD, ROW_TIERS, type RowTone, useRowDensity } from "./components/rows/row.js";
// Types only; the layout functions ship as `@intentic/ui/dag` so a plain unit test avoids this barrel's component
// graph. `layoutDag` is exported here too since callers need to know where the graph placed nodes.
export { type DagEdge, type DagNode, layoutDag } from "./components/charts/dagLayout.js";
// Free-text search, narrowing controls and a bare action row above a list.
export { default as FilterBar } from "./components/forms/FilterBar.vue";
// Grows a textarea to fit its content; for cases <ProseField>'s grid replica doesn't cover.
export { growTextarea } from "./lib/growTextarea.js";
export { default as Icon } from "./components/primitives/Icon.vue";
// Shared image viewer (zoom, pan, transparency checkerboard): the workspace file viewer, the SVG preview and both
// sides of a binary diff all use it.
export { default as ImageView } from "./components/primitives/ImageView.vue";
export { type ImageViewState } from "./components/primitives/imageView.js";
// The app's one rename: a name in place, with the field, the affordance and the failure state it takes. The state
// machine behind it is at `@intentic/ui/inline-rename`, for the surfaces that draw their own field (a tab strip, a
// card that must not open while it is being renamed) and must consult the edit.
export { default as InlineRename } from "./components/forms/InlineRename.vue";
// Where files carried over a pane will land, drawn over it, with words when the pane has room to say it.
export { default as DropZone } from "./components/feedback/DropZone.vue";
export { default as InfoDialog } from "./components/overlays/InfoDialog.vue";
export { default as Beacon } from "./components/feedback/Beacon.vue";
export { default as InfoHint } from "./components/feedback/InfoHint.vue";
export { default as InfoTable } from "./components/feedback/InfoTable.vue";
// Body of one device's sync detail (folders, localhost ports, watcher liveness); the desktop app and web Devices
// tab frame it differently.
export { default as DeviceDetail } from "./components/sandbox/DeviceDetail.vue";
// One environment of a machine: on a one-environment machine the Devices page's masthead (its mark, name, OS, agent
// build, state and agent verbs), and one row of a many-sided machine's Environments list. The web Devices view and the
// desktop app's Devices view draw the same row from their own facts, so the two pages cannot drift apart again.
export { default as DeviceEnvironmentRow } from "./components/sandbox/DeviceEnvironmentRow.vue";
// What a machine is: its OS as a mark in that OS's own colour, and its engine's size as one line.
export { distroMark, engineCapacity, type OsMark, osMarkOf } from "./components/sandbox/deviceMachine.js";
// Just the column of an agent's lines, under the row that names it.
export { default as DeviceAgentNotes } from "./components/sandbox/DeviceAgentNotes.vue";
export {
    type AgentAction,
    type AgentNote,
    type AgentPanel,
    // The panel's notes and its blocked reason as one column, for a surface drawing them outside the group.
    agentLines,
    // The wording both callers share: the badge's word for a reported loop, and the two errands it can carry.
    agentStateNote,
    agentProcessState,
    agentSkewNote,
    restartAgent,
} from "./components/sandbox/deviceAgent.js";
// Verbatim machine output pane under a working row; shared by the desktop app and web, which drive the same
// containers.
export { default as DeviceRunLog } from "./components/sandbox/DeviceRunLog.vue";
export {
    // The folded row's facts as glyphs with a count, and its one status glyph: what <DeviceDetail> draws on a closed line.
    groupChips,
    groupStatus,
    groupNeedsAttention,
    groupSummary,
    type DeviceFolderRow,
    type DevicePortRow,
    type DeviceSandboxGroup,
    type DeviceSandboxResources,
    type DeviceSandboxRow,
    // Why a folder's sync is not running, and whether Resume is the owner's to press; decides which way Pause points.
    folderHold,
    // Whether the device is off this sandbox's ports; decides which way a Stop/Start button points.
    mirroringOff,
    // Whether a pairing has a file-sync session at all; decides whether Pause syncing has anything to act on.
    syncSessionLive,
    // One sandbox's machine-resource share as a single line, for display outside the row.
    resourcesSummary,
    // Its memory and cores alone, for a line that says the rest elsewhere.
    capsSummary,
    // The view's own grouping, for a caller that needs to count sandboxes and attention flags before drawing.
    sandboxGroups,
    // Whether nothing named a sandbox, so a caller's own lead mark draws no initial of its raw id.
    isUntitled,
    // Whether a sandbox that runs elsewhere does nothing here any more: the leftovers a list or a picture folds away.
    idleHere,
    // Where a sandbox stands on its machine as a word and a tone: the card's status, and the plate's on a computer's picture.
    cardStatus,
    // A card's lines as parts, for a caller drawing one sandbox in its own frame (a computer's inspector): its files,
    // the ports that reached localhost, its version, which side keeps it, and why a port did not reach.
    type CardPart,
    filesLine,
    portsLine,
    versionLine,
    keeperLine,
    portHolder,
    portNote,
    folderConflicts,
    // The copy of a sandbox's conversations and settings: said only when the last one did not finish.
    stateCopyNews,
} from "./components/sandbox/deviceDetail.js";
// Runners among a machine's sandboxes: whether a row is one, and its "runner of <sandbox>" word.
export { isRunnerRow, runnerLine } from "./components/sandbox/deviceRunner.js";
// Sandbox Resources… dialog: memory/CPU caps, privileged mode, GPU, applied as a recreate onto the same image.
// Its arithmetic also ships DOM-free as `@intentic/ui/sandbox-resources`.
export { default as SandboxResourcesDialog } from "./components/sandbox/SandboxResourcesDialog.vue";
// The sandbox's switcher logo: picture, monogram, or server glyph, with no plate behind it.
export { default as SandboxLogo } from "./components/sandbox/SandboxLogo.vue";
// The same logo for a caller that holds only the sandbox's address: name and picture are looked up, a stranger's is a glyph.
export { default as SandboxMark } from "./components/sandbox/SandboxMark.vue";
// The Stylize logo's glyphs in the Glaze look, saved as an SVG data URL any logo surface draws, and read back from one.
export { LOGO_ICONS, type LogoStyle, logoSilhouette, logoStyleImage, readLogoStyle } from "./components/sandbox/logoStyle.js";
export { askFrom, type EngineFacts, type ResourcesForm, runningShape } from "./components/sandbox/sandboxResources.js";
// Verb row (buttons, order, labels, which one is destructive) for one sandbox's line; shared by the desktop
// manager and the web Devices tab.
// The open project as a chip with its way out; one control for every surface the project scope narrows.
export { default as ProjectChip } from "./components/sandbox/ProjectChip.vue";
export { default as SandboxVerbs } from "./components/sandbox/SandboxVerbs.vue";
export {
    menuVerbs,
    // One version a machine kept, as Roll back's own list offers it, and the question before going back to it.
    type RollbackChoice,
    rollbackToPrompt,
    type SandboxMenuVerb,
    type SandboxVerb,
    sandboxVerbPrompt,
    type SandboxVerbPrompt,
    VERB_LABEL,
} from "./components/sandbox/sandboxVerbs.js";
export { default as Markdown } from "./components/markdown/Markdown.vue";
// Editable markdown surface with the app's two save policies behind one status line. The underlying engine (a
// bare contenteditable) is not exported; use <NoteEditor> or build a frame around this.
export { default as MarkdownDocument } from "./components/markdown/MarkdownDocument.vue";
export { default as MarkdownFigure } from "./components/charts/MarkdownFigure.vue";
// A rendered document's prose runs and figures in order, for a surface that owns its own `.md-prose` box.
export { default as MarkdownParts } from "./components/markdown/MarkdownParts.vue";
// Renders a mermaid diagram from fence-body text in the app's tokens, for diagrams outside prose that shouldn't
// need wrapping in a markdown document.
export { default as MermaidDiagram } from "./components/charts/MermaidDiagram.vue";
// Centred modal wrapping PrimeVue's Dialog, with a named width and a viewport clamp built in. <ConfirmDialog> and
// <InfoDialog> build on it.
export { default as Modal } from "./components/overlays/Modal.vue";
// `v-middleclick` closes what was pressed (a tab, a pill, a card standing for an open thing); import it where it's
// used, since an unresolved directive silently does nothing.
export { vMiddleclick } from "./lib/middleClick.js";
// Index-column chrome (filter, pinned rows, grouped selection, footnote); the row itself stays the caller's.
export { default as NavRail } from "./components/layout/NavRail.vue";
export { type NavGroup } from "./components/layout/navRail.js";
// Read/curate one markdown note: action cluster, delete confirmation, error strip, built on <ScrollFrame>.
// `useNoteDraft` is its lifecycle.
export { default as NoteEditor } from "./components/forms/NoteEditor.vue";
export { type NoteDraft, type NoteDraftOptions, useNoteDraft } from "./composables/useNoteDraft.js";
// Draft map for unsaved note edits, held once rather than per view, for a pane that gets reused.
export { useKeyedDraft } from "./composables/useKeyedDraft.js";
// Notice: a written sentence, the raw cause, and at most one way out. NoticeStack ranks multiple notices by
// severity and collapses repeats.
export { default as Notice } from "./components/feedback/Notice.vue";
// The centred block a surface shows instead of its content (empty, failed, waiting), sized for a panel or a page.
export { default as EmptyState } from "./components/feedback/EmptyState.vue";
export { default as NoticeStack } from "./components/feedback/NoticeStack.vue";
export { type NoticeAction, type NoticeModel, type NoticeTone } from "./components/feedback/notice.js";
export { default as Page } from "./components/layout/Page.vue";
// The only button for <PageHeader #actions>: a named recipe that keeps Button's variant matrix out of callers.
export { default as PageAction } from "./components/layout/PageAction.vue";
export { default as PageHeader } from "./components/layout/PageHeader.vue";
// Escape hatch for a full-screen view; <PageHeader> consumes it, the mobile shell (in the web app) provides it.
export {
    type PageBack,
    type PageBar,
    providePageBack,
    providePageBar,
    useOwnPageBar,
    usePageBack,
    usePageBar,
} from "./components/layout/pageBack.js";
export { default as RoleFace } from "./components/brand/RoleFace.vue";
// RoleFace under its name before personas were renamed roles, for extensions built against it.
export { default as PersonaFace } from "./components/brand/RoleFace.vue";
export { roleMark } from "./components/brand/roleMark.js";
export { FACE_SIZES, type RoleLike } from "./components/brand/roleFace.js";
// Bordered surface: own header, own interrupting strips, one scrolling body (the min-h-0/overflow-hidden
// contract). Named for the contract, not the shape; avoids the ambiguous `Panel` name used elsewhere in the app.
export { default as ScrollFrame } from "./components/layout/ScrollFrame.vue";
export { default as Picker } from "./components/forms/Picker.vue";
// Picker's list alone, for one that hangs off something other than a field: a press on a value in a row, a menu's line.
export { default as PickerPanel } from "./components/forms/PickerPanel.vue";
export { type PickerGroup, type PickerOption, type PickerOptions } from "./components/forms/picker.js";
export { default as Popover } from "./components/overlays/Popover.vue";
export { default as ProgressRing } from "./components/charts/ProgressRing.vue";
// Borderless writing field, `ui.input()`'s counterpart for prose; grows with its content.
export { default as ProseField } from "./components/forms/ProseField.vue";
export { default as PullToRefresh } from "./components/layout/PullToRefresh.vue";
// The header picker a view narrows to one repository with: an optional "All repositories" row, a remembered pick.
export { default as RepoPicker } from "./components/forms/RepoPicker.vue";
export { type RepoPickerAll } from "./components/forms/repoPicker.js";
// Deprecated (2026-10-15): the repository column RepoPicker replaced, exported only so extensions built against it
// still link through @intentic/extension-ui. The shell never draws it.
export { default as RepoRail } from "./components/layout/RepoRail.vue";
export { type RepoRailAll, type RepoRailGroup, type RepoRailRow } from "./components/layout/repoRail.js";
// A column docked beside the page it serves, sized by its edge and folded to a bar by drawing that edge in. <SplitView>
// docks every view's index in one; a page that draws its own (the workspace's explorer) takes it from here and shares
// the same width preference and bounds.
export { default as SideColumn } from "./components/layout/SideColumn.vue";
export { INDEX_WIDTH, INDEX_WIDTH_CSS, indexWidth, MAX_INDEX_WIDTH, MIN_INDEX_WIDTH } from "./components/layout/indexColumn.js";
// The tools of a view opened in the side panel, in the panel's one bar beside its tab; never a second bar under it.
export { default as SideBarTools } from "./components/layout/SideBarTools.vue";
export { SIDE_BAR_SEAT, sideBarSeatId, useSideBarSeat } from "./components/layout/sideBar.js";
// Drag strip between two panes.
export { default as ResizeSeam } from "./components/layout/ResizeSeam.vue";
// Anchored panel on desktop, bottom sheet on a phone, behind one open flag.
export { default as ResponsiveOverlay } from "./components/overlays/ResponsiveOverlay.vue";
export { default as Row } from "./components/rows/Row.vue";
// A list: the one section header over the rows' card. A label over things that are not rows is a <Section>; the header
// alone, where a section's markup belongs to something else (a status bar's panel, a picker's group), is
// <SectionHeader>. None of the three can say a count, a caption or a fill: the header is decided here, once.
export { default as RowGroup } from "./components/rows/RowGroup.vue";
export { default as Section } from "./components/rows/Section.vue";
export { default as SectionHeader } from "./components/rows/SectionHeader.vue";
// A box a view drew itself that is a surface, so a group or card laid on it draws none (Modal, Card, a group's card and
// the overlays say so on their own).
export { SurfaceGround } from "./components/overlays/surfaceGround.js";
// Non-record lines on a group's surface (empty state, explanatory sentence, add-one prompt), drawn at the
// group's own tier.
// A long list drawn a screenful first; <RowGroup> does it by itself, any other list wraps its `v-for` in it.
export { ListFill } from "./components/rows/fill/listFill.js";
export { fillClock, nextStep } from "./components/rows/fill/fillClock.js";
// What opens and shuts in place: its press, its chevron and how its rows are uncovered and covered again.
export { default as Fold } from "./components/rows/Fold.vue";
export { default as FoldMark } from "./components/rows/FoldMark.vue";
export { default as RowNote } from "./components/rows/RowNote.vue";
// A row a thumb swipes aside to take its one action (archive, take back); the action keeps a press of its own elsewhere.
export { type SwipeAction, default as SwipeRow } from "./components/rows/SwipeRow.vue";
// The app's own day and time-of-day fields, in place of the browser's date popup and hour spinner.
export { default as DatePicker } from "./components/forms/DatePicker.vue";
export { default as MomentField } from "./components/forms/MomentField.vue";
export { instantOf, localInputOf } from "./lib/clock.js";
export { default as TimeField } from "./components/forms/TimeField.vue";
export { default as SearchBar } from "./components/forms/SearchBar.vue";
export { default as SegmentedControl } from "./components/forms/SegmentedControl.vue";
// ProgressRing's countable sibling: one arc per item, for progress through a list rather than a fraction.
export { default as SegmentRing } from "./components/charts/SegmentRing.vue";
// Accent to palette-slot resolver, for a view with authored accents (e.g. a documentation map) to paint them the
// way a figure would.
export { seriesColor } from "./components/charts/seriesAccent.js";
// Loading placeholder built from real <Row>s so it can't drift from the list it stands in for. A single bar
// needs no component: use the `skeleton` class directly.
export { default as SkeletonRows } from "./components/feedback/SkeletonRows.vue";
// A region's wait, drawn from its read's `Loaded` (`@intentic/extension-api`): nothing for a moment, then the region as it last
// looked in this sandbox (its fallback until seen once), the answer, or the failure in words. The one way a view draws
// "not here yet"; the two parts below are its insides, exported for extensions built before it.
export { default as Await } from "./components/feedback/Await.vue";
// A placeholder drawn exactly as its content last looked in this sandbox: `v-skeleton-source="name"` on the content
// takes its imprint once settled, `<SkeletonSnapshot of="name">` draws it, with its slot as the fallback until one exists.
export { default as SkeletonSnapshot } from "./components/feedback/SkeletonSnapshot.vue";
export { vSkeletonSource } from "./lib/skeleton/skeletonSource.js";
export {
    adoptImprints,
    clearImprints,
    configureSkeletonSnapshots,
    lendImprints,
    loadImprintScope,
    type SkeletonPersistence,
} from "./lib/skeleton/skeletonStore.js";
export { IMPRINT_VERSION, type SkeletonImprint } from "./lib/skeleton/imprintModel.js";
// The other half of a wait: an answer already on screen while a newer one is asked for. Every read with one reports
// its age (`reportFreshness`), and the <FreshnessFrame> around a pane tells the app when what it shows may be out of date.
export { default as FreshnessFrame } from "./components/feedback/FreshnessFrame.vue";
export { type ReadFreshness, reportFreshness, type StaleAnswer } from "./components/feedback/freshness.js";
// A place that shows one of several things, a page, a section, what a tab holds: name what is on it, and the next one is made
// ready behind the last and seen whole, its first time as every other (motion/stage.ts). Every route and split view has one.
export { default as Stage } from "./components/layout/Stage.vue";
// Index-and-body screen layout.
export { default as SplitView } from "./components/layout/SplitView.vue";
// Whether the screen has folded its index above its body; lets a rail match the shell's compact-width breakpoint.
export { useCompact } from "./components/layout/splitView.js";
// The area a page is one of (the Inbox and its sources' boards): its places docked in every page's column, published by
// the host around the area's pages.
export { provideSplitArea, type SplitArea } from "./components/layout/splitArea.js";
export { default as Meter } from "./components/charts/Meter.vue";
export { type MeterStretch, meterSwatch, type MeterTone } from "./components/charts/meterTones.js";
export { default as StatStrip } from "./components/charts/StatStrip.vue";
// The one tag (a state, a verdict, a source): no box, the tone's glyph and quiet words; `loud` is a plate, for what asks
// the reader to act. It replaced the pill, its hand-written `ui-status-pill` copies and the `toneWash` word boxes.
export { default as StandsAs } from "./components/feedback/StandsAs.vue";
export { default as StatusBadge, type StatusVariant } from "./components/feedback/StatusBadge.vue";
export { default as StepSection } from "./components/layout/StepSection.vue";
// A measured figure (value, unit, qualifier, sample) drawn at one of three ranks (card, settings row, inline).
// Used where the app reports the same experiment result on more than one tab.
export { default as Verdict } from "./components/charts/Verdict.vue";
export { type VerdictTone } from "./components/charts/verdict.js";
export { Theme } from "./styles/theme.js";
export { installUi } from "./plugin.js";
export {
    type ChunkAssetStatus,
    type ChunkReloadDecision,
    installChunkRecovery,
    isStaleChunkError,
    chunksLoading,
    loadChunk,
    recoverStaleChunk,
    recoverStaleChunkChecked,
    setChunkReloadGuard,
} from "./lib/loadChunk.js";
// The kit's controls as a dev build's agent tools read and work them; idle until armed (composables/agentControls.ts).
export { type AgentControl, armAgentControls, type ControlAction, type ControlChoice, type ControlStateValue } from "./composables/agentControls.js";
// Markdown engine ships separately as `@intentic/ui/markdown`, so plain-TypeScript callers and tests avoid this
// barrel's component graph.
export { type CodeToken, useHighlighter } from "./composables/useHighlighter.js";
export {
    formatAge,
    formatBytes,
    formatCompact,
    formatCount,
    formatDate,
    formatDateLong,
    formatDateTime,
    formatDayHeading,
    formatDayMonth,
    formatDayMonthTime,
    formatElapsed,
    formatList,
    formatMoney,
    formatPercent,
    formatTime,
    formatTimestamp,
    formatTokens,
    formatWeekdayTime,
    formatWhen,
    freshness,
    initialsOf,
    timeAgo,
} from "./lib/format.js";
// Time-window vocabulary (1h/24h/7d/All): the cutoff each pill means and the words to show for it.
export { sinceOf, timeWindows, type TimeWindow, timeWindowWords } from "./lib/timeWindow.js";
// Path splitting, the Shiki grammar table and `seriesColor` also ship as plain-TypeScript subpaths
// (`@intentic/ui/path`, `@intentic/ui/langs`, `@intentic/ui/series`) so DOM-free callers and tests avoid this
// barrel's component graph. Icon names live at `@intentic/ui/icons` for the same reason; render with <Icon name="…">.
export { type IconName } from "./icons/iconSets.js";
export { explorerColorClass, type ExplorerTreatment, explorerTreatment, iconForEntry } from "./icons/fileIcon.js";
// What a file is by its name; pure modules take it from `@intentic/ui/file-format` without this barrel.
export { type FileFormat, formatOf } from "./lib/fileFormat.js";
export { commandLang, type CommandOs, osOptions, useOsPreference } from "./composables/useOsPreference.js";
export { type Device, useDevice } from "./composables/useDevice.js";
// Whether this element, not the screen, is too narrow for its layout; useDevice answers about the screen only.
export { NARROW_HYSTERESIS_REM, useNarrow } from "./composables/useNarrow.js";
export { useListNavigation } from "./composables/useListNavigation.js";
// A secret the reader asked to see, for what keeps pictures of the screen.
export { useShownSecret } from "./composables/useShownSecret.js";
export { afterResize, beginResizeGesture, layoutResizing, noteResizeMove, RESIZE_REST_MS } from "./composables/resizeGesture.js";
// Resets a page-scrolling surface's scroll position when the shown document changes; otherwise the old offset
// points into the new content.
export { useScrollPlaces, useScrollReset } from "./composables/useScrollReset.js";
// A list that can reach the thousands (a folder's entries): only the rows on screen are drawn. A shorter one is a <ListFill>.
export { useRowWindow, useUniformRows } from "./windowing/useRowWindow.js";
export { type RowMetrics, scrollToShow, uniformRows, variableRows, windowOf } from "./windowing/rowWindow.js";
// What a second sticky element must clear below the first; measured, since a filter bar's height depends on its
// width.
export { type StickyTop, useStickyTop } from "./composables/useStickyTop.js";
// What a view keeps while its reader is somewhere else, each thing for as long as its kind says: a filter for the working
// day, a place over a weekend, a look for good. `useRemembered` is a ref that is still what it was left at.
export { type Keep, KEEP_MS, memoryScope, recall, remember, rememberPer, useRemembered } from "./composables/remembered.js";
// The same for a narrowing rail whose choice lives in the URL: put back whenever the view stands on its bare address.
export { useRailMemory } from "./composables/useRailMemory.js";
// Shared wall clock and mutation-report shape, for any view with a live readout or a user-facing mutation.
export { followClockVisibility, useNow } from "./composables/useNow.js";
export { type Poll, type PollOptions, usePoll, usePollWhile } from "./composables/usePoll.js";
export { useLatest } from "./composables/useLatest.js";
export { useSettled } from "./composables/useSettled.js";
// For a screen that puts itself together over a few frames: a turn onto it (motion/turn.ts) waits until it is whole.
export { useScreenWait } from "./composables/screenWait.js";
// Gates when a loading placeholder may appear; a fast response resolves within the reveal delay so nothing
// flashes for a normal round trip.
export { MINIMUM_HOLD_MS, PAGE_REVEAL_DELAY_MS, REVEAL_DELAY_MS, useLoadingReveal } from "./composables/loadingReveal.js";
export { useHoverIntent } from "./composables/useHoverIntent.js";
// A menu the pointer opens and a press pins, with the corridor that keeps it up on the way to it.
export { useHoverMenu } from "./composables/useHoverMenu.js";
export { inCorridor } from "./lib/pointerCorridor.js";
export { isOverlayTarget, isTypingTarget } from "./lib/input/eventTarget.js";
export { messageOr, noticeFrom, noticeOf, useAsyncAction, useConcurrentActions } from "./composables/useAsyncAction.js";
// Declares an account preference: read, write, apply and cross-window change notification in one definition, so
// a setting can't be live in one window and stale in another.
export {
    boolPreference,
    definePreference,
    enumPreference,
    numberPreference,
    receivePreferenceChange,
    storedPreference,
    textPreference,
} from "./composables/preference.js";
export { useTheme } from "./composables/useTheme.js";
// The swatch picker and the ladder it picks from (a sandbox's colour, a preset logo's glyph): every pick at one lightness.
export { default as ColorPicker } from "./components/forms/ColorPicker.vue";
export { DEFAULT_SWATCH, SWATCHES, nearestSwatch, swatchHex } from "./lib/themeColor.js";
export { basePx, UI_BASE, useTextSize } from "./composables/useTextSize.js";
// Whether the interface moves: the Appearance row, its OS fallback, and the one answer script-played moves ask.
export { lessMotion, useMotion } from "./motion/choice.js";
