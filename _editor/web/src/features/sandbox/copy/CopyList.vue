<!-- What another sandbox has, to be ticked: a heading for each group with its own box, open to its things, and one quiet
     line for all that is here already. One flat list, so a group of hundreds fills in behind the first screenful
     (ui rows/fill) and a folder's parts stand under it. -->
<script setup lang="ts">
import type { CopyItem, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Checkbox, Icon, Row, RowGroup, RowNote, SearchBar, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, toRef } from "vue";
import type { CopyChoice } from "../../../models/copies/copyPicks";
import {
    type CopyGroup,
    type CopyGroupId,
    copyGroups,
    matching,
    type Picks,
    pressAll,
    pressItem,
    recommendedPicks,
    staysBehind,
    tallyOf,
    type Tick,
    tickOf,
    tickOfAll,
} from "../../../models/copies/copyPlan";
import CopyRow from "./CopyRow.vue";
import CopyFromExplainer from "./CopyFromExplainer.vue";
import { someNames } from "../../../models/copies/copyJobWords";
import { groupTitle } from "./copyWords";
import { useCopyFolders } from "./useCopyFolders";

const { plan, choice, asked } = defineProps<{
    plan: CopyPlan;
    choice: CopyChoice;
    /** What the address asked for: its groups open on it. */
    asked: readonly CopyItem[];
}>();

const t = useT();

const query = ref(``);
const searching = computed(() => query.value.trim() !== ``);
// Past this many a person looks for a name rather than down a list.
const SEARCHED = 20;

const groups = computed(() => copyGroups(matching(plan.items, query.value)));
const offered = computed(() => groups.value.filter((group) => group.fresh.length + group.changed.length + group.blocked.length > 0));
const here = computed(() => groups.value.filter((group) => group.same.length > 0));
const hereCount = computed(() => here.value.reduce((sum, group) => sum + group.same.length, 0));

// COME FOR ONE THING, the page is that thing: the rest of what is there is one press away and not in the way of it.
const narrowed = ref(true);
const only = computed(() => (narrowed.value && !searching.value ? asked.filter((item) => item.state !== `same`) : []));

const opened = shallowRef<ReadonlySet<CopyGroupId>>(new Set());
const isOpen = (id: CopyGroupId): boolean => searching.value || opened.value.has(id) || offered.value.length === 1;
const toggle = (id: CopyGroupId): void => {
    if (offered.value.some((group) => group.id === id && single(group) !== undefined)) {
        return;
    }
    const next = new Set(opened.value);
    if (!next.delete(id)) {
        next.add(id);
    }
    opened.value = next;
};

const folders = useCopyFolders(
    toRef(() => choice),
    toRef(() => plan),
);
const openFolders = shallowRef<ReadonlySet<string>>(new Set());
const toggleFolder = (item: CopyItem): void => {
    const next = new Set(openFolders.value);
    if (next.delete(item.id)) {
        openFolders.value = next;
        return;
    }
    openFolders.value = next.add(item.id);
    if (!choice.tree.has(item.id)) {
        void folders.read(item.id);
    }
};

const set = (picks: Picks): void => {
    choice.picks = picks;
    choice.touched = true;
};
const pickable = (group: CopyGroup): readonly CopyItem[] => (group.fresh.length > 0 ? group.fresh : group.changed);

type ListRow =
    | { readonly row: `group`; readonly key: string; readonly group: CopyGroup }
    | { readonly row: `item`; readonly key: string; readonly item: CopyItem; readonly inset: number; readonly tick: Tick; readonly held: boolean }
    | { readonly row: `changed`; readonly key: string; readonly items: readonly CopyItem[] }
    | { readonly row: `failed`; readonly key: string; readonly item: CopyItem; readonly inset: number };

// How far in a thing stands (rem): under its group's name, a step further for every folder it lies in; at the edge of the
// card where it stands alone.
const UNDER_GROUP = 3;
const AT_EDGE = 1;
const STEP = 1.75;

