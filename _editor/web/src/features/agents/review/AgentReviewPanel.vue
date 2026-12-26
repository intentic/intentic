<script setup lang="ts">
import {
    Await,
    Button,
    ChangeStatusMark,
    EmptyState,
    explorerColorClass,
    iconForEntry,
    Notice,
    ResizeSeam,
    SegmentedControl,
    StatusBadge,
    type Tip,
    ui,
    useBackDismiss,
    useDevice,
    useNarrow,
    recall,
    remember,
} from "@intentic/ui";
import type { Loaded } from "@intentic/extension-api";
import { isTestPath } from "@intentic/sandbox-contract/text/path-refs";
import type { WorkspaceModule } from "@intentic/sandbox-contract/schemas/git/git";
import type { LineStat } from "@intentic/code-read";
import { computed, nextTick, ref, type Ref, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { useOwnBar } from "../../../app/environments/nativeBar";
import { here, page } from "../../../lib/routes/links";
import ReviewStat from "../../../parts/workspace/ReviewStat.vue";
import { boxNameOf, openInSandbox } from "../../../models/fleet/fleetScope";
import { CONFLICT_ICON, reasonCopy } from "../../../models/conversations/review/conflictResolution";
import { type AgentDiffRow, agentDiffs, type AgentReviewFile, useAgentChanges } from "./useAgentChanges";
import { useAgentHistory } from "../fleet/useAgentHistory";
import { documentsAt } from "../../../workbench/views/documentRegistry";
import { GIT_TAB } from "../../../models/workspace/tabs/directoryTabs";
import { useDirectoryTabs } from "../../../models/workspace/tabs/useDirectoryTabs";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { defaultReviewListWidth, MAX_REVIEW_LIST_WIDTH, MIN_REVIEW_LIST_WIDTH, useLayout } from "../../../workbench/window/useLayout";
import { toAppPx, toScreenPx, uiLength } from "../../../workbench/window/uiScale";
import { diffRawUrls } from "../../../models/workspace/changes/diffRaw";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { lastDiff, waitForNoLot } from "../../../models/changes/ahead/diffReads";
import { diffPaneKey } from "../../workspace/viewers/diffPaneKey";
import { useEditorFor } from "../../workspace/viewers/diffReady";
import { useReviewAhead } from "../../workspace/viewers/useReviewAhead";
import DiffToolbar from "../../workspace/viewers/DiffToolbar.vue";
import FileDiffPane from "../../workspace/viewers/FileDiffPane.vue";
import { EMPTY_MODULE_VIEW, moduleView, type ModuleGroup, type ModuleView } from "../../../models/workspace/changes/changeModules";
import { useChangeGrouping } from "../../../models/workspace/changes/useChangeGrouping";
import { addedIn, sumCode, sumShown, useChangeWeight, type ShownStat } from "../../../models/workspace/changes/changeWeight";
import ChangeRowName from "../../../components/ChangeRowName.vue";
import DiffFileBar from "../../../components/DiffFileBar.vue";
import ModuleLabel from "../../../components/ModuleLabel.vue";
import AgentHistoryChip from "./AgentHistoryChip.vue";
import AgentReviewOutline from "./AgentReviewOutline.vue";
import ReviewWaitLine from "./ReviewWaitLine.vue";
import ReviewGroupCheck from "./ReviewGroupCheck.vue";
import ReviewFileSwitcher from "./ReviewFileSwitcher.vue";
import ReviewTotals from "./ReviewTotals.vue";
import ReviewNotes from "./notes/ReviewNotes.vue";
import { groupCountLabel, groupPassOn, rowAfterGroup, viewedIn } from "./reviewGroupPass";
import { changedAmong, viewedAmong } from "../../../models/fleet/board/reviewMarks";
import { basename } from "@intentic/ui/path";
import { useT } from "@intentic/ui/i18n";
import { commandShortcut } from "../../../workbench/commands/useCommands";
import { REVIEW_MARK, REVIEW_MARK_GROUP, REVIEW_NEXT, REVIEW_PREVIOUS, useReviewKeys } from "./reviewKeys";
import { NARROW_REVIEW_REM, type ReviewFilter, reviewListMode } from "./reviewRoom";

// One agent's work as a review: file list on the left, that file's diff on the right, the shape every code review
// has, the same however the sandbox runs (useAudience.ts). Replaces the old panel's mistakes:
// - the diff renders here instead of navigating to /workspace
// - each column (list, diff) carries its own bar instead of one shared strip
// - the list shows what still differs from main, landed or not, not just the unlanded remainder
// - files and headings can be ticked as viewed, and headings collapse per repo and per package
// - conflicted rows are pinned above every repo, each with the conflict glyph and its cause on hover
//
// Keyboard (outside text fields and Monaco): arrows/j/k move, v marks viewed and advances, Shift+V marks a
// heading's rows and advances past them.

const t = useT();

// The review pass's hovers: its one-key peers as key caps, read off the registry (reviewKeys.ts) so a remapped key
// shows as it is bound.
const reviewedTip = (keys?: string): Tip => ({
    title: t(`agents.agentReviewPanel.reviewed`),
    tone: `success`,
    keys,
    note: t(`agents.agentReviewPanel.clickToUnmark`),
});
// A file reviewed at an earlier version of its diff: the agent changed it since, and the tick asks for it again.
const changedTip = (keys?: string): Tip => ({
    title: t(`agents.agentReviewPanel.changedSinceReviewed`),
    tone: `warning`,
    keys,
    note: t(`agents.agentReviewPanel.clickToMarkAgain`),
});
// A key the reader unbound leaves its row out rather than showing an empty cap.
const shortcutRow = (label: string, keys: string | undefined): Tip[`rows`] => (keys === undefined ? undefined : [{ label, value: keys }]);
const markTip = computed((): Tip => ({
    title: t(`agents.agentReviewPanel.markReviewed`),
    keys: commandShortcut(REVIEW_MARK),
    rows: shortcutRow(t(`agents.agentReviewPanel.wholeGroup`), commandShortcut(REVIEW_MARK_GROUP)),
    note: t(`agents.agentReviewPanel.thenNextFile`),
}));
const previousTip = computed((): Tip => ({ title: t(`agents.agentReviewPanel.previousFile`), keys: commandShortcut(REVIEW_PREVIOUS) }));
const nextTip = computed((): Tip => ({ title: t(`agents.agentReviewPanel.nextFile`), keys: commandShortcut(REVIEW_NEXT) }));

const { agentId, at, changes } = defineProps<{
    agentId: string;
    // Owned by AgentDetail; this panel fires the conflict ladder through it, not Land/archive/discard.
    changes: ReturnType<typeof useAgentChanges>;
    // Whether this browser is streaming the agent's turn; what "have the agent resolve it" waits on.
    streaming: boolean;
    // Agent is mid-write, so a land would catch it half-done; what the merge offer waits on.
    writing: boolean;
    // Sandbox this agent's worktree is on, absent for the active one; feeds the per-file diff read directly.
    at?: string;
}>();
// "Watch it work" link to the started turn; mobile-only, since desktop's chat is already on screen.
const emit = defineEmits<{ chat: [] }>();
// A phone has a diff open over the list: whoever hosts this review gives it the rest of the screen meanwhile.
const reading = defineModel<boolean>("reading", { default: false });
const router = useRouter();
const { mobile } = useDevice();
const shell = useLayout();
const { openDiff, openDirectory, openDocument } = useWorkspaceTabs();
const { tabsFor } = useDirectoryTabs();

// What the review can no longer show because the user committed it (`absorbed`). Enabled off that count alone,
// and its rows arrive already shaped like the review's own (useAgentHistory).
const history = useAgentHistory(
    computed(() => agentId),
    computed(() => changes.absorbed.value > 0),
    computed(() => at),
);

// The two waits with nothing on screen behind them, told apart because they promise different things: the first read
// of the branch, and (on an agent whose work the reader has already committed) the walk through history that finds
// where it went. A refresh is neither, whether or not it has rows behind it: it keeps the spinner in the list header,
// since replacing an answer the reader is using with bars would be a loss of place, not a promise.
// A failed read is an answer too: it renders above, and waiting under it would promise a list that isn't coming.
const review = computed(
    (): Loaded<unknown> =>
        changes.loaded.value.state === `ready` && changes.count.value === 0 && history.loaded.value.state === `waiting` ? history.loaded.value : changes.loaded.value,
);
const waitLabel = computed(() =>
    changes.loaded.value.state === `ready` ? t(`agents.agentReviewPanel.findingInHistory`) : t(`agents.agentReviewPanel.readingChanges`),
);

// The list.
// Narrowing options, each shown only when it would tell the reader something not already visible:
// - Conflicts: what refused, shown first since it's the reason to be here
// - Code/Tests: shown only when the review holds both
// - Not landed: the Land now remainder, shown only as a proper subset
// - In history: committed work, a second body of work rather than a narrowing, so it sits last
const filter = ref<ReviewFilter>(`all`);
// Some landed and some not: the only state in which "not landed" tells one file apart from its neighbours, and so the
// only state that earns a narrowing option, a row dot or a badge on the open file. With nothing landed yet — the
// ordinary case for an agent still holding its work — the mark would sit on every row while saying nothing, and the
// header's Land button already says it once for the whole review.
const mixedLanding = computed(() => changes.pending.value.length > 0 && changes.pending.value.length < changes.count.value);
const filterOptions = computed<{ label: string; value: ReviewFilter }[]>(() => [
    ...(changes.count.value > 0 ? [{ label: t(`agents.agentReviewPanel.all`, { count: changes.count.value }), value: `all` as const }] : []),
    ...(changes.blocked.value.length > 0
        ? [{ label: t(`agents.agentReviewPanel.conflicts`, { count: changes.blocked.value.length }), value: `blocked` as const }]
        : []),
    ...(changes.testCount.value > 0 && changes.testCount.value < changes.count.value
        ? [
              { label: t(`agents.agentReviewPanel.code`, { files: changes.count.value - changes.testCount.value }), value: `code` as const },
              { label: t(`agents.agentReviewPanel.tests`, { files: changes.testCount.value }), value: `tests` as const },
          ]
        : []),
    ...(mixedLanding.value
        ? [{ label: t(`agents.agentReviewPanel.notLanded2`, { count: changes.pending.value.length }), value: `pending` as const }]
        : []),
    ...(history.count.value > 0
        ? [{ label: t(`agents.agentReviewPanel.inHistory`, { count: history.count.value }), value: `history` as const }]
        : []),
]);
// Falls back to the first available option (not `all`) when the current filter's option disappears, since `all`
// itself can be the one missing option (nothing left to be all of).
watch(
    filterOptions,
    (options) => {
        if (options.length > 0 && !options.some((option) => option.value === filter.value)) {
            filter.value = options[0]?.value ?? `all`;
        }
    },
    // Immediate, since the panel can open already needing this fallback, before any option ever changes.
    { immediate: true },
);

// Folded state at two scopes (repo, package), since a package name can repeat across repos. Not persisted, since
// which packages are noise is a property of this change, not a lasting preference.
const collapsed = ref<ReadonlySet<string>>(new Set());
const collapsedModules = ref<ReadonlySet<string>>(new Set());
const moduleKey = (repo: string, bucket: string): string => `${repo}/${bucket}`;
const moduleCollapsed = (repo: string, bucket: string): boolean => collapsedModules.value.has(moduleKey(repo, bucket));
// A new Set per toggle, since the render's computeds only re-run on identity change.
const flip = (set: Ref<ReadonlySet<string>>, key: string): void => {
    const next = new Set(set.value);
    if (!next.delete(key)) {
        next.add(key);
    }
    set.value = next;
};
const toggleGroup = (repo: string): void => flip(collapsed, repo);
const toggleModule = (repo: string, bucket: string): void => flip(collapsedModules, moduleKey(repo, bucket));

const filtered = computed<readonly AgentReviewFile[]>(() => {
    // Not a narrowing of `changes.files`: a separate body of work, rows now in the user's own commits.
    if (filter.value === `history`) {
        return history.files.value;
    }
    if (filter.value === `blocked`) {
        return changes.blocked.value;
    }
    if (filter.value === `pending`) {
        return changes.files.value.filter((file) => !file.change.landed);
    }
    // Code vs. tests: the contract's isTestPath, the same classifier the header chips total.
    if (filter.value === `code` || filter.value === `tests`) {
        return changes.files.value.filter((file) => isTestPath(file.change.path) === (filter.value === `tests`));
    }
    return changes.files.value;
});

// Rail scale is the most-added row in `filtered` (what's on screen), not every file, since comparing a narrowed
// set to hidden work would be meaningless. Counts arrive already computed on each row (git/code-counts.ts).
const { readingOf, bySize } = useChangeWeight();
const readingOfRow = (file: AgentReviewFile): ShownStat => readingOf(file.change.code, file.change.additions, file.change.deletions);
const heaviest = computed(() => filtered.value.reduce((most, file) => Math.max(most, addedIn(readingOfRow(file))), 0));

// Box name read here, not threaded through props, so a sandbox rename can't go stale between components.
const remoteName = computed(() => (at === undefined ? undefined : boxNameOf.value.get(at)));
const cross = (): void => {
    if (at !== undefined) {
        openInSandbox(at, agentId);
    }
};

// The other empty state: "already committed", not "wrote nothing"; shown only when no commit can be found for it.
const absorbedNote = computed(() => {
    const whose =
        remoteName.value === undefined ? t(`agents.agentReviewPanel.yourHistory`) : t(`agents.agentReviewPanel.boxHistory`, { name: remoteName.value });
    return t(`agents.agentReviewPanel.absorbedNote`, { count: changes.absorbed.value, whose }, changes.absorbed.value);
});

// The committed work: clicking a row here reads it directly instead of pushing a workspace tab and hunting
// through a commit graph. The graph is still offered as a secondary act for questions a file list can't answer
// (what else was in that commit, what came before).
// Shown only with several commits; with one the summary above has already named it.
const manyCommits = computed(() => history.commits.value.length > 1);

// Both ways in are discovered rather than hard-coded, since the graph comes from an extension and nothing should
// render when it's off: a repository has it as the Git tab of its management panel, and the workspace root, which has
// no panel, keeps it as a document. Never offered for a cross-sandbox review, since "the workspace" is this box's own
// /work.
const HISTORY_DOCUMENT = `git-history`;
const graphAt = (repo: string): (() => void) | undefined => {
    // Nor on a phone, whose workspace draws neither a repository's tabs nor a document.
    if (at !== undefined || mobile.value) {
        return undefined;
    }
    if (repo !== `root`) {
        return tabsFor(repo).some(({ extension }) => extension.id === GIT_TAB) ? (): void => openDirectory(repo, GIT_TAB) : undefined;
    }
    // The workspace root is the empty path, which is the only path this document is offered for.
    const found = documentsAt(``).find((entry) => entry.provider.id === HISTORY_DOCUMENT);
    return found === undefined
        ? undefined
        : (): void => openDocument(found.provider.owner, found.provider.id, ``, found.offer.title, found.offer.icon);
};
// Resolved once per commit, not per binding, since each ask runs every detect(); stays reactive.
const graphs = computed(() => new Map(history.commits.value.map((commit) => [commit.repo, graphAt(commit.repo)])));
const openGitHistory = (repo: string): void => {
    const open = graphs.value.get(repo);
    if (open === undefined) {
        return;
    }
    open();
    void router.push(here(page.workspace()));
};

// What a heading says about its folded rows, at both scopes: a collapsed heading is all that's left of them, so
// it must carry their size and how much refused.
interface GroupStats {
    readonly additions: number;
    readonly deletions: number;
    // Same span with comments excluded, matching what the diff shows by default.
    readonly code: LineStat;
    readonly blocked: number;
    // What most-added-first ranks this heading by: its rows' reading, summed to the same measure.
    readonly order: ShownStat;
}
// What the header's totals track: every filter but `history` narrows the review; `history` swaps in other work.
const bodyFiles = computed<readonly AgentReviewFile[]>(() => (filter.value === `history` ? history.files.value : changes.files.value));
// Over every row the list, the switcher and the open file are drawn from, history's too: which are reviewed as they read
// now, and which the agent changed after they were reviewed (reviewMarks).
const viewed = computed(() => viewedAmong(changes.marks.value, bodyFiles.value));
const changedSince = computed(() => changedAmong(changes.marks.value, bodyFiles.value));
const statsOf = (files: readonly AgentReviewFile[]): GroupStats => ({
    additions: files.reduce((total, file) => total + (file.change.additions ?? 0), 0),
    deletions: files.reduce((total, file) => total + (file.change.deletions ?? 0), 0),
    code: sumCode(files.map((file) => file.change)),
    blocked: files.filter((file) => file.blocked !== undefined).length,
    order: sumShown(files.map(readingOfRow)),
});

interface RepoGroup extends GroupStats {
    // What folding and the module views key on: the repo, or CONFLICTS for the pinned group.
    readonly key: string;
    readonly title: string;
    readonly repo: string;
    readonly files: readonly AgentReviewFile[];
    readonly conflicts: boolean;
}

// Conflicted rows are pinned in a group of their own above every repo: they are why the reader is here, and spread
// through the packages by size they were the hardest rows on the page to find. The Conflicts filter needs no pin, since
// every row in it is one.
const CONFLICTS = `\u0000conflicts`;
const pinned = computed<readonly AgentReviewFile[]>(() =>
    filter.value === `blocked` || filter.value === `history` ? [] : filtered.value.filter((file) => file.blocked !== undefined),
);

// Repo groups in the daemon's order, rebuilt from filtered rows so an emptied group loses its heading too.
const groups = computed<readonly RepoGroup[]>(() => {
    const byRepo = Map.groupBy(
        pinned.value.length > 0 ? filtered.value.filter((file) => file.blocked === undefined) : filtered.value,
        (file) => file.repo,
    );
    const built = [...byRepo].map(([repo, files]): RepoGroup => ({ key: repo, title: repo, repo, files, conflicts: false, ...statsOf(files) }));
    // Most-added-first reaches repos too, unlike the workspace's Changes panel, where a repo row is operable (its own
    // sync/discard) and reordering it would be a different kind of surprise.
    const ranked = bySize(built, (group) => group.order);
    if (pinned.value.length === 0) {
        return ranked;
    }
    const files = pinned.value;
    const conflicts: RepoGroup = { key: CONFLICTS, title: t(`agents.agentReviewPanel.conflictsHeading`), repo: ``, files, conflicts: true, ...statsOf(files) };
    return [conflicts, ...ranked];
});

// Same grouping preference and rule as the workspace's Changes panel (useChangeGrouping, changeModules), so both
// review surfaces name a file the same way. Modules come from the agent's own diff, not the workspace-wide read,
// since a new package may not exist in /work yet.
const { groupByModule } = useChangeGrouping();

// Can't rely on the review alone: a fully-committed repo has no review entry, so its rows would group under no
// package. Falls back to history's own module map, whichever read has an answer.
const modulesOf = (repo: string): readonly WorkspaceModule[] => {
    const reviewed = changes.modulesOf(repo);
    return reviewed.length > 0 ? reviewed : history.modulesOf(repo);
};

// A package's rows plus heading totals, summed here so folding is a class change, not a row-by-row pass.
interface ReviewBucket extends ModuleGroup<AgentReviewFile>, GroupStats {}
// `named` also gates folding: an unnamed bucket has no heading of its own to fold from.
type RepoView = ModuleView<ReviewBucket>;

// Built once per review change, not per call: rows read `named` too, and a per-row pass would be quadratic.
const repoViews = computed<ReadonlyMap<string, RepoView>>(() => {
    const views = new Map<string, RepoView>();
    for (const group of groups.value) {
        // One flat run for the pinned group: its rows come from many packages, and each row names its own.
        if (group.conflicts) {
            const rows = bySize(group.files, readingOfRow);
            views.set(group.key, { buckets: [{ key: ``, name: ``, packaged: false, rows, ...statsOf(rows) }], named: false });
            continue;
        }
        const view = moduleView(group.files, (file) => file.change.path, modulesOf(group.repo), group.repo, groupByModule.value);
        const buckets: ReviewBucket[] = [];
        for (const bucket of view.buckets) {
            // Biggest first inside a package, before the packages themselves are ranked too.
            const rows = bySize(bucket.rows, readingOfRow);
            buckets.push({ ...bucket, rows, ...statsOf(rows) });
        }
        views.set(group.key, { buckets: bySize(buckets, (bucket) => bucket.order), named: view.named });
    }
    return views;
});
const viewOf = (key: string): RepoView => repoViews.value.get(key) ?? EMPTY_MODULE_VIEW;
// A repository changed in one package only names it on its own row, as the workspace's Changes list does: a heading of
// its own under that row repeated the same count, the same totals and the same tick.
const soleModule = (key: string): ReviewBucket | undefined => {
    const view = viewOf(key);
    return view.named && view.buckets.length === 1 ? view.buckets[0] : undefined;
};
const moduleRow = (key: string): boolean => viewOf(key).named && soleModule(key) === undefined;

// What the keyboard walks: only rows actually on screen, in render order. A collapsed repo or package contributes
// nothing, since stepping onto a hidden row would silently undo the fold.
const visibleRows = computed<readonly AgentReviewFile[]>(() =>
    groups.value.flatMap((group) =>
        collapsed.value.has(group.key)
            ? []
            : viewOf(group.key).buckets.flatMap((bucket) => (moduleCollapsed(group.key, bucket.key) ? [] : bucket.rows)),
    ),
);

const selectedKey = ref<string | undefined>(undefined);
// The file last read here, by the reader's own press, which a desktop opens the review at again.
const readingId = (): string => `review.file.${at ?? ``}.${agentId}`;
// Resolved against filtered rows, not visible ones: collapsing a group frees space, not the open file.
const selected = computed(() => filtered.value.find((file) => file.key === selectedKey.value));

const rowEls = new Map<string, HTMLElement>();
const setRowEl = (key: string, el: unknown): void => {
    if (el) {
        rowEls.set(key, el as HTMLElement);
    } else {
        rowEls.delete(key);
    }
};

const select = (file: AgentReviewFile): void => {
    selectedKey.value = file.key;
    remember(readingId(), `place`, file.key);
    rowEls.get(file.key)?.scrollIntoView({ block: `nearest` });
};

// A phone's diff takes the whole screen, so the phone's own back closes it as its arrow does, rather than leaving the
// review; the list under it is kept, and comes back at the file last read. In the Android app its bar is then the
// screen's only one (nativeBar.ts).
const covering = computed<boolean>({
    get: () => mobile.value && selected.value !== undefined,
    set: (open) => {
        if (!open) {
            selectedKey.value = undefined;
        }
    },
});
useBackDismiss(covering);
useOwnBar(() => covering.value);
watch(covering, (open) => (reading.value = open));
watch(selectedKey, async (key, last) => {
    if (mobile.value && key === undefined && last !== undefined) {
        await nextTick();
        rowEls.get(last)?.scrollIntoView({ block: `nearest` });
    }
});

// The conflict bar's "Show": narrows the list to the conflicts and opens the first, so the reader lands on one.
const showConflicts = async (): Promise<void> => {
    filter.value = `blocked`;
    collapsed.value = new Set();
    collapsedModules.value = new Set();
    await nextTick();
    const first = visibleRows.value[0];
    if (first !== undefined) {
        select(first);
    }
};

// Desktop opens on the first file, since an empty diff pane beside a full list wastes the screen; mobile doesn't,
// since its diff is a full-screen takeover. A refresh that keeps the same path keeps the selection.
watch(
    [filtered, visibleRows, mobile],
    ([rows, visible, isMobile]) => {
        if (selectedKey.value !== undefined && rows.some((file) => file.key === selectedKey.value)) {
            return;
        }
        const kept = recall(readingId(), `place`);
        const back = rows.find((file) => file.key === kept);
        const first = back ?? visible[0];
        selectedKey.value = isMobile || first === undefined ? undefined : first.key;
        if (back !== undefined && !isMobile) {
            void nextTick(() => rowEls.get(back.key)?.scrollIntoView({ block: `nearest` }));
        }
    },
    { immediate: true },
);

const move = (delta: number): void => {
    const rows = visibleRows.value;
    if (rows.length === 0) {
        return;
    }
    const index = rows.findIndex((file) => file.key === selectedKey.value);
    // Clamped, not wrapped: wrapping past the last file back to the first reads as losing your place.
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + delta))];
    if (next !== undefined) {
        select(next);
    }
};

