<script setup lang="ts">
import { workspaceView, scopeKey, scopeFields } from "../../../../app/workspaceScope";
import type { ChangeStatus, IconName, Tip } from "@intentic/ui";
import { Button, Modal, Notice, ui, useDevice } from "@intentic/ui";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";
import type { DiffPayload } from "@intentic/extension-api";
import type { LandedMessage } from "@intentic/sandbox-contract/schemas/agents";
import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { computed, ref } from "vue";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { useAgents } from "../../../../models/fleet/useAgents";
import { type ChangedFile, fileRows } from "./changedFiles";
import { landedMessage, originHue, originsOf, YOURS } from "../changeOrigins";
import { askingModel, draftRunning } from "../../../../models/changes/landedDraft";
import { diffRawUrls } from "../../../../models/workspace/changes/diffRaw";
import { savedMessage, soleOrigin } from "./savedMessage";
import { COMMIT_SCOPE, useChanges } from "../../../../models/changes/useChanges";
import FixWithAgent from "../../../../parts/fleet/FixWithAgent.vue";
import { useSaveActions } from "./useSaveActions";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useT } from "@intentic/ui/i18n";
import { alsoDeletesLine, folderLine } from "../scratchWords";
import CommitField from "../commit/CommitField.vue";
import MainLineBanner from "../MainLineBanner.vue";
import IndexRunLine from "../commit/IndexRunLine.vue";
import IndexRunPrompt from "../commit/IndexRunPrompt.vue";
import { useRunLine } from "../commit/runLine";
import ChangeRowName from "../../../../components/ChangeRowName.vue";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import AccessNote from "../../../../components/access/AccessNote.vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { useAudience } from "../../../../app/useAudience";
import { backupLines } from "../../../../models/changes/backup/backupWords";
import { useBackup } from "../../../../models/changes/backup/useBackup";
import BackupStatusLine from "../backup/BackupStatusLine.vue";

// The maker's half of the Changes sidebar, over the same read the developer's ReviewPanel uses. Everything git asks a
// developer to decide is decided here instead: there is no index (a save records the whole tree), no message to write
// (savedMessage.ts picks one), and no per-repo remote dashboard. What is left is the two questions a maker actually
// has — what changed, and do I keep it — plus the diff behind every row.
//
// It wears the developer's layout (ReviewPanel.vue) so the two read as one product: the same field on top (CommitField),
// one bar of presses under it, then the list. The field is optional here: its placeholder is the name the save will
// use anyway, and typing replaces it. The bar holds Save and, for a project with somewhere to back up to, Back up; a
// sandbox that backs up by itself has no Back up press, and says where its work stands in a line instead
// (BackupStatusLine). The list is grouped by WHO changed something, each heading folding its files and throwing them
// away together.

const t = useT();

const changes = useChanges(workspaceView);
const words = useVocabulary();
const actions = useSaveActions();
const { fleet } = useAgents();
const { mobile } = useDevice();
// Saving, backing up and throwing changes away are a maintainer's: below that the list is to read, every press that
// changes it is left out, and one line says why.
const { canShip } = useTier();

const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();
// The body lands in the tabs store directly, not through the host: on a phone the host swaps this panel out for the
// viewer the moment the diff opens, and an emit from an unmounted panel reaches nobody.
const { fillDiff } = useWorkspaceTabs();

// Repos git could read; the rest are listed with their reason and no actions, as in the developer's panel.
const scannable = computed(() => changes.repos.value.filter((repo) => repo.error === undefined));
const unscannable = computed(() => changes.repos.value.filter((repo) => repo.error !== undefined));

// Git's one-letter status is a developer's alphabet; a maker gets a glyph, and under the name the same thing in a
// word, since a coloured pencil is not self-explanatory to someone who has never read a diff.
const STATUS_MARK: Record<ChangeStatus, { readonly icon: IconName; readonly tone: string }> = {
    added: { icon: `plus`, tone: `text-success` },
    modified: { icon: `pencil`, tone: `text-warning` },
    deleted: { icon: `eraser`, tone: `text-danger` },
    renamed: { icon: `arrow-right`, tone: `text-muted` },
    "type-changed": { icon: `repeat`, tone: `text-muted` },
    conflicted: { icon: `exclamation-triangle`, tone: `text-danger` },
};