const itemRows = (item: CopyItem, inset: number): readonly ListRow[] => [
    {
        row: `item`,
        key: item.id,
        item,
        inset,
        tick: tickOf(item.id, choice.picks, choice.tree),
        held: item.state === `blocked` || item.state === `same` || staysBehind(item, choice.credentials),
    },
    ...(openFolders.value.has(item.id)
        ? folders.failed.value.has(item.id)
            ? [{ row: `failed` as const, key: `${item.id}:failed`, item, inset: inset + STEP }]
            : (choice.tree.get(item.id) ?? []).flatMap((child) => itemRows(child, inset + STEP))
        : []),
];

const rows = computed((): readonly ListRow[] =>
    only.value.length > 0
        ? only.value.flatMap((item) => itemRows(item, AT_EDGE))
        : offered.value.flatMap((group): readonly ListRow[] => [
              { row: `group`, key: group.id, group },
              ...(isOpen(group.id)
                  ? [
                        ...group.fresh.flatMap((item) => itemRows(item, UNDER_GROUP)),
                        // Their own heading says what ticking one does, so it is there for a single one too.
                        ...(group.changed.length > 0 ? [{ row: `changed` as const, key: `${group.id}:changed`, items: group.changed }] : []),
                        ...group.changed.flatMap((item) => itemRows(item, UNDER_GROUP)),
                        ...group.blocked.flatMap((item) => itemRows(item, UNDER_GROUP)),
                    ]
                  : []),
          ]),
);

const groupTally = (group: CopyGroup) => tallyOf([...group.fresh, ...group.changed], choice.picks, choice.tree, choice.credentials);
const pickedIn = (group: CopyGroup): number =>
    [...group.fresh, ...group.changed].filter(
        (item) => tickOf(item.id, choice.picks, choice.tree) !== `off` && !staysBehind(item, choice.credentials),
    ).length;