// The viewed pass.
const isViewed = (file: AgentReviewFile): boolean => viewed.value.has(file.key);
const isChanged = (file: AgentReviewFile): boolean => changedSince.value.has(file.key);
// On a file changed since it was reviewed, marks this version of it.
const toggleViewed = (file: AgentReviewFile): void => changes.setViewed([file], !isViewed(file));
// The scanning loop: tick this file and drop onto the next, one key per file.
const viewAndAdvance = (): void => {
    const file = selected.value;
    if (file !== undefined) {
        changes.setViewed([file], true);
        move(1);
    }
};
// The phone's one press for the same pass: a mark taken back stays on the file it was taken off.
const markOpenFile = (file: AgentReviewFile): void => (isViewed(file) ? toggleViewed(file) : viewAndAdvance());
const readAt = computed(() => visibleRows.value.findIndex((file) => file.key === selectedKey.value));

// Same tick at a heading's scope (rules in reviewGroupPass); this panel supplies the scope: filtered rows (so
// Code can't tick a package's tests) and grouped (module, not whole repo, when grouping is on).
const groupProgress = (rows: readonly AgentReviewFile[]): number => viewedIn(rows, viewed.value);
const groupLabel = (rows: readonly AgentReviewFile[]): string => groupCountLabel(rows, viewed.value);
const toggleGroupViewed = (rows: readonly AgentReviewFile[]): void => changes.setViewed(rows, groupPassOn(rows, viewed.value));