// One literal `t()` per status rather than a built key, so the catalogue check can see every word that ships.
const STATUS_WORD = computed<Record<ChangeStatus, string>>(() => ({
    added: t(`workspace.savePanel.statusNew`),
    modified: t(`workspace.savePanel.statusChanged`),
    deleted: t(`shared.removed`),
    renamed: t(`workspace.savePanel.statusRenamed`),
    "type-changed": t(`workspace.savePanel.statusChanged`),
    conflicted: t(`workspace.savePanel.statusClashes`),
}));

/** One heading's worth of rows: an assistant's landing, or the owner's own edits. */
interface OriginGroup {
    readonly id: string;
    readonly title: string;
    readonly files: readonly ChangedFile[];
}

const providerOf = (id: string): string | undefined =>
    fleet.value.find((agent) => agent.id === id)?.provider ?? changes.originAgents.value[id]?.provider;

// Folded headings, by origin id. A heading that leaves and comes back opens again, which is what a new land wants.
const folded = ref<ReadonlySet<string>>(new Set());
const toggleGroup = (id: string): void => {
    const next = new Set(folded.value);
    if (!next.delete(id)) {
        next.add(id);
    }
    folded.value = next;
};

const titleOf = (id: string): string => {
    const named = fleet.value.find((agent) => agent.id === id)?.title ?? changes.originAgents.value[id]?.title;
    return named ?? `${words.value.Agent} ${id.slice(0, 6)}`;
};

// Grouped by who wrote it rather than by repository: "who changed this" is the maker's first question, and a project
// with one repository — which is most of them — would make repository headings say nothing.
const groups = computed<readonly OriginGroup[]>(() => {
    const byOrigin = new Map<string, ChangedFile[]>();
    for (const repo of scannable.value) {
        for (const file of fileRows(repo)) {
            const id = originsOf(repo, file)[0] ?? YOURS;
            byOrigin.set(id, [...(byOrigin.get(id) ?? []), file]);
        }
    }
    const yours = byOrigin.get(YOURS) ?? [];
    byOrigin.delete(YOURS);
    // Assistants first, busiest first; the owner's own edits close the list, where they read as the remainder.
    const landed = [...byOrigin]
        .toSorted(([leftId, left], [rightId, right]) => right.length - left.length || (leftId < rightId ? -1 : 1))
        .map(([id, files]) => ({ id, title: titleOf(id), files }));
    return yours.length === 0 ? landed : [...landed, { id: YOURS, title: t(`workspace.savePanel.ownEdits`), files: yours }];
});

// A heading's undo covers its files; when it is the only heading, it covers the tree, which also reaches the files the
// daemon left off the list.
const undoGroup = (group: OriginGroup): void => actions.ask(groups.value.length === 1 ? `all` : { who: group.title, files: group.files });

// What the tree holds, not what the list drew: the count includes conflicts and whatever the daemon truncated, which
// is what a save records. Every "is there anything here" question below reads it.
const pending = computed(() => changes.count.value);

// Opens on the click, not on the fetched answer: the row already carries everything the tab needs to draw itself.
const openDiff = (file: ChangedFile, mode: OpenMode): void => {
    const tab = {
        key: `working:${scopeKey(workspaceView.value)}:${file.repo}:${file.side}`,
        scope: file.repo,
        label: file.label,
        status: file.status,
        path: file.path,
        ...diffRawUrls({ source: `working`, repo: file.repo, side: file.side, view: scopeFields(workspaceView.value) }, file.path, file.status),
    };
    emit(`open-diff`, { ...tab, pending: true }, mode);
    void changes.fileDiff(file.repo, file.path, file.side).then((body) => fillDiff({ ...tab, ...body }));
};

// WHAT A SAVE RECORDS, and under what sentence.

const messageOf = (id: string): LandedMessage | undefined =>
    landedMessage(
        fleet.value.find((agent) => agent.id === id),
        changes.originAgents.value[id],
    );
