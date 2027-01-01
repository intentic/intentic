<script setup lang="ts">
import { basePx, type IconName, InlineRename, Row, toneFill, ui, useDevice } from "@intentic/ui";
import { computed } from "vue";
import type { AccountHeadroom } from "../../../../models/providers/capacity/heardRunOut";
import { useT } from "@intentic/ui/i18n";
import AccountStanding from "./AccountStanding.vue";

// One row for every connection the Models page lists (an account, a subscription, an API key, a model server), all
// answering the same question: what am I signed in with, how is it doing, what can I do about it. Fixed anatomy, whichever
// provider or mechanism is behind it: a mark in `Row`'s own `#lead` column, the name, a dimmed note beside it, where it
// stands at the row's end (AccountStanding), then its presses. `state` drives only the mark, never the layout.
//
// A local model's row carries a second line of facts of its own (`#facts`: which model, how big), which a phone starts with
// where it stands; and a name that cannot say what it is for answers with a card (`#hint`, Row.vue).
//
// ONE LINE A ROW, so a spent account is as tall as a serving one and Claude's list as Google's. A phone has no room for
// that line: there the standing and the note go under the name on every row that has either, which the group's own rule
// answers by standing the whole list at its taller height (row.ts `useRowLines`). Never a height of this row's own.
// 2026-12-29: the reason an account was not serving stood under its name, so those rows alone were two lines, and pinning
// every row to the shorter height to even them out left 53px beside 63px in one list.

const t = useT();

const {
    title = ``,
    state,
    note,
    description,
    status,
    headroom,
    controls,
    exhausted = false,
} = defineProps<{
    title?: string;
    // `unknown` is the honest first frame: the daemon hasn't answered, so the dot must not claim either way. `blocked`
    // is connected but refused by somebody a reconnect cannot reach (an organisation's admin, a provider's own setup).
    state: `connected` | `reauth` | `blocked` | `missing` | `unknown`;
    // A glyph for what kind of connection it is (an API key), in the state's own ink; anything else draws the state as a dot.
    icon?: IconName;
    // The quiet facts beside the title (who it signs in as, "running").
    note?: string;
    // Whether `note` is a live wait, which earns it a spinner: the one moving thing in the row.
    noteBusy?: boolean;
    // Where it stands, in a few words: why it is not serving, or that it came back. What does not fit is drawn in `#why`, a
    // card that opens on it. One that serves says nothing, and its meter says what it has left.
    status?: string;
    // The status is a live question, which earns it a spinner.
    statusBusy?: boolean;
    // A second line of its own, for a row that lists something (a server's models). Never a status.
    description?: string;
    // `success` colours the status alone: good news on a row needs no fill to be found.
    tone?: `default` | `warning` | `success`;
    // Where a new name goes. Passing nothing is what makes a row unrenamable: only the sandbox's own credentials
    // have a name to change.
    rename?: (label: string) => Promise<void>;
    // What the rename field opens with, where that is not the title (an API key titled by its last characters).
    renameFrom?: string;
    // Plan-limit headroom once read, drawn with what is left of it.
    headroom?: AccountHeadroom;
    // Spend on this connection, shown in the meter's card, not the row; omitted with no meter.
    activity?: string;
    // Where several account actions go on a phone; the kit puts them under the name rather than squeezing it.
    controls?: `under` | `last`;
    // Whether this account is waiting to reopen (spent, or benched until an instant). Dims the name so active accounts
    // stand out; the status stays legible, since it is what says why the row is dimmed.
    exhausted?: boolean;
}>();

const { mobile } = useDevice();
const stands = computed(() => status !== undefined || headroom !== undefined);
// A row with a second line of its own keeps its note beside the name; every other one gives a phone the line under it.
const under = computed(() => mobile.value && description === undefined);

// Waiting is not serving: a spent account keeps no green dot.
const mark = computed(() => (exhausted ? `waiting` : state));
const DOT = {
    connected: `bg-success`,
    reauth: `bg-warning`,
    blocked: `bg-danger`,
    waiting: `bg-content/30`,
    missing: `bg-content/25`,
    unknown: `bg-content/25`,
} as const;
const GLYPH = {
    connected: `text-muted`,
    reauth: `text-warning`,
    blocked: `text-danger`,
    waiting: `text-subtle`,
    missing: `text-subtle`,
    unknown: `text-subtle`,
} as const;
</script>