// A group that is one thing by the group's own name (every conversation) has nothing to open: its facts stand on its line.
const single = (group: CopyGroup): CopyItem | undefined => {
    const [item, ...more] = [...group.fresh, ...group.changed, ...group.blocked];
    return more.length === 0 && item?.kind === `conversations` ? item : undefined;
};
// What a group says of itself while it is shut: the names, and what is different or cannot come.
const about = (group: CopyGroup): string =>
    [
        single(group)?.detail ?? (group.fresh.length > 0 ? someNames(group.fresh) : undefined),
        group.changed.length > 0 ? t(`sandbox.copy.differentHere`, { count: group.changed.length }, group.changed.length) : undefined,
        group.fresh.length === 0 && group.changed.length === 0
            ? t(`sandbox.copy.cantCome`, { count: group.blocked.length }, group.blocked.length)
            : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(` · `);

const showAll = (): void => {
    narrowed.value = false;
    opened.value = new Set(copyGroups(asked).map((group) => group.id));
};

const all = computed(() => recommendedPicks(plan.items));
const none = computed(() => choice.picks.size === 0);
const hereOpen = ref(false);
</script>

<template>
    <RowGroup :label="t(`sandbox.copy.whatToCopy`)">
        <template #info><CopyFromExplainer :from="plan.from.name" /></template>
        <template #actions>
            <button
                v-if="all.size > 0 && only.length === 0"
                type="button"
                :class="ui.textButton({ tone: `quiet`, size: `xs` })"
                @click="set(none ? all : new Set())"
            >
                {{ none ? t(`sandbox.copy.tickAll`) : t(`sandbox.copy.tickNone`) }}
            </button>
            <SearchBar
                v-if="plan.items.length > SEARCHED && only.length === 0"
                v-model="query"
                variant="field"
                dense
                clearable
                class="w-48 max-w-full"
                :placeholder="t(`sandbox.copy.find`)"
                :aria-label="t(`sandbox.copy.find`)"
            />
        </template>

        <RowNote v-if="rows.length === 0 && hereCount === 0" variant="empty">{{ t(`sandbox.copy.noneFound`, { query }) }}</RowNote>

        <div v-for="entry in rows" :key="entry.key" class="min-w-0">
            <!-- The box lies over the row and not in it: the row's own press opens the group. -->
            <div v-if="entry.row === `group`" class="relative">
                <Checkbox
                    v-if="pickable(entry.group).length > 0"
                    binary
                    class="absolute left-4 top-1/2 z-1 -translate-y-1/2"
                    :model-value="tickOfAll(pickable(entry.group), choice.picks, choice.tree) === `on`"
                    :indeterminate="tickOfAll(pickable(entry.group), choice.picks, choice.tree) === `some`"
                    :aria-label="groupTitle(entry.group.id)"
                    @update:model-value="set(pressAll(pickable(entry.group), choice.picks, choice.tree))"
                />
                <Row
                    class="pl-12!"
                    :interactive="single(entry.group) === undefined"
                    :header-button="single(entry.group) === undefined"
                    one-line
                    :header-expanded="single(entry.group) === undefined ? isOpen(entry.group.id) : undefined"
                    :title="groupTitle(entry.group.id)"
                    :description="about(entry.group)"
                    :data-copy-group="entry.group.id"
                    @header-click="toggle(entry.group.id)"
                    @click="toggle(entry.group.id)"
                >
                    <template #meta>
                        <span class="flex flex-col items-end gap-0.5">
                            <span v-if="pickable(entry.group).length > 0">{{
                                t(`sandbox.copy.ofCount`, {
                                    picked: pickedIn(entry.group),
                                    count: entry.group.fresh.length + entry.group.changed.length,
                                })
                            }}</span>
                            <span v-if="groupTally(entry.group).bytes > 0">{{ formatBytes(groupTally(entry.group).bytes) }}</span>
                        </span>
                    </template>
                    <template #chevron>
                        <Icon
                            name="chevron-right"
                            class="shrink-0 text-2xs text-subtle transition group-hover:text-muted"
                            :class="single(entry.group) !== undefined ? `invisible` : isOpen(entry.group.id) ? `rotate-90` : ``"
                            aria-hidden="true"
                        />
                    </template>
                </Row>
            </div>
            <div v-else-if="entry.row === `changed`" class="flex min-h-10 items-center gap-3 py-1.5 pl-12 pr-4 text-xs text-muted">
                <Checkbox
                    binary
                    :model-value="tickOfAll(entry.items, choice.picks, choice.tree) === `on`"
                    :indeterminate="tickOfAll(entry.items, choice.picks, choice.tree) === `some`"
                    :aria-label="t(`sandbox.copy.differentTitle`)"
                    @update:model-value="set(pressAll(entry.items, choice.picks, choice.tree))"
                />
                <span class="min-w-0 flex-1">{{ t(`sandbox.copy.differentTitle`) }}</span>
            </div>
            <p
                v-else-if="entry.row === `failed`"
                class="flex min-h-10 items-center gap-2 pr-4 text-2xs text-muted"
                :style="{ paddingInlineStart: `${entry.inset}rem` }"
            >
                {{ t(`sandbox.copy.folderFailed`) }}
                <button type="button" :class="ui.textButton({ flush: true })" @click="folders.read(entry.item.id)">
                    {{ t(`ui.action.tryAgain`) }}
                </button>
            </p>
            <CopyRow
                v-else
                :item="entry.item"
                :tick="entry.tick"
                :held="entry.held"
                :inset="entry.inset"
                :credentials="choice.credentials"
                :open="openFolders.has(entry.item.id)"
                :opening="folders.reading.value.has(entry.item.id)"
                @press="set(pressItem(entry.item, choice.picks, choice.tree, plan.items))"
                @toggle="toggleFolder(entry.item)"
            />
        </div>

        <RowNote v-if="only.length > 0" variant="action" icon="chevron-right" @click="showAll">{{
            t(`sandbox.copy.showRest`, { name: plan.from.name })
        }}</RowNote>
        <!-- What needs nothing: one line, open to the names. -->
        <template v-else-if="hereCount > 0">
            <RowNote variant="action" :icon="hereOpen || searching ? `chevron-down` : `chevron-right`" @click="hereOpen = !hereOpen">
                {{ t(`sandbox.copy.alreadyHere`, { count: hereCount }, hereCount) }}
            </RowNote>
            <RowNote v-if="hereOpen || searching" variant="block">
                <dl class="flex flex-col gap-1.5 text-2xs">
                    <div v-for="group in here" :key="group.id" class="flex min-w-0 flex-wrap gap-x-2">
                        <dt class="text-muted">{{ groupTitle(group.id) }}</dt>
                        <dd class="m-0 min-w-0 text-subtle">{{ group.same.map((item) => item.label).join(`, `) }}</dd>
                    </div>
                </dl>
            </RowNote>
        </template>
    </RowGroup>
</template>