const saving = computed(() => savedMessage(scannable.value, messageOf));
// What the save is called: the maker's own words when they typed some, the suggestion otherwise.
const typedName = computed(() => actions.versionName.value.trim());
const savedAs = computed(() => (typedName.value === `` ? saving.value.message : actions.versionName.value));

// The sentence is written by the commit-message model at land time, so right after a land there is a window where it
// is still coming. The draft is the field's to report (its mark), and the placeholder names who is writing it.
const soleId = computed(() => soleOrigin(scannable.value));
const soleDraft = computed(() =>
    soleId.value === undefined ? undefined : fleet.value.find((agent) => agent.id === soleId.value)?.landedMessageDraft,
);
const namePlaceholder = computed(() => {
    if (soleId.value !== undefined && draftRunning(soleDraft.value)) {
        const model = askingModel(soleDraft.value);
        return model === undefined
            ? t(`workspace.savePanel.writingDescriptionSWork`, { describing: titleOf(soleId.value) })
            : t(`workspace.savePanel.modelDescribing`, { model });
    }
    // The landing's own sentence, as the name a save left alone will carry; otherwise an invitation, since the
    // constant it would fall back to reads as an instruction in a field.
    return saving.value.from === undefined ? t(`workspace.savePanel.describeVersion`) : saving.value.message.split(`\n`)[0]!;
});

const blockedByConflicts = computed(() => scannable.value.some((repo: RepoChanges) => repo.conflicted.length > 0));
const savingNow = computed(() => changes.committing.value.length > 0);
// A run's own line (runLine.ts) has the bar's reading room, and says more than "Saving…" does.
const runLine = useRunLine(changes.deriving);
// A discard running (this tab's, or another's the daemon reports) holds Save too: the rows it is removing are still listed.
const discarding = actions.discarding;
const saveReady = computed(() => pending.value > 0 && !blockedByConflicts.value && !changes.actionBusy.value && !savingNow.value && !discarding.value);
// The count Save carries, read off the save's own record while it runs: its own staging reaches the change feed
// mid-run, and a count changing under the spinner resizes the button for nothing.
const saveCount = computed<number>(() => changes.press.value?.face.count ?? pending.value);
const saveFailure = computed(() => changes.failures.value.get(COMMIT_SCOPE));

const doSave = async (): Promise<void> => {
    if (!saveReady.value) {
        return;
    }
    const name = actions.versionName.value;
    // `true`: staging the whole tree first is what makes one press record everything, index or no index.
    await changes.commitRepos(actions.dirtyRepos.value, savedAs.value, true, { label: t(`ui.action.save`), count: pending.value });
    // Keeps the name on failure — it's the one thing here the maker typed by hand — and one typed while the save ran,
    // which is the next version's.
    if (changes.failures.value.get(COMMIT_SCOPE) === undefined && actions.versionName.value === name) {
        actions.versionName.value = ``;
    }
};
// Save's hover: what a version is, and what this one will be called.
const saveTip = computed(
    (): Tip => ({
        title: t(`workspace.savePanel.oneVersion`),
        rows: [{ label: t(`workspace.savePanel.savedAs`), value: savedAs.value.split(`\n`)[0]! }],
        note: t(`workspace.savePanel.canGoBack`),
    }),
);
// WHETHER THE WORK IS BACKED UP (useBackup, backupWords.ts). A sandbox that backs up by itself says so in one status
// line, which takes the place of the Back up press and its "not backed up yet" line; one that does not keeps the press,
// and the line speaks only for a problem. Unknown (a daemon from before the route) keeps the press too.
const backup = useBackup();
const { audience } = useAudience();
const backsUpItself = computed(() => backup.status.value?.automatic === true);
// The bar stands whenever either press has something to do, for a member who may press them.
const backUpPress = computed(() => !backsUpItself.value && actions.backupRepos.value.length > 0);
const actionBar = computed(() => canShip.value && (pending.value > 0 || backUpPress.value));
// A clean tree heads the block, read before the press that acts on it (2026-12-04: Back up stood above it).
const clean = computed(() => changes.loaded.value && pending.value === 0 && !changes.landing.value);
// With nothing to save the bar's line says what Back up sends, so the press carries no count of its own.
const restLine = computed(() => {
    const commits = actions.backupCommits.value;
    if (pending.value > 0 || !backUpPress.value || savingNow.value || actions.backingUp.value || runLine.value !== undefined) {
        return undefined;
    }
    return commits > 0 ? t(`workspace.savePanel.versionsNotBackedUp`, { count: commits }, commits) : t(`workspace.savePanel.notBackedUpYet`);
});


