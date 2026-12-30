<script setup lang="ts">
import { workspaceView, scopeKey, scopeFields } from "../../../app/workspaceScope";
import { DISCARDABLE_SIDES, discardOutcome, scopedPaths } from "@intentic/sandbox-contract/schemas/git/git-scope";
import type { GitChange, GitDiffSide, RepoChanges, RepoTarget, ScratchPath, WorkingChange } from "@intentic/sandbox-contract/schemas/git/git";
import type { LandedMessage, LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import {
    type ActionItem,
    ActionSheet,
    Button,
    type ButtonTier,
    ChangeStatusMark,
    clipboardOf,
    ContextMenu,
    EmptyState,
    formatElapsed,
    ListFill,
    Notice,
    type NoticeModel,
    PullToRefresh,
    SectionHeader,
    timeAgo,
    type Tip,
    type TooltipValue,
    ui,
    useDevice,
    vAction,
} from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { computed, nextTick, ref, watch } from "vue";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import HoverCard from "../../chat/tabs/HoverCard.vue";
import ReviewStat from "../../../parts/workspace/ReviewStat.vue";
import CommitField from "./commit/CommitField.vue";
import IndexRunLine from "./commit/IndexRunLine.vue";
import IndexRunPrompt from "./commit/IndexRunPrompt.vue";
import PushLine from "./commit/PushLine.vue";
import BarWords from "./commit/BarWords.vue";
import { barLine, pressState } from "./commit/commitBar";
import { commitBlocker, pressBlocker } from "./commit/commitBlocker";
import { useSyncPress } from "./commit/syncPress";
import { phaseWords, useRunLine } from "./commit/runLine";
import { sideViews, type SideView } from "./reviewSides";
import { clickIntent, rangeSelect } from "../../../lib/multiSelect";
import { useAgents } from "../../../models/fleet/useAgents";
import { useChat } from "../../../models/conversations/run/useChat";
import { promptsOf } from "../../../models/conversations/transcript/transcript";
import { useLayout } from "../../../workbench/window/useLayout";
import { boxIsYours, clearCommittedMessage, commitMessage, followFilledMessage, nameCommitAfter, namedAfter } from "./commit/commitMessage";
import { stagedTargets, useQueuedCommit } from "./commit/queuedCommit";
import CommitPress from "./commit/CommitPress.vue";
import { commitTip } from "./commit/commitTip";
import {
    ALL_SIDES,
    chipMessageNotice,
    commitMessageOf,
    isFrom,
    landedMessage,
    originChipWords,
    originHue,
    originsOf,
    summarizeOrigins,
    YOURS,
} from "./changeOrigins";
import { draftRunning } from "../../../models/changes/landedDraft";
import { unfinishedMark } from "../../../models/changes/unfinishedMark";
import { currentAction } from "../../../models/agent-status/agentStatus-meta";
import { vSelectionBlade } from "../../../models/fleet/board/selectionBlade";
import { diffRawUrls } from "../../../models/workspace/changes/diffRaw";
import { repoOfPath, turnWrites } from "../../../models/workspace/files/liveWrites";
import { syncable, syncTarget } from "../../../models/workspace/push/outgoingWork";
import { type ActionFailure, COMMIT_SCOPE, type PressFace, useChanges, workingDiffs } from "../../../models/changes/useChanges";
import { diffInHand, lastDiff, readDiff } from "../../../models/changes/ahead/diffReads";
import { useReviewAhead } from "../viewers/useReviewAhead";
import { operationFix, unreadableFix } from "../../../models/changes/gitFixes";
import { justCommittedIn } from "../../../models/changes/justCommitted";
import FixWithAgent from "../../../parts/fleet/FixWithAgent.vue";
import GitFailureNotice from "./GitFailureNotice.vue";
import BackupProblemNotices from "./backup/BackupProblemNotices.vue";
import { hookSkippedWhy, hooksSkippedIn, usePushFlow } from "../../../models/changes/usePushFlow";
import { useRepos } from "../../../models/workspace/tree/useRepos";
import type { DiffPayload } from "@intentic/extension-api";
import { EMPTY_MODULE_VIEW, moduleView, type ModuleGroup, type ModuleView } from "../../../models/workspace/changes/changeModules";
import { truncatedOn, truncatedTotal } from "../../../models/workspace/changes/truncation";
import { inScratchFolder, scratchFolders, truncatedRecordable } from "../../../models/workspace/changes/scratchFolders";
import { deleteQuestion } from "./scratchWords";
import type { OpenMode } from "../../../models/workspace/tabs/workspaceTabs";
import { useChangeGrouping } from "../../../models/workspace/changes/useChangeGrouping";
import { addedIn, sumShown, useChangeWeight, type ShownStat } from "../../../models/workspace/changes/changeWeight";
import { useModules } from "../health/useModules";
import ChangeRowName from "../../../components/ChangeRowName.vue";
import MainLineBanner from "./MainLineBanner.vue";
import ScratchLeftOut from "./ScratchLeftOut.vue";
import AccessNote from "../../../components/access/AccessNote.vue";
import { useTier } from "../../../client/sandbox/useTier";
import DiscardCard from "./DiscardCard.vue";
import type { DiscardTarget } from "./discardTarget";
import ModuleLabel from "../../../components/ModuleLabel.vue";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { changeRowMenuItems } from "./changeRowMenu";
import { distinctPaths, type Row, rowKey, stopsTracking, workspacePath } from "./changeRows";
import { type ReadRow, usePhoneReading } from "./phoneReading";
import { phoneRowActions } from "./phoneRowActions";
import { askAboutFile, canAskAboutFile } from "../../../models/fleet/askAboutFile";
import { basename } from "@intentic/ui/path";
import ChangeRowTags from "./ChangeRowTags.vue";
import ArrivingChip from "./ArrivingChip.vue";
import { landingPick, scheduledChip, useScheduledChip } from "./scheduledChip";
import { useHome } from "../../../models/workspace/home/useHome";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { formatChord, isApplePlatform } from "../../../workbench/commands/keybindings";

// One panel for every reader: a hands-off sandbox had a second, plainer one until 2026-12-24, which fell behind this one
// (no line counts, no diff weight). What differs there is when it is offered at all (models/changes/needsLook.ts).
//
// VSCode's SCM pattern over the real repos: uncommitted work grouped by repo, then by git's staged/unstaged
// sides (a path can be on both with different content). Staging IS the selection — no checkboxes; git already
// has one selection mechanism (the index), so Commit records it. Built for a ~270px sidebar: one primary button per
// row, icons+tooltips for the rest.

const t = useT();

const changes = useChanges(workspaceView);
const words = useVocabulary();
// Every press that changes the tree, the index or a remote is a maintainer's: below that the list is to read, and one
// line says why.
const { canShip, canDrive } = useTier();
// The push, started here but owned above this panel, so leaving the view doesn't lose the run or its question.
const pushFlow = usePushFlow();
// Ticks while a push is in flight, each second for its "running 12s", and while a verdict stands unanswered below, twice a
// minute — that line counts up too ("4m ago"), and a frozen one over a failure from an hour back is worse than no clock.
const pushing = useNow(() => pushFlow.running.value);
const standing = useNow(() => !pushFlow.running.value && pushFlow.held.value !== undefined, 30_000);
const now = computed(() => (pushFlow.running.value ? pushing.value : standing.value));
// A standing verdict, whichever copy it is about, is settled by the session's runner (models/changes/pushVerdicts.ts).

// A repo the daemon couldn't scan (empty lists, `error` set) stays out of every computation below but still
// renders as its own row, rather than silently disappearing.
const scannable = computed(() => changes.repos.value.filter((repo) => repo.error === undefined));
const unscannable = computed(() => changes.repos.value.filter((repo) => repo.error !== undefined));
// The open mode rides the gesture: a click previews (replaced by the next look), a double-click keeps the tab.
const emit = defineEmits<{
    "open-diff": [payload: DiffPayload, mode: OpenMode];
    /** The file read over this list on a phone is being discarded: there is nothing left there to read. */
    "close-diff": [];
}>();
const { covered = false } = defineProps<{
    /** A phone reads a file over this list, which waits hidden under it as it was left. */
    covered?: boolean;
}>();
// The body lands in the tabs store directly: it arrives after the open, and the viewer reads it there.
const { fillDiff, openFile } = useWorkspaceTabs();

const collapsed = ref<ReadonlySet<string>>(new Set());
const toggleGroup = (repo: string): void => {
    const next = new Set(collapsed.value);
    if (!next.delete(repo)) {
        next.add(repo);
    }
    collapsed.value = next;
};

const changeLabel = (repo: string, change: GitChange): string => (repo === `root` ? change.path : `${repo}/${change.path}`);

// Per row: a colour rail plus a provider chip, since "did an agent touch this" is scanned before it's read.
// Per panel: a legend that IS the filter, not a grouping — a file two agents landed can't be grouped under one.
const { fleet } = useAgents();
// Read here for an origin chip's hover-card prompt, and below for which repos a main-tree turn is writing.
const { conversations } = useChat();
const { mobile } = useDevice();
const layout = useLayout();

// A phone keyboard has no Ctrl, so the shortcut hint moves to the button label instead.
const commitPlaceholder = computed(() => (mobile.value ? t(`workspace.reviewPanel.message`) : t(`workspace.reviewPanel.messageCommitKeys`, { keys: COMMIT_KEYS })));

const legend = computed(() => summarizeOrigins(scannable.value));
// Seeded from the standing ask (namedAfter), so reopening the panel restores the filter; "you" never travels, since it names no ask.
const originFilter = ref<string | undefined>(namedAfter.value);
// Retires the filter (and its ask) once the named session has no work left in the tree; immediate, since a
// restored filter has to be checked the moment this panel opens. A review not read yet retires nothing; an empty one
// does, or a commit of the last files left its chip's name standing over a clean tree ("Nothing from … is left").
watch(
    [legend, changes.loaded] as const,
    ([{ agents, yours }, loaded]) => {
        if (originFilter.value === undefined || !loaded) {
            return;
        }
        const stillHasWork = originFilter.value === YOURS ? yours > 0 : agents.some((entry) => entry.id === originFilter.value);
        if (!stillHasWork) {
            originFilter.value = undefined;
            nameCommitAfter(undefined);
        }
    },
    { immediate: true },
);

// The chip row earns its place once an agent has files to tell apart from the owner's, and stays while "You" is lit
// with files left, so the chip that lit it is there to clear it (and take back its staging) after the last agent's
// work leaves the tree; an agent's lit chip retires above as its files do. A land under way earns it too: the work
// arriving is shown on the chip it will wear, where the reader looks for whose work is here, until the rescan shows it.
const chipRowShown = computed(
    () => legend.value.agents.length > 0 || changes.arriving.value.length > 0 || (originFilter.value === YOURS && legend.value.yours > 0),
);

// Resolves an id via the live fleet card first (repaints on a rename instantly), then the review's own
// `originAgents`, which survives archiving. An id-shaped fallback still draws a chip rather than reattributing the file
// to the user.
const agentOf = (id: string) => fleet.value.find((agent) => agent.id === id);
const originOf = (id: string) => changes.originAgents.value[id];
// Undefined for the id-shaped fallback — readable, but not fit to use as a commit subject.
const originTitle = (id: string): string | undefined => agentOf(id)?.title ?? originOf(id)?.title;
const originLabel = (id: string): string => originTitle(id) ?? t(`workspace.reviewPanel.agentId`, { id: id.slice(0, 6) });
const originProvider = (id: string): string | undefined => agentOf(id)?.provider ?? originOf(id)?.provider;

// Whether a chip's count is a total or an instalment, more of the session's work being on its way or stuck behind it.
const originMark = (id: string) => unfinishedMark(agentOf(id));

// `turns` counts completed turns, so a session already running again is on turn N+1.
// Stamped when the card opens, not ticked — HoverCard snapshots its content at show(), so a held-open card reads stale
// on purpose.
const originNote = (id: string): string | undefined => {
    const mark = originMark(id);
    const agent = agentOf(id);
    if (mark === undefined || agent === undefined) {
        return undefined;
    }
    const turn = agent.turns !== undefined && agent.turns > 0 ? `turn ${agent.turns + 1}` : undefined;
    const doing = currentAction(agent.activity);
    const since = agent.startedAt !== undefined ? formatElapsed((Date.now() - agent.startedAt) / 1000) : undefined;
    return [mark.label, turn, doing, since].filter((part) => part !== undefined && part !== ``).join(` · `);
};

// The session's landed-diff subject (drafted at land time), not its title — a title names the ask, the diff says
// what actually changed. Roster first (live, pushed instantly), then the review, same lookup order as identity above.
const landedOf = (id: string): LandedMessage | undefined => landedMessage(agentOf(id), originOf(id));
const originMessage = (id: string): string | undefined => commitMessageOf(landedOf(id));

// Every repo holding any of an origin's work, sent as a scope on one side that the daemon resolves against live status.
// Any side, not just the one moving: a click landing before the rescan from the last move still reaches its files,
// and a repo with none of them on that side answers with a no-op. A truncated repo is asked too, since its unlisted
// rows may be that origin's.
const originTargets = (id: string, side: GitDiffSide): readonly RepoTarget[] =>
    scannable.value
        .filter((repo) => truncatedTotal(repo) > 0 || ALL_SIDES.some((held) => repo[held].some((change) => isFrom(repo, change, id))))
        .map((repo) => ({ repo: repo.repo, scope: { side, origin: id } }));

// A chip is the "+" on one origin's work, not a view over it. Lighting it stages that work, clearing it takes back
// exactly what lighting it staged, and moving to another chip swaps one for the other. The daemon remembers what each
// path held before (GitIndexMove.chip), so a file staged by hand, a partial `git add -p` or a merge's own staged result
// is as it was after one on/off; held there rather than here, so a reload or a second tab clears what the first lit.
// Staging stays the only selection Commit reads, and the Staged list shows exactly what the commit will take. The lit
// chip still narrows the list and names the commit, recorded outside this component (nameCommitAfter) so the name holds
// after the panel closes. Conflicts are left alone: staging one marks it resolved, which no chip should do for the owner.
// The list and Commit read as the move will leave them from the click on, and a Commit pressed meanwhile goes behind it.
const toggleOrigin = async (id: string): Promise<void> => {
    const was = originFilter.value;
    const next = was === id ? undefined : id;
    originFilter.value = next;
    // Below maintainer a chip only narrows the list: its staging would be refused.
    if (!canShip.value) {
        return;
    }
    nameCommitAfter(next === YOURS ? undefined : next);
    // Clearing asks every listed repo, since the daemon alone knows where the chip staged; one with no memory of it
    // answers with a no-op. Lighting asks only the repos holding that origin's work.
    const clearing = was === undefined ? [] : scannable.value.map((repo) => repo.repo);
    const lighting = next === undefined ? [] : originTargets(next, `unstaged`).map((target) => target.repo);
    await changes.swapChip({ origin: was, repos: clearing }, { origin: next, repos: lighting });
};

// Computed, not read at the click: recomputes as the review updates, so a message drafted seconds after
// the click still reaches the box without a second click.
const filterMessage = computed<string | undefined>(() =>
    originFilter.value === undefined || originFilter.value === YOURS ? undefined : originMessage(originFilter.value),
);
followFilledMessage(filterMessage);

// Read off the fleet roster's live draft report, not the review (which would cost a rescan). Distinguishes
// "nothing was written" from "one is coming", which used to be the same empty box.
const originDraft = (id: string): LandedMessageDraft | undefined => agentOf(id)?.landedMessageDraft;
const originDrafting = (id: string): boolean => draftRunning(originDraft(id));
// The lit chip's own report, for the box's placeholder and the progress mark inside the box (CommitField).
const filterDraft = computed<LandedMessageDraft | undefined>(() =>
    originFilter.value === undefined || originFilter.value === YOURS ? undefined : originDraft(originFilter.value),
);
// Both edges of the wait (it started, what became of it) are reported above this panel and outlive it
// (draftingReceipts.ts) — the wait begins on the /agents board and often outlasts a visit here.

// Raises the same card the chat tab strip does for a session, on hovering a chip (a row's, or the legend's).
const hoverCard = ref<InstanceType<typeof HoverCard> | null>(null);
// Includes attachments: a screenshot is often the whole of what was asked, and dropping it would misquote the prompt.
const firstPromptOf = (id: string): { text?: string; attachments?: readonly string[] } | undefined => {
    const conversation = conversations.value.find((c) => c.conversationId === id);
    return promptsOf(conversation?.transcript.messages.value ?? [])[0];
};
const showOrigins = (event: MouseEvent, ids: readonly string[]): void => {
    // A tap is no hover: it raised the card over the list it was filtering. A phone says whose a row is in its sheet.
    if (mobile.value) {
        return;
    }
    // Two agents on one file is real but rare, and a single title can't say both, so the card lists them without a
    // prompt.
    const prompt = ids.length === 1 ? firstPromptOf(ids[0]!) : undefined;
    hoverCard.value?.show(
        event,
        ids.length === 1
            ? {
                  label: t(`workspace.reviewPanel.landedBy`),
                  title: originLabel(ids[0]!),
                  note: originNote(ids[0]!),
                  ...(prompt === undefined ? {} : { messages: [prompt] }),
              }
            : { label: t(`workspace.reviewPanel.landedBy`), title: ids.map((id) => originLabel(id)).join(`\n`) },
    );
};
// The name rides the row only once the panel is wide enough to hold it without evicting the path, which a phone's never
// is: beside a session's name the file kept one letter of its own.
const wide = computed(() => !mobile.value && layout.sidebarWidth.value >= 320);

// An origin chip's spoken name, from what this panel knows of the session.
const originChipLabel = (id: string, files: number): string =>
    originChipWords({
        origin: originLabel(id),
        files,
        press: schedule.holds(id) ? `schedule` : originFilter.value === id ? `clear` : `light`,
        mark: originMark(id)?.label.toLowerCase(),
        message: originDrafting(id) ? `drafting` : originTitle(id) === undefined ? `none` : `names`,
    });

// The lit chip in words, for every sentence naming the filter's scope; undefined means no filter, not "nobody".
const filterLabel = computed<string | undefined>(() =>
    originFilter.value === undefined ? undefined : originFilter.value === YOURS ? t(`workspace.reviewPanel.you`) : originLabel(originFilter.value),
);

// States why the box didn't change after a click: still writing, none written, "you" has none, or the box
// is the user's own text. Placeholder while empty; a readout line once there's text to sit beside instead.
const chipNotice = computed<string | undefined>(() =>
    chipMessageNotice({
        label: filterLabel.value,
        yours: originFilter.value === YOURS,
        message: filterMessage.value,
        draft: filterDraft.value,
        boxIsYours: boxIsYours.value,
    }),
);

const matchesFilter = (repo: RepoChanges, change: GitChange): boolean => originFilter.value === undefined || isFrom(repo, change, originFilter.value);

// Quiet when the row's only origin is the lit chip (already said by the filter); a file two agents landed
// still shows both, since that's information the filter alone doesn't give.
const showRowOrigins = (repo: RepoChanges, change: GitChange): boolean => {
    const ids = originsOf(repo, change);
    if (ids.length === 0) {
        return false;
    }
    return !(ids.length === 1 && ids[0] === originFilter.value);
};

const sidesByRepo = computed(() => sideViews(scannable.value, matchesFilter, t));
const sidesOf = (repo: RepoChanges): readonly SideView[] => sidesByRepo.value.get(repo.repo) ?? [];

// A side's own heading (and count) only earns its row once there's more than one side to tell apart; with
// one side, the repo row itself states it, instead of restating the same fact one indent down.
const sidesSplit = (repo: RepoChanges): boolean => sidesOf(repo).length > 1;
const soleSide = (repo: RepoChanges): SideView | undefined => {
    const sides = sidesOf(repo);
    return sides.length === 1 ? sides[0] : undefined;
};

// Only repos with changes get a row; a clean repo says nothing here (the empty state says it once, for the
// tree). Read through `sidesOf`, so the origin filter also drops repos that agent never touched, unless something
// there is staged.
// A repo holding nothing but scratch folders is listed too, for the rows that offer to delete them.
const dirty = computed(() => scannable.value.filter((repo) => sidesOf(repo).length > 0 || scratchFolders(repo).length > 0));

// Whether a side's rows group under their package (useChangeGrouping, mirrored in Settings ▸ Appearance) —
// a monorepo path's truncated-away half becomes the header instead. Changes only how the list reads, not what it does.
const { groupByModule } = useChangeGrouping();
const { modulesOf } = useModules();

// Built once per review, not per call — a per-row pass would be quadratic on up to 500 rows a repo. Shares
// changeModules' `moduleView` with the agent review, so the two lists can't disagree about the same change set.
type SectionView = ModuleView<ModuleGroup<WorkingChange>>;
const sectionViews = computed<ReadonlyMap<string, SectionView>>(() => {
    const views = new Map<string, SectionView>();
    for (const repo of scannable.value) {
        for (const section of sidesOf(repo)) {
            const view = moduleView(section.changes, (change) => change.path, modulesOf(repo.repo), repo.repo, groupByModule.value);
            // Sorts by size within and across packages when asked (changeWeight.ts); sides and repos keep their own
            // order, since one is a sequence of meanings and the other is a row with its own controls.
            const buckets = bySize(
                view.buckets.map((bucket) => ({ ...bucket, rows: bySize(bucket.rows, readingOfRow) })),
                (bucket) => sumShown(bucket.rows.map(readingOfRow)),
            );
            views.set(JSON.stringify([repo.repo, section.side]), { buckets, named: view.named });
        }
    }
    return views;
});
const viewOf = (repo: string, side: GitDiffSide): SectionView => sectionViews.value.get(JSON.stringify([repo, side])) ?? EMPTY_MODULE_VIEW;

// What a file's row and a module's heading add to the list's height (px), and so a module whole on average: what the rows
// not drawn yet hold open for themselves (ListFill).
const HEADING_PX = 28;
const rowPitch = computed(() => (mobile.value ? 44 : 24));
const bucketPitch = ({ buckets }: SectionView): number =>
    HEADING_PX + (rowPitch.value * buckets.reduce((rows, bucket) => rows + bucket.rows.length, 0)) / Math.max(1, buckets.length);

// A 270px sidebar has no room for labelled secondary buttons; only the primary action spends width on a word.
const ICON_BUTTON = ui.iconButton(`disabled:opacity-40`);

// The panel's one indent grid, 8px gutter and 16px per rank. Every leading glyph (chevron, spinner, module box, status
// letter) sits in this 10px slot, centred whatever the glyph's own width, and the label follows at the row's 6px gap.
// So each rank's slot starts exactly where its parent's label does, and the push run's spinner on the action bar shares
// the chevrons' column instead of hanging 1px off it.
const LEAD = `flex w-2.5 shrink-0 items-center justify-center`;
// A line on the action bar that matters (a blocker, a press under way). It keeps a floor of width, so in a narrow box the
// buttons wrap under it rather than truncating it away.
const BAR_LINE = `min-w-0 flex-1 basis-28 truncate whitespace-nowrap text-2xs`;
// The trailing glyphs (stage verb, discard) are one size on every row, so their columns run straight down from the
// repo row through a side header to each file. A row missing one keeps its place with GLYPH_GAP. A phone has the stage
// verb alone at a thumb's size: Discard, a finger's width from it on every row, waits in the row's sheet instead.
const rowGlyph = (tone: `muted` | `subtle` = `muted`, ...classes: string[]): string =>
    ui.iconButton({ size: mobile.value ? `xl` : `xs`, tone }, `shrink-0 disabled:opacity-40`, ...classes);
const GLYPH_GAP = `w-5 shrink-0 max-md:w-10`;
const GLYPH_ICON = `text-2xs max-md:text-sm`;

// The diffs behind these rows, read while the list is on screen (useReviewAhead), so a press mostly finds its file here.
const diffs = computed(() => workingDiffs(workspaceView.value));

// Opens the row's own diff (side included in the key, so a partially staged file gets two tabs, not one
// replacing the other). Opens on the click, not the fetched answer: with the diff as it stands when that is in hand, with
// the last version read of it while the current one is on its way, and otherwise as the row alone.
const openDiff = (repo: string, side: GitDiffSide, change: WorkingChange, mode: OpenMode): void => {
    const tab = {
        key: `working:${scopeKey(workspaceView.value)}:${repo}:${side}`,
        scope: repo,
        label: side === `staged` ? `${changeLabel(repo, change)} (staged)` : changeLabel(repo, change),
        status: change.status,
        path: change.path,
        additions: change.additions,
        deletions: change.deletions,
        ...diffRawUrls({ source: `working`, repo, side, view: scopeFields(workspaceView.value) }, change.path, change.status),
    };
    const query = diffs.value.query(diffRow(repo, side, change));
    const held = diffInHand(query);
    emit(`open-diff`, { ...tab, ...(held ?? lastDiff(query) ?? { pending: true }) }, mode);
    if (held === undefined) {
        void readDiff(query).then((body) => fillDiff({ ...tab, ...body }));
    }
};

// Every ±count here is the code-only reading the daemon computes with the list, final the moment it's drawn.

// Scale for the size rail: the biggest addition among rows actually shown, narrowed by the origin filter.
// A folded repo still counts — folding hides rows, it doesn't rescale everyone else's rail.
const { readingOf, bySize } = useChangeWeight();
const readingOfRow = (change: GitChange): ShownStat => readingOf(change.code, change.additions, change.deletions);
const heaviest = computed(() => {
    let most = 0;
    for (const repo of scannable.value) {
        for (const section of sidesOf(repo)) {
            for (const change of section.changes) {
                most = Math.max(most, addedIn(readingOfRow(change)));
            }
        }
    }
    return most;
});


// A row with what reading its diff ahead goes by: its version, and how much of it changed.
interface DiffRow extends Row {
    readonly revision: string | undefined;
    readonly added: number;
}
const diffRow = (repo: string, side: GitDiffSide, change: WorkingChange): DiffRow => ({
    repo,
    side,
    path: change.path,
    revision: change.revision,
    added: addedIn(readingOfRow(change)),
});

// Flattens the module buckets into a plain row list, since a range selection drags across headings as if they weren't
// there.
const rowsOn = (repo: string, side: GitDiffSide): readonly DiffRow[] =>
    viewOf(repo, side).buckets.flatMap((bucket) => bucket.rows.map((change) => diffRow(repo, side, change)));

// Every row in render order (a collapsed repo contributes none), so shift-click ranges like a flat list.
// Read through `viewOf`, since module grouping reorders a side — ranging against git's own order would select the wrong
// rows.
const visibleRows = computed<readonly DiffRow[]>(() =>
    dirty.value.flatMap((repo) => (collapsed.value.has(repo.repo) ? [] : sidesOf(repo).flatMap((section) => rowsOn(repo.repo, section.side)))),
);

const selected = ref<ReadonlySet<string>>(new Set());
// Where a shift-range measures from: the last row the user deliberately touched.
const anchor = ref<string | undefined>(undefined);

const { near, away } = useReviewAhead({
    rows: () => visibleRows.value,
    open: () => {
        const at = visibleRows.value.findIndex((row) => rowKey(row) === anchor.value);
        return at === -1 ? undefined : at;
    },
    weight: ({ added }) => added,
    path: ({ path }) => path,
    source: () => diffs.value,
});
const isSelected = (row: Row): boolean => selected.value.has(rowKey(row));

const clickRow = (row: Row, change: WorkingChange, event: MouseEvent): void => {
    const key = rowKey(row);
    const keys = visibleRows.value.map(rowKey);
    const intent = clickIntent(event, anchor.value !== undefined && keys.includes(anchor.value));
    if (intent === `range`) {
        selected.value = new Set(rangeSelect(keys, anchor.value, key) ?? [key]);
        return;
    }
    if (intent === `toggle`) {
        const next = new Set(selected.value);
        if (!next.delete(key)) {
            next.add(key);
        }
        selected.value = next;
        anchor.value = key;
        return;
    }
    // A plain click looks at one row: collapses the selection and opens a preview tab, like any file list.
    // Double-click keeps the tab (below).
    if (mobile.value) {
        reading.begin(row);
    }
    look({ row, change });
};
const look = ({ row, change }: ReadRow): void => {
    selected.value = new Set([rowKey(row)]);
    anchor.value = rowKey(row);
    openDiff(row.repo, row.side, change, `preview`);
};

// Where a row the phone is reading stands now: staging it moved it to the other side, a commit took it off the list.
const reading = usePhoneReading({
    rows: () => visibleRows.value,
    find: (row) => {
        const repo = scannable.value.find((candidate) => candidate.repo === row.repo);
        for (const side of repo === undefined ? [] : [row.side, ...ALL_SIDES.filter((other) => other !== row.side)]) {
            const change = repo?.[side].find((candidate) => candidate.path === row.path);
            if (change !== undefined) {
                return { row: { ...row, side }, change };
            }
        }
        return undefined;
    },
    open: look,
});
// Back on the list, the file last read is in view, wherever stepping took the reader.
watch(
    () => covered,
    async (on) => {
        const last = anchor.value;
        if (on || last === undefined) {
            return;
        }
        await nextTick();
        const row = [...(panelEl.value?.querySelectorAll<HTMLElement>(`[data-row]`) ?? [])].find((el) => el.dataset[`row`] === last);
        row?.scrollIntoView({ block: `nearest` });
    },
);

// Drops selected keys whose row no longer exists (committed, staged across, discarded, vanished).
watch(visibleRows, (rows) => {
    const live = new Set(rows.map(rowKey));
    const pruned = new Set([...selected.value].filter((key) => live.has(key)));
    if (pruned.size !== selected.value.size) {
        selected.value = pruned;
    }
});

// A row action fires on the whole selection when the clicked row is part of one, otherwise just that row.
// `sameSideOnly` narrows it for index verbs (staging an already-staged row is meaningless); discard takes both sides.
const actingRows = (row: Row, sameSideOnly: boolean): readonly Row[] => {
    const key = rowKey(row);
    const rows =
        selected.value.has(key) && selected.value.size > 1 ? visibleRows.value.filter((candidate) => selected.value.has(rowKey(candidate))) : [row];
    return sameSideOnly ? rows.filter((candidate) => candidate.side === row.side) : rows;
};

// Grouped per repo (git can't span repos); paths dedupe, since a path selected on both sides is one worktree
// path. The one verb shape that still enumerates rows — a selection is only ever as long as what was clicked.
const byRepo = (rows: readonly Row[]): RepoTarget[] => {
    const grouped = new Map<string, Set<string>>();
    for (const row of rows) {
        const paths = grouped.get(row.repo);
        if (paths === undefined) {
            grouped.set(row.repo, new Set([row.path]));
        } else {
            paths.add(row.path);
        }
    }
    return [...grouped].map(([repo, paths]) => ({ repo, paths: [...paths] }));
};

// The message lives outside component state (commitMessage.ts), since this panel is mounted behind a v-if
// and must survive a trip to look at the files it describes. Staged repos are the commit target — a commit records the
// index.
const stagedRepos = computed(() => scannable.value.filter((repo) => repo.staged.length > 0).map((repo) => repo.repo));

// "Commit all": fires only when nothing is staged anywhere, no chip is lit, and there's work to record (VSCode's
// stage-all-and-commit, made explicit), so every file it takes is on screen. Under a lit chip Commit records the index
// alone, which the chip itself filled: a stage-first there would take files the list still shows as unstaged.
// A chip waiting for its files is a choice made too, which a press that takes everything would run over.
const chosen = computed(() => originFilter.value ?? scheduledChip.value);
const stagesFirst = computed(() => stagedRepos.value.length === 0 && changes.count.value > 0 && chosen.value === undefined);
// A scope, not an enumerated list: the daemon resolves which files answer to a side/origin from the repo's own
// status, so this isn't capped by what the review actually listed (RepoChanges.truncated). Staged is never filtered
// (sidesByRepo), so its verb moves the whole side it shows.
const scoped = (repo: string, side?: GitDiffSide): RepoTarget => ({
    repo,
    scope: {
        ...(side !== undefined ? { side } : {}),
        ...(originFilter.value !== undefined && side !== `staged` ? { origin: originFilter.value } : {}),
    },
});
// What Commit records, one whole-repo target per repo: the staged repos, or every repo for "Commit all".
const commitGroups = computed<readonly RepoTarget[]>(() =>
    stagesFirst.value ? scannable.value.map((repo) => ({ repo: repo.repo })) : stagedRepos.value.map((repo) => ({ repo })),
);
const commitTarget = computed(() => commitGroups.value.map((group) => group.repo));
// Any repo's unresolved conflict blocks the whole button: a commit spans repos sharing one message, and git would refuse mid-batch.
const blockedByConflicts = computed(() => scannable.value.some((repo) => repo.conflicted.length > 0));
// Reads the daemon's own "committing" flag (unioned with this tab's in-flight batch), narrowed to the
// repos this box would actually commit — a run in a repo the filter excludes isn't this button's concern.
// A queued commit's is the sandbox's own to make, and it says so ahead of the review (queuedCommit.ts `making`).
const committing = computed<readonly string[]>(() => [...new Set([...changes.committing.value, ...making.value])]);
const committingNow = computed(() => committing.value.filter((repo) => commitTarget.value.includes(repo) || making.value.includes(repo)));
const commitRunning = computed(() => committingNow.value.length > 0);
// A discard running in a repo the commit would record: the rows it is removing are still listed, so a commit now would
// race it. This tab's press and the daemon's word (a reload, a second tab) both count, as for a commit.
const discardingNow = computed(() => commitTarget.value.filter((repo) => changes.discarding.value.includes(repo)));
const commitReady = computed(() => blocker.value === undefined);
// A plain Commit carries its staged count beside the label; the stage-first press says "all" instead.
const commitLabel = computed(() => (stagesFirst.value ? t(`workspace.reviewPanel.commitAll`) : t(`workspace.reviewPanel.commit`)));
// The count as pressed, read off the commit's own record while it runs, however the review moves under it. Live otherwise.
const commitFace = computed<PressFace>(
    () => changes.press.value?.face ?? { label: commitLabel.value, count: stagesFirst.value ? 0 : changes.stagedCount.value },
);

// The chord that presses Commit from the box.
const COMMIT_KEYS = formatChord(`Mod+Enter`, isApplePlatform());
const tip = computed(() =>
    commitTip({
        running: commitRunning.value ? (runLine.value?.tip ?? runLine.value?.words ?? phaseWords(committingNow.value.join(`, `), undefined)) : undefined,
        queued: queued.value,
        canQueue: canQueue.value,
        onLand: onLand.value,
        origin: filterLabel.value,
        conflicted: scannable.value.reduce((total, repo) => total + repo.conflicted.length, 0),
        stagesFirst: stagesFirst.value,
        blocker: blocker.value,
        changes: changes.count.value,
        staged: changes.stagedCount.value,
        stagedRepos: stagedRepos.value.length,
        keys: mobile.value ? undefined : COMMIT_KEYS,
    }),
);

// Committing a session's files is never warned about for the session's own state. A file carries a session's name only
// once a land brought it in whole (the daemon's origins.ts), so whatever that session does next arrives as a land of its
// own, and the commit is complete either way. What is still to come is the chip's dot to say. The one hazard is a turn
// writing straight into the tree, below.

// Only matters for a stage-first commit, which reads the live worktree — a plain commit already froze its
// content at stage time. Only main-tree turns count: an isolated turn reaches this tree through land, which the daemon
// already serializes against every git write here.
const repos = useRepos();
const writingRepos = computed<ReadonlySet<string>>(
    () =>
        new Set(
            conversations.value
                .filter((conversation) => !conversation.isolated.value && conversation.turn.streaming.value)
                .flatMap((conversation) =>
                    [...turnWrites(conversation.conversationId, conversation.turn.turnStartedAt.value)].map((path) =>
                        repoOfPath(path, repos.repoDirs.value),
                    ),
                ),
        ),
);
// Named in the warning; everything else is committable right now, which is why this is scoped per repo, not per workspace.
const atRisk = computed(() => (stagesFirst.value ? commitTarget.value.filter((repo) => writingRepos.value.has(repo)) : []));
const unaffected = computed(() => commitGroups.value.filter((group) => !writingRepos.value.has(group.repo)));

// The box clears as the commit's run ends (clearCommittedMessage), the message it was pressed with only: it stays on
// failure, being the one thing here the user typed by hand, and when no repo recorded anything (a "Commit all" over
// nothing but scratch stages nothing), which the panel says where a refused press would.
const runCommit = async (target: readonly RepoTarget[]): Promise<void> => {
    const message = commitMessage.value;
    const recorded = await changes.commitRepos(target, message, stagesFirst.value, commitFace.value, () => clearCommittedMessage(message));
    // A refusal is said where it is filed: in this box, or on the row of the repository whose staging it waited for.
    if (!recorded && changes.failures.value.size === 0) {
        blockerNotice.value = t(`workspace.reviewPanel.nothingToCommit`);
    }
};
const standsInWay = computed(() =>
    pressBlocker({
        conflicts: blockedByConflicts.value,
        committing: committingNow.value,
        discarding: discardingNow.value.length > 0,
        targets: commitTarget.value.length,
        landing: changes.arriving.value.length > 0,
    }),
);
const messageMissing = computed(() => standsInWay.value === undefined && commitMessage.value.trim() === ``);
const commitField = ref<InstanceType<typeof CommitField>>();
const blocker = computed(() => commitBlocker({ press: standsInWay.value, message: commitMessage.value, busy: changes.actionBusy.value }));
// Shown after a rejected Ctrl+Enter; cleared on the next edit, so it never outlives what it described.
const blockerNotice = ref<string | undefined>(undefined);

// A commit pressed before its message, or its work, is here (queuedCommit.ts). It is made elsewhere, so leaving this view does not stall it.
const { queued, queuedOrigin, onLand, canQueue, making, words: queuedWords, saidInBox, press, cancel, release } = useQueuedCommit({
    lit: () => (originFilter.value === YOURS ? undefined : originFilter.value),
    draft: () => filterDraft.value,
    onlyMessageMissing: () => commitMessage.value.trim().length === 0 && standsInWay.value === undefined,
    landing: () => landingPick(changes.arriving.value, changes.count.value === 0),
    schedule: (origin) => schedule.hold(origin),
    onlyLandMissing: () => commitTarget.value.length === 0 && !blockedByConflicts.value,
    staged: () => changes.indexMoved(),
    targets: () => stagedTargets(changes.repos.value),
    refuse: (reason) => void nextTick(() => (blockerNotice.value = reason)), // After its reset above on the same change.
});
// A press on a chip still landing, held until its files are here (scheduledChip.ts) and another chip's commit has ended.
const schedule = useScheduledChip({
    arriving: () => changes.arriving.value,
    listed: () => legend.value.agents,
    lit: () => originFilter.value,
    answered: () => changes.loaded.value && !changes.error.value,
    busy: () => changes.actionBusy.value || (queued.value && queuedOrigin.value !== scheduledChip.value) || committing.value.length > 0,
    released: release,
    toggle: (id) => void toggleOrigin(id),
});
watch([commitMessage, blocker], () => {
    blockerNotice.value = undefined;
});
// What the press wears (CommitPress.vue). A finished commit is said until there is another to make.
const pressed = computed(() =>
    pressState({
        running: commitRunning.value,
        queued: queued.value,
        committed: justCommittedIn(workspaceView.value),
        pressable: commitReady.value || canQueue.value,
    }),
);
const doCommit = async (): Promise<void> => {
    if (press()) {
        // A press that queued is a new try: what the last one met is over.
        changes.dismissFailure(COMMIT_SCOPE);
        return;
    }
    if (!commitReady.value) {
        blockerNotice.value = blocker.value;
        // The one reason the press can put right itself: the caret goes where the message is missing.
        if (messageMissing.value) {
            commitField.value?.focus();
        }
        return;
    }
    await runCommit(commitGroups.value);
};

// `staged` is the one side moving OUT of the index; the other two move in — a conflict's inward move is `git add`,
// resolving it.
const movesIntoIndex = (side: GitDiffSide): boolean => side !== `staged`;
// Read through `sidesOf`, so a section verb can only ever touch the rows that section is actually showing.
const changesOn = (repo: RepoChanges, side: GitDiffSide): readonly GitChange[] =>
    sidesOf(repo).find((section) => section.side === side)?.changes ?? [];

// What the inward/outward index move is called, per side: a conflict says "resolve", not "stage" — `git add`
// on an unmerged path settles a merge, it doesn't put a change in the index.
const INDEX_VERB = computed<Record<GitDiffSide, { readonly one: string; readonly all: string; readonly icon: "plus" | "minus" | "check" }>>(() => ({
    conflicted: { one: t(`workspace.reviewPanel.markResolved`), all: t(`workspace.reviewPanel.resolveAll`), icon: `check` },
    unstaged: { one: t(`workspace.reviewPanel.stage`), all: t(`workspace.reviewPanel.stageAll`), icon: `plus` },
    staged: { one: t(`workspace.reviewPanel.unstage`), all: t(`workspace.reviewPanel.unstageAll`), icon: `minus` },
}));

// The filter a side's verb answers to: none on Staged, which the filter never narrows.
const sideFilter = (side: GitDiffSide): string | undefined => (side === `staged` ? undefined : filterLabel.value);

// Names whose files it moves, under a filter — the button no longer means "this whole side". Drops the
// count wherever the daemon truncated, since a fraction is a worse promise than none.
const sideVerbHint = (repo: RepoChanges, side: GitDiffSide): string => {
    const verb = INDEX_VERB.value[side].all;
    const origin = sideFilter(side);
    if (origin === undefined) {
        return verb;
    }
    const count = changesOn(repo, side).length;
    return truncatedOn(repo, side) > 0
        ? t(`workspace.reviewPanel.verbEveryFileFrom`, { verb, origin })
        : t(`workspace.reviewPanel.verbFilesFrom`, { verb, count, origin }, count);
};
// The same verb on hover: the bare verb unfiltered, or a card naming whose files it moves and how many.
const sideVerbTip = (repo: RepoChanges, side: GitDiffSide): TooltipValue =>
    sideFilter(side) === undefined
        ? INDEX_VERB.value[side].all
        : {
              title: INDEX_VERB.value[side].all,
              rows: [
                  { label: t(`workspace.reviewPanel.from`), value: sideFilter(side) ?? `` },
                  { label: t(`shared.files`), value: truncatedOn(repo, side) > 0 ? `` : changesOn(repo, side).length },
              ],
          };

// Row action: moves the acting rows across the index, in the direction their side implies.
const stageRow = (row: Row): Promise<void> => changes.stageGroups(byRepo(actingRows(row, true)), movesIntoIndex(row.side));
// The row's own glyph: Stop tracking on an embedded repository's gitlink, no commit of whose pointer clears it (issue #69).
const rowVerb = (repo: string, side: GitDiffSide, change: GitChange): { label: string; icon: "plus" | "minus" | "check" | "link-broken"; run: () => Promise<void> } =>
    stopsTracking(side, change)
        ? { label: t(`workspace.reviewPanel.stopTracking`), icon: `link-broken`, run: () => changes.stopTracking(repo, [change.path]) }
        : { label: INDEX_VERB.value[side].one, icon: INDEX_VERB.value[side].icon, run: () => stageRow({ repo, side, path: change.path }) };
// Section action: the whole side, sent as a scope rather than the rows drawn — the change that ended staging
// a truncated repo five hundred files at a time.
const stageSide = (repo: RepoChanges, side: GitDiffSide): Promise<void> => changes.stageGroups([scoped(repo.repo, side)], movesIntoIndex(side));

// The row's right-click menu (changeRowMenu.ts). Like the explorer's: right-clicking outside the selection collapses it
// to that row, inside a multi-selection keeps it, and the verbs then act on the whole selection.
const panelEl = ref<HTMLElement>();
const rowMenu = ref<{ show: (event: Event) => void }>();
const menuRow = ref<{ row: Row; change: WorkingChange } | undefined>(undefined);
const home = useHome();
const { say } = useNotifications();

// Reached through this panel's root so a popped-out window writes its own clipboard; unavailability is swallowed.
const copyLines = (lines: readonly string[]): void =>
    void clipboardOf(panelEl.value)
        .writeText(lines.join(`\n`))
        .then(() => say(t(`workspace.fileVerbs.pathCopied`)))
        // allow(silent-catch): a clipboard the page may not write (no focus, no permission) is the only failure, and the missing "copied" says so.
        .catch(() => undefined);

const rowMenuItems = computed<MenuItem[]>(() => {
    const target = menuRow.value;
    if (target === undefined) {
        return [];
    }
    const { row, change } = target;
    const all = actingRows(row, false);
    const multi = all.length > 1;
    const paths = distinctPaths(all, workspacePath);
    return changeRowMenuItems({
        multi,
        paths: paths.length,
        sameSide: actingRows(row, true).length,
        indexVerb: INDEX_VERB.value[row.side].one,
        indexIcon: INDEX_VERB.value[row.side].icon,
        deleted: change.status === `deleted`,
        // Any acting row in a nested repo: a root repo's paths are already workspace paths.
        nested: all.some((candidate) => candidate.repo !== `root`),
        busy: !canShip.value || changes.actionBusy.value,
        verbs: {
            openChanges: () => openDiff(row.repo, row.side, change, `keep`),
            openFile: () => openFile(workspacePath(row), `keep`),
            // The explorer reveals the current entry, so picking it and showing the tree is the whole move.
            reveal: () => {
                home.pick(workspacePath(row), `file`);
                layout.setSidebarPanel(`files`);
            },
            stage: () => void stageRow(row),
            discard: () => askDiscardRow(row, change),
            copyPath: () => copyLines(paths),
            copyRepoPath: () => copyLines(distinctPaths(all, (candidate) => candidate.path)),
            stopTracking: stopsTracking(row.side, change) ? () => void changes.stopTracking(row.repo, [row.path]) : undefined,
        },
    });
});
const openRowMenu = (event: MouseEvent, row: Row, change: WorkingChange): void => {
    event.preventDefault();
    if (mobile.value) {
        return; // Android asks for a context menu during the hold that opens the row's sheet.
    }
    const key = rowKey(row);
    if (!selected.value.has(key)) {
        selected.value = new Set([key]);
        anchor.value = key;
    }
    menuRow.value = { row, change };
    rowMenu.value?.show(event);
};

// A phone's sheet for what a row or a repository offers besides its glyph, from a hold on the row or the repository's ⋯.
interface PhoneSheet {
    readonly title: string;
    /** Whose work it is, where a session's: the row wears only its provider's mark. */
    readonly from?: string;
    readonly actions: readonly ActionItem[];
}
const sheet = ref<PhoneSheet>();
const sheetFrom = ref<HTMLElement>();
const sheetOpen = ref(false);
const raiseSheet = (event: Event, shown: PhoneSheet): void => {
    const at = event.currentTarget ?? event.target; // A hold is told after its event has left the row.
    const from = at instanceof Element ? at.closest(`button`) : null;
    if (from !== null) {
        sheet.value = shown;
        sheetFrom.value = from;
        sheetOpen.value = true;
    }
};
const holdRow = (event: Event, repo: RepoChanges, row: Row, change: WorkingChange): void => {
    const verb = rowVerb(row.repo, row.side, change);
    const origins = originsOf(repo, change);
    raiseSheet(event, {
        title: basename(change.path),
        ...(origins.length === 0 ? {} : { from: origins.map(originLabel).join(`, `) }),
        actions: phoneRowActions({
            index: canShip.value ? { label: verb.label, icon: verb.icon, run: () => void verb.run() } : undefined,
            deleted: change.status === `deleted`,
            busy: changes.actionBusy.value || discardingIn(row.repo),
            verbs: {
                openFile: () => openFile(workspacePath(row), `keep`),
                copyPath: () => copyLines([workspacePath(row)]),
                ask: canDrive.value && canAskAboutFile() ? () => askAboutFile(workspacePath(row)) : undefined,
                discard: canShip.value && !stopsTracking(row.side, change) ? () => askDiscardRow(row, change) : undefined,
            },
        }),
    });
};
const openRepoSheet = (event: Event, repo: RepoChanges): void =>
    raiseSheet(event, {
        title: repo.repo,
        actions: [
            ...sidesOf(repo).map(({ side }) => ({
                id: side,
                label: sideVerbHint(repo, side),
                icon: INDEX_VERB.value[side].icon,
                disabled: changes.actionBusy.value,
                run: () => void stageSide(repo, side),
            })),
            ...(discardable(repo)
                ? [
                      {
                          id: `discard`,
                          label: t(`workspace.reviewPanel.discardAll`),
                          icon: `trash` as const,
                          danger: true,
                          disabled: changes.actionBusy.value || discardingIn(repo.repo),
                          run: () => askDiscardRepo(repo),
                      },
                  ]
                : []),
        ],
    });

// A modal confirm, like every other destructive git action here (DiscardCard.vue). The target is resolved when the user
// arms it, so the prompt's wording and the action can never disagree with a poll landing in between.
const pendingDiscard = ref<DiscardTarget | undefined>(undefined);
// A discard running in `repo`, from this tab's press or the daemon's own report. A second press while one runs is
// refused here and again in useChanges, since a restore point can take minutes and shows nothing meanwhile.
const discardingIn = (repo: string): boolean => changes.discarding.value.includes(repo);

// What discarding a selection does, read as the daemon's discard reads it: a staged rename picked by either leg takes
// both, and a path the last commit does not hold (untracked, newly added, a rename's new leg) leaves the disk.
const selectionOutcome = (group: RepoTarget): { readonly deletes: readonly string[]; readonly restores: number } => {
    const repo = scannable.value.find((candidate) => candidate.repo === group.repo);
    if (repo === undefined) {
        return { deletes: [], restores: group.paths?.length ?? 0 };
    }
    const picked = new Set(group.paths ?? []);
    const legs = repo.staged.flatMap((change) => (change.from !== undefined && picked.has(change.path) ? [change.from] : []));
    const { deletes, restores } = discardOutcome(repo, [...picked, ...legs]);
    return { deletes: deletes.map((path) => (group.repo === `root` ? path : `${group.repo}/${path}`)), restores: restores.length };
};

const askDiscardRow = (row: Row, change: GitChange): void => {
    const groups = byRepo(actingRows(row, false));
    if (groups.some((group) => discardingIn(group.repo))) {
        return;
    }
    const outcomes = groups.map(selectionOutcome);
    const deletes = outcomes.flatMap((outcome) => outcome.deletes);
    const restores = outcomes.reduce((total, outcome) => total + outcome.restores, 0);
    // `byRepo` already deduped a path selected on both sides, so this counts worktree paths, not rows.
    const paths = groups.reduce((total, group) => total + (group.paths?.length ?? 0), 0);
    pendingDiscard.value = {
        question:
            paths > 1
                ? t(`workspace.reviewPanel.discardSelected`, { count: paths }, paths)
                : t(`workspace.reviewPanel.discard3`, { what: changeLabel(row.repo, change) }),
        deletes,
        restores,
        // A selection is exactly as long as the rows clicked, so it's never a floor.
        partial: false,
        folders: [],
        groups,
    };
};

// A repo-wide discard's question: everything, or the filtered origin's files (yours, or an agent's), counted unless
// truncation hides some.
const discardRepoQuestion = (repo: string, files: number, partial: boolean): string => {
    const origin = filterLabel.value;
    if (origin === undefined) {
        return t(`workspace.reviewPanel.discardEveryChange`, { repo });
    }
    if (originFilter.value === YOURS) {
        return partial
            ? t(`workspace.reviewPanel.discardEveryFileOfYours`, { repo })
            : t(`workspace.reviewPanel.discardFilesOfYours`, { count: files, repo }, files);
    }
    return partial
        ? t(`workspace.reviewPanel.discardEveryFileFrom`, { origin, repo })
        : t(`workspace.reviewPanel.discardFilesFrom`, { count: files, origin, repo }, files);
};

// Narrows to the filtered origin's files under a filter — the row it hangs off is showing that subset only.
// Both shapes are scopes now, so the filtered discard also reaches that session's files past the panel's truncation
// budget.
// Whether a repo-wide discard has anything to take: a repo the filter shows only for its staged rows has none of the
// filter's own files.
const discardable = (repo: RepoChanges): boolean =>
    originFilter.value === undefined || sidesOf(repo).some((section) => section.changes.some((change) => matchesFilter(repo, change)));

// Resolved as the daemon resolves the scope it sends (the contract's scopedPaths and changeIsFrom over this repo's own
// status), so the question lists exactly what the action touches: both legs of a rename the filter's origin landed
// either leg of, the new leg named among the files that leave the disk.
const askDiscardRepo = (repo: RepoChanges): void => {
    if (discardingIn(repo.repo)) {
        return;
    }
    const group = originFilter.value === undefined ? { repo: repo.repo } : scoped(repo.repo);
    // The rows under a scratch folder are counted and named by the folder, never one by one.
    const paths = scopedPaths(repo, DISCARDABLE_SIDES, group.scope ?? {}, repo.origins ?? {}).filter((path) => !inScratchFolder(repo, path));
    const { deletes, restores } = discardOutcome(repo, paths);
    const partial = truncatedRecordable(repo) > 0;
    pendingDiscard.value = {
        question: discardRepoQuestion(repo.repo, paths.length, partial),
        deletes,
        restores: restores.length,
        partial,
        // Only a whole-repository discard reaches them: a scope narrowed to a chip's files does not.
        folders: originFilter.value === undefined ? scratchFolders(repo) : [],
        groups: [group],
    };
};

// One scratch folder, deleted whole: the daemon takes its directory path and everything under it, so the request names
// that one path however many files it holds, and the card says how many instead of listing them.
const askDiscardFolder = (repo: RepoChanges, entry: ScratchPath): void => {
    if (discardingIn(repo.repo)) {
        return;
    }
    pendingDiscard.value = {
        question: deleteQuestion(entry, repo.repo === `root` ? entry.path : `${repo.repo}/${entry.path}`),
        deletes: [],
        restores: 0,
        partial: false,
        folders: [],
        verb: t(`workspace.scratchFolder.delete`),
        groups: [{ repo: repo.repo, paths: [entry.path] }],
    };
};

const confirmDiscard = async (): Promise<void> => {
    const target = pendingDiscard.value;
    pendingDiscard.value = undefined;
    if (target !== undefined) {
        const read = covered ? reading.current.value?.row : undefined;
        if (read !== undefined && target.groups.some((group) => group.repo === read.repo && group.paths?.includes(read.path) === true)) {
            emit(`close-diff`);
        }
        await changes.discardGroups(target.groups);
    }
};

// The sync press's whole reading of the repos (commit/syncPress.ts): which verb, how many each way, and its words.
const { syncRepos, aheadTotal, behindTotal, syncVerb, SYNC_VERB, syncMeta, syncSummary, syncLine, syncLineIcon, syncTip, syncWhat } = useSyncPress(scannable);
// Every push funnels through `pushFlow.askSync` (the bar and both row pills), the one place a refusal becomes a
// question, which is also why useChanges exports no one-repo push.

// One line, the width this ~270px panel can spend on status.
const stageLine = computed<string | undefined>(() => {
    if (pushFlow.running.value) {
        // The run carries the label it was asked with; the verb that label belongs to says its running word.
        const verb = pushFlow.pending.value?.verb;
        const running = Object.values(SYNC_VERB.value).find((entry) => entry.label === verb)?.running ?? SYNC_VERB.value.push.running;
        return t(`workspace.reviewPanel.runningFor`, { running, elapsed: formatElapsed((now.value - pushFlow.since.value) / 1000) });
    }
    const sent = pushFlow.pushed.value;
    return sent === undefined ? undefined : t(`workspace.reviewPanel.pushedWhat`, { what: sent.what });
});

/* Closing a card hides its question but does not change the verdict. */
const heldLine = computed<string | undefined>(() => {
    const held = pushFlow.held.value;
    return held === undefined ? undefined : `${held.question.title} · ${timeAgo(held.at, { now: now.value })}`;
});

// What the press shows, and what the button beside it does instead.
const heldTip = computed((): Tip | undefined => {
    const held = pushFlow.held.value;
    return held === undefined
        ? undefined
        : {
              title: t(`workspace.reviewPanel.whatHappened`),
              rows: [{ label: t(`workspace.reviewPanel.command`), value: held.question.command ?? `` }],
              note:
                  hookSkippedWhy(hooksSkippedIn(held.runs)) ??
                  t(`workspace.reviewPanel.retriesWithHooks`, { verb: syncMeta.value?.label ?? words.value.push }),
          };
});

// The offer and the run are one control in three states, not stacked rows — the control that was clicked is the
// control that reports, and the one that keeps reporting after the answer was closed. Also the only place sync is
// mentioned now; the per-row pills it replaced turned every repo row into a remote dashboard.
const outgoing = computed<"flow" | "held" | "offer" | undefined>(() =>
    stageLine.value !== undefined ? `flow` : heldLine.value !== undefined ? `held` : syncMeta.value !== undefined ? `offer` : undefined,
);
const pushPress = computed(() => syncMeta.value !== undefined && (outgoing.value === `offer` || outgoing.value === `held` || pushFlow.running.value));
// A held verdict as the panel's other notices are drawn: the card's question, how long ago, and Open to bring it back.
const heldNotice = computed<NoticeModel | undefined>(() => {
    const held = pushFlow.held.value;
    if (outgoing.value !== `held` || held === undefined) {
        return undefined;
    }
    const ago = timeAgo(held.at, { now: now.value });
    return {
        tone: `warning`,
        title: held.question.title,
        detail: pushFlow.heldStale.value ? `${ago} · ${t(`workspace.reviewPanel.filesChangedSince`)}` : ago,
        action: { label: t(`ui.action.open`), run: pushFlow.reopen },
    };
});
// The bar's one reading line, picked by commitBar.ts from every source that wants it.
const runLine = useRunLine(changes.deriving);
const bar = computed(() =>
    barLine({
        changes: changes.count.value,
        conflicts: blockedByConflicts.value,
        run: runLine.value,
        committing: committingNow.value,
        refused: blockerNotice.value,
        queued: saidInBox.value ? undefined : queuedWords.value,
        outgoing: outgoing.value,
        chipNotice: boxIsYours.value ? chipNotice.value : undefined,
        noUpstream: outgoing.value === `offer` && behindTotal.value === 0 && aheadTotal.value === 0,
    }),
);
// The message field and its Commit: with something to commit, and from the moment work is on its way in until its commit
// has been said. The box used to come in with the files and go with them, moving everything under it both times, and work
// landing in a clean tree had no Commit to press.
const boxStands = computed(() => changes.count.value > 0 || (changes.loaded.value && changes.arriving.value.length > 0) || pressed.value !== `idle`);
// Commit and the sync share one bar under the message field, so the bar stands whenever either has something to say.
const actionBar = computed(() => boxStands.value || outgoing.value !== undefined || blockerNotice.value !== undefined);
// A clean tree, once anyone can claim it (mid-land its chip speaks), read before the press that acts on it (2026-12-04).
const clean = computed(() => changes.loaded.value && changes.count.value === 0 && !changes.landing.value && !boxStands.value);
// With nothing to commit the bar's line is the sentence for what the press sends, so the press needs no count of its own.
const restLine = computed(() => (!boxStands.value && outgoing.value === `offer` ? syncLine.value : undefined));
// Commit keeps the primary slot while there's anything to record, so the two buttons are never both full-weight.
const syncTier = computed<ButtonTier>(() => (boxStands.value ? `boring` : `accent`));
// Every repo with a remote — the honest scope for a verb whose whole job is proving a stale zero wrong.
const fetchable = computed(() => scannable.value.filter((repo) => syncable(repo)).map((repo) => repo.repo));
const fetchTip = computed((): Tip => ({
    title: t(`workspace.reviewPanel.fetch`),
    rows: [{ label: t(`workspace.reviewPanel.repoLabel`, {}, fetchable.value.length), value: fetchable.value.length }],
}));

// Pulled down, a phone's list asks the remotes too: "anything new?" is what the gesture means, and the bar's own Fetch
// stands there only once there is something to send.
const pulled = async (): Promise<void> => {
    await changes.refresh();
    if (canShip.value && !changes.actionBusy.value && fetchable.value.length > 0) {
        await changes.fetchRepos(fetchable.value);
    }
};

// Deliberately no rules of its own: the column's tab strip above already draws the one line this column gets. Blocks
// are told apart by their own padding; a control with its own edge (the field, the button) carries what a rule would
// have.
// One click, every repo with remote work: git can't span remotes, so this fans out into one real sync per repo.
const doSync = (): void =>
    pushFlow.askSync(syncMeta.value?.label ?? words.value.sync, syncWhat(), syncRepos.value.map(syncTarget));

// Hover-revealed but always laid out, so revealing on hover never moves the button out from under the pointer.
const ROW_ACTION = `opacity-0 transition-opacity focus-visible:opacity-100 group-hover/repo:opacity-100`;

// Counts every side the row is showing (so a filter narrows it too), plus the daemon-truncated remainder.
// Not the rows a scratch folder stands for (listed or cut), which have their own row and which no save records.
const repoCount = (repo: RepoChanges): number => sidesOf(repo).reduce((total, section) => total + section.changes.length, truncatedRecordable(repo));

// A count earns its pixels only where the rows it counts are NOT all on screen already — folded, multi-sided,
// or truncated. Expanded, single-sided and complete, the figure is deleted: the rows are right there to count.
const showRepoCount = (repo: RepoChanges): boolean =>
    repoCount(repo) > 0 && (collapsed.value.has(repo.repo) || sidesSplit(repo) || truncatedRecordable(repo) > 0);

// Each rank that is actually DRAWN (side, module) pushes the rows below it one 16px step (see LEAD); a rank that isn't
// drawn costs nothing, so a shallow list (one repo, one side, no grouping) stays shallow instead of indenting for
// headings that aren't there. Measured from the repo block's 4px inset, so rank 0 lands on the repo name's column (24px).
const RANK_INDENT: readonly string[] = [`pl-5`, `pl-9`, `pl-13`];
const rowIndent = (repo: RepoChanges, side: GitDiffSide): string =>
    RANK_INDENT[(sidesSplit(repo) ? 1 : 0) + (moduleRow(repo, side) ? 1 : 0)] ?? `pl-13`;
// The module heading sits one step above its rows, on whichever step the side header left free.
const moduleIndent = (repo: RepoChanges): string => (sidesSplit(repo) ? `pl-9` : `pl-5`);

// The same fold as `soleSide`, one level down: a section whose rows are all in one module states it on the
// section's own row instead of a heading over a single row. Only where there's a section row to fold into.
const soleBucket = (repo: string, side: GitDiffSide): ModuleGroup<WorkingChange> | undefined => {
    const view = viewOf(repo, side);
    return view.named && view.buckets.length === 1 ? view.buckets[0] : undefined;
};
const moduleRow = (repo: RepoChanges, side: GitDiffSide): boolean =>
    viewOf(repo.repo, side).named && !(sidesSplit(repo) && soleBucket(repo.repo, side) !== undefined);

// Where a failed action gets drawn: the repo's own row, or the commit box for a commit spanning repos.
const failureIn = (scope: string) => changes.failures.value.get(scope);

// What an agent is asked about a repo git left mid-operation, or could not read at all (gitFixes.ts).
const operationFixOf = (group: RepoChanges, operation: string) =>
    operationFix({ repo: group.repo, title: t(`workspace.reviewPanel.inProgress`, { operation }), operation, conflicted: group.conflicted.map((change) => change.path) });
const unreadableFixOf = (group: RepoChanges) =>
    unreadableFix({ repo: group.repo, title: `${t(`workspace.reviewPanel.couldntReadRepo`)}: ${group.repo}`, reason: group.error ?? `` });

// Failures with no row to land on: a fetch or push that fails in a CLEAN repo, which no longer has a row of
// its own now that ahead/behind moved to the outgoing block. Surface under the block that fired them, naming their
// repo.
const strayFailures = computed<readonly ({ readonly repo: string } & ActionFailure)[]>(() =>
    [...changes.failures.value]
        .filter(([scope]) => scope !== COMMIT_SCOPE && !dirty.value.some((repo) => repo.repo === scope))
        .map(([repo, failure]) => ({ repo, ...failure })),
);

// The bar under a phone's open diff (WorkspaceMobile.vue): the file's place in the list, and the row's own presses.
defineExpose({
    reading: computed(() => {
        const read = reading.current.value;
        const busy = changes.actionBusy.value;
        return {
            index: reading.index.value,
            total: reading.total.value,
            step: reading.step,
            verb: read === undefined || !canShip.value ? undefined : { ...rowVerb(read.row.repo, read.row.side, read.change), busy },
            discard:
                read === undefined || !canShip.value || stopsTracking(read.row.side, read.change)
                    ? undefined
                    : { busy: busy || discardingIn(read.row.repo), run: () => askDiscardRow(read.row, read.change) },
        };
    }),
});
</script>

<template>
    <div ref="panelEl" class="flex min-h-0 flex-1 flex-col">
        <!-- No header row of its own: the mode switch above already reads "Changes" with the count. -->
        <MainLineBanner :repos="changes.repos.value" />

        <AccessNote v-if="!canShip" :reason="{ kind: `tier`, floor: `maintainer` }" :place="words.changes" class="shrink-0 px-2 py-1.5" />

        <!-- The one genuinely panel-wide failure: the review set itself couldn't be read, so nothing below is trustworthy. -->
        <Notice v-if="changes.error.value" tone="danger" size="sm" class="mx-2 mt-2 shrink-0">
            <span class="block font-medium">{{ t(`workspace.reviewPanel.couldntReadChanges`) }}</span>
            <span class="block break-words text-muted">{{ changes.error.value }}</span>
        </Notice>

        <!-- Commit box first (VSCode's placement). It records the index — staging is the selection. Commit and the sync
             share one bar inside the field's frame (CommitField), so the box costs the field and a single row of presses,
             and every line the bar says starts on the message's own column. A container, so the bar thins against its
             own width (sidebar, phone or pop-out) rather than the window's. Every block stands 8px under the one above,
             boxes on the panel's 8px edge, loose text (bare bar, empty list) on the header tabs' 12px column. A phone has
             it under the list instead, at the thumb and against the keyboard, as an agent's review ends in its Land. -->
        <div
            v-if="(canShip && actionBar) || (clean && !mobile)"
            class="@container flex shrink-0 flex-col gap-2 px-2 pt-2 max-md:order-last max-md:border-t max-md:border-line max-md:bg-card max-md:pb-2"
        >
            <!-- The lit chip's message being written, or why none was, reports inside the field it is filling. With nothing
                 to commit there is no field: the clean line and the bar are two status rows, the press on the one it acts on. -->
            <div class="flex flex-col gap-0.5">
                <p v-if="clean && !mobile" class="flex min-h-6.5 items-center gap-1.5 pl-1 text-xs text-muted max-md:min-h-8">
                    <span :class="LEAD"><Icon name="check" class="text-2xs text-success" /></span>{{ t(`workspace.reviewPanel.noUncommittedChanges`) }}
                </p>
                <CommitField
                    v-if="canShip && actionBar"
                    ref="commitField"
                    v-model="commitMessage"
                    :bare="!boxStands"
                    :placeholder="(saidInBox ? queuedWords : chipNotice) ?? commitPlaceholder"
                    :draft="filterDraft"
                    :draft-title="filterLabel"
                    @submit="doCommit"
                >
                    <template #bar>
                        <!-- The bar's own width says the one thing its buttons can't (commitBar.ts picks which). A line that matters
                             keeps a floor (basis), so a narrow box wraps the buttons under it rather than cutting it to nothing; at
                             rest there is no line, and it is never shorter than a press. -->
                        <div class="flex min-h-6.5 flex-wrap items-center justify-end gap-x-1 gap-y-1 max-md:min-h-8">
                            <IndexRunPrompt />
                            <!-- A commit from this box spins its own press, so the line says only the words; a stage run keeps a spinner. -->
                            <IndexRunLine v-if="bar.kind === `run`" :line="bar.line" :pressed="commitRunning" />
                            <span v-else-if="bar.kind === `conflicts`" :class="BAR_LINE" class="text-danger">
                                {{ t(`workspace.reviewPanel.resolveConflictsFirst`) }}
                            </span>
                            <!-- The press says each of these itself, so the words are context and give way to the buttons. -->
                            <BarWords v-else-if="bar.kind === `committing` || bar.kind === `queued`" :words="bar.words" />
                            <span v-else-if="bar.kind === `refused`" :class="BAR_LINE" class="text-warning" v-tooltip.right.overflow="bar.reason">
                                {{ bar.reason }}
                            </span>
                            <PushLine v-else-if="bar.kind === `push`" :line="stageLine ?? ``" :pressed="pushPress" />
                            <span v-else-if="bar.kind === `chip`" :class="BAR_LINE" class="text-muted" v-tooltip.right.overflow="bar.notice">
                                {{ bar.notice }}
                            </span>
                            <span v-else-if="restLine && (bar.kind === `rest` || bar.kind === `no-upstream`)" class="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
                                <span :class="LEAD"><Icon :name="syncLineIcon" class="text-2xs text-muted" /></span>
                                <span class="truncate whitespace-nowrap" v-tooltip.bottom="syncTip">{{ restLine }}</span>
                            </span>
                            <!-- Context, not a reason, so it gives way to the buttons rather than wrapping them. -->
                            <span v-else-if="bar.kind === `no-upstream`" class="flex min-w-0 flex-1 items-center gap-1.5 text-2xs text-subtle">
                                <span class="truncate whitespace-nowrap">{{ t(`workspace.reviewPanel.noUpstreamYet`) }}</span>
                            </span>
                            <span v-else class="flex-1"></span>
                            <div class="ml-auto flex flex-wrap items-center justify-end gap-1">
                                <!-- Show terminal controls only when a terminal exists. -->
                                <button
                                    v-if="outgoing === `flow` && pushFlow.running.value && pushFlow.terminal.value !== undefined"
                                    type="button"
                                    :class="[ICON_BUTTON, 'max-md:h-8 max-md:w-8']"
                                    @click="pushFlow.showTerminal"
                                    v-tooltip.top="t(`workspace.reviewPanel.watchRun`)"
                                    :aria-label="t(`workspace.reviewPanel.watchRun`)"
                                >
                                    <Icon name="terminal" class="text-2xs" />
                                </button>
                                <!-- Fetch lives with the number it refreshes, and there's one of it now: its scope is every repo with a
                                     remote. A cloud, not ↻, which the view header already spends on rescanning the tree. Gone while a
                                     stage run has the line or a commit is on its way: it couldn't be pressed then, and a dead press beside
                                     the running one was clutter. A queued commit's cross takes its place, so nothing else moves.
                                     A phone pulls the list down for it. -->
                                <button
                                    v-if="!mobile && outgoing === `offer` && bar.kind !== `run` && pressed === `idle`"
                                    type="button"
                                    :class="ICON_BUTTON"
                                    :disabled="changes.actionBusy.value"
                                    @click="changes.fetchRepos(fetchable)"
                                    v-tooltip.top="fetchTip"
                                    :aria-label="t(`workspace.reviewPanel.fetchEveryRepo`)"
                                >
                                    <Icon name="cloud-download" class="text-2xs" />
                                </button>
                                <CommitPress
                                    v-if="boxStands"
                                    :face="commitFace"
                                    :state="pressed"
                                    :disabled="!commitReady && !canQueue && !(mobile && messageMissing)"
                                    :tip="tip"
                                    @press="doCommit"
                                    @cancel="cancel"
                                />
                                <!-- After Commit, in order. It spins in place through its run, the line beside it keeping the clock. Its
                                     word gives way first in a narrow box: the arrow and count carry it, the hover and spoken name the rest. -->
                                <Button
                                    v-if="pushPress && syncMeta"
                                    size="small"
                                    thumb
                                    :tier="syncTier"
                                    class="shrink-0 whitespace-nowrap"
                                    :disabled="changes.actionBusy.value || commitRunning || pushFlow.running.value"
                                    :loading="pushFlow.running.value"
                                    v-tooltip.bottom="syncTip"
                                    :aria-label="`${syncMeta.label} ${syncSummary}`"
                                    @click="doSync"
                                >
                                    <Icon :name="syncMeta.icon" /><span :class="restLine ? `` : `hidden @2xs:inline`">{{ syncMeta.label }}</span>
                                    <!-- How much the press moves, on the press itself. One direction needs only the number, since the
                                         verb and its arrow already say which way; Sync moves both, so each number keeps its arrow. -->
                                    <span v-if="!restLine && syncVerb === `sync`" class="inline-flex items-center gap-1 tabular-nums opacity-70" aria-hidden="true">
                                        <span class="inline-flex items-center"><Icon name="arrow-down" class="text-3xs" />{{ behindTotal }}</span>
                                        <span v-if="aheadTotal > 0" class="inline-flex items-center"
                                            ><Icon name="arrow-up" class="text-3xs" />{{ aheadTotal }}</span
                                        >
                                    </span>
                                    <span v-else-if="!restLine && syncVerb === `push` && aheadTotal > 0" class="tabular-nums opacity-70" aria-hidden="true">{{
                                        aheadTotal
                                    }}</span>
                                    <span v-else-if="!restLine && syncVerb === `pull`" class="tabular-nums opacity-70" aria-hidden="true">{{ behindTotal }}</span>
                                </Button>
                            </div>
                        </div>
                    </template>
                </CommitField>
            </div>
            <!-- A closed push card's verdict, kept under the press that raised it, which retries it from the bar above.
                 The one state that takes a row, since the card needs the width: a tinted strip, as every other notice
                 here, with Open bringing the card back. -->
            <Notice v-if="heldNotice" :of="heldNotice" size="sm" v-tooltip.right="heldTip" />
            <template v-if="boxStands">
                <!-- A warning, not a gate — the commit is the user's to make, and `reset --soft` undoes it. -->
                <Notice v-if="atRisk.length > 0" tone="warning" size="sm">
                    <span class="break-words">
                        {{ t(`workspace.reviewPanel.agentEditing`, { paths: atRisk.join(`, `), action: commitLabel }, atRisk.length) }}
                    </span>
                    <template v-if="unaffected.length > 0" #actions>
                        <Button
                            size="small"
                            tier="boring"
                            class="whitespace-nowrap"
                            :disabled="!commitReady"
                            @click="() => runCommit(unaffected)"
                            v-tooltip.right="t(`workspace.reviewPanel.commitsRepos`, { repos: unaffected.map((group) => group.repo).join(`, `) })"
                        >
                            <Icon name="check" class="mr-1 text-2xs" />{{ t(`workspace.reviewPanel.commit`) }}
                            {{ unaffected.length === 1 ? unaffected[0]!.repo : t(`workspace.reviewPanel.otherRepos`, { count: unaffected.length }) }}
                        </Button>
                    </template>
                </Notice>
                <!-- A commit spans every staged repo, so its failure belongs to the box that fired it, message still in the input. -->
                <GitFailureNotice
                    v-if="failureIn(COMMIT_SCOPE)"
                    :failure="failureIn(COMMIT_SCOPE)!"
                    :dismiss-label="t(`workspace.reviewPanel.dismissCommitError`)"
                    @dismiss="changes.dismissFailure(COMMIT_SCOPE)"
                />
            </template>
        </div>

        <!-- A fetch or push that failed in a repo the list isn't showing; named by repo since it has no row to sit under. -->
        <GitFailureNotice
            v-for="failure in strayFailures"
            :key="failure.repo"
            :failure="failure"
            :title="t(`workspace.reviewPanel.in`, { action: failure.action, repo: failure.repo })"
            class="mx-2 mt-2 shrink-0"
            :dismiss-label="t(`workspace.reviewPanel.dismissError`, { repo: failure.repo })"
            @dismiss="changes.dismissFailure(failure.repo)"
        />
        <!-- A problem an automatic push met, standing while the daemon says it, with the one press it asks for. -->
        <BackupProblemNotices :pressed="changes.failures.value" class="mx-2 mt-2" />

        <!-- Whose work is in the tree, one line, only when an agent landed something. Each chip stages that work and
             narrows the list to it (toggleOrigin), so it heads the list it narrows: choosing what to commit happens in
             one place, chips and row checkmarks together. Disabled while a git action runs, like every other index verb.
             One line at any width: agent chips shrink by cutting their names (logo and count stay, the hover card names
             them), and only once nothing is left to cut does the row scroll sideways rather than wrap into a stack.
             The 2px above and below keep a focus ring inside the scroller's clip; the negative margin gives it back. -->
        <div v-if="chipRowShown" class="scrollbar-none -mb-0.5 flex shrink-0 items-center gap-1 overflow-x-auto pl-3 pr-2 pt-1.5 pb-0.5">
            <span class="shrink-0 text-2xs text-subtle">{{ t(`workspace.reviewPanel.from`) }}</span>
            <!-- allow(recipes): this legend's resting chips are hollow, a hairline edge and no sheet, the logo's hue (the same
                 hue its rows' badges wear) held back until hover. A filled one read as already lit next to the lit one's /15
                 wash, so "on" is the whole change at once: fill, hued edge and full-strength logo arriving together. -->
            <button
                v-for="entry in legend.agents"
                :key="entry.id"
                type="button"
                :class="[
                    ui.chip({ offer: scheduledChip === entry.id }, `group/origin min-w-0 max-w-full shrink`),
                    originFilter === entry.id ? ['chip-blade border-current/30', originHue(entry.id).chip] : '',
                    scheduledChip === entry.id ? originHue(entry.id).chip : '',
                    originFilter !== entry.id && scheduledChip !== entry.id ? ['border-line bg-transparent', originFilter === undefined ? '' : 'opacity-40'] : '',
                ]"
                v-selection-blade="originFilter === entry.id"
                :disabled="(changes.actionBusy.value || commitRunning) && !schedule.holds(entry.id)"
                @click="schedule.press(entry.id)"
                @mouseenter="showOrigins($event, [entry.id])"
                @mouseleave="hoverCard?.hide()"
                :aria-label="originChipLabel(entry.id, entry.files)"
                :aria-pressed="originFilter === entry.id || scheduledChip === entry.id"
            >
                <span
                    class="relative flex shrink-0 transition-opacity"
                    :class="[originHue(entry.id).text, originFilter === entry.id ? '' : 'opacity-60 group-hover/origin:opacity-100']"
                >
                    <Icon v-if="schedule.lands(entry.id)" name="spinner" spin class="text-2xs" />
                    <ProviderLogo v-else-if="originProvider(entry.id)" :provider="originProvider(entry.id)!" class="text-2xs" />
                    <Icon v-else name="sparkles" class="text-2xs" />
                    <!-- A dot on the logo's corner means more of the session's work is to come: its count is an instalment, not a
                         total. Worn by the logo rather than beside it, so the chip leads with one mark, not a row. -->
                    <span
                        v-if="originMark(entry.id)"
                        class="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full"
                        :class="originMark(entry.id)!.dot"
                    ></span>
                    <!-- The same corner, spent on a different wait: the chip's commit-message sentence still being written. -->
                    <span
                        v-else-if="originDrafting(entry.id)"
                        class="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-current opacity-60"
                    ></span>
                </span>
                <!-- Named on every chip, cut short: two sessions on one provider differ by little else. Lit, the label cedes
                     its cross's room, so lighting recolours the chip in place instead of wrapping the row. Label and
                     count share a baseline, the count a step smaller: full-size digits stand at cap height and read as
                     floating above a lowercase name, which centring each box on its own could never fix. -->
                <span class="flex min-w-0 items-baseline gap-1">
                    <span class="min-w-0 truncate" :class="originFilter === entry.id ? 'max-w-20' : 'max-w-24'">{{ originLabel(entry.id) }}</span>
                    <span class="shrink-0 text-[0.625rem] tabular-nums opacity-70">{{ entry.files }}</span>
                </span>
                <!-- The way out, drawn only on the chip that's hiding rows: a cross means "clear this" without a word. -->
                <Icon v-if="originFilter === entry.id || scheduledChip === entry.id" name="times" class="shrink-0 text-[0.6rem] opacity-70" />
            </button>
            <ArrivingChip v-for="agent in schedule.incoming.value" :key="agent.id" :agent="agent" :scheduled="scheduledChip === agent.id" @press="schedule.press(agent.id)" />
            <!-- allow(recipes): hollow at rest, as the chips beside it -->
            <button
                v-if="legend.yours > 0"
                type="button"
                class="shrink-0"
                :class="[ui.chip({ on: originFilter === YOURS }), originFilter === YOURS ? 'chip-blade' : 'border-line bg-transparent', originFilter !== undefined && originFilter !== YOURS ? 'opacity-40' : '']"
                v-selection-blade="originFilter === YOURS"
                :disabled="changes.actionBusy.value || commitRunning"
                :aria-pressed="originFilter === YOURS"
                @click="schedule.press(YOURS)"
                v-tooltip.right="{ title: t(`workspace.reviewPanel.ownEdits`), note: t(`workspace.reviewPanel.alsoTerminalChats`) }"
            >
                <span class="flex items-baseline gap-1">
                    <span>{{ t(`workspace.reviewPanel.you`) }}</span>
                    <span class="text-[0.625rem] tabular-nums opacity-70">{{ legend.yours }}</span>
                </span>
                <Icon v-if="originFilter === YOURS" name="times" class="shrink-0 text-[0.6rem] opacity-70" />
            </button>
        </div>

        <!-- 8px under the block above, as every block over it stands; the first row's wash starts there. -->
        <component :is="mobile ? PullToRefresh : `div`" v-bind="mobile ? { onRefresh: pulled } : {}" class="min-h-0 flex-1 overflow-auto pt-2 pb-1">
            <!-- Loading appears only before the first answer. A land under way is said on its FROM chip above. -->
            <p v-if="!changes.loaded.value && !changes.error.value" class="px-3 py-2 text-2xs text-subtle">
                {{ t(`workspace.words.loadingChanges`) }}
            </p>
            <EmptyState v-if="clean && mobile" icon="check" :title="t(`workspace.reviewPanel.noUncommittedChanges`)" class="py-16" />

            <!-- Unscannable repositories remain visible with Git's reason and no actions. -->
            <div v-for="group in unscannable" :key="group.repo" class="mt-1 px-1 first:mt-0">
                <!-- The warning icon occupies the chevron slot so rows stay aligned. -->
                <div class="flex min-w-0 items-center gap-1.5 rounded-md py-1.5 pl-1 pr-1">
                    <span :class="LEAD"><Icon name="exclamation-triangle" class="text-2xs text-danger" /></span>
                    <span class="min-w-0 truncate text-xs font-medium text-content">{{ group.repo }}</span>
                </div>
                <Notice tone="danger" size="sm" class="mx-1 mb-1.5">
                    <span class="block font-medium">{{ t(`workspace.reviewPanel.couldntReadRepo`) }}</span>
                    <span class="line-clamp-4 break-words text-muted" v-tooltip.top.overflow="group.error">{{ group.error }}</span>
                    <template #actions><FixWithAgent :fix="unreadableFixOf(group)" /></template>
                </Notice>
            </div>

            <!-- Committing repositories stay listed but dim while their lock is held. -->
            <div
                v-for="group in dirty"
                :key="group.repo"
                class="group/repo mt-1 px-1 transition-opacity first:mt-0"
                :class="committing.includes(group.repo) && `pointer-events-none opacity-50`"
            >
                <!-- One row per repo, about the files under it: identity, then the sole side's rank/verb, then discard. -->
                <div class="ui-row-select flex items-center gap-1 rounded-md pr-1">
                    <button
                        type="button"
                        class="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1 text-left max-md:min-h-11"
                        @click="toggleGroup(group.repo)"
                    >
                        <!-- The chevron is the repository row's only leading icon. -->
                        <span :class="LEAD">
                            <Icon class="text-2xs text-subtle" :name="collapsed.has(group.repo) ? 'chevron-right' : 'chevron-down'" />
                        </span>
                        <!-- Both names truncate together, the branch three times as fast — it's the annotation, the repo is the heading. -->
                        <span class="min-w-0 truncate text-xs font-medium text-content" v-tooltip.top.overflow="group.repo">{{ group.repo }}</span>
                        <span v-if="group.branch !== undefined" class="flex min-w-0 max-w-24 shrink-3 items-center gap-0.5 text-2xs text-subtle">
                            <Icon name="fork" class="shrink-0 text-[0.6rem]" />
                            <!-- Repository and branch names truncate and reveal their full text on hover. -->
                            <span class="min-w-0 truncate" v-tooltip.top.overflow="group.branch">{{ group.branch }}</span>
                        </span>
                    </button>

                    <!-- The sole side's name, count and verb as one cluster ("STAGED 2 ↺"); never drawn once a repo has two sides. -->
                    <span
                        v-if="soleSide(group)"
                        class="shrink-0 text-2xs font-medium"
                        :class="soleSide(group)!.side === 'conflicted' ? 'text-danger' : 'text-subtle'"
                        >{{ soleSide(group)!.label }}</span
                    >

                    <!-- A number, not a pill, and only where the rows it counts aren't already on screen — see showRepoCount. -->
                    <span v-if="showRepoCount(group)" class="shrink-0 px-0.5 text-2xs tabular-nums text-muted">{{ repoCount(group) }}</span>

                    <button
                        v-if="mobile && canShip"
                        type="button"
                        :class="rowGlyph(`subtle`)"
                        aria-haspopup="menu"
                        :aria-label="t(`chat.chatTurnDeliverables.moreFor`, { name: group.repo })"
                        @click="openRepoSheet($event, group)"
                    >
                        <Icon name="ellipsis" :class="GLYPH_ICON" />
                    </button>
                    <!-- The sole side's own verb, hoisted onto this row; with two sides it moves back to each side's own header. -->
                    <button
                        v-if="canShip && soleSide(group)"
                        type="button"
                        :class="rowGlyph()"
                        :disabled="changes.actionBusy.value"
                        v-action="() => stageSide(group, soleSide(group)!.side)"
                        v-tooltip.right="sideVerbTip(group, soleSide(group)!.side)"
                        :aria-label="t(`workspace.reviewPanel.in2`, { side: sideVerbHint(group, soleSide(group)!.side), repo: group.repo })"
                    >
                        <Icon :name="INDEX_VERB[soleSide(group)!.side].icon" :class="GLYPH_ICON" />
                    </button>
                    <!-- Two sides carry their verbs on their own headers; the column stays, so the count ends where a side's label would. -->
                    <span v-else :class="GLYPH_GAP" aria-hidden="true"></span>
                    <button
                        v-if="!mobile && canShip && discardable(group)"
                        type="button"
                        :class="rowGlyph(`muted`, ROW_ACTION)"
                        :disabled="changes.actionBusy.value || discardingIn(group.repo)"
                        @click="askDiscardRepo(group)"
                        v-tooltip.top="t(`workspace.reviewPanel.discardAll`)"
                        :aria-label="t(`workspace.reviewPanel.discardAllChangesIn`)"
                    >
                        <Icon name="trash" class="text-2xs" />
                    </button>
                    <span v-else-if="!mobile" :class="GLYPH_GAP" aria-hidden="true"></span>
                </div>

                <!-- A failed fetch/pull/push/discard/stage for this repo, under the row that caused it, in git's own words. -->
                <GitFailureNotice
                    v-if="failureIn(group.repo)"
                    :failure="failureIn(group.repo)!"
                    class="mx-1 mb-1.5 mt-0.5"
                    :dismiss-label="t(`workspace.reviewPanel.dismissError`, { repo: group.repo })"
                    @dismiss="changes.dismissFailure(group.repo)"
                />

                <!-- What runs here that the rows can't show, both reported by the daemon so a reload keeps the line: a discard waiting
                     minutes on its restore point, or a land's generated files being written, which a Commit here waits for. -->
                <p v-if="discardingIn(group.repo) || changes.deriving.value.includes(group.repo)" class="mx-1 mb-1.5 mt-0.5 flex items-center gap-1.5 text-2xs text-muted" aria-live="polite">
                    <span :class="LEAD"><Icon name="spinner" spin class="text-2xs" /></span>{{ discardingIn(group.repo) ? t(`workspace.words.discarding`) : t(`workspace.reviewPanel.deriving`) }}
                </p>

                <!-- Conflicts come from operations left by an external terminal. -->
                <Notice v-if="group.operation" tone="warning" size="sm" class="mx-1 mb-1.5 mt-0.5">
                    <span class="block font-medium">{{ t(`workspace.reviewPanel.inProgress`, { operation: group.operation }) }}</span>
                    <span class="block text-muted">{{ t(`workspace.reviewPanel.resolveConflictsStageTo`, { operation: group.operation }) }}</span>
                    <template #actions>
                        <!-- Finishing it is the fix; aborting throws the half-done work away, so it is the quieter press. -->
                        <FixWithAgent :label="t(`workspace.reviewPanel.resolveWithAgent`)" tier="accent" :fix="operationFixOf(group, group.operation)" />
                        <Button
                            v-if="canShip"
                            size="small" tier="boring"
                            tone="warning"
                            class="shrink-0"
                            :disabled="changes.actionBusy.value"
                            @click="changes.abortOperation(group.repo)"
                            v-tooltip.top="{
                                title: t(`workspace.reviewPanel.abortOperation`, { operation: group.operation }),
                                note: t(`workspace.reviewPanel.restorePointFirst`),
                            }"
                        >
                            {{ t(`workspace.reviewPanel.abort`) }}
                        </Button>
                    </template>
                </Notice>

                <!-- Untracked paths shaped like scratch: every stage-everything leaves them out, so Commit all does too. -->
                <ScratchLeftOut
                    v-if="group.scratch !== undefined"
                    :scratch="group.scratch"
                    :busy="!canShip || changes.actionBusy.value || discardingIn(group.repo)"
                    @delete="askDiscardFolder(group, $event)"
                />

                <!-- No empty-repo guard needed here — `dirty` is the list, and a repo with no rows isn't in it. -->
                <div v-if="!collapsed.has(group.repo)" class="pb-1">
                    <!-- One block per git side (conflicts, staged, unstaged); the header's action is whole-side, ignoring selection. -->
                    <template v-for="section in sidesOf(group)" :key="`${group.repo}/${section.side}`">
                        <!-- No count beside it: the rows under it are the tally, and the repo's row counts them all. -->
                        <SectionHeader
                            v-if="sidesSplit(group)"
                            :label="section.label"
                            :tone="section.side === 'conflicted' ? 'danger' : 'neutral'"
                            density="dense"
                            class="pl-5 pr-1 pt-1"
                        >
                            <!-- The section's only module, said here instead of on its own row below it — see soleBucket. -->
                            <template v-if="soleBucket(group.repo, section.side)" #info>
                                <ModuleLabel :name="soleBucket(group.repo, section.side)!.name" :packaged="soleBucket(group.repo, section.side)!.packaged" />
                            </template>
                            <template #actions>
                                <!-- The rows' own gap, so the verb stands in its column over theirs. -->
                                <span class="flex items-center gap-1">
                                    <!-- Always drawn: what moves a row across the index stays on screen, what destroys work waits for a hover. -->
                                    <button
                                        v-if="canShip"
                                        type="button"
                                        :class="rowGlyph()"
                                        :disabled="changes.actionBusy.value"
                                        v-action="() => stageSide(group, section.side)"
                                        v-tooltip.right="sideVerbTip(group, section.side)"
                                        :aria-label="t(`workspace.reviewPanel.in2`, { side: sideVerbHint(group, section.side), repo: group.repo })"
                                    >
                                        <Icon :name="INDEX_VERB[section.side].icon" :class="GLYPH_ICON" />
                                    </button>
                                    <span v-if="!mobile" :class="GLYPH_GAP" aria-hidden="true"></span>
                                </span>
                            </template>
                        </SectionHeader>

                        <!-- Hundreds of files open on a screenful of rows, the rest drawn behind them: many small modules held back
                             whole, one large one by its own rows. -->
                        <ListFill :pitch="bucketPitch(viewOf(group.repo, section.side))">
                            <template v-for="bucket in viewOf(group.repo, section.side).buckets" :key="`${group.repo}/${section.side}/${bucket.key}`">
                                <!-- Each module label is shown once for its row group. -->
                                <div v-if="moduleRow(group, section.side)" class="flex items-center pt-2" :class="moduleIndent(group)">
                                    <ModuleLabel :name="bucket.name" :packaged="bucket.packaged" />
                                </div>
                                <ListFill :pitch="rowPitch">
                                    <template v-for="change in bucket.rows" :key="`${group.repo}/${section.side}/${change.path}`">
                                        <!-- The kit's one pick: ink on the row's name, no fill, and nothing added under the pointer. -->
                                        <div
                                            class="ui-row-select group/file flex items-stretch gap-1 rounded pr-1"
                                            :data-row="rowKey({ repo: group.repo, side: section.side, path: change.path })"
                                            @pointerenter="near(diffRow(group.repo, section.side, change))"
                                            @pointerleave="away()"
                                            @focusin="near(diffRow(group.repo, section.side, change))"
                                            @contextmenu="openRowMenu($event, { repo: group.repo, side: section.side, path: change.path }, change)"
                                            :class="{ 'ui-row-select-on': isSelected({ repo: group.repo, side: section.side, path: change.path }) }"
                                        >
                                            <!-- No indent guide or origin rail down the left: the status mark sits under its heading's first letter, and
                                                 the origin chips below carry which agent touched the file. -->
                                            <button
                                                type="button"
                                                class="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left max-md:min-h-11"
                                                :class="rowIndent(group, section.side)"
                                                v-longpress="
                                                    mobile
                                                        ? (event: PointerEvent) =>
                                                              holdRow(event, group, { repo: group.repo, side: section.side, path: change.path }, change)
                                                        : undefined
                                                "
                                                @click="clickRow({ repo: group.repo, side: section.side, path: change.path }, change, $event)"
                                                @dblclick="openDiff(group.repo, section.side, change, 'keep')"
                                            >
                                                <!-- One step under its heading: the letter's slot starts where the heading's label does. -->
                                                <span :class="LEAD"><ChangeStatusMark :status="change.status" /></span>
                                                <!-- How a changed file is named, shared with the agent review's own rows — see ChangeRowName. -->
                                                <ChangeRowName
                                                    :path="change.path"
                                                    :label="changeLabel(group.repo, change)"
                                                    :named="viewOf(group.repo, section.side).named"
                                                />
                                                <ChangeRowTags :change="change" :scratch="group.scratch ?? []" />
                                                <!-- Provider chips show before the file name when the panel has room. -->
                                                <span
                                                    v-if="showRowOrigins(group, change)"
                                                    class="flex shrink-0 items-center gap-0.5"
                                                    @mouseenter="showOrigins($event, originsOf(group, change))"
                                                    @mouseleave="hoverCard?.hide()"
                                                >
                                                    <span
                                                        v-if="wide && originsOf(group, change).length === 1"
                                                        class="max-w-24 truncate text-2xs"
                                                        :class="originHue(originsOf(group, change)[0]!).text"
                                                    >
                                                        {{ originLabel(originsOf(group, change)[0]!) }}
                                                    </span>
                                                    <span
                                                        v-for="id in originsOf(group, change).slice(0, 2)"
                                                        :key="id"
                                                        class="flex h-3.5 w-3.5 items-center justify-center rounded-full"
                                                        :class="originHue(id).chip"
                                                    >
                                                        <ProviderLogo v-if="originProvider(id)" :provider="originProvider(id)!" class="text-[0.55rem]" />
                                                        <Icon v-else name="sparkles" class="text-[0.55rem]" />
                                                    </span>
                                                    <span v-if="originsOf(group, change).length > 2" class="text-2xs text-subtle">
                                                        +{{ originsOf(group, change).length - 2 }}
                                                    </span>
                                                </span>
                                                <!-- The `of` value scales the badge against the largest addition. -->
                                                <ReviewStat :code="change.code" :additions="change.additions" :deletions="change.deletions" :of="heaviest" />
                                            </button>
                                            <!-- Index verbs stay quieter than file names so repeated rows read as texture. -->
                                            <button
                                                v-if="canShip"
                                                type="button"
                                                :class="rowGlyph(`subtle`, `self-center`)"
                                                :disabled="changes.actionBusy.value"
                                                v-action="() => rowVerb(group.repo, section.side, change).run()"
                                                v-tooltip.top="rowVerb(group.repo, section.side, change).label"
                                                :aria-label="`${rowVerb(group.repo, section.side, change).label}: ${change.path}`"
                                            >
                                                <Icon :name="rowVerb(group.repo, section.side, change).icon" :class="GLYPH_ICON" />
                                            </button>
                                            <!-- None on an embedded repository's row, which no discard reaches: its own glyph is the way out. -->
                                            <button
                                                v-if="!mobile && canShip && !stopsTracking(section.side, change)"
                                                type="button"
                                                :class="rowGlyph(`muted`, `self-center opacity-0 focus-visible:opacity-100 group-hover/file:opacity-100`)"
                                                :disabled="changes.actionBusy.value || discardingIn(group.repo)"
                                                @click="askDiscardRow({ repo: group.repo, side: section.side, path: change.path }, change)"
                                                v-tooltip.top="t(`ui.action.discard`)"
                                                :aria-label="t(`workspace.reviewPanel.discard2`, { path: change.path })"
                                            >
                                                <Icon name="trash" class="text-2xs" />
                                            </button>
                                        </div>
                                    </template>
                                </ListFill>
                            </template>
                        </ListFill>
                    </template>
                    <!-- The daemon's per-repo cap, said plainly so the list doesn't read as complete when it isn't. -->
                    <p v-if="truncatedRecordable(group) > 0" class="py-1 pl-5 pr-2 text-2xs text-subtle">
                        {{
                            t(`workspace.reviewPanel.moreShowingFirstStage`, {
                                group: truncatedRecordable(group),
                                group2: repoCount(group) - truncatedRecordable(group),
                            })
                        }}
                    </p>
                </div>
            </div>
        </component>

        <DiscardCard
            :target="pendingDiscard"
            :disabled="changes.actionBusy.value || (pendingDiscard?.groups ?? []).some((group) => discardingIn(group.repo))"
            @cancel="pendingDiscard = undefined"
            @confirm="confirmDiscard"
        />

        <!-- The same card the chat tab strip raises for a session, mounted at body so it clears this sidebar's narrow column. -->
        <HoverCard ref="hoverCard" />
        <ContextMenu ref="rowMenu" :model="rowMenuItems" />
        <ActionSheet v-model="sheetOpen" :header="sheet?.title" :actions="sheet?.actions ?? []" :from="sheetFrom">
            <p v-if="sheet?.from" class="-mt-1 truncate px-2 pb-2 text-xs text-muted">{{ t(`workspace.reviewPanel.landedBy`) }} {{ sheet.from }}</p>
        </ActionSheet>
    </div>
</template>
