<!-- The emoji one can react with, as a grid in eights: a panel hung off the press that opened it, a sheet on a phone. A
     conversation on the board and a message in a chat are reacted to from the same one, each with its own `emojis`. -->
<script setup lang="ts">
import { ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { PICKER_EMOJI } from "./pickerEmoji";

const {
    anchor,
    worn,
    emojis = PICKER_EMOJI,
    cross = `start`,
} = defineProps<{
    /** What the panel hangs off. */
    anchor: HTMLElement | undefined;
    /** The ones the reader's side already left, lit. */
    worn: ReadonlySet<string>;
    emojis?: readonly string[];
    /** Which of the anchor's edges the panel lines up with. */
    cross?: `start` | `end`;
}>();
const emit = defineEmits<{ pick: [emoji: string] }>();
const open = defineModel<boolean>({ required: true });

const t = useT();
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="t(`agents.agentReactions.pickAMark`)" side="bottom" :cross="cross" panel-class="w-72 p-2">
        <!-- The stop is on this element, not on the overlay: the desktop panel teleports to the body, but the phone's sheet does not, and a tap inside it would otherwise press what is underneath. -->
        <div class="grid grid-cols-8 gap-0.5 max-md:justify-items-center max-md:gap-1" @click.stop>
            <button
                v-for="emoji in emojis"
                :key="emoji"
                type="button"
                :class="ui.iconButton({ size: `lg`, on: worn.has(emoji) }, `text-base max-md:text-xl`)"
                :aria-label="emoji"
                :aria-pressed="worn.has(emoji)"
                @click="emit(`pick`, emoji)"
            >
                {{ emoji }}
            </button>
        </div>
    </ResponsiveOverlay>
</template>
