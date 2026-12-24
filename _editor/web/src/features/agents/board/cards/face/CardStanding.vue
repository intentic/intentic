<!-- An agent card's standing in its corner: the word when there is one (why it needs you, that it has news), else the
     resting glyph, which carries its label as a word in its hover. Same tag, same tones, same precedence as a rail row's
     corner (RailCard): one standing, one reading. -->
<script setup lang="ts">
import { type IconName, StatusBadge, type Tip, timeAgo, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { StandingChip } from "../../../../../models/agent-status/agentStatus-chips";

const props = defineProps<{
    chip: (StandingChip & { readonly hint?: Tip; readonly family?: true }) | undefined;
    // The resting glyph, when the card draws one (cornerStandingShown, and not a running card's spinner).
    status: { icon: IconName; spin?: boolean; label: string; class: string } | undefined;
    // The word goes to the hover and its lamp or glyph stays, for a card whose title needs the width more: a search's hit
    // (AgentCard `searchFace`), in a lane that already says it waits on the reader.
    wordless?: boolean;
}>();

const t = useT();
// "New" already says unopened; "Updated" hides when you last looked, so only that one earns a hover hint: when.
const chipHint = computed(
    (): Tip | undefined =>
        props.chip?.hint ??
        (props.chip?.seenAt === undefined
            ? undefined
            : { title: t(`agents.agentCard.newActivity`), rows: [{ label: t(`agents.agentCard.lastOpened`), value: timeAgo(props.chip.seenAt, { days: true }) }] }),
);
// The word leads its own hover where it is not on the card.
const wordTip = computed((): Tip => ({ ...chipHint.value, title: props.chip?.label ?? `` }));
</script>

<template>
    <Icon
        v-if="chip !== undefined && wordless"
        :name="chip.family ? `subagents` : (chip.icon ?? `circle-fill`)"
        v-tooltip.bottom="wordTip"
        :aria-label="chip.label"
        role="img"
        class="shrink-0"
        :class="[toneInk(chip.variant), chip.family || chip.icon !== undefined ? `text-sm` : `text-[0.5rem]`]"
    />
    <!-- The word gives way inside its tag (a mini card's is held to the card's width), never past the card's edge. The
         children's ask wears their glyph, so it never reads as the card's own. -->
    <StatusBadge
        v-else-if="chip !== undefined"
        v-tooltip.bottom="chipHint"
        :variant="chip.variant"
        :loud="chip.loud"
        :icon="chip.family ? `subagents` : chip.icon"
        size="xs"
        :label="chip.label"
        class="shrink-0 truncate"
    />
    <!-- What the last turn left open is the tile rim's to say (tileRim): the checklist it drew here twice was one fact with two marks. -->
    <Icon
        v-else-if="status !== undefined"
        :name="status.icon"
        :spin="status.spin"
        v-tooltip.bottom="status.label"
        :aria-label="status.label"
        role="img"
        class="shrink-0 text-base"
        :class="status.class"
    />
</template>