// Every failure that isn't the save's own, named by the project it happened in.
const strayFailures = computed(() =>
    [...changes.failures.value].filter(([scope]) => scope !== COMMIT_SCOPE).map(([repo, failure]) => ({ repo, ...failure })),
);
// The backup's lines; a problem a pressed push already reports above is said there alone.
const statusLines = computed(() =>
    backupLines(backup.status.value, audience.value, { clean: pending.value === 0, pressed: new Set(strayFailures.value.map((failure) => failure.repo)) }),
);
// "Everything saved and backed up" says the clean line's half too, so the two are one line then.
const cleanLine = computed(() => clean.value && !(statusLines.value.length === 1 && statusLines.value[0]!.state === `backed-up`));

// The developer's grid (ReviewPanel.vue): every leading glyph (chevron, status mark) in one 10px slot, and the trailing
// presses one size on every row, so their columns run straight down from a heading to each file.
const LEAD = `flex w-2.5 shrink-0 items-center justify-center`;
const rowGlyph = (...classes: string[]): string =>
    ui.iconButton({ size: mobile.value ? `lg` : `xs`, tone: `muted` }, `shrink-0 self-center disabled:opacity-40`, ...classes);
// Throwing away waits for a hover on a pointer, and is always there on touch, which has none.
const HEAD_ACTION = `opacity-0 transition-opacity focus-visible:opacity-100 group-hover/head:opacity-100 max-md:opacity-100`;
const ROW_ACTION = `opacity-0 transition-opacity focus-visible:opacity-100 group-hover/file:opacity-100 max-md:opacity-100`;
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <!-- Nothing below is trustworthy when the read itself failed, so it leads. -->
        <Notice v-if="changes.error.value" tone="danger" class="mx-2 mt-2 shrink-0">{{
            t(`workspace.savePanel.couldntReadWhatChanged`, { error: changes.error.value })
        }}</Notice>
        <MainLineBanner :repos="changes.repos.value" />

        <AccessNote v-if="!canShip" :reason="{ kind: `tier`, floor: `maintainer` }" :place="words.changes" class="shrink-0 px-2 py-1.5" />

        <!-- The developer's commit box, in a maker's words: the version's name, and one bar of presses inside its frame
             (CommitField). A container, so the bar thins against its own width (sidebar, phone or pop-out) rather than
             the window's. Every block down to the list stands 8px under the one above it, on the panel's 8px edge. -->
        <div v-if="actionBar || clean || statusLines.length > 0" class="@container flex shrink-0 flex-col gap-2 px-2 pt-2">
            <!-- With nothing to save, the clean line and the bar are two status rows, the press on the one it acts on. -->
            <p v-if="cleanLine" class="flex min-h-6.5 items-center gap-1.5 pl-1 text-xs text-muted max-md:min-h-8">
                <span :class="LEAD"><Icon name="check" class="text-2xs text-success" /></span>{{ t(`workspace.savePanel.everythingSaved`) }}
            </p>
            <!-- Nothing to save: where the work stands heads the block, under the clean line it continues. -->
            <template v-if="pending === 0">
                <BackupStatusLine
                    v-for="line in statusLines"
                    :key="line.named ? line.repo : `all`"
                    :class="cleanLine ? `-mt-1.5` : undefined"
                    :line="line"
                    :actionable="canShip"
                    @back-up="actions.doBackUp()"
                />
            </template>
            <CommitField
                v-if="actionBar"
                :class="clean ? `-mt-1.5` : undefined"
                v-model="actions.versionName.value"
                :bare="pending === 0"
                :placeholder="namePlaceholder"
                :label="t(`workspace.savePanel.versionName`)"
                :draft="soleDraft"
                :draft-title="soleId === undefined ? undefined : titleOf(soleId)"
                @submit="doSave"
            >
                <template #bar>
                    <div class="flex min-h-6.5 items-center justify-end gap-1 max-md:min-h-8">
                        <!-- A stage or commit run, with its Stop, in the same room, so it never adds a row under the box. -->
                        <IndexRunPrompt />
                        <IndexRunLine v-if="runLine !== undefined" :line="runLine" :pressed="savingNow" />
                        <!-- What a press under way is doing, in the room beside the presses, so the presses never reword themselves:
                             each keeps its face and width under its spinner from click to answer. -->
                        <span v-else-if="savingNow || actions.backingUp.value" class="min-w-0 flex-1 truncate text-2xs text-muted" aria-live="polite">{{
                            savingNow ? t(`workspace.savePanel.saving`) : t(`workspace.savePanel.backingUp`)
                        }}</span>
                        <span v-else-if="restLine" class="flex min-w-0 flex-1 items-center gap-1.5 text-xs" v-tooltip.bottom="actions.backupTip.value">
                            <span :class="LEAD"><Icon name="cloud-upload" class="text-2xs text-muted" /></span>
                            <span class="truncate whitespace-nowrap">{{ restLine }}</span>
                        </span>
                        <Button
                            tier="accent"
                            v-if="pending > 0"
                            size="small"
                            tone="success"
                            thumb
                            class="shrink-0 whitespace-nowrap"
                            :disabled="!saveReady"
                            :loading="savingNow"
                            @click="doSave"
                            v-tooltip.right="saveTip"
                            :aria-label="t(`workspace.savePanel.saveChanges`, { count: saveCount }, saveCount)"
                        >
                            <Icon name="save" />{{ t(`ui.action.save`) }}
                            <!-- Everything, said on the press itself, as Commit says what it records. -->
                            <span class="tabular-nums opacity-70" aria-hidden="true">{{ saveCount }}</span>
                        </Button>
                        <!-- After Save, in the order the two happen; the push flow's own card asks before anything leaves. Its word
                             gives way first in a narrow box: the arrow and the count carry it, the hover keeps the whole of it. -->
                        <Button
                            v-if="backUpPress"
                            size="small"
                            :tier="pending > 0 ? `boring` : `accent`"
                            thumb
                            class="shrink-0 whitespace-nowrap"
                            :disabled="actions.backingUp.value || changes.actionBusy.value"
                            :loading="actions.backingUp.value"
                            @click="actions.doBackUp()"
                            v-tooltip.bottom="actions.backupTip.value"
                            :aria-label="words.push"
                        >
                            <Icon name="cloud-upload" />
                            <span :class="restLine ? `` : `hidden @2xs:inline`">{{ words.push }}</span>
                            <span v-if="!restLine && actions.backupCommits.value > 0" class="tabular-nums opacity-70" aria-hidden="true">{{
                                actions.backupCommits.value
                            }}</span>
                        </Button>
                    </div>
                </template>
            </CommitField>
            <!-- Something to save: Save leads, and where the saved versions stand follows it. -->
            <template v-if="pending > 0">
                <BackupStatusLine v-for="line in statusLines" :key="line.named ? line.repo : `all`" :line="line" :actionable="canShip" @back-up="actions.doBackUp()" />
            </template>
            <!-- What stops Save, in full: the one line here a maker has to act on, so it wraps rather than truncates. -->
            <p v-if="pending > 0 && blockedByConflicts" class="pl-1 text-2xs text-danger">
                {{ t(`workspace.savePanel.twoEditsToSame`, { agent: words.agent }) }}
            </p>
            <!-- What a press failed at, held under the presses rather than under the list: the list is what it's about. -->
            <Notice v-if="saveFailure" tone="danger" :dismissLabel="t(`ui.action.dismiss`)" @dismiss="changes.dismissFailure(COMMIT_SCOPE)">
                {{ saveFailure.detail }}
                <template v-if="saveFailure.fix" #actions><FixWithAgent :fix="saveFailure.fix" @started="changes.dismissFailure(COMMIT_SCOPE)" /></template>
            </Notice>
        </div>

        <!-- Every failure that isn't the save's own, named by the project it happened in. -->
        <div v-if="strayFailures.length > 0" class="flex shrink-0 flex-col gap-1.5 px-2 pt-2">
            <Notice
                v-for="failure in strayFailures"
                :key="failure.repo"
                tone="danger"
                :dismissLabel="t(`ui.action.dismiss`)"
                @dismiss="changes.dismissFailure(failure.repo)"
            >
                {{ failure.repo }}: {{ failure.detail }}
                <template v-if="failure.fix" #actions><FixWithAgent :fix="failure.fix" @started="changes.dismissFailure(failure.repo)" /></template>
            </Notice>
        </div>

        <div class="min-h-0 flex-1 overflow-auto pt-2 pb-2">
            <!-- Where the incoming rows will appear, so it reads as "on their way here". -->
            <p v-if="changes.landing.value" class="flex items-center gap-1.5 px-3 py-2 text-2xs text-link">
                <span :class="LEAD"><Icon name="spinner" spin class="text-2xs" /></span>
                <span class="min-w-0 truncate" v-tooltip.right.overflow="`${changes.landing.value}…`">{{ changes.landing.value }}…</span>
            </p>
            <!-- A discard waits on its restore point and shows nothing for minutes otherwise; the daemon reports it too, so a reload keeps this line. -->
            <p v-if="discarding" class="flex items-center gap-1.5 px-3 py-2 text-2xs text-muted" aria-live="polite">
                <span :class="LEAD"><Icon name="spinner" spin class="text-2xs" /></span>{{ t(`workspace.words.discarding`) }}
            </p>
            <!-- A land's generated files still being written: a Save waits for them, and says so before anyone presses. -->
            <p v-if="changes.deriving.value.length > 0" class="flex items-center gap-1.5 px-3 py-2 text-2xs text-muted" aria-live="polite">
                <span :class="LEAD"><Icon name="spinner" spin class="text-2xs" /></span>{{ t(`workspace.savePanel.deriving`) }}
            </p>
            <p v-if="!changes.loaded.value && !changes.error.value" class="px-3 py-2 text-2xs text-subtle">{{ t(`workspace.savePanel.looking`) }}</p>

            <section v-for="group in groups" :key="group.id" class="px-1">
                <!-- Who changed these, as the developer's repository row: fold, badge, name, count, and the press that
                     throws them away. Sticky, so the name stays overhead while its files scroll past. -->
                <div class="group/head sticky top-0 z-10 bg-card">
                    <div class="ui-row-select flex items-center gap-1 rounded-md pr-1">
                        <button
                            type="button"
                            class="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1 text-left max-md:min-h-11"
                            :aria-expanded="!folded.has(group.id)"
                            @click="toggleGroup(group.id)"
                        >
                            <span :class="LEAD">
                                <Icon class="text-2xs text-subtle" :name="folded.has(group.id) ? `chevron-right` : `chevron-down`" />
                            </span>
                            <span
                                class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                                :class="group.id === YOURS ? `bg-overlay text-muted` : originHue(group.id).chip"
                                aria-hidden="true"
                            >
                                <Icon v-if="group.id === YOURS" name="user" class="text-[0.55rem]" />
                                <ProviderLogo v-else-if="providerOf(group.id)" :provider="providerOf(group.id)!" class="text-[0.6rem]" />
                                <Icon v-else name="sparkles" class="text-[0.55rem]" />
                            </span>
                            <span class="min-w-0 truncate text-xs font-medium text-content" v-tooltip.top.overflow="group.title">{{ group.title }}</span>
                        </button>
                        <span
                            class="shrink-0 px-0.5 text-2xs tabular-nums text-muted"
                            :aria-label="t(`workspace.savePanel.fileCount`, { count: group.files.length }, group.files.length)"
                            >{{ group.files.length }}</span
                        >
                        <button
                            v-if="canShip"
                            type="button"
                            :class="rowGlyph(HEAD_ACTION)"
                            :disabled="changes.actionBusy.value || savingNow || discarding"
                            @click="undoGroup(group)"
                            v-tooltip.top="{ title: t(`workspace.savePanel.changes`, { discard: words.discard }), note: t(`workspace.savePanel.backToLastVersion`) }"
                            :aria-label="`${t(`workspace.savePanel.changes`, { discard: words.discard })}: ${group.title}`"
                        >
                            <Icon name="undo" class="text-2xs" />
                        </button>
                    </div>
                </div>
                <template v-if="!folded.has(group.id)">
                    <!-- One line a file, as the developer's rows: the mark under the badge, the name, then the folder dimmed.
                         Changed is what nearly every row is, so only the other states say so in a word. -->
                    <div
                        v-for="file in group.files"
                        :key="file.key"
                        class="cv-file ui-row-select group/file flex items-stretch gap-1 rounded pr-1 transition-colors"
                    >
                        <button
                            type="button"
                            class="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 pl-5 text-left max-md:min-h-11"
                            :aria-label="`${t(`workspace.savePanel.seeChanges`)}: ${file.label}, ${STATUS_WORD[file.status]}`"
                            @click="openDiff(file, 'preview')"
                            @dblclick="openDiff(file, 'keep')"
                        >
                            <span :class="LEAD"><Icon :name="STATUS_MARK[file.status].icon" class="text-2xs" :class="STATUS_MARK[file.status].tone" /></span>
                            <ChangeRowName :path="file.label" :label="file.label" :named="false" />
                            <span v-if="file.status !== `modified`" class="shrink-0 text-2xs" :class="STATUS_MARK[file.status].tone">{{
                                STATUS_WORD[file.status]
                            }}</span>
                            <span v-if="file.scratch" class="shrink-0 text-2xs text-subtle">{{ t(`workspace.scratchFolder.fileTag`) }}</span>
                        </button>
                        <button
                            v-if="canShip"
                            type="button"
                            :class="rowGlyph(ROW_ACTION, `max-md:ml-2`)"
                            :disabled="changes.actionBusy.value || discarding"
                            @click="actions.ask(file)"
                            v-tooltip.top="t(`workspace.savePanel.changes`, { discard: words.discard })"
                            :aria-label="`${words.discard} ${file.label}`"
                        >
                            <Icon name="undo" class="text-2xs" />
                        </button>
                    </div>
                </template>
            </section>

            <!-- One row a scratch folder, however many files it holds: Save leaves them out, so they are not counted above,
                 and the way to be rid of them is here. -->
            <section v-if="actions.folders.value.length > 0" class="px-1">
                <p class="flex items-center gap-1.5 py-1.5 pl-1 text-xs font-medium text-content">
                    <span :class="LEAD"><Icon name="filter" class="text-2xs text-subtle" /></span>{{ t(`workspace.scratchFolder.leftOutTitle`) }}
                </p>
                <p class="pl-6 pr-2 pb-1 text-2xs text-subtle">{{ t(`workspace.scratchFolder.leftOutHint`) }}</p>
                <div v-for="folder in actions.folders.value" :key="folder.key" class="ui-row-select flex items-center gap-1 rounded pr-1">
                    <div class="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 pl-5 max-md:min-h-11">
                        <span :class="LEAD"><Icon name="folder" class="text-2xs text-subtle" /></span>
                        <div class="min-w-0 flex-1">
                            <p class="truncate text-xs text-content" dir="rtl" v-tooltip.top.overflow="folder.label"><bdi>{{ folder.label }}</bdi></p>
                            <p class="truncate text-2xs text-muted" v-tooltip.top.overflow="folderLine(folder.entry)">{{ folderLine(folder.entry) }}</p>
                        </div>
                    </div>
                    <Button
                        v-if="canShip"
                        size="small"
                        tier="boring"
                        tone="danger"
                        class="shrink-0"
                        :disabled="changes.actionBusy.value || discarding"
                        :aria-label="t(`workspace.scratchFolder.deleteLabel`, { path: folder.label })"
                        @click="actions.ask(folder)"
                    >
                        {{ t(`workspace.scratchFolder.delete`) }}
                    </Button>
                </div>
            </section>

            <!-- Said, not hidden: Save still records these, so a list that silently stopped at 500 would undercount what the press does. -->
            <p v-if="actions.notListed.value > 0" class="px-2 py-1.5 pl-6 text-2xs text-subtle">
                {{ t(`workspace.savePanel.andMoreFiles`, { count: actions.notListed.value }, actions.notListed.value) }}
            </p>

            <!-- Repositories git refused to read: listed with its reason, and no button that would act on a guess. -->
            <div v-for="group in unscannable" :key="group.repo" class="mt-1 flex min-w-0 items-start gap-1.5 px-2 py-1">
                <span :class="LEAD" class="mt-0.5"><Icon name="exclamation-triangle" class="text-2xs text-danger" /></span>
                <div class="min-w-0">
                    <p class="truncate text-xs text-content">{{ group.repo }}</p>
                    <p class="break-words text-2xs text-muted">{{ group.error }}</p>
                </div>
            </div>
        </div>

        <!-- A Modal rather than a ConfirmDialog: its way out says Keep, which a fixed Cancel would lose. -->
        <Modal
            :open="actions.discardAsk.value !== undefined"
            size="sm"
            :header="t(`workspace.savePanel.changes`, { discard: words.discard })"
            @update:open="actions.dismiss()"
        >
            <!-- The question can name a long path, which wraps rather than running out of the box. -->
            <template #description>
                <span class="break-words">{{ actions.discardAsk.value?.question ?? `${words.discard} ${actions.discardAsk.value?.what}?` }}</span>
            </template>
            <div v-if="actions.discardAsk.value" class="flex flex-col gap-3">
                <p v-if="actions.discardAsk.value.partial" class="text-warning">
                    {{ t(`workspace.savePanel.moreChangesHereThan`) }}
                </p>
                <p v-if="actions.discardAsk.value.back > 0" class="text-muted">
                    {{ actions.discardAsk.value.partial ? t(`workspace.words.atLeast`) : `` }}
                    {{ t(`workspace.savePanel.filesGoBack`, { count: actions.discardAsk.value.back }, actions.discardAsk.value.back) }}
                </p>
                <!-- The one genuinely lossy half, named file by file: nothing has a copy of these. -->
                <div v-if="actions.discardAsk.value.gone.length > 0">
                    <p class="text-danger">
                        {{ actions.discardAsk.value.partial ? t(`workspace.words.atLeast`) : `` }}
                        {{
                            t(
                                `workspace.savePanel.newFilesDeleted`,
                                { count: actions.discardAsk.value.gone.length },
                                actions.discardAsk.value.gone.length,
                            )
                        }}
                    </p>
                    <!-- No `dir="rtl"` here, unlike the sidebar rows: these wrap rather than truncate, so reversing them
                         would only push the list to the right margin. `bdi` still holds each path's segments in order. -->
                    <ul class="mt-1 max-h-24 overflow-auto">
                        <li v-for="path in actions.discardAsk.value.gone" :key="path" class="break-all text-2xs text-muted">
                            <bdi>{{ path }}</bdi>
                        </li>
                    </ul>
                </div>
                <p v-if="alsoDeletesLine(actions.discardAsk.value.folders)" class="text-danger">
                    {{ alsoDeletesLine(actions.discardAsk.value.folders) }}
                </p>
                <p class="text-2xs text-subtle">
                    <Icon name="shield" class="mr-0.5 text-[0.6rem]" />{{ t(`workspace.savePanel.versionHowThingsNow`) }} {{ words.restorePoints }}.
                </p>
            </div>
            <template #footer>
                <Button tier="quiet" :label="t(`workspace.savePanel.keep`)" @click="actions.dismiss()" />
                <Button tier="accent" tone="danger" :disabled="discarding" @click="actions.runDiscard()">{{
                    actions.discardAsk.value?.question === undefined ? words.discard : t(`workspace.scratchFolder.delete`)
                }}</Button>
            </template>
        </Modal>
    </div>
</template>

<style scoped>
/* Cheap windowing without a virtual scroller: content-visibility skips paint for off-screen rows. */
.cv-file {
    content-visibility: auto;
    contain-intrinsic-size: auto 40px;
}
</style>
