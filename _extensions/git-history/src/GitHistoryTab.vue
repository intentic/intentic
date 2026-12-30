<script setup lang="ts">
import {
    Await,
    Button,
    ChangeStatusMark,
    clipboardOf,
    ContextMenu,
    DiffStat,
    Icon,
    type MenuItem,
    Modal,
    Notice,
    SearchBar,
    SectionHeader,
    SegmentedControl,
    StatusBadge,
    timeAgo,
    ui,
    vAction,
} from "@intentic/extension-ui";
import type { GitActionResult, GitCommit } from "@intentic/sandbox-contract/schemas/git/git-history";
import type { GitChange, GitDiffSide } from "@intentic/sandbox-contract/schemas/git/git";
import { computed, onScopeDispose, ref, watch } from "vue";
import BranchSwitcher from "./BranchSwitcher.vue";
import CommitRowsSkeleton from "./graph/CommitRowsSkeleton.vue";
import { branchMenuItems, shortBranchName, STARTABLE_REMOTE } from "./branchActions.js";
import { host } from "./host.js";
import { repoAt } from "./repos.js";
import { useBranches } from "./useBranches.js";
import { useGitLog } from "./useGitLog.js";
import { useOperation } from "./useOperation.js";
import { usePush } from "./usePush.js";
import { useDialogAction } from "./useDialogAction.js";
import { useUndo } from "./useUndo.js";
import { useStashes } from "./useStashes.js";
import { useWorking } from "./useWorking.js";
import { buildFileTree, flattenFileTree } from "./commitFileTree.js";
import { computeGraphLayout, type GraphRow } from "./graph/graphLayout.js";
import { commitPeople, rowAuthor } from "./commitPeople.js";
import { matchesSearch, searchWords } from "./searchCommits.js";
import { t } from "./i18n.js";

// One repo's git-history graph: the committed-side story (Changes panel is uncommitted, Checkpoints the safety
// timeline). A tab in the main editor, mirroring VSCode's graph/SCM split; graphLayout.ts computes lanes, this file
// draws the SVG, inline detail and the context menu. Per-directory, so the tree row is the switcher.

const { path } = defineProps<{ path: string }>();

// Unreachable in practice; exists only so a deleted repo's restored tab degrades to root history.
const repoRef = computed(() => repoAt(path) ?? `root`);
// This tab's root element, so a clipboard write lands in the window the reader is looking at, not the opener's.
const rootEl = ref<HTMLElement>();
const log = useGitLog(repoRef);
const { commits, branch, loading, loaded, hasMore, fetchingMore, loadMore, commitFiles, commitFileDiff, workingFileDiff } = log;
// A log that never answered says so in its own place; the strip above the rows is for one whose last answer still stands.
const refreshError = computed(() => (loaded.value.state === `ready` ? loaded.value.refreshError : undefined));
// A halted merge/rebase/cherry-pick/revert left by a terminal; nothing here causes one, but it must still show.
const operation = useOperation(repoRef);
// Branch-level counterpart to Checkpoints: restores the branch; in the header for when a rebase goes wrong.
const undo = useUndo(repoRef);
// Same branch state BranchSwitcher renders, one query key; needed here for the ref pills' push/delete verbs.
const branchState = useBranches(repoRef);
// The ref pills' Push: its run and verdict outlive this tab (usePush.ts), so a reopened tab still shows it running and
// says a refusal that landed while it was closed.
const pushRun = usePush(repoRef);
// Hard undo for anything that rewrote files, soft for a commit or amend whose content should stay in the tree.
const runUndo = (): Promise<void> => undo.undo(undo.action.value?.changesWorkingTree === true);

// Lane geometry: the gutter is laneCount columns wide, a node centered vertically in its lane.
const LANE_W = 14;
const ROW_H = 28;
const NODE_R = 3.5;
const LANE_COLORS = [`#3b82f6`, `#22c55e`, `#eab308`, `#ef4444`, `#a855f7`, `#06b6d4`, `#f97316`, `#ec4899`];
const laneColor = (index: number): string => LANE_COLORS[index % LANE_COLORS.length] ?? LANE_COLORS[0]!;
const laneX = (lane: number): number => LANE_W / 2 + lane * LANE_W;

// Uncommitted work as an ordinary row parented to HEAD, not a detached header, so the lane layout connects it for free.
// `WORKING` is a sha no real object can have.
const WORKING = `working`;
const working = useWorking(repoRef);
const headSha = computed(() => commits.value.find((commit) => commit.head)?.sha);
const workingRow = computed<GitCommit | undefined>(() =>
    !working.dirty.value || headSha.value === undefined
        ? undefined
        : {
              sha: WORKING,
              short: ``,
              parents: [headSha.value],
              subject: t(`gitHistoryTab.uncommittedChanges`),
              body: ``,
              author: ``,
              email: ``,
              at: Date.now(),
              refs: [],
              head: false,
          },
);
// Stashes splice directly above the commit they were taken on, so the lane algorithm gives each a free lane with no
// special case. One outside the fetched window is dropped, since an edgeless node would read as a root commit.
const stashes = useStashes(repoRef);
const stashRows = computed(() => {
    const inWindow = new Set(commits.value.map((commit) => commit.sha));
    const byParent = new Map<string, GitCommit[]>();
    for (const entry of stashes.stashes.value) {
        const parent = entry.parents[0];
        if (parent === undefined || !inWindow.has(parent)) {
            continue;
        }
        const row: GitCommit = {
            sha: entry.sha,
            short: entry.short,
            parents: [parent],
            subject: entry.subject,
            body: ``,
            author: ``,
            email: ``,
            at: entry.at,
            refs: [],
            head: false,
        };
        byParent.set(parent, [...(byParent.get(parent) ?? []), row]);
    }
    return byParent;
});
// Which rows are stashes, by sha, for the pill and detail; a Map keeps the lookup out of the row loop.
const stashBySha = computed(() => new Map(stashes.stashes.value.map((entry) => [entry.sha, entry])));