// Innermost group holding the selection: the module bucket when grouped, else the repo's one bucket.
const selectedGroup = computed<readonly AgentReviewFile[]>(() => {
    const file = selected.value;
    if (file === undefined) {
        return [];
    }
    // Searched across every group, since a conflicted row sits in the pinned one rather than its repo's.
    const buckets = groups.value.flatMap((group) => viewOf(group.key).buckets);
    return buckets.find((bucket) => bucket.rows.some((row) => row.key === file.key))?.rows ?? [];
});

// Shift+V, the heading tick's keyboard peer: accepts the rest of this group and lands on the next, so a pass over
// packages costs one key each, same as files.
const viewGroupAndAdvance = (): void => {
    const rows = selectedGroup.value;
    if (rows.length === 0) {
        return;
    }
    // Always on, unlike the heading's click: this key must never un-accept an already-finished group.
    changes.setViewed(rows, true);
    const next = rowAfterGroup(visibleRows.value, rows);
    if (next !== undefined) {
        select(next);
    }
};

// The panel's own box, for asking whether it is on screen to be keyed at all.
const panel = useTemplateRef<HTMLElement>(`panel`);

useReviewKeys({ panel, move, viewAndAdvance, viewGroupAndAdvance });

// The review's own width decides where its file list goes (reviewRoom.ts); a phone keeps its list-then-diff pages.
const narrow = useNarrow(computed(() => panel.value ?? undefined), NARROW_REVIEW_REM);
const listMode = computed(() => (mobile.value ? `side` : reviewListMode(narrow.value, filtered.value.length, filterOptions.value.length)));
// The switcher's rows: every row on the list, folded headings or not, in the list's own order.
const switcherRows = computed<readonly AgentReviewFile[]>(() => groups.value.flatMap((group) => viewOf(group.key).buckets.flatMap((bucket) => bucket.rows)));
// A mark's name says what pressing it does, so a reviewed file's says it unmarks.
const markLabel = (file: AgentReviewFile): string =>
    isViewed(file)
        ? t(`agents.agentReviewPanel.unmarkReviewed`, { label: file.label })
        : isChanged(file)
          ? t(`agents.agentReviewPanel.markChangedReviewed`, { label: file.label })
          : t(`agents.agentReviewPanel.markReviewed2`, { label: file.label });
