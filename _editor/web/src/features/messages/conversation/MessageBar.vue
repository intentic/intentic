<script setup lang="ts">
import type { ActionItem } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// WHAT CAN BE DONE WITH ONE MESSAGE, floated over its top edge while the pointer is on it or a key brought the focus in,
// as a board card's presses are (CardHoverBar): it takes no room at rest and moves nothing as it comes. It stays at the
// top of what is in sight of a message taller than the pane, and steps aside for a page opened in it, which has buttons
// of its own along the same edge. A phone has no pointer: a long press on the message opens the same list as a sheet
// (ChatMessage), and these stay there for a screen reader. The reactions lead: a few at hand and the way to the rest.

defineProps<{
    actions: readonly ActionItem[];
    /** The reactions at hand and which of them this side left; none where nobody can react. */
    reactions?: { readonly quick: readonly string[]; readonly worn: ReadonlySet<string> } | undefined;
    /** Kept up while something opened from it is open, so that is seen to belong to it. */
    held: boolean;
}>();
const emit = defineEmits<{ react: [emoji: string]; pick: [from: HTMLElement] }>();

const PRESS = `flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-content/10 hover:text-content`;

const t = useT();
</script>

<template>
    <!-- Glass and pinned only while it is shown: at rest on every message, either one costs a compositor layer apiece (CardHoverBar). -->
    <div class="pointer-events-none absolute -top-7 right-0 bottom-0 z-10 select-none">
        <div
            role="toolbar"
            :aria-label="t(`ui.action.moreActions`)"
            data-message-bar
            class="top-1 flex items-center gap-0.5 rounded-lg border border-line bg-card/80 p-0.5 shadow-md transition-[opacity,backdrop-filter]"
            :class="held ? `pointer-events-auto sticky backdrop-blur-xl backdrop-saturate-150` : `pointer-events-none opacity-0 group-hover/message:pointer-events-auto group-hover/message:sticky group-hover/message:opacity-100 group-hover/message:backdrop-blur-xl group-hover/message:backdrop-saturate-150 group-has-[[data-message-page]:hover]/message:pointer-events-none group-has-[[data-message-page]:hover]/message:opacity-0 focus-within:pointer-events-auto focus-within:sticky focus-within:opacity-100 focus-within:backdrop-blur-xl focus-within:backdrop-saturate-150`"
        >
            <template v-if="reactions">
                <button
                    v-for="emoji in reactions.quick"
                    :key="emoji"
                    type="button"
                    :class="[PRESS, `text-sm`, reactions.worn.has(emoji) ? `bg-primary-600/20` : ``]"
                    :aria-label="t(`agents.agentReactions.markWith`, { emoji })"
                    :aria-pressed="reactions.worn.has(emoji)"
                    :data-react="emoji"
                    @click="emit(`react`, emoji)"
                >
                    <span aria-hidden="true">{{ emoji }}</span>
                </button>
                <button
                    type="button"
                    :class="PRESS"
                    :aria-label="t(`agents.agentReactions.addReaction`)"
                    v-tooltip.top="t(`agents.agentReactions.addReaction`)"
                    data-react-more
                    @click="emit(`pick`, $event.currentTarget as HTMLElement)"
                >
                    <Icon name="face-smile" class="text-sm" />
                </button>
                <span v-if="actions.length > 0" aria-hidden="true" class="mx-0.5 h-4 w-px bg-line" />
            </template>
            <button
                v-for="action in actions"
                :key="action.id"
                type="button"
                :class="PRESS"
                :aria-label="action.label"
                :data-act="action.id"
                v-tooltip.top="action.label"
                @click="action.run($event.currentTarget as HTMLElement)"
            >
                <Icon :name="action.icon" class="text-sm" />
            </button>
        </div>
    </div>
</template>
