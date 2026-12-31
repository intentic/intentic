<script setup lang="ts">
import { formatBytes, Icon, ImageView, Modal, Notice, noticeOf, messageOr } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "../i18n.js";
import type { VisitorFile } from "../wire";
import { isPicture, save } from "./visitorFiles";
import VisitorPicture from "./VisitorPicture.vue";

// WHAT A MESSAGE CARRIES, under its words: its pictures drawn in place, and every other file a line that saves it.

const props = defineProps<{ chat: string; files: readonly VisitorFile[]; out: boolean }>();

const pictures = computed(() => props.files.filter(isPicture));
const others = computed(() => props.files.filter((file) => !isPicture(file)));

const seen = ref<{ readonly name: string; readonly url: string }>();
const seeing = ref(false);
const see = (name: string, url: string): void => {
    seen.value = { name, url };
    seeing.value = true;
};

const saving = ref<string>();
const problem = ref<string>();
const keep = async (file: VisitorFile): Promise<void> => {
    saving.value = file.id;
    problem.value = undefined;
    try {
        await save(props.chat, file);
    } catch (error) {
        problem.value = messageOr(error, t(`visitors.failed`));
    } finally {
        saving.value = undefined;
    }
};
</script>

<template>
    <div class="flex w-full min-w-0 flex-col gap-1.5" :class="out ? `items-end` : `items-start`" data-files>
        <div v-if="pictures.length > 0" class="flex max-w-full flex-wrap gap-1.5" :class="out ? `justify-end` : ``">
            <VisitorPicture v-for="file in pictures" :key="file.id" :chat="chat" :file="file" :alone="pictures.length === 1" @see="see(file.name, $event)" />
        </div>
        <button
            v-for="file in others"
            :key="file.id"
            type="button"
            class="flex h-9 max-w-full min-w-0 items-center gap-3 rounded-xl border border-line-subtle bg-card px-3 text-left text-xs transition-colors"
            :class="file.gone ? `` : `cursor-pointer hover:border-line-strong`"
            :disabled="file.gone || saving === file.id"
            :aria-label="t(`visitors.files.save`, { name: file.name })"
            :data-file="file.name"
            @click="keep(file)"
        >
            <span class="flex min-w-0 items-baseline gap-2">
                <Icon name="file" class="shrink-0 text-muted" />
                <span class="truncate font-medium text-content">{{ file.name }}</span>
                <span class="shrink-0 text-2xs text-subtle tabular-nums">{{ file.gone ? t(`visitors.files.gone`) : formatBytes(file.size) }}</span>
            </span>
            <Icon v-if="!file.gone" :name="saving === file.id ? `spinner` : `download`" :spin="saving === file.id" class="shrink-0 text-xs text-muted" />
        </button>
        <Notice v-if="problem" :of="noticeOf(problem)" />
        <Modal v-model:open="seeing" size="full" :header="seen?.name ?? ``">
            <ImageView v-if="seen" :src="seen.url" />
        </Modal>
    </div>
</template>
