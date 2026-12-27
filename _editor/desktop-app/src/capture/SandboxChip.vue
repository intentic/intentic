<script setup lang="ts">
import { AnchoredOverlay, Icon, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref, useTemplateRef } from "vue";
import type { Destination } from "./capture";

/* WHERE IT GOES BESIDES THE CLIPBOARD: the sandbox on this computer, on for this picture by a press or for as long as Ctrl is
   held. With more than one here, which of them it is. */

const { sandboxes, on } = defineProps<{ sandboxes: readonly Destination[]; on: boolean }>();
const emit = defineEmits<{ toggle: []; choose: [id: string] }>();

const t = useT();
const more = useTemplateRef<HTMLElement>(`more`);
const isOpen = ref(false);
const choose = (id: string): void => {
    isOpen.value = false;
    emit(`choose`, id);
};
</script>

<template>
    <div v-if="sandboxes[0]" class="flex items-center">
        <button
            type="button"
            :class="ui.chip({ size: `lg`, lead: true, on })"
            :aria-pressed="on"
            :aria-label="t(`desktop.capture.alsoTo`, { name: sandboxes[0].name })"
            v-tooltip.top="{ title: t(`desktop.capture.alsoTo`, { name: sandboxes[0].name }), keys: t(`desktop.capture.keyCtrl`) }"
            data-test="capture-also"
            @click="emit(`toggle`)"
        >
            <SandboxLogo :size="24" :image="sandboxes[0].image" :name="sandboxes[0].name" />
            <span class="max-w-36 truncate font-medium">{{ sandboxes[0].name }}</span>
            <!-- In one place, so that nothing beside it moves as Ctrl goes down. -->
            <span class="grid items-center justify-items-center *:col-start-1 *:row-start-1">
                <Icon name="check" class="text-link" :class="{ invisible: !on }" />
                <kbd class="rounded border border-line bg-overlay px-1 py-px font-mono text-3xs leading-none text-muted" :class="{ invisible: on }">{{
                    t(`desktop.capture.keyCtrl`)
                }}</kbd>
            </span>
        </button>
        <button
            v-if="sandboxes.length > 1"
            ref="more"
            type="button"
            :class="ui.iconButton({ size: `sm`, on: isOpen })"
            :aria-label="t(`desktop.capture.whichSandbox`)"
            :aria-expanded="isOpen"
            v-tooltip.top="t(`desktop.capture.whichSandbox`)"
            data-test="capture-which"
            @click="isOpen = !isOpen"
        >
            <Icon name="chevron-up" />
        </button>
        <AnchoredOverlay v-model="isOpen" :anchor="more" side="top" cross="end" menu>
            <ul class="flex max-h-72 min-w-44 flex-col overflow-y-auto p-1">
                <li v-for="(sandbox, nth) in sandboxes" :key="sandbox.id">
                    <button
                        type="button"
                        class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-overlay"
                        :aria-pressed="nth === 0"
                        @click="choose(sandbox.id)"
                    >
                        <SandboxLogo :size="18" :image="sandbox.image" :name="sandbox.name" />
                        <span class="min-w-0 flex-1 truncate">{{ sandbox.name }}</span>
                        <Icon v-if="nth === 0" name="check" class="text-link" />
                    </button>
                </li>
            </ul>
        </AnchoredOverlay>
    </div>
</template>