<template>
    <!-- A warning row takes the tint's fill only: the hairline under it is the group's, so it keeps the group's colour. -->
    <Row
        :class="tone === `warning` ? toneFill(`warning`) : ``"
        :title="$slots[`hint`] ? title : undefined"
        :one-line="description === undefined"
        :controls="controls"
    >
        <!-- One column as wide as the tier's mark, so every dot and glyph centres on the same line and every name starts at the same x. -->
        <template #lead="{ mark: size }">
            <span class="flex shrink-0 items-center justify-center" :style="{ width: basePx(size) }">
                <Icon v-if="icon !== undefined" :name="icon" class="text-sm" :class="GLYPH[mark]" />
                <span v-else :class="ui.dot({ size: `md` }, DOT[mark])" />
            </span>
        </template>
        <template #title>
            <!-- One headline height and text origin across providers, whether the name is editable or plain. -->
            <!-- Under a finger, which cannot ask for the rest of a cut line, a long name takes the lines it needs, and a note beside it drops below. -->
            <span
                class="flex h-5 min-w-0 items-center gap-x-2.5 pointer-coarse:h-auto pointer-coarse:min-h-5"
                :class="[exhausted ? `opacity-50` : ``, description === undefined ? `` : `pointer-coarse:flex-wrap`]"
            >
                <!-- The name is the field: the row's own rename, in the same box the title sits in. -->
                <InlineRename
                    v-if="rename"
                    :value="title"
                    :seed="renameFrom"
                    :write="rename"
                    :label="t(`sandbox.words.accountName`)"
                    :action="t(`ui.action.rename`)"
                    :maxlength="60"
                    failure="Couldn't rename that account."
                    class="min-w-0"
                />
                <!-- Matches the rename field's padding and transparent border. -->
                <span v-else class="truncate-hover min-w-0 border border-transparent px-1" v-tooltip.overflow="title">{{ title }}</span>
                <!-- The note takes what the name leaves and is the one cut short, so a long line of facts never hides whose row it is. -->
                <span
                    v-if="note && !under"
                    class="flex min-w-0 flex-1 items-center gap-1 text-2xs font-normal text-subtle"
                    :class="description === undefined ? `` : `pointer-coarse:basis-auto pointer-coarse:pl-[calc(0.25rem+1px)]`"
                >
                    <Icon v-if="noteBusy" name="spinner" spin /><span class="truncate-hover min-w-0" v-tooltip.overflow="note">{{ note }}</span>
                </span>
            </span>
        </template>
        <template v-if="$slots[`hint`]" #hint><slot name="hint" /></template>
        <!-- Starts where the name's text does (past the rename box's border and padding), so the two lines read as one block. -->
        <template v-if="description || $slots[`facts`] || (under && (stands || note))" #description>
            <span v-if="description" class="truncate-hover block min-h-[1lh] px-[calc(0.25rem+1px)]" v-tooltip.overflow="description">{{
                description
            }}</span>
            <!-- Facts are a line of text, so a phone breaks it where text breaks and not between boxes. -->
            <span v-else-if="$slots[`facts`]" class="block min-h-[1lh] px-[calc(0.25rem+1px)]">
                <template v-if="stands && under">
                    <AccountStanding
                        :status="status"
                        :busy="statusBusy"
                        :tone="tone"
                        :headroom="headroom"
                        :activity="activity"
                        class="inline-flex! max-w-full align-bottom"
                    >
                        <template v-if="$slots[`why`]" #why><slot name="why" /></template>
                    </AccountStanding>
                    <span class="text-subtle" aria-hidden="true"> · </span>
                </template>
                <slot name="facts" />
            </span>
            <span v-else class="flex min-h-[1lh] min-w-0 items-center gap-1.5 px-[calc(0.25rem+1px)]">
                <AccountStanding
                    v-if="stands && under"
                    :status="status"
                    :busy="statusBusy"
                    :tone="tone"
                    :headroom="headroom"
                    :activity="activity"
                    class="shrink-0"
                >
                    <template v-if="$slots[`why`]" #why><slot name="why" /></template>
                </AccountStanding>
                <span v-if="stands && under && note" class="text-subtle" aria-hidden="true">·</span>
                <span v-if="note && under" class="flex min-w-0 items-center gap-1 text-subtle">
                    <Icon v-if="noteBusy" name="spinner" spin class="shrink-0" /><span class="min-w-0 truncate">{{ note }}</span>
                </span>
            </span>
        </template>
        <!-- Held to a share of the page, so a provider's own sentence gives way before the name it is about does. -->
        <template v-if="stands && !under" #meta>
            <AccountStanding
                :status="status"
                :busy="statusBusy"
                :tone="tone"
                :headroom="headroom"
                :activity="activity"
                class="max-w-[min(18rem,34cqi)]"
            >
                <template v-if="$slots[`why`]" #why><slot name="why" /></template>
            </AccountStanding>
        </template>
        <template v-if="$slots[`control`]" #control><slot name="control" /></template>
        <template v-if="$slots[`below`]" #below><slot name="below" /></template>
    </Row>
</template>