// The tick's glyph: reviewed, changed since it was reviewed, or not yet.
const tickIcon = (file: AgentReviewFile): `check-square` | `refresh` | `square` => (isViewed(file) ? `check-square` : isChanged(file) ? `refresh` : `square`);

// The diff.
const diffs = agentDiffs(agentId, at);
const diffRow = (file: AgentReviewFile): AgentDiffRow & { readonly added: number } => ({
    repo: file.repo,
    path: file.change.path,
    revision: file.change.revision,
    added: addedIn(readingOfRow(file)),
});
// The read of the file picked; of nothing with none picked, which is never asked.
const picked = computed(() => diffs.query(selected.value === undefined ? { repo: ``, path: `` } : diffRow(selected.value)));
const { query: diffQuery, loaded: diffRead } = useSandboxQuery(
    {
        queryKey: computed(() => picked.value.queryKey),
        queryFn: () => picked.value.queryFn(),
        staleTime: computed(() => picked.value.staleTime),
        gcTime: computed(() => picked.value.gcTime),
        retry: false,
        enabled: computed(() => selected.value !== undefined),
        // This file as it last stood, while the version its row names is read. A new function with every key, since
        // vue-query hands an answer already kept on to the next key while the function is the same one.
        placeholderData: computed(() => {
            const query = picked.value;
            return () => lastDiff(query);
        }),
    },
    () => at,
);
watch(picked, waitForNoLot, { immediate: true });
useEditorFor(() => selected.value?.change.path);
const diff = computed(() => diffQuery.data.value);
const diffKey = computed(() =>
    diff.value === undefined || selected.value === undefined ? `` : diffPaneKey(selected.value.key, selected.value.change.path, diff.value),
);

