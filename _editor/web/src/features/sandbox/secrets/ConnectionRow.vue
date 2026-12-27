<script setup lang="ts">
import { basePx, type IconName, InfoHint, InlineRename, Row, toneFill } from "@intentic/ui";
import UsageMeter from "../../chat/session/UsageMeter.vue";
import type { PlanHeadroom } from "../../../models/providers/usage/usageStatus";
import { useT } from "@intentic/ui/i18n";

// One row for every line the AI-account list shows (native account, subscription, the empty and add placeholders, the
// loading outline and the show-more toggle), all answering the same question: what am I signed in with, what can I do
// about it. Fixed anatomy, whichever provider or mechanism is behind it: a glyph in `Row`'s own `#lead` column (centred
// on the whole row, as every other list in the app puts one), the account's name, a dimmed note beside it, one status
// line under it, the actions, and an in-row sign-in panel below. `state` drives only the glyph and tone, never the layout.

const t = useT();

const {
    title = ``,
    state,
    activity,
    headroom,
    rename,
} = defineProps<{
    title?: string;
    // `unknown` is the honest first frame: the daemon hasn't answered, so the dot must not claim either way. `blocked`
    // is connected but refused by somebody a reconnect cannot reach (an organisation's admin, a provider's own setup).
    // `action` is a row that does something rather than names a connection (add another, show more).
    state: `connected` | `reauth` | `blocked` | `missing` | `unknown` | `action`;
    // The action row's glyph; anything else draws its state.
    icon?: IconName;
    // The state line beside the title (who it signs in as, "not connected", "signing in...").
    note?: string;
    // Whether `note` is a live wait, which earns it a spinner: the one moving thing in the row.
    noteBusy?: boolean;
    // The half-sentence under the title: why it needs attention, or what it is waiting on. One line on a phone too; what does
    // not fit there is drawn in `#why`, a card that opens on it.
    description?: string;
    // The description is a live question, which earns it a spinner.
    descriptionBusy?: boolean;
    // `success` colours the words alone: good news on a row needs no fill to be found.
    tone?: `default` | `warning` | `success`;
    // Where a new name goes. Passing nothing is what makes a row unrenamable: only the sandbox's own credentials
    // have a name to change.
    rename?: (label: string) => Promise<void>;
    // What the rename field opens with, where that is not the title (an API key titled by its last characters).
    renameFrom?: string;
    // Plan-limit headroom once read; replaces the dot with a meter. Undefined keeps the plain dot.
    headroom?: PlanHeadroom;
    // Spend on this connection, shown in the meter's card, not the row; omitted with no meter.
    activity?: string;
    // Whether this account is waiting to reopen (spent, or benched until an instant). Dims the name so active accounts
    // stand out; the status line stays legible, since it is what says why the row is dimmed.
    exhausted?: boolean;
}>();

// A pointer crosses the line on its way to the row's buttons: the card is for one that rests on it (Row.vue `#hint`).
const WHY_REST_MS = 250;

const lineTone = (tone: string | undefined, exhausted: boolean): string =>
    tone === `warning` ? `text-warning` : tone === `success` ? `text-success` : exhausted ? `text-subtle` : ``;

const DOT_TONE: Record<string, string> = {
    connected: `bg-success`,
    reauth: `bg-warning`,
    blocked: `bg-danger`,
    missing: `bg-content/25`,
    unknown: `bg-content/25`,
};
</script>

<template>
    <!-- Every connection row stands at one height, two lines or one, so a list of them reads as a column rather than a staircase:
         that height is the tier's (row.ts `height`), never the row's own.
         A warning row takes the tint's fill only: the hairline under it is the group's, so it keeps the group's colour. -->
    <Row :class="tone === `warning` ? toneFill(`warning`) : ``">
        <!-- One column as wide as the tier's mark, so a dot, a meter and a plus all centre on the same line and every name starts at the same x. -->
        <template #lead="{ mark }">
            <span
                class="flex shrink-0 items-center justify-center"
                :class="[state === `action` ? `text-muted` : ``, exhausted ? `opacity-50` : ``]"
                :style="{ width: basePx(mark) }"
            >
                <Icon v-if="icon !== undefined" :name="icon" class="text-2xs" />
                <UsageMeter v-else-if="headroom" :headroom="headroom" :activity="activity" flank="left" />
                <span v-else class="h-1.5 w-1.5 rounded-full" :class="DOT_TONE[state]" />
            </span>
        </template>
        <template #title>
            <!-- One headline height and text origin across providers, whether the name is editable or plain. Under a finger, which
                 cannot ask for the rest of a cut line, the note goes under the name when it does not fit beside it. -->
            <span class="flex h-5 min-w-0 items-center gap-x-2.5 pointer-coarse:h-auto pointer-coarse:min-h-5 pointer-coarse:flex-wrap" :class="[state === `action` ? `text-muted` : ``, exhausted ? `opacity-50` : ``]">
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
                <span v-if="note" class="flex min-w-0 flex-1 items-center gap-1 text-2xs font-normal text-subtle pointer-coarse:flex-auto pointer-coarse:px-[calc(0.25rem+1px)]">
                    <Icon v-if="noteBusy" name="spinner" spin /><span class="truncate-hover min-w-0" v-tooltip.overflow="note">{{ note }}</span>
                </span>
            </span>
        </template>
        <!-- Starts where the name's text does (past the rename box's border and padding), so the two lines read as one block. -->
        <template v-if="description" #description>
            <!-- The dotted line says the words answer, as a row's name does for its hint. A span inside a paragraph, so the card's
                 trigger is set a line high rather than at its own padding. -->
            <InfoHint v-if="$slots[`why`]" :label="description" :delay="WHY_REST_MS" wide class="max-w-full align-top *:min-w-0">
                <template #trigger>
                    <span class="flex min-w-0 items-center gap-1.5 px-[calc(0.25rem+1px)]" :class="lineTone(tone, exhausted)">
                        <span class="min-w-0 truncate underline decoration-current/50 decoration-dotted underline-offset-2">{{ description }}</span>
                        <Icon v-if="descriptionBusy" name="spinner" spin class="shrink-0" />
                    </span>
                </template>
                <slot name="why" />
            </InfoHint>
            <span
                v-else
                class="truncate-hover block min-h-[1lh] px-[calc(0.25rem+1px)]"
                :class="lineTone(tone, exhausted)"
                v-tooltip.overflow="description"
                >{{ description }}</span
            >
        </template>
        <template v-if="$slots[`control`]" #control><slot name="control" /></template>
        <template v-if="$slots[`below`]" #below><slot name="below" /></template>
    </Row>
</template>