// Narrows rows before the layout runs, since hiding them after would leave edges pointing at commits no longer there.
// Searches only loaded pages; a full server-side search is a different feature.
const search = ref(``);
const words = computed(() => searchWords(search.value));
const searching = computed(() => words.value.length > 0);
const matched = computed(() => (searching.value ? commits.value.filter((commit) => matchesSearch(commit, words.value)) : commits.value));

const rowCommits = computed<readonly GitCommit[]>(() => {
    const byParent = stashRows.value;
    // A plain loop, not flatMap, since almost no commit has a stash. Synthetic rows (working, stashes) are excluded
    // while searching, since they'd never match and never leave a filtered list.
    const rows: GitCommit[] = workingRow.value === undefined || searching.value ? [] : [workingRow.value];
    for (const commit of matched.value) {
        if (!searching.value) {
            rows.push(...(byParent.get(commit.sha) ?? []));
        }
        rows.push(commit);
    }
    return rows;
});

const layout = computed(() => computeGraphLayout(rowCommits.value));
const gutterWidth = computed(() => Math.max(1, layout.value.laneCount) * LANE_W);
// rows and commits are index-aligned (the layout preserves order), so zip them for rendering.
const graphRows = computed(() =>
    layout.value.rows.map((row, index): { row: GraphRow; commit: GitCommit } => ({ row, commit: rowCommits.value[index]! })),
);

// Hovering fades every branch but its own colour, via reactive state rather than a mutated DOM class.
const hovered = ref<number | undefined>(undefined);
// Dimmed when something is hovered and not on that row's branch; nothing hovered costs nothing.
const dimmed = (color: number): boolean => hovered.value !== undefined && hovered.value !== color;

// IntersectionObserver on a sentinel, not a scroll listener, so it costs nothing off-screen and doesn't run per wheel
// event. `rootMargin` starts the fetch a screenful early; `fetchingMore` guards re-entry mid-request.
const sentinel = ref<HTMLElement | undefined>(undefined);
let observer: IntersectionObserver | undefined;
watch(sentinel, (element) => {
    observer?.disconnect();
    observer = undefined;
    if (element === undefined) {
        return;
    }
    observer = new IntersectionObserver(
        (entries) => {
            if (entries.some((entry) => entry.isIntersecting) && !fetchingMore.value) {
                loadMore();
            }
        },
        { rootMargin: `400px` },
    );
    observer.observe(element);
});
onScopeDispose(() => observer?.disconnect());

// A ref decoration split into its kind: a branch pill vs a `tag: x` pill; HEAD is surfaced separately.
const refBadge = (decoration: string): { tag: boolean; label: string } =>
    decoration.startsWith(`tag: `) ? { tag: true, label: decoration.slice(`tag: `.length) } : { tag: false, label: decoration };

// Inline expandable detail: one commit open at a time, its files loaded lazily.
const openSha = ref<string | undefined>(undefined);
// Which row's diff the companion pane shows; kept by sha+path, since a path repeats across commits.
const showing = ref<{ sha: string; path: string } | undefined>(undefined);
const files = ref<readonly GitChange[]>([]);
const filesLoading = ref(false);
const filesError = ref<string | undefined>(undefined);
// Changed files as a collapsible directory tree (compact folders); collapse state resets per opened commit.
const collapsedDirs = ref<ReadonlySet<string>>(new Set());
const fileRows = computed(() => flattenFileTree(buildFileTree(files.value), collapsedDirs.value));
const toggleDir = (dir: string): void => {
    const next = new Set(collapsedDirs.value);
    if (!next.delete(dir)) {
        next.add(dir);
    }
    collapsedDirs.value = next;
};

let detailToken = 0;
watch(openSha, async (sha) => {
    files.value = [];
    filesError.value = undefined;
    collapsedDirs.value = new Set();
    // Every row opened or closed drops the read before it, or a slow commit's files would land under the row open now.
    const token = (detailToken += 1);
    filesLoading.value = false;
    if (sha === undefined) {
        return;
    }
    // Row zero's files are already in hand, from the same scan the Changes panel renders; nothing to fetch.
    if (sha === WORKING) {
        files.value = working.changes.value;
        return;
    }
    filesLoading.value = true;
    const stash = stashBySha.value.get(sha);
    try {
        // A stash's diff spans three parent trees, which only `git stash show` reads; hence its own route.
        const result = stash === undefined ? await commitFiles(sha) : await stashes.files(stash.ref);
        if (token === detailToken) {
            files.value = result.files;
        }
    } catch (cause) {
        if (token === detailToken) {
            filesError.value = cause instanceof Error ? cause.message : t(`gitHistoryTab.failedToLoadCommit`);
        }
    } finally {
        if (token === detailToken) {
            filesLoading.value = false;
        }
    }
});
watch(repoRef, () => (openSha.value = undefined));

const toggle = (sha: string): void => {
    openSha.value = openSha.value === sha ? undefined : sha;
};

// Binary image bytes, fetched per side from /diff/raw since the text-diff route can only flag one (`binary: true`).
// Which sides exist comes from git's status letter, not the response. `from` says whose bytes: a commit's (`sha`), or
// the working tree's (`side`, distinguishing a partially staged file's two halves).
const rawSides = (from: { source: "commit"; sha: string } | { source: "working"; side: GitDiffSide }, change: GitChange): { beforeRaw?: string; afterRaw?: string } => {
    const url = (which: "before" | "after"): string => `/diff/raw?${new URLSearchParams({ ...from, repo: repoRef.value, path: change.path, which }).toString()}`;
    return {
        ...(change.status === `added` || change.status === `renamed` ? {} : { beforeRaw: url(`before`) }),
        ...(change.status === `deleted` ? {} : { afterRaw: url(`after`) }),
    };
};

