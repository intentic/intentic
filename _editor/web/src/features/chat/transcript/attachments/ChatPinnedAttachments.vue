<script setup lang="ts">
import { AnchoredOverlay, useHoverMenu } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, provide, useTemplateRef } from "vue";
import { CHAT_SURFACE, useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import ChatAttachmentStrip from "../../composer/ChatAttachmentStrip.vue";
import { attachmentQuickLook } from "../../drafts/attachmentQuickLooks";
import ChatFileChip from "./ChatFileChip.vue";
import ChatImageThumb from "./ChatImageThumb.vue";

/* What a pinned prompt was sent with, while its words are one line: a tile per attachment, as tall as that line, on its left. Past the tiles there is room for, a count that opens all of them as they were sent. */

const { attachments } = defineProps<{ attachments: readonly { readonly name: string; readonly path: string; readonly previewUrl?: string }[] }>();
const t = useT();

// Places in the row, the count's own among them. A docked pane has two: the strip a prompt leaves free beside it holds one
// tile, and each further one is taken from the words.
const DOCKED_PLACES = 2;
const WIDE_PLACES = 4;
const tilesIn = (places: number): number => (attachments.length <= places ? attachments.length : places - 1);
const docked = computed(() => tilesIn(DOCKED_PLACES));
const wide = computed(() => tilesIn(WIDE_PLACES));

const trigger = useTemplateRef<HTMLElement>(`trigger`);
const panel = useTemplateRef<HTMLElement>(`panel`);
const menu = useHoverMenu(panel);
const { open, pressed } = menu;

// A file opened from the panel is what the reader looks at next, so the panel goes with the press.
const surface = useChatSurface();
provide(CHAT_SURFACE, {
    ...surface,
    openFile:
        surface.openFile &&
        ((path, line) => {
            open.value = false;
            surface.openFile?.(path, line);
        }),
});
</script>

<template>
    <div class="flex shrink-0 gap-1.5 text-xs leading-relaxed">
        <span v-for="(attachment, index) in attachments.slice(0, wide)" :key="attachment.path" :class="index >= docked && `hidden @lg:block`">
            <ChatImageThumb v-if="attachment.previewUrl" :src="attachment.previewUrl" :alt="attachment.name" size="chat-prompt-tile" />
            <ChatFileChip v-else tile :name="attachment.name" :path="attachment.path" :look="attachmentQuickLook(attachment.path)" />
        </span>
        <template v-if="attachments.length > DOCKED_PLACES">
            <button
                ref="trigger"
                type="button"
                class="chat-prompt-tile flex shrink-0 cursor-pointer items-center justify-center rounded-md bg-overlay font-medium text-muted tabular-nums transition-colors hover:text-content"
                :class="attachments.length <= WIDE_PLACES && `@lg:hidden`"
                :aria-label="t(`chat.chatAttachmentStrip.showAll`, { count: attachments.length })"
                aria-haspopup="dialog"
                :aria-expanded="open"
                v-on="menu.trigger"
            >
                <span class="@lg:hidden">+{{ attachments.length - docked }}</span>
                <span class="hidden @lg:inline">+{{ attachments.length - wide }}</span>
            </button>
            <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" :restore-focus="pressed">
                <div ref="panel" class="max-h-[min(24rem,70vh)] max-w-[min(26rem,85vw)] overflow-y-auto p-3" v-on="menu.panel">
                    <ChatAttachmentStrip :attachments="attachments" class="flex-wrap" />
                </div>
            </AnchoredOverlay>
        </template>
    </div>
</template>
