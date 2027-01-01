<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import ChatImageThumb from "@intentic/web/features/chat/transcript/attachments/ChatImageThumb.vue";
import { shotName } from "@intentic/web/features/chat/transcript/shots/shots";
import type { ShotPictures } from "@intentic/web/features/chat/transcript/shots/shotPictures";
import { computed } from "vue";

// The pictures a prompt went out with, as the chat draws them: thumbnails by the bubble, and a tile each on the one line
// of a pinned prompt. A press opens one large, since a phone has no pointer to rest on it. A file the copy does not hold
// draws nothing.

const { paths, pictures, tiles = false } = defineProps<{ paths: readonly string[]; pictures: ShotPictures; tiles?: boolean }>();
const emit = defineEmits<{ view: [path: string] }>();
const t = useT();

// As many as a pinned prompt leaves room for beside its words: two in a narrow column, the rest from a wider one on.
const NARROW = 2;
const WIDE = 4;

const drawn = computed(() =>
    paths
        .flatMap((path) => {
            const url = pictures.picture(path, `view`)?.url;
            return url === undefined ? [] : [{ path, url, name: pictures.called?.(path) ?? shotName(path) }];
        })
        .slice(0, tiles ? WIDE : undefined),
);
</script>

<template>
    <div v-if="drawn.length > 0" class="flex items-start" :class="tiles ? `shrink-0 gap-1.5` : `gap-3`">
        <button
            v-for="(picture, index) in drawn"
            :key="picture.path"
            type="button"
            class="shrink-0 rounded-md"
            :class="tiles && index >= NARROW && `hidden @lg:block`"
            :aria-label="t(`viewer.conversation.openPicture`, { name: picture.name })"
            @click="emit(`view`, picture.path)"
        >
            <ChatImageThumb :src="picture.url" :alt="picture.name" :size="tiles ? `chat-prompt-tile` : `h-14 w-14`" />
        </button>
    </div>
</template>