// Opens a diff beside the graph; click peeks (transient), double-click keeps the tab, same grammar as Changes. Row zero
// opens a working-tree diff for its side, keyed `working:<repo>` to match Changes' own tab.
const openFileDiff = (commit: GitCommit, change: GitChange, mode: "peek" | "keep" = `peek`): void => {
    showing.value = { sha: commit.sha, path: change.path };
    const side = commit.sha === WORKING ? working.sideOf(change) : undefined;
    const tab = {
        key: side === undefined ? `commit:${repoRef.value}:${commit.sha}` : `working:${repoRef.value}`,
        scope: repoRef.value,
        label: side === undefined ? `${change.path} @ ${commit.short}` : change.path,
        status: change.status,
        path: change.path,
        additions: change.additions,
        deletions: change.deletions,
        preview: mode === `peek`,
        ...rawSides(side === undefined ? { source: `commit`, sha: commit.sha } : { source: `working`, side }, change),
    };
    host().workspace.openDiff({ ...tab, pending: true });
    void (side === undefined ? commitFileDiff(commit.sha, change.path) : workingFileDiff(change.path, side)).then((body) =>
        host().workspace.fillDiff({ ...tab, ...body }),
    );
};

// Reached through this tab's root, not the module's `navigator`: a popped-out panel's document isn't focused, so a bare
// clipboard write there would silently reject.
const copy = (text: string): void =>
    void clipboardOf(rootEl.value)
        .writeText(text)
        .catch(() => undefined);

// Commit context menu and write actions (VSCode Git Graph parity).
// No checkout: the shared workspace stays on its main line, so a commit is never switched to here.
type ActionKind = "branch" | "tag" | "cherry-pick" | "revert" | "drop" | "merge" | "rebase" | "reset";
// Whether the dialog needs a name, and whether it's destructive; header, confirm label and body text are built below.
const ACTIONS: Record<ActionKind, { needsName?: boolean; placeholder?: string; danger?: boolean }> = {
    branch: { needsName: true, placeholder: `branch-name` },
    tag: { needsName: true, placeholder: `tag-name` },
    "cherry-pick": { danger: true },
    revert: { danger: true },
    drop: { danger: true },
    merge: { danger: true },
    rebase: { danger: true },
    reset: { danger: true },
};
// Dialog header and confirm label, built when read so they follow the language on screen.
const actionWords = (kind: ActionKind): { header: string; confirm: string } =>
    ({
        branch: { header: t(`gitHistoryTab.dialog.branch`), confirm: t(`gitHistoryTab.dialog.branchConfirm`) },
        tag: { header: t(`gitHistoryTab.dialog.tag`), confirm: t(`gitHistoryTab.dialog.tagConfirm`) },
        "cherry-pick": { header: t(`gitHistoryTab.dialog.cherryPick`), confirm: t(`gitHistoryTab.dialog.cherryPickConfirm`) },
        revert: { header: t(`gitHistoryTab.dialog.revert`), confirm: t(`gitHistoryTab.dialog.revertConfirm`) },
        drop: { header: t(`gitHistoryTab.dialog.drop`), confirm: t(`gitHistoryTab.dialog.dropConfirm`) },
        merge: { header: t(`gitHistoryTab.dialog.merge`), confirm: t(`gitHistoryTab.dialog.mergeConfirm`) },
        rebase: { header: t(`gitHistoryTab.dialog.rebase`), confirm: t(`gitHistoryTab.dialog.rebaseConfirm`) },
        reset: { header: t(`gitHistoryTab.dialog.reset`), confirm: t(`gitHistoryTab.dialog.resetConfirm`) },
    })[kind];

const menu = ref<{ show: (event: Event) => void }>();
const menuCommit = ref<GitCommit | undefined>(undefined);
const openMenu = (event: Event, commit: GitCommit): void => {
    // Row zero is not a commit; its actions (stage, discard, commit) belong to the Changes panel, not this menu.
    if (commit.sha === WORKING) {
        return;
    }
    // A stash is on no branch, so branch/reset/rebase verbs don't apply; its own three verbs live on its pill.
    if (stashBySha.value.has(commit.sha)) {
        return;
    }
    menuCommit.value = commit;
    menu.value?.show(event);
};

// The open dialog, and the answer of a press made in one: that dialog's own, or the tab's line once it is gone.
const dialog = useDialogAction<{ kind: ActionKind; commit: GitCommit }>(repoRef);
const { pending, acting, error: actionError, outcome: actionOutcome } = dialog;
const nameInput = ref(``);
const resetMode = ref<"soft" | "mixed" | "hard">(`mixed`);

// `target` lets the ref pill's menu reuse these same dialogs, instead of a second copy of the branch/tag flow.
const start = (kind: ActionKind, target?: GitCommit): void => {
    const commit = target ?? menuCommit.value;
    if (commit === undefined) {
        return;
    }
    menuCommit.value = commit;
    nameInput.value = ``;
    resetMode.value = `mixed`;
    dialog.open({ kind, commit });
};
const cancelAction = (): void => dialog.close();

