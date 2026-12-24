<script setup lang="ts">
import { type ActionItem, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import type { ViewScope } from "../../../../../app/workspaceScope";
import { pageHeading, pagePicture } from "../../../../../models/workspace/viewers/pageTiles";
import { usePageTheme } from "../../pages/pageTheme";
import DeliverableMenu from "../DeliverableMenu.vue";
import WritingMark from "../WritingMark.vue";
import { pageNameOf } from "./pageName";

// A web page the turn made, as the page itself: its first screen, over what it calls itself and where it lies. The whole
// plate opens it. A page is known by how it looks, and three of them by their file names were `page.html`,
// `page.html` and `index.html` (2026-12-24, the owner).

const { path, scope, near, large = false, writing = false, openable, actions } = defineProps<{
    path: string;
    /** Whose copy it is read in. */
    scope: ViewScope;
    /** Whether the turn is close enough to the reader to ask for anything. */
    near: boolean;
    /** The one page of its turn, which stands wider than one of several. */
    large?: boolean;
    /** The agent is writing it this moment. */
    writing?: boolean;
    openable: boolean;
    actions: readonly ActionItem[];
}>();
const emit = defineEmits<{ open: [] }>();
const t = useT();
const theme = usePageTheme();

const page = computed(() => pageNameOf(path, near ? pageHeading(scope, path) : undefined));
const where = computed(() => (large ? page.value.place : page.value.short));

// The last picture drawn stands while the next is on its way, so a page being worked on moves from one state to the next
// rather than blinking through nothing between them.
const picture = computed(() => (near ? pagePicture(scope, path, theme.value.appearance, large ? `large` : `strip`) : undefined));
const drawn = ref(picture.value);
watch(picture, (next) => {
    if (next !== undefined) {
        drawn.value = next;
    }
});
</script>

<template>
    <li class="group relative min-w-0">
        <button
            type="button"
            class="flex w-full min-w-0 flex-col text-left enabled:cursor-pointer"
            :disabled="!openable"
            :aria-label="t(`chat.chatTurnDeliverables.open`, { name: page.name, kind: t(`chat.chatTurnDeliverables.page`) })"
            v-tooltip.bottom="{ title: page.name, note: path }"
            @click="emit(`open`)"
        >
            <span
                class="chat-inset block w-full overflow-hidden border border-line transition-colors group-focus-within:border-line-strong group-hover:border-line-strong"
                :class="large ? `aspect-2/1` : `aspect-16/10`"
            >
                <!-- Cropped from the foot: the top is the part that says which page it is. Fading out while it is written. -->
                <img
                    v-if="drawn?.url"
                    :src="drawn.url"
                    alt=""
                    class="h-full w-full object-cover object-top"
                    :class="writing && `mask-b-from-20% mask-b-to-70%`"
                />
                <span v-else class="flex h-full w-full items-center justify-center" :class="drawn === undefined && !writing && `animate-pulse`">
                    <Icon name="globe" class="text-base text-subtle" />
                </span>
            </span>
            <span class="flex w-full min-w-0 flex-col gap-0.5 pt-1.5">
                <span class="line-clamp-2 text-xs font-medium wrap-anywhere text-pretty text-content">{{ page.name }}</span>
                <WritingMark v-if="writing" />
                <span v-else-if="where" class="truncate text-2xs text-subtle">{{ where }}</span>
            </span>
        </button>
        <!-- Under a thumb it always shows, and on a small plate would hide a third of the picture; the page it opens has the
             same presses in its bar. -->
        <DeliverableMenu
            v-if="actions.length > 0"
            class="absolute top-1.5 right-1.5"
            :class="!large && `pointer-coarse:hidden`"
            :actions="actions"
            :name="page.name"
            reveal
        />
    </li>
</template>