// Every other file's, read while the list is on screen, so the next one picked is mostly here already.
const { near, away } = useReviewAhead({
    rows: () => visibleRows.value.map(diffRow),
    open: () => {
        const index = visibleRows.value.findIndex((file) => file.key === selectedKey.value);
        return index === -1 ? undefined : index;
    },
    weight: ({ added }) => added,
    path: ({ path }) => path,
    source: () => diffs,
});

// Binary sides' locations, from the row's status letter: a binary diff has no content to infer them from.
const rawSides = computed(() =>
    selected.value === undefined
        ? {}
        : diffRawUrls({ source: `agent`, agent: agentId, repo: selected.value.repo }, selected.value.change.path, selected.value.change.status),
);

// Escape hatch to the full editor (same diff as a workspace tab); no longer what a row click does by default. Reads
// the selection itself rather than taking it, since its press now comes from inside a slot, where the template's
// `selected !== undefined` no longer narrows.
const openInWorkspace = (): void => {
    const body = diff.value;
    const file = selected.value;
    if (body === undefined || file === undefined) {
        return;
    }
    openDiff(
        {
            key: `agent:${agentId}:${file.repo}`,
            scope: file.repo,
            label: file.label,
            status: file.change.status,
            path: file.change.path,
            ...body,
            ...diffRawUrls({ source: `agent`, agent: agentId, repo: file.repo }, file.change.path, file.change.status),
        },
        // "Open this over there": a tab that vanished on the next look would say the opposite.
        `keep`,
    );
    void router.push(here(page.workspace()));
};

// Presentation.

// Kit's toolbar icon button, plus this panel's own disabled treatment.
const ICON_BUTTON = ui.iconButton(`disabled:opacity-40`);
// The file list's width is the reviewer's own call (a flat repo vs. a deep monorepo), sized and persisted exactly
// like the workspace explorer's edge (drag, double-click reset, ResizeSeam). The seam speaks in pointer
// coordinates while the stored width is in app pixels, so this computed is where the two meet.
const seamWidth = computed<number>({
    get: () => toScreenPx(shell.reviewListWidth.value),
    set: (px) => shell.setReviewListWidth(toAppPx(px)),
});
</script>