const menuItems = computed<MenuItem[]>(() => {
    const commit = menuCommit.value;
    if (commit === undefined) {
        return [];
    }
    // What is taken from a commit side by side on top, then what copies it elsewhere, then what moves the branch the
    // reader is on, three presses that rewrite it and so one press further in; dropping it stands alone at the foot.
    return [
        {
            quick: [
                { label: t(`gitHistoryTab.branch`), icon: `fork`, command: () => start(`branch`) },
                { label: t(`gitHistoryTab.tag`), icon: `pin`, command: () => start(`tag`) },
                { label: t(`gitHistoryTab.copyHash`), icon: `copy`, command: () => copy(commit.sha) },
                { label: t(`gitHistoryTab.copySubject`), icon: `comments`, command: () => copy(commit.subject) },
            ],
        },
        { separator: true },
        { label: t(`gitHistoryTab.cherryPick`), icon: `plus-circle`, command: () => start(`cherry-pick`) },
        { label: t(`gitHistoryTab.revert`), icon: `undo`, command: () => start(`revert`) },
        {
            label: t(`gitHistoryTab.currentBranch`),
            icon: `git-branch`,
            items: [
                { label: t(`gitHistoryTab.mergeIntoCurrentBranch`), icon: `pull-request`, command: () => start(`merge`) },
                { label: t(`gitHistoryTab.rebaseCurrentBranchOn`), icon: `arrow-up`, command: () => start(`rebase`) },
                { label: t(`gitHistoryTab.resetCurrentBranchTo`), icon: `history`, command: () => start(`reset`) },
            ],
        },
        { separator: true },
        { label: t(`gitHistoryTab.drop`), icon: `trash`, danger: true, command: () => start(`drop`) },
    ];
});

// Right-click a ref pill to act on it directly; verbs differ by kind (branch/tag/remote), since a remote pill is
// somebody else's branch. Not drag-and-drop: a stale pill acting on a drop target is a worse failure than an extra
// click.
const refMenu = ref<{ show: (event: Event) => void }>();
const refTarget = ref<{ decoration: string; commit: GitCommit } | undefined>(undefined);
const openRefMenu = (event: Event, decoration: string, commit: GitCommit): void => {
    refTarget.value = { decoration, commit };
    // The workspace's own branch on a remote offers nothing, and an empty menu is worse than none.
    if (refMenuItems.value.length > 0) {
        refMenu.value?.show(event);
    }
};

// Deduplicated remote names: what a tag can push to, and what tells `origin/main` apart from a slashed branch.
const remoteNames = computed(() => [...new Set(branchState.remotes.value.map((entry) => entry.remote))]);

// A decoration is a tag, a remote branch, or a local one; told apart the same way the pill's styling does.
const refKind = (decoration: string): "tag" | "remote" | "local" => {
    if (refBadge(decoration).tag) {
        return `tag`;
    }
    return remoteNames.value.some((remote) => decoration.startsWith(`${remote}/`)) ? `remote` : `local`;
};

// A verb for each remote: one remote is a row that names it, several are a choice behind one row.
const onEachRemote = (verb: { readonly one: (remote: string) => string; readonly under: MenuItem; readonly run: (remote: string) => void }): MenuItem[] => {
    const { value: remotes } = remoteNames;
    const rows = remotes.map((remote) => ({
        ...verb.under,
        label: remotes.length > 1 ? remote : verb.one(remote),
        command: () => verb.run(remote),
    }));
    return rows.length > 1 ? [{ ...verb.under, items: rows }] : rows;
};

const refMenuItems = computed<MenuItem[]>(() => {
    const target = refTarget.value;
    if (target === undefined) {
        return [];
    }
    const { label } = refBadge(target.decoration);
    const kind = refKind(target.decoration);
    if (kind === `tag`) {
        const pushes = onEachRemote({
            one: (remote) => t(`gitHistoryTab.pushTo`, { remote }),
            under: { label: t(`gitHistoryTab.pushToRemote`), icon: `upload` },
            run: (remote) => void log.pushTag(label, remote),
        });
        return [
            ...pushes,
            ...(pushes.length > 0 ? [{ separator: true }] : []),
            { label: t(`gitHistoryTab.deleteTag`), icon: `trash`, danger: true, command: () => void log.deleteTag(label) },
            ...onEachRemote({
                one: (remote) => t(`gitHistoryTab.deleteTagOn`, { remote }),
                under: { label: t(`gitHistoryTab.deleteTagOnRemote`), icon: `trash`, danger: true },
                run: (remote) => void log.deleteTag(label, remote),
            }),
        ];
    }
    // Viewed or started from by its short name, never switched to; the branch the workspace stands on offers neither.
    const offered = (name: string): MenuItem[] => (name === branch.value ? [] : branchMenuItems(repoRef.value, name));
    // Only origin's: another remote's branch has no local one the daemon can make (branchActions.ts opensFrom).
    if (kind === `remote`) {
        return target.decoration.startsWith(`${STARTABLE_REMOTE}/`) ? offered(shortBranchName(target.decoration, remoteNames.value)) : [];
    }
    return [
        ...offered(label),
        { label: t(`gitHistoryTab.newBranchHere`), icon: `fork`, command: () => start(`branch`, target.commit) },
        { separator: true },
        // Held while this repository's push runs, whichever branch: the daemon would join a second start to it.
        { label: t(`gitHistoryTab.push`), icon: `upload`, disabled: pushRun.running.value, command: () => void pushRun.push(label) },
        { label: t(`gitHistoryTab.deleteBranch`), icon: `trash`, danger: true, command: () => void branchState.remove(label) },
    ];
});

