<!-- The Connected slice: what is connected, drawn as the catalog draws what can be (CatalogTile, at the same widths), one
     tile per connection rather than per service, since one service can back several (three SSH boxes, two accounts). A
     category here often holds a single tile, which under a heading of its own line left most of the pane empty and the
     rest of the list below the fold, so a category is only as wide as its tiles and small ones share a line. -->

<script lang="ts">
import type { StatusVariant } from "@intentic/ui";
import type { ConnectionMark } from "../../model/connectionMarks";

export interface CapabilityConnection {
    /** The name its owner typed, or the tile's own name if they never typed one (a singleton tile uses its id). */
    readonly title: string;
    /** Tile it came from; omitted when the title already is the tile, so none says "docker / Docker". */
    readonly tile?: string;
    /** What that tile does, in the catalog's line: said where the connection has nothing of its own to say. */
    readonly about: string;
    /** Where pressing it leads. */
    readonly entryId: string;
    /** Distinguishes two connections that came from the same tile and would otherwise share a key. */
    readonly id: string;
    /** What it is recognised by: its operating system, its VPN's or browser's logo, else its tile's. */
    readonly mark: ConnectionMark;
    /** What tells this one apart from another of the same tile: a host, an account, a database. May be empty. */
    readonly detail: string;
    /** The state in the reader's words ("ready", "offline", "needs sign-in"), and the tint it earns. */
    readonly state: string;
    readonly tone: StatusVariant;
    /** It is moving by itself: a start, a download, an add still running. */
    readonly busy?: boolean;
    /** What is still missing, when something is: the daemon's own sentence, already written for a reader. Hover holds it. */
    readonly note?: string;
    /** A code to type on another device to finish this connection. */
    readonly code?: string;
    /** The one short fact said beside the state where it needs attention: whose it is, or why when the state is no answer. */
    readonly tell?: string;
}

export interface CapabilityConnectionGroup {
    readonly label: string;
    /** These wait on the reader, so each leads its line with what for. */
    readonly attention: boolean;
    readonly rows: readonly CapabilityConnection[];
}
</script>

<script setup lang="ts">
import { ListFill, Section, StatusBadge } from "@intentic/ui";
import CatalogTile from "../../../../components/catalog/CatalogTile.vue";
import StateDot from "../../../../parts/capabilities/StateDot.vue";
import { capitalized } from "../secrets/secretFacts";

const { icons = new Map() } = defineProps<{
    groups: readonly CapabilityConnectionGroup[];
    /** Each connection's site icon, by its id, where it has one (useCapabilityIcons). */
    icons?: ReadonlyMap<string, string>;
}>();
const emit = defineEmits<{ open: [entryId: string, connectionId: string] }>();

// How many of the grid's columns a category takes, by how many tiles it holds, and the columns inside it. The widths are
// <CatalogGrid>'s. A category wider than the pane takes the whole line, so those sharing one are all a single tile high.
const SPANS = [
    { section: ``, grid: `` },
    { section: `@xl:col-span-2`, grid: `@xl:grid-cols-2` },
    { section: `@xl:col-span-2 @3xl:col-span-3`, grid: `@xl:grid-cols-2 @3xl:grid-cols-3` },
    { section: `@xl:col-span-2 @3xl:col-span-3 @5xl:col-span-4`, grid: `@xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4` },
] as const;
const WIDEST = SPANS[3];
const spanOf = (group: CapabilityConnectionGroup): (typeof SPANS)[number] => (group.attention ? WIDEST : (SPANS[group.rows.length - 1] ?? WIDEST));

// Off or asleep: the tile goes quiet and says so first, since that is what tells it from its working neighbours. One
// still being set up says so first too.
const resting = (row: CapabilityConnection): boolean => row.tone === `neutral`;

// An address without its scheme: the tile has one short line, and eight characters of it said nothing.
const bare = (facts: string): string => facts.replaceAll(/https?:\/\//g, ``);
const joined = (...parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== ``).join(` · `);

// The one line under the name, where nothing waits on the reader. A note here is a fact about a working machine (it only
// syncs). What needs attention draws its state as a signal instead, with at most one fact beside it.
const lineOf = (row: CapabilityConnection): string =>
    joined(resting(row) || row.busy === true ? capitalized(row.state) : ``, joined(row.tile, row.note, bare(row.detail)) || row.about);
</script>

<template>
    <div class="@container">
        <div class="grid grid-cols-1 gap-x-2 gap-y-6 @xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4">
            <!-- Under the catalog's own headings, in its order. -->
            <Section v-for="group in groups" :key="group.label" :label="group.label" class="min-w-0" :class="spanOf(group).section">
                <div class="grid grid-cols-1 gap-2" :class="spanOf(group).grid">
                    <ListFill :pitch="52">
                        <CatalogTile
                            v-for="row in group.rows"
                            :key="`${row.entryId}:${row.id}`"
                            :name="row.title"
                            :turns-as="`connection:${row.entryId}`"
                            :logo="row.mark.logo"
                            :favicon="icons.get(row.id)"
                            :icon="row.mark.icon"
                            :tint="row.mark.tint"
                            :idle="resting(row)"
                            @click="emit(`open`, row.entryId, row.id)"
                        >
                            <!-- A dot for the state, as the connection's own row on its tile wears it; its word shows only where it is not fine. -->
                            <template v-if="!group.attention" #marks>
                                <StateDot :tone="row.tone" :label="capitalized(row.state)" :busy="row.busy" />
                            </template>
                            <template #description>
                                <!-- One line, so a tile that waits is as tall as one that works: the daemon's sentence is on hover. -->
                                <span v-if="group.attention" v-tooltip.bottom="row.note && capitalized(row.note)" class="block truncate">
                                    <StatusBadge :variant="row.tone" size="xs" :label="row.state" /><template v-if="row.code">
                                        · <span class="font-mono font-semibold tracking-widest text-content">{{ row.code }}</span></template
                                    ><template v-else-if="row.tell"> · {{ bare(row.tell) }}</template>
                                </span>
                                <span v-else v-tooltip.overflow="lineOf(row)" class="block truncate">{{ lineOf(row) }}</span>
                            </template>
                        </CatalogTile>
                    </ListFill>
                </div>
            </Section>
        </div>
    </div>
</template>