<template>
    <div ref="panel" class="flex min-h-0 flex-1 flex-col">
        <!-- Everything said above the review, in one box that stops short of the screen. -->
        <ReviewNotes
            v-show="!covering"
            :agent-id="agentId"
            :at="at"
            :changes="changes"
            :streaming="streaming"
            :writing="writing"
            :remote-name="remoteName"
            @chat="emit('chat')"
            @cross="cross"
            @show="showConflicts"
        />

        <!-- History loads only once absorbed work is reported, skipping a flash of "nothing here" first. -->
        <!-- The review's frame and one line for the wait, the same one AgentDetail's own wait draws; a failed read is said above. -->
        <!-- Remembered per agent: two agents' reviews share nothing but their frame. -->
        <Await :of="review" :imprint="`agents.review:${at ?? ``}:${agentId}`" :label="waitLabel">
            <template #fallback><AgentReviewOutline :label="waitLabel" /></template>
            <template #failed />
            <!-- An empty list is two opposite facts needing different next moves: nothing written, or everything already committed.
                 "Ask it in chat" only applies where a chat for this agent exists; a remote review has none on screen, so the
                 sentence points at the crossing instead. -->
            <EmptyState
                v-if="changes.count.value === 0 && history.count.value === 0"
                :icon="changes.absorbed.value > 0 ? 'check' : 'file-edit'"
                :line="
                    changes.absorbed.value > 0
                        ? t(`agents.agentReviewPanel.anythingWritesNextShows`, { absorbedNote })
                        : remoteName !== undefined
                          ? t(`agents.agentReviewPanel.agentHasntChangedAny`, { remoteName })
                          : t(`agents.agentReviewPanel.agentHasntChangedAny2`)
                "
                class="min-h-0 flex-1 p-6"
            >
                <template v-if="remoteName !== undefined" #actions>
                    <Button size="small" tier="boring" @click="cross">
                        <Icon name="arrow-right" />{{ t(`agents.words.openIn`) }} {{ remoteName }}
                    </Button>
                </template>
            </EmptyState>

            <!-- List | diff share one screen on a phone: the diff takes over on pick, the list kept as it was under it. -->
            <!-- No select-none while dragging: ResizeSeam already claims the whole document's selection for the drag. -->
            <div v-else class="flex min-h-0 flex-1">
                <aside
                    v-if="listMode === `side`"
                    v-show="!covering"
                    class="flex min-h-0 min-w-0 flex-col"
                    :class="mobile ? 'flex-1' : 'shrink-0 border-r border-line/60'"
                    :style="mobile ? undefined : { width: uiLength(shell.reviewListWidth.value) }"
                >
                    <!-- The list's own header (count, filter, pass progress), the same height as the diff's toolbar so both align. -->
                    <!-- Wraps inside a one-line box: the totals take the line only when they fit beside the filter, and
                         otherwise drop to a second line the box clips, rather than spilling over the diff's toolbar. Each
                         group heading keeps its own totals either way. -->
                    <div class="h-8 shrink-0 overflow-hidden border-b border-line max-md:h-12">
                        <div class="flex flex-wrap items-center gap-x-1.5 px-2 *:h-8 max-md:*:h-12">
                            <div v-if="filterOptions.length > 1" class="flex max-w-full items-center overflow-x-auto [scrollbar-width:none]">
                                <SegmentedControl v-model="filter" :options="filterOptions" size="xs" />
                            </div>
                            <span v-else class="inline-flex items-center whitespace-nowrap text-2xs text-muted">
                                <span class="font-medium text-content">{{ bodyFiles.length }}</span>&nbsp;{{ t(`agents.agentReviewPanel.files`, {}, bodyFiles.length) }}
                            </span>
                            <span v-if="changes.fetching.value" class="inline-flex items-center"><Icon name="spinner" class="text-2xs text-muted" spin /></span>
                            <!-- Totals for the whole review; the code/tests split is carried by the filter options instead. -->
                            <ReviewTotals class="ml-auto" :files="bodyFiles" :viewed="viewed.size" />
                        </div>
                    </div>

                    <div class="min-h-0 flex-1 overflow-auto">
                        <div v-for="group in groups" :key="group.key">
                            <!-- Sticky, since scrolling is what takes the repo context away. -->
                            <div
                                class="group/head sticky top-0 z-10 flex w-full items-center border-b border-line/60 bg-canvas pr-1 transition-colors hover:bg-overlay"
                            >
                                <button
                                    type="button"
                                    class="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left"
                                    @click="toggleGroup(group.key)"
                                >
                                    <Icon class="shrink-0 text-2xs text-subtle" :name="collapsed.has(group.key) ? 'chevron-right' : 'chevron-down'" />
                                    <Icon v-if="group.conflicts" :name="CONFLICT_ICON" class="shrink-0 text-2xs text-warning" />
                                    <span
                                        class="min-w-0 truncate text-2xs font-semibold"
                                        :class="group.conflicts ? `text-warning` : `text-muted`"
                                        >{{ group.title }}</span
                                    >
                                    <ModuleLabel
                                        v-if="soleModule(group.key)"
                                        :name="soleModule(group.key)!.name"
                                        :packaged="soleModule(group.key)!.packaged"
                                    />
                                    <!-- A count, as the package's heading under it says one: words, not a tag. -->
                                    <span class="shrink-0 text-2xs text-subtle">{{ groupLabel(group.files) }}</span>
                                    <StatusBadge
                                        v-if="group.blocked > 0 && !group.conflicts"
                                        variant="warning"
                                        :icon="CONFLICT_ICON"
                                        size="xs"
                                        :label="`${group.blocked}`"
                                        class="shrink-0"
                                    />
                                    <span class="flex-1"></span>
                                    <ReviewStat :code="group.code" :additions="group.additions" :deletions="group.deletions" />
                                </button>
                                <ReviewGroupCheck
                                    :name="group.title"
                                    :total="group.files.length"
                                    :viewed="groupProgress(group.files)"
                                    @toggle="toggleGroupViewed(group.files)"
                                />
                            </div>

                            <template v-if="!collapsed.has(group.key)">
                                <template v-for="bucket in viewOf(group.key).buckets" :key="`${group.key}/${bucket.key}`">
                                    <!-- The package a run of rows belongs to, stated once: same fold-left/sweep-right/totals-between heading as the repo's, one scope down. -->
                                    <div v-if="moduleRow(group.key)" class="group/head flex items-center border-b border-line/40 bg-canvas/60 pr-1.5 max-md:pr-1">
                                        <button
                                            type="button"
                                            class="flex min-w-0 flex-1 items-center gap-2 py-1 pl-2 pr-1.5 text-left"
                                            @click="toggleModule(group.key, bucket.key)"
                                        >
                                            <Icon
                                                class="shrink-0 text-[0.6rem] text-subtle"
                                                :name="moduleCollapsed(group.key, bucket.key) ? 'chevron-right' : 'chevron-down'"
                                            />
                                            <!-- One way to name a module, shared with the workspace's own Changes list (ModuleLabel). -->
                                            <ModuleLabel :name="bucket.name" :packaged="bucket.packaged" />
                                            <span class="shrink-0 text-2xs text-subtle">{{ groupLabel(bucket.rows) }}</span>
                                            <!-- A folded package can't hide a refusal either: same badge, same glyph, one scope down. -->
                                            <StatusBadge
                                                v-if="bucket.blocked > 0"
                                                variant="warning"
                                                :icon="CONFLICT_ICON"
                                                size="xs"
                                                :label="`${bucket.blocked}`"
                                                class="shrink-0"
                                            />
                                            <span class="flex-1"></span>
                                            <!-- Its size, always: the only place a folded package's +/- survives, and what marks it worth folding. -->
                                            <ReviewStat :code="bucket.code" :additions="bucket.additions" :deletions="bucket.deletions" />
                                        </button>
                                        <ReviewGroupCheck
                                            :name="bucket.name"
                                            :total="bucket.rows.length"
                                            :viewed="groupProgress(bucket.rows)"
                                            @toggle="toggleGroupViewed(bucket.rows)"
                                        />
                                    </div>
                                    <template v-if="!moduleCollapsed(group.key, bucket.key)">
                                        <div
                                            v-for="file in bucket.rows"
                                            :key="file.key"
                                            :ref="(el) => setRowEl(file.key, el)"
                                            class="ui-row-select group/file flex items-center max-md:pr-1"
                                            @pointerenter="near(diffRow(file))"
                                            @pointerleave="away()"
                                            @focusin="near(diffRow(file))"
                                            :class="[
                                                // The kit's pick, as the workspace's Changes list marks its row: glyph and name inked, no fill.
                                                file.key === selectedKey ? 'ui-row-select-on' : '',
                                                // Under a header the rows step in, so the module reads as holding them.
                                                moduleRow(group.key) ? 'pl-2' : '',
                                            ]"
                                        >
                                            <button
                                                type="button"
                                                class="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 pr-1.5 text-left max-md:min-h-11"
                                                :class="isViewed(file) ? 'opacity-50' : ''"
                                                @click="select(file)"
                                            >
                                                <ChangeStatusMark :status="file.change.status" />
                                                <Icon
                                                    :name="iconForEntry(basename(file.change.path), 'file', false)"
                                                    data-select-glyph
                                                    class="shrink-0 text-2xs"
                                                    :class="file.key === selectedKey ? '' : explorerColorClass(basename(file.change.path), 'file', false)"
                                                />
                                                <!-- How a changed file is named, shared with the workspace's Changes list (ChangeRowName). -->
                                                <ChangeRowName :path="file.change.path" :label="file.label" :named="viewOf(group.key).named" />
                                                <!-- A glyph, not a word: the name is what the reader needs, and the cause is the hover's. -->
                                                <span
                                                    v-if="file.blocked !== undefined"
                                                    class="inline-flex shrink-0 items-center text-2xs text-warning"
                                                    v-tooltip.right="reasonCopy()[file.blocked].row"
                                                    :aria-label="t(`agents.agentReviewPanel.conflict`)"
                                                >
                                                    <Icon :name="CONFLICT_ICON" class="text-2xs" />
                                                </span>
                                                <!-- Which commit took this file; silent with only one, already named by the summary above (`manyCommits`). -->
                                                <StatusBadge
                                                    v-else-if="file.carriedBy !== undefined && manyCommits"
                                                    v-tooltip.right="t(`agents.agentReviewPanel.yourCommit`)"
                                                    variant="neutral"
                                                    size="xs"
                                                    :label="file.carriedBy.short"
                                                    verbatim
                                                    class="shrink-0 font-mono"
                                                />
                                                <span
                                                    v-else-if="mixedLanding && file.carriedBy === undefined && !file.change.landed"
                                                    class="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                                                    v-tooltip.right="t(`agents.agentReviewPanel.unlanded`)"
                                                ></span>
                                                <!-- `of` turns the badge into a rail: weight against the heaviest file on screen, scanned rather than read digit by digit. -->
                                                <ReviewStat
                                                    :code="file.change.code"
                                                    :additions="file.change.additions"
                                                    :deletions="file.change.deletions"
                                                    :of="heaviest"
                                                />
                                            </button>
                                            <button
                                                type="button"
                                                :class="
                                                    ui.iconButton(
                                                        { size: mobile ? `xl` : `sm` },
                                                        isViewed(file)
                                                            ? `text-success`
                                                            : isChanged(file)
                                                              ? `text-warning`
                                                              : `opacity-0 focus-visible:opacity-100 group-hover/file:opacity-100 max-md:opacity-100`,
                                                    )
                                                "
                                                @click="toggleViewed(file)"
                                                v-tooltip.right="
                                                    isViewed(file) ? reviewedTip() : isChanged(file) ? changedTip() : t(`agents.agentReviewPanel.markReviewed`)
                                                "
                                                :aria-label="markLabel(file)"
                                            >
                                                <Icon :name="tickIcon(file)" class="text-2xs max-md:text-sm" />
                                            </button>
                                        </div>
                                    </template>
                                </template>
                            </template>
                        </div>
                    </div>
                </aside>

                <!-- Sits in flow with negative margins, straddling the border without an overlay that scrolls with the list. -->
                <ResizeSeam
                    v-if="!mobile && listMode === `side`"
                    v-model="seamWidth"
                    :min="toScreenPx(MIN_REVIEW_LIST_WIDTH)"
                    :max="toScreenPx(MAX_REVIEW_LIST_WIDTH)"
                    :reset="toScreenPx(defaultReviewListWidth())"
                    :title="t(`ui.resizeSeam.doubleClickResets`)"
                />

                <!-- An open diff on a phone keeps its sideways touches (pager/swipeYields.ts): a finger across code is reading
                     it, not turning back to the chat. Its own back arrow, and the header's switch, still leave it. -->
                <section
                    v-if="!mobile || selected !== undefined"
                    class="flex min-h-0 min-w-0 flex-1 flex-col"
                    :data-own-swipe="mobile ? `` : undefined"
                >
                    <!-- The file list folded into one row over the diff (listMode `switcher`). -->
                    <ReviewFileSwitcher
                        v-if="listMode === `switcher`"
                        v-model:filter="filter"
                        :filters="filterOptions"
                        :rows="switcherRows"
                        :selected="selectedKey"
                        :viewed="viewed"
                        :changed="changedSince"
                        @pick="select"
                    >
                        <ReviewTotals :files="bodyFiles" :viewed="viewed.size" />
                    </ReviewFileSwitcher>
                    <template v-if="selected !== undefined">
                        <!-- The same toolbar the workspace tab renders, so Split|Unified and Comments sit in the same place everywhere. -->
                        <DiffToolbar
                            :path="selected.label"
                            :status="selected.change.status"
                            :code="selected.change.code"
                            :additions="selected.change.additions"
                            :deletions="selected.change.deletions"
                            :from="selected.change.from"
                        >
                            <template #lead>
                                <button
                                    v-if="mobile"
                                    type="button"
                                    :class="ui.iconButton({ size: `xl` })"
                                    @click="selectedKey = undefined"
                                    :aria-label="t(`agents.agentReviewPanel.backToFileList`)"
                                >
                                    <Icon name="arrow-left" class="text-lg" />
                                </button>
                            </template>
                            <!-- The row's mark, carried onto the opened file: a diff without it would read as an ordinary change. -->
                            <template #badges>
                                <!-- Loud: the land waits on the reader for this file, and nothing else on the bar asks that. -->
                                <StatusBadge
                                    v-if="selected.blocked !== undefined"
                                    v-tooltip.bottom="reasonCopy()[selected.blocked].row"
                                    variant="warning"
                                    loud
                                    :icon="CONFLICT_ICON"
                                    size="xs"
                                    :label="t(`agents.agentReviewPanel.conflict`)"
                                    class="shrink-0"
                                />
                                <!-- What this diff is on an already-committed file: the agent's own change, measured the same as every other row, not the commit's own patch. The review's one statement of where committed work went; the rest opens under it on hover. -->
                                <AgentHistoryChip
                                    v-else-if="selected.carriedBy !== undefined"
                                    :current="selected.carriedBy"
                                    :commits="history.commits.value"
                                    :unaccounted="history.unaccounted.value"
                                    :remote-name="remoteName"
                                    :graphs="graphs"
                                    @open-graph="openGitHistory"
                                />
                                <StatusBadge
                                    v-else-if="mixedLanding && !selected.change.landed"
                                    v-tooltip.bottom="t(`agents.agentReviewPanel.awaitingLand`)"
                                    variant="warning"
                                    size="xs"
                                    :label="t(`agents.agentReviewPanel.notLanded`)"
                                    class="shrink-0"
                                />
                                <!-- Beside whichever of those it has: the agent changed this file after the reader marked it reviewed. -->
                                <StatusBadge
                                    v-if="isChanged(selected)"
                                    variant="warning"
                                    size="xs"
                                    :label="t(`agents.agentReviewPanel.changedSinceReviewed`)"
                                    class="shrink-0"
                                />
                            </template>
                            <!-- The review pass itself, and nothing else: accept this file, step to the next. Both have one-key peers (v, j/k), so they are here to say the pass exists as much as to be pressed. A phone has them under the diff instead. -->
                            <template v-if="!mobile" #actions>
                                <button
                                    type="button"
                                    :class="[ICON_BUTTON, isViewed(selected) ? 'text-success' : isChanged(selected) ? 'text-warning' : '']"
                                    @click="toggleViewed(selected)"
                                    v-tooltip.bottom="isViewed(selected) ? reviewedTip(markTip.keys) : isChanged(selected) ? changedTip(markTip.keys) : markTip"
                                    :aria-label="markLabel(selected)"
                                >
                                    <Icon :name="tickIcon(selected)" class="text-2xs" />
                                </button>
                                <!-- Two halves of one move, so they are drawn as one stepper on a shared plate rather than as two loose glyphs. -->
                                <span class="flex shrink-0 items-center rounded-md bg-overlay/60">
                                    <button
                                        type="button"
                                        :class="ICON_BUTTON"
                                        @click="move(-1)"
                                        v-tooltip.bottom="previousTip"
                                        :aria-label="t(`agents.agentReviewPanel.previousFile`)"
                                    >
                                        <Icon name="chevron-up" class="text-2xs" />
                                    </button>
                                    <button
                                        type="button"
                                        :class="ICON_BUTTON"
                                        @click="move(1)"
                                        v-tooltip.bottom="nextTip"
                                        :aria-label="t(`agents.agentReviewPanel.nextFile`)"
                                    >
                                        <Icon name="chevron-down" class="text-2xs" />
                                    </button>
                                </span>
                            </template>
                            <!-- Leaving for the editor is a once-a-review escape, not part of the pass: it rides in the toolbar's own panel instead of spending a place in the row. Remote agents have no local workspace tab to open. -->
                            <template #settings="{ item, label, close }">
                                <button
                                    v-if="!mobile && at === undefined"
                                    type="button"
                                    :class="item"
                                    :disabled="diff === undefined"
                                    @click="
                                        close();
                                        openInWorkspace();
                                    "
                                >
                                    <span :class="label">{{ t(`agents.agentReviewPanel.openDiffInWorkspace`) }}</span>
                                    <Icon name="external-link" class="text-2xs text-subtle" />
                                </button>
                            </template>
                        </DiffToolbar>

                        <!-- A file read is one line where the diff's first line will be: the toolbar above already names the file
                             and its counts, and code lines guessed for it would only be torn down. From then on it is this
                             agent's diff of this file as it last stood, never another agent's diff of the same path. -->
                        <div class="min-h-0 flex-1">
                            <Await
                                :of="diffRead"
                                swift
                                :imprint="`agents.review.diff:${at ?? ``}:${agentId}:${selected.change.path}`"
                                :label="t(`workspace.diffSkeleton.readingFile`)"
                            >
                                <template #fallback><ReviewWaitLine :label="t(`workspace.diffSkeleton.readingFile`)" class="px-4" /></template>
                                <template #failed="{ error, retry }"><Notice tone="danger" class="m-2" :retry>{{ error }}</Notice></template>
                                <template #default="{ data: body, refreshError }">
                                    <p v-if="refreshError !== undefined" class="p-4 text-xs text-danger">{{ refreshError }}</p>
                                    <!-- One box around whichever viewer FileDiffPane picks. -->
                                    <div v-else class="h-full">
                                        <!-- Bytes, a patch, or two whole sides: FileDiffPane decides, same as it does in the workspace editor. -->
                                        <FileDiffPane
                                            :key="diffKey"
                                            :path="selected.change.path"
                                            :before="body.before"
                                            :after="body.after"
                                            :binary="body.binary"
                                            :partial="body.partial"
                                            :before-raw="rawSides.beforeRaw"
                                            :after-raw="rawSides.afterRaw"
                                            :at="at"
                                        />
                                    </div>
                                </template>
                            </Await>
                        </div>
                        <DiffFileBar v-if="mobile" :index="readAt" :total="visibleRows.length" @step="move">
                            <Button
                                size="small"
                                tier="boring"
                                thumb
                                :class="isViewed(selected) ? `text-success` : ``"
                                :aria-pressed="isViewed(selected)"
                                @click="markOpenFile(selected)"
                            >
                                <Icon :name="tickIcon(selected)" />{{
                                    isViewed(selected) ? t(`agents.agentReviewPanel.reviewed`) : t(`agents.agentReviewPanel.markReviewed`)
                                }}
                            </Button>
                        </DiffFileBar>
                    </template>
                    <p v-else class="p-4 text-2xs text-subtle">{{ t(`agents.agentReviewPanel.pickFileToSee`) }}</p>
                </section>
            </div>
        </Await>
    </div>
</template>