const pendingBody = computed<string>(() => {
    const target = pending.value;
    if (target === undefined) {
        return ``;
    }
    const sha = target.commit.short;
    switch (target.kind) {
        case `cherry-pick`:
            return t(`gitHistoryTab.body.cherryPick`, { sha });
        case `revert`:
            return t(`gitHistoryTab.body.revert`, { sha });
        case `drop`:
            return t(`gitHistoryTab.body.drop`, { sha });
        case `merge`:
            return t(`gitHistoryTab.body.merge`, { sha, branch: branch.value ?? `HEAD` });
        case `rebase`:
            return t(`gitHistoryTab.body.rebase`, { sha });
        case `reset`:
            return t(`gitHistoryTab.body.reset`, { sha, branch: branch.value ?? `HEAD` });
        default:
            return ``;
    }
});

// A sequence/HEAD op resolves to a GitActionResult (`ok:false` = a clean-apply conflict); a ref op never has that
// shape.
const isConflict = (result: unknown): boolean =>
    typeof result === `object` && result !== null && `ok` in result && (result as GitActionResult).ok === false;

const runAction = (kind: ActionKind, commit: GitCommit, name: string): Promise<unknown> => {
    switch (kind) {
        case `branch`:
            return log.createBranch(commit.sha, name);
        case `tag`:
            return log.createTag(commit.sha, name);
        case `cherry-pick`:
            return log.cherryPick(commit.sha);
        case `revert`:
            return log.revert(commit.sha);
        case `drop`:
            return log.drop(commit.sha);
        case `merge`:
            return log.merge(commit.sha);
        case `rebase`:
            return log.rebase(commit.sha);
        case `reset`:
            return log.reset(commit.sha, resetMode.value);
    }
};

const runPending = (): Promise<void> => {
    const target = pending.value;
    const name = nameInput.value.trim();
    if (target === undefined || (ACTIONS[target.kind].needsName && name === ``)) {
        return Promise.resolve();
    }
    return dialog.run(async ({ kind, commit }) => {
        const result = await runAction(kind, commit, name);
        if (isConflict(result)) {
            // Kept open with the message, while it is still the dialog open.
            return t(`gitHistoryTab.conflict`, { action: actionWords(kind).confirm.toLowerCase() });
        }
        if (kind === `reset` || kind === `rebase` || kind === `drop`) {
            openSha.value = undefined; // HEAD moved / history rewrote: the open detail may be stale
        }
        return undefined;
    }, { what: actionWords(target.kind).header, failed: t(`useAsyncAction.actionFailed`) });
};
</script>

