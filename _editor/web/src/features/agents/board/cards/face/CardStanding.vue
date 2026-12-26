<!-- An agent card's standing in its corner: the word when there is one (why it needs you, that it has news), else the
     resting glyph, whose word is the peek's. Same tag, same tones, same precedence as a rail row's
     corner (RailCard): one standing, one reading. -->
<script setup lang="ts">
import { type IconName, StatusBadge, toneInk } from "@intentic/ui";
import type { CardChip } from "../cardReading";

defineProps<{
    chip: CardChip | undefined;
    // The resting glyph, when the card draws one (cornerStandingShown, and not a running card's spinner).
    status: { icon: IconName; spin?: boolean; label: string; class: string } | undefined;
    // The word goes to the peek and its lamp or glyph stays, for a card whose title needs the width more: a search's hit
    // (AgentCard `searchFace`), in a lane that already says it waits on the reader.
    wordless?: boolean;
}>();
</script>

<template>
    <Icon
        v-if="chip !== undefined && wordless"
        :name="chip.family ? `subagents` : (chip.icon ?? `circle-fill`)"
        data-fact="standing"
        :aria-label="chip.label"
        role="img"
        class="shrink-0"
        :class="[toneInk(chip.variant), chip.family || chip.icon !== undefined ? `text-sm` : `text-[0.5rem]`]"
    />
    <!-- The word gives way inside its tag (a mini card's is held to the card's width), never past the card's edge. The
         children's ask wears their glyph, so it never reads as the card's own. -->
    <StatusBadge
        v-else-if="chip !== undefined"
        data-fact="standing"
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
        data-fact="standing"
        :aria-label="status.label"
        role="img"
        class="shrink-0 text-base"
        :class="status.class"
    />
</template>
