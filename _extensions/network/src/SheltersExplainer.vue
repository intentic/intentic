<!-- The (i) beside "Shelters": this sandbox asleep beside a shelter awake, and the two ways through it. What this author
     publishes is pushed to the shelter, which serves it to readers while the sandbox sleeps; what others send waits in
     the shelter's inbox and is pulled when the sandbox wakes (client/shelter-client.ts). Under that, the one step a
     person sees: naming shelters rewrites this author's profile, and that waits in Approvals like any profile change. -->
<script setup lang="ts">
import { Icon, type IconName, InfoHint, toneTint } from "@intentic/extension-ui";
import { computed } from "vue";
import { ARROW, BOX, FIGURE, LANE } from "./explainerAtoms";
import { t } from "./i18n.js";

interface Tile {
    readonly icon: IconName;
    readonly label: string;
    /** Which way this tile's arrow points, drawn in the gap on that side. */
    readonly arrow?: `right` | `left`;
    readonly good?: true;
}

// Two rows across the three parties: what this author publishes travels right, what it is sent travels left.
const ROWS = computed((): readonly (readonly Tile[])[] => [
    [
        { icon: `file-edit`, label: t(`published.shelters.explainer.posts`), arrow: `right` },
        { icon: `file-edit`, label: t(`published.shelters.explainer.held`), arrow: `right` },
        { icon: `eye`, label: t(`published.shelters.explainer.read`), good: true },
    ],
    [
        { icon: `envelope`, label: t(`published.shelters.explainer.onWake`) },
        { icon: `clock`, label: t(`published.shelters.explainer.waits`), arrow: `left` },
        { icon: `send`, label: t(`published.shelters.explainer.sent`), arrow: `left` },
    ],
]);

// Literal, so the stylesheet has them: a party's column, a row's line.
const COLUMNS = [`col-start-1`, `col-start-2`, `col-start-3`] as const;
const ROW_LINES = [`row-start-2`, `row-start-3`] as const;

// A party's ground behind its column, a little wider than the column: the sandbox's shaded and dashed, as something
// out of reach is drawn, the shelter's lit as the outcome; the others have none, since nothing about them changes
// while this sandbox sleeps.
const GROUND = `row-span-3 row-start-1 -m-1.5 rounded-lg`;
const HEAD = `row-start-1 flex min-w-0 items-center gap-1 text-2xs font-medium leading-tight text-content`;
// A tile is its glyph over its words, so a long word keeps the whole column; one grid row holds a row's three tiles,
// so a label that wraps keeps its neighbours level with it.
const TILE = `relative flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-md border px-1 py-1 text-center text-2xs leading-tight`;
const tileClass = (tile: Tile): string =>
    tile.good ? toneTint(`success`, `strong`, TILE, `text-content`) : `${TILE} border-line bg-card text-content`;
// The arrow between two columns, hung from the tile it leaves or reaches and centred in the gap.
const ARROWS = { right: `absolute left-full top-1/2 ml-1.5 -translate-y-1/2`, left: `absolute right-full top-1/2 mr-1.5 -translate-y-1/2` } as const;
</script>

<template>
    <InfoHint :label="t(`published.shelters.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`published.shelters.explainer.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-3 gap-x-6 gap-y-1.5">
                    <span :class="GROUND" class="col-start-1 border border-dashed border-line-strong bg-black/10" aria-hidden="true" />
                    <span :class="[GROUND, toneTint(`success`, `strong`, `border`)]" class="col-start-2" aria-hidden="true" />

                    <!-- The parties: this sandbox asleep, its shelter awake, everyone else. -->
                    <span :class="HEAD" class="col-start-1"
                        ><Icon name="moon-fill" class="shrink-0 text-subtle" />{{ t(`roles.explainer.thisSandbox`) }}</span
                    >
                    <span :class="HEAD" class="col-start-2"><Icon name="sun" class="shrink-0 text-subtle" />{{ t(`roles.shelter.name`) }}</span>
                    <span :class="HEAD" class="col-start-3"
                        ><Icon name="users" class="shrink-0 text-subtle" />{{ t(`published.shelters.explainer.others`) }}</span
                    >

                    <template v-for="(row, line) in ROWS" :key="line">
                        <span v-for="(tile, column) in row" :key="column" :class="[tileClass(tile), COLUMNS[column], ROW_LINES[line]]">
                            <Icon :name="tile.icon" class="shrink-0" :class="tile.good ? `` : `text-subtle`" />
                            <span class="max-w-full break-words hyphens-auto">{{ tile.label }}</span>
                            <Icon
                                v-if="tile.arrow"
                                :name="tile.arrow === `right` ? `arrow-right` : `arrow-left`"
                                :class="[ARROW, ARROWS[tile.arrow]]"
                            />
                        </span>
                    </template>
                </div>

                <!-- Naming them: the list becomes the profile, and the profile waits for a person's yes. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`published.shelters.explainer.naming`) }}</span>
                    <div class="flex flex-wrap items-center gap-1">
                        <span :class="BOX"><Icon name="sun" class="text-subtle" />{{ t(`published.shelters.label`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX"><Icon name="user" class="text-subtle" />{{ t(`published.shelters.explainer.profile`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX"><Icon name="approvals" class="text-subtle" />{{ t(`published.shelters.explainer.approvals`) }}</span>
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