<template>
    <div ref="rootEl" class="flex h-full min-h-0 flex-col bg-canvas text-content">
        <!-- Header: checked-out branch and how many commits are drawn; which repo this is lives on the tab. -->
        <div class="flex h-8 shrink-0 items-center gap-1.5 border-b border-line-subtle bg-card pl-1.5 pr-3">
            <!-- The workspace's branch, with the popover that views, starts from, creates and deletes the others; never a switch. -->
            <BranchSwitcher :repo="repoRef" />
            <!-- Rows drawn, and while searching, out of how many are loaded; scoped to fetched pages, not the whole history. -->
            <!-- Unread, the count is a bar: a "0" read as an empty history until the log answered. A count, so no tag. -->
            <span class="shrink-0 text-2xs tabular-nums text-muted">
                <span v-if="loaded.state === `waiting`" class="skeleton inline-block h-2 w-3 align-middle" aria-hidden="true" />
                <template v-else>{{
                    searching ? t(`gitHistoryTab.of`, { count: matched.length, count2: commits.length }) : commits.length
                }}</template>
            </span>
            <SearchBar
                v-model="search"
                variant="field"
                dense
                clearable
                :placeholder="t(`gitHistoryTab.filterCommits`)"
                :aria-label="t(`gitHistoryTab.filterCommitsByMessage`)"
                class="min-w-0 max-w-52 flex-1"
            />
            <!-- Names the action it would undo; absent for a fresh branch, detached HEAD, or a halted op that aborts instead. -->
            <Button
                v-if="undo.label.value"
                size="small"
                tier="quiet"
                class="shrink-0"
                :disabled="undo.busy.value"
                @click="runUndo"
                v-tooltip.bottom="{
                    title: t(`gitHistoryTab.rewindBranch`),
                    rows: [
                        { label: t(`gitHistoryTab.action`), value: undo.action.value?.description ?? `` },
                        { label: t(`gitHistoryTab.branch`), value: undo.action.value?.branch ?? `` },
                    ],
                    note: t(`gitHistoryTab.restorePointSaved`),
                }"
            >
                <Icon name="undo" class="mr-0.5 text-3xs" />{{ undo.label.value }}
            </Button>
            <Icon v-if="loading" name="spinner" class="shrink-0 text-2xs text-subtle" spin />
        </div>

        <p v-if="refreshError" class="shrink-0 truncate px-3 py-1 text-2xs text-danger" v-tooltip.bottom.overflow="refreshError">{{ refreshError }}</p>
        <p v-if="undo.actionError.value" class="shrink-0 truncate px-3 py-1 text-2xs text-danger">{{ undo.actionError.value }}</p>
        <p v-if="stashes.actionError.value" class="shrink-0 px-3 py-1 text-2xs text-danger">{{ stashes.actionError.value }}</p>
        <p v-if="branchState.actionError.value" class="shrink-0 px-3 py-1 text-2xs text-danger">{{ branchState.actionError.value }}</p>
        <p v-if="actionOutcome" class="shrink-0 px-3 py-1 text-2xs text-danger">{{ actionOutcome }}</p>
        <p v-if="pushRun.running.value" class="flex shrink-0 items-center gap-1.5 px-3 py-1 text-2xs text-muted">
            <Icon name="spinner" class="text-3xs" spin />
            {{ pushRun.branch.value === undefined ? t(`usePush.pushing`) : t(`usePush.pushingBranch`, { branch: pushRun.branch.value }) }}
        </p>
        <p v-if="pushRun.refusal.value" class="shrink-0 px-3 py-1 text-2xs text-danger">{{ pushRun.refusal.value }}</p>

        <!-- A halted rebase explains the current HEAD and replay state. -->
        <Notice v-if="operation.operation.value" tone="warning" size="sm" strip>
            <span class="block font-medium">{{ t(`gitHistoryTab.inProgress`, { operation: operation.operation.value }) }}</span>
            <span class="block text-muted">{{ t(`gitHistoryTab.resolveConflictsInChanges`, { operation: operation.operation.value }) }}</span>
            <span v-if="operation.actionError.value" class="block text-danger">{{ operation.actionError.value }}</span>
            <template #actions>
                <Button
                    size="small" tier="accent"
                    tone="warning"
                    :disabled="operation.busy.value"
                    @click="operation.abort()"
                    v-tooltip.bottom="{
                        title: t(`gitHistoryTab.abortOperation`, { operation: operation.operation.value }),
                        note: t(`gitHistoryTab.restorePointSaved`),
                    }"
                >
                    {{ t(`gitHistoryTab.abort`) }}
                </Button>
            </template>
        </Notice>

        <!-- One row per commit: an SVG gutter (lanes/edges/node) then metadata. -->
        <div class="min-h-0 flex-1 overflow-auto">
            <!-- Skeleton rows stand in for the ones about to load, at the graph row's own height and columns. -->
            <Await :of="loaded" imprint="git-history.commits" :label="t(`gitHistoryTab.readingRepositorysHistory`)">
                <template #fallback><CommitRowsSkeleton :row-height="ROW_H" :lane-width="LANE_W" /></template>
                <p v-if="commits.length === 0" class="px-3 py-3 text-2xs text-subtle">
                    {{ t(`gitHistoryTab.noCommitsYetIn`) }}
                </p>
                <p v-else-if="searching && matched.length === 0" class="px-3 py-3 text-2xs text-subtle">
                    {{ t(`gitHistoryTab.noLoadedCommitMatches`) }}
                </p>
                <template v-if="graphRows.length > 0">
                    <!-- A @container per row: which columns fit depends on this panel's width, which the reader controls. -->
                    <div v-for="{ row, commit } in graphRows" :key="commit.sha" class="@container">
                        <!-- a commit graph's row: its lanes run through the row at a fixed height (ROW_H) the graph is drawn to, which <DisclosureRow>'s header and drawer cannot hold -->
                        <button
                            type="button"
                            class="ui-row-select flex w-full items-center gap-2 py-0 pl-3 pr-3 text-left"
                            :class="{ 'ui-row-open': commit.sha === openSha, 'opacity-40': dimmed(row.color) }"
                            :style="{ height: `${ROW_H}px` }"
                            @click="toggle(commit.sha)"
                            @contextmenu.prevent.stop="openMenu($event, commit)"
                            @mouseenter="hovered = row.color"
                            @mouseleave="hovered = undefined"
                        >
                            <svg :width="gutterWidth" :height="ROW_H" class="shrink-0" aria-hidden="true">
                                <!-- Each segment fades by its own branch colour, not the row's, so a hovered branch stays lit behind others. -->
                                <line
                                    v-for="(edge, index) in row.up"
                                    :key="`u${index}`"
                                    :x1="laneX(edge.from)"
                                    :y1="0"
                                    :x2="laneX(edge.to)"
                                    :y2="ROW_H / 2"
                                    :stroke="laneColor(edge.color)"
                                    :opacity="dimmed(edge.color) ? 0.25 : 1"
                                    stroke-width="1.5"
                                />
                                <line
                                    v-for="(edge, index) in row.down"
                                    :key="`d${index}`"
                                    :x1="laneX(edge.from)"
                                    :y1="ROW_H / 2"
                                    :x2="laneX(edge.to)"
                                    :y2="ROW_H"
                                    :stroke="laneColor(edge.color)"
                                    :opacity="dimmed(edge.color) ? 0.25 : 1"
                                    stroke-width="1.5"
                                />
                                <!-- Hollow for row zero, since it isn't a real object yet; filled for a commit, ringed for HEAD. -->
                                <circle
                                    :cx="laneX(row.col)"
                                    :cy="ROW_H / 2"
                                    :r="commit.head ? NODE_R + 1 : NODE_R"
                                    :fill="commit.sha === WORKING ? 'var(--color-canvas)' : laneColor(row.color)"
                                    :stroke="commit.sha === WORKING ? laneColor(row.color) : commit.head ? 'var(--color-content)' : 'none'"
                                    stroke-width="1.5"
                                />
                            </svg>
                            <!-- A stash wears its ref as a tag, like a branch or a git tag; the name is also the handle its verbs take. -->
                            <StatusBadge
                                v-if="stashBySha.get(commit.sha)"
                                variant="neutral"
                                size="xs"
                                :label="stashBySha.get(commit.sha)!.ref"
                                verbatim
                                class="shrink-0"
                                v-tooltip.top="t(`gitHistoryTab.stashedWork`)"
                            />
                            <!-- Where the repository stands: the one ref in the accent. -->
                            <StatusBadge v-if="commit.head" variant="primary" size="xs" :label="t(`gitHistoryTab.head`)" verbatim class="shrink-0" />
                            <!-- Right-clickable, so acting on a ref doesn't mean hunting for it in the commit's own menu. A branch wears
                                 its glyph; the icon set has none for a git tag, which keeps the plain mark. -->
                            <StatusBadge
                                v-for="ref in commit.refs.slice(0, 3)"
                                :key="ref"
                                variant="neutral"
                                size="xs"
                                :icon="refBadge(ref).tag ? undefined : `git-branch`"
                                :label="refBadge(ref).label"
                                verbatim
                                class="shrink-0 cursor-context-menu"
                                v-tooltip.top="{ title: t(`gitHistoryTab.actions`), keys: t(`gitHistoryTab.rightClick`) }"
                                @contextmenu.prevent.stop="openRefMenu($event, ref, commit)"
                            />
                            <span class="min-w-0 flex-1 truncate text-xs" :class="commit.sha === openSha ? 'text-content' : 'text-content/90'">{{
                                commit.subject
                            }}</span>
                            <!-- Row zero has no author, date or sha yet; instead it shows how much is uncommitted and whether any is blocking. -->
                            <template v-if="commit.sha === WORKING">
                                <span v-if="working.conflicted.value > 0" class="shrink-0 text-2xs text-danger">{{
                                    t(`gitHistoryTab.conflicted`, { conflicted: working.conflicted.value })
                                }}</span>
                                <span class="shrink-0 text-2xs text-subtle">{{ t(`gitHistoryTab.changed`, { count: working.changes.value.length }) }}</span>
                            </template>
                            <!-- A stash's three verbs sit on the row, not a menu nobody would open for them; Pop leads as the common case. -->
                            <template v-else-if="stashBySha.get(commit.sha)">
                                <span class="hidden shrink-0 text-2xs text-subtle @md:block">{{ timeAgo(commit.at) }}</span>
                                <span
                                    v-for="verb in [
                                        {
                                            label: 'Pop',
                                            tip: { title: t(`gitHistoryTab.restoreWork`), note: t(`gitHistoryTab.removesStash`) },
                                            run: () => stashes.apply(stashBySha.get(commit.sha)!.ref, true),
                                        },
                                        {
                                            label: 'Apply',
                                            tip: { title: t(`gitHistoryTab.restoreWork`), note: t(`gitHistoryTab.keepsStash`) },
                                            run: () => stashes.apply(stashBySha.get(commit.sha)!.ref, false),
                                        },
                                        {
                                            label: 'Drop',
                                            tip: { title: t(`gitHistoryTab.discardStash`), note: t(`gitHistoryTab.restorePointSaved`) },
                                            run: () => stashes.drop(stashBySha.get(commit.sha)!.ref),
                                        },
                                    ]"
                                    :key="verb.label"
                                    class="shrink-0 cursor-pointer rounded px-1 text-2xs text-subtle transition-colors hover:bg-overlay hover:text-content"
                                    :class="{ 'pointer-events-none opacity-40': stashes.busy.value }"
                                    v-tooltip.top="verb.tip"
                                    @click.stop="verb.run()"
                                    >{{ verb.label }}</span
                                >
                            </template>
                            <template v-else>
                                <span class="hidden shrink-0 truncate text-2xs text-subtle @2xl:block @2xl:max-w-32">{{ rowAuthor(commit) }}</span>
                                <span class="hidden shrink-0 text-2xs text-subtle @md:block">{{ timeAgo(commit.at) }}</span>
                                <span class="shrink-0 font-mono text-3xs text-subtle">{{ commit.short }}</span>
                            </template>
                        </button>

                        <!-- Inline detail: commit metadata and its changed files; click a file for a diff at that commit. -->
                        <!-- the drawer of the graph row above, washed as one surface with it -->
                        <div v-if="commit.sha === openSha" class="ui-row-open border-y border-line px-3 py-2">
                            <!-- Row zero has no sha, parents, author or date; it opens straight to its file list, the rest lives in Changes. -->
                            <dl v-if="commit.sha !== WORKING" class="grid grid-cols-facts gap-x-3 gap-y-0.5 text-2xs">
                                <dt class="text-subtle">{{ t(`gitHistoryTab.commit`) }}</dt>
                                <dd class="flex items-center gap-1 font-mono text-muted">
                                    {{ commit.sha }}
                                    <button
                                        type="button"
                                        :class="ui.iconButton({ size: `xs` })"
                                        @click="copy(commit.sha)"
                                        v-tooltip.top="t(`gitHistoryTab.copySha`)"
                                    >
                                        <Icon name="copy" class="text-3xs" />
                                    </button>
                                </dd>
                                <template v-if="commit.parents.length > 0">
                                    <dt class="text-subtle">{{ t(`gitHistoryTab.parents`) }}</dt>
                                    <dd class="font-mono text-muted">{{ commit.parents.map((parent) => parent.slice(0, 8)).join(", ") }}</dd>
                                </template>
                                <template v-for="who in commitPeople(commit)" :key="who.label">
                                    <dt class="text-subtle">{{ who.label }}</dt>
                                    <dd class="text-muted">{{ who.name }}<span v-if="who.email" class="text-subtle"> &lt;{{ who.email }}&gt;</span></dd>
                                </template>
                                <dt class="text-subtle">{{ t(`gitHistoryTab.date`) }}</dt>
                                <dd class="text-muted">{{ timeAgo(commit.at) }}</dd>
                            </dl>
                            <pre v-if="commit.body" class="mt-1.5 whitespace-pre-wrap font-sans text-2xs text-muted">{{ commit.body }}</pre>

                            <div class="mt-2 pt-1.5" :class="commit.sha === WORKING ? '' : 'border-t border-line-subtle'">
                                <p v-if="filesError" class="text-2xs text-danger">{{ filesError }}</p>
                                <p v-else-if="filesLoading" class="text-2xs text-subtle">{{ t(`gitHistoryTab.loadingChangedFiles`) }}</p>
                                <template v-else>
                                    <SectionHeader :label="t(`gitHistoryTab.changedFiles`, { count: files.length }, files.length)" density="dense" class="mb-1" />
                                    <!-- Changed files form a collapsible tree beside the diff. -->
                                    <div class="max-h-64 overflow-auto">
                                        <template v-for="row in fileRows" :key="`${row.kind}:${row.path}`">
                                            <button
                                                v-if="row.kind === 'dir'"
                                                type="button"
                                                class="flex w-full items-center gap-1.5 py-0.5 text-left text-xs text-muted transition-colors hover:bg-overlay"
                                                :style="{ paddingLeft: `${0.25 + row.depth * 0.85}rem` }"
                                                @click="toggleDir(row.path)"
                                            >
                                                <Icon :name="row.expanded ? 'chevron-down' : 'chevron-right'" class="w-2.5 shrink-0 text-3xs text-subtle" />
                                                <Icon name="folder" class="shrink-0 text-2xs text-subtle" />
                                                <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
                                            </button>
                                            <button
                                                v-else
                                                type="button"
                                                class="ui-row-select flex w-full items-center gap-1.5 py-0.5 text-left text-xs transition-colors"
                                                :class="{
                                                    'ui-row-select-on': showing?.sha === commit.sha && showing?.path === row.file.path,
                                                }"
                                                :style="{ paddingLeft: `${0.25 + row.depth * 0.85}rem` }"
                                                v-tooltip.top="{ title: t(`gitHistoryTab.keepTab`), keys: t(`gitHistoryTab.doubleClick`) }"
                                                @click="openFileDiff(commit, row.file)"
                                                @dblclick="openFileDiff(commit, row.file, 'keep')"
                                            >
                                                <!-- ml-4: a folder row's chevron (w-2.5) and its gap (1.5), so names line up under their folder. -->
                                                <ChangeStatusMark :status="row.file.status" class="ml-4" />
                                                <span class="min-w-0 flex-1 truncate text-content/90">{{ row.name }}</span>
                                                <DiffStat :additions="row.file.additions" :deletions="row.file.deletions" />
                                            </button>
                                        </template>
                                    </div>
                                </template>
                            </div>
                        </div>
                    </div>
                </template>
            </Await>
            <!-- Pulls in the next page when this comes into view; absent on the last page, which is how the observer knows to stop. -->
            <div v-if="hasMore" ref="sentinel" class="px-3 py-2 text-2xs text-subtle">
                <Icon v-if="fetchingMore" name="spinner" class="mr-1 text-2xs" spin />{{
                    fetchingMore ? t(`gitHistoryTab.loadingOlderCommits`) : t(`gitHistoryTab.scrollOlderCommits`)
                }}
            </div>
        </div>

        <!-- Right-click commit menu (VSCode "Git Graph" parity), grouped with separators. -->
        <ContextMenu ref="menu" :model="menuItems" :header="menuCommit?.subject" :min-width="14" />
        <!-- The ref pills' own menu, whose verbs depend on whether the pill is a branch, tag, or remote-tracking. -->
        <ContextMenu ref="refMenu" :model="refMenuItems" :header="refTarget?.decoration" :min-width="14" />

        <!-- Each history action uses one focused dialog. -->
        <Modal :open="pending !== undefined" size="sm" :header="pending ? actionWords(pending.kind).header : ''" @update:open="cancelAction">
            <template v-if="pending" #description>
                {{ pending.commit.subject }} <span class="font-mono text-2xs text-subtle">{{ pending.commit.short }}</span>
            </template>
            <div v-if="pending" class="flex flex-col gap-3">
                <p v-if="pendingBody">{{ pendingBody }}</p>

                <input
                    v-if="ACTIONS[pending.kind].needsName"
                    v-model="nameInput"
                    type="text"
                    :placeholder="ACTIONS[pending.kind].placeholder"
                    class="ui-field-box w-full"
                    @keydown.enter="runPending"
                    autofocus
                />

                <div v-if="pending.kind === 'reset'" class="flex flex-col gap-1.5">
                    <SegmentedControl
                        v-model="resetMode"
                        size="xs"
                        :options="[
                            { label: t(`gitHistoryTab.resetSoft`), value: 'soft', title: t(`gitHistoryTab.keepStaged`) },
                            { label: t(`gitHistoryTab.resetMixed`), value: 'mixed', title: t(`gitHistoryTab.keepUnstaged`) },
                            { label: t(`gitHistoryTab.resetHard`), value: 'hard', title: t(`gitHistoryTab.discardChanges`) },
                        ]"
                    />
                    <p class="text-2xs text-subtle">
                        {{
                            resetMode === "hard"
                                ? t(`gitHistoryTab.hardDiscardsUncommittedChanges`)
                                : resetMode === "soft"
                                  ? t(`gitHistoryTab.softKeepsChangesStaged`)
                                  : t(`gitHistoryTab.mixedKeepsChangesUnstaged`)
                        }}
                    </p>
                </div>

                <p v-if="ACTIONS[pending.kind].danger" class="text-2xs text-subtle">
                    <Icon name="shield" class="mr-0.5 text-3xs" />{{ t(`gitHistoryTab.restorePointSavedFirst2`) }}
                </p>
                <p v-if="actionError" class="text-2xs text-danger">{{ actionError }}</p>
            </div>
            <template #footer>
                <Button tier="quiet" :label="t(`gitHistoryTab.cancel`)" @click="cancelAction" />
                <Button
                    v-if="pending" tier="accent"
                    :tone="ACTIONS[pending.kind].danger ? `warning` : `success`"
                    :label="actionWords(pending.kind).confirm"
                    :disabled="acting || (ACTIONS[pending.kind].needsName && nameInput.trim() === '')"
                    @click="runPending"
                />
            </template>
        </Modal>
    </div>
</template>
