<!-- WHO IS TALKED TO on Intentic OS's desktop, on the line under the text area: the sandbox's name, another of the person's behind
     it, and the way inside. With one sandbox there is only the way inside (HomeDoor.vue). -->
<script setup lang="ts">
import { Icon, ResponsiveOverlay, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { assistantTabPath } from "../../../lib/routes/windowPaths";
import { desktopAssistant } from "../../../models/home/desktopAssistant";
import { switchableSandboxes } from "../../../models/sandbox/live/roster";
import HomeDoor from "../../chat/panel/pane/HomeDoor.vue";

const t = useT();
const router = useRouter();
const sandbox = useSandbox();
const boxes = computed(() => switchableSandboxes(sandbox.sandboxes.value));
const name = computed(() => sandbox.active.value?.name ?? ``);

const open = ref(false);
const anchor = useTemplateRef<HTMLElement>(`anchor`);
const pick = (id: string): void => {
    open.value = false;
    desktopAssistant.value = id;
    void router.replace(assistantTabPath(id));
};
</script>

<template>
    <button
        v-if="boxes.length > 1"
        ref="anchor"
        type="button"
        class="touch-target flex min-w-0 items-center gap-1 whitespace-nowrap transition-colors hover:text-content"
        :aria-label="t(`home.room.whose`, { name })"
        aria-haspopup="menu"
        :aria-expanded="open"
        data-assistant-whose
        @click="open = !open"
    >
        <span class="max-w-40 min-w-0 truncate">{{ name }}</span>
        <Icon name="chevron-up" class="shrink-0 text-2xs" aria-hidden="true" />
    </button>
    <HomeDoor v-else brief />
    <ResponsiveOverlay v-model="open" :anchor="anchor ?? undefined" :header="t(`home.room.whose`, { name })" side="top" cross="end" panel-class="w-60 p-1">
        <div role="menu" class="flex max-h-80 flex-col gap-0.5 overflow-y-auto overscroll-contain">
            <button
                v-for="box in boxes"
                :key="box.id"
                type="button"
                role="menuitemradio"
                :aria-checked="box.id === sandbox.activeSandboxId.value"
                :class="ui.menuRow()"
                @click="pick(box.id)"
            >
                <SandboxLogo :size="18" :image="box.image" :name="box.name" class="shrink-0" />
                <span class="min-w-0 flex-1 truncate">{{ box.name }}</span>
                <Icon v-if="box.id === sandbox.activeSandboxId.value" name="check" class="shrink-0 text-2xs text-link" />
            </button>
        </div>
        <div class="mt-1 border-t border-line px-2.5 py-2 text-xs text-muted"><HomeDoor brief /></div>
    </ResponsiveOverlay>
</template>
