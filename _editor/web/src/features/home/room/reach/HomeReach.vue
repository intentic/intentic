<!-- The sandboxes the assistant hands work to, on the line under Home's text area: their logos, and a switch for each of the
     reader's own behind them. -->
<script setup lang="ts">
import { Notice, ResponsiveOverlay, SandboxLogo, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useReach } from "./useReach";

const t = useT();
const { active } = useSandbox();
const { reach, directs, changing, notice, change } = useReach();

const title = computed(() => t(`home.reach.title`, { name: active.value?.name ?? `` }));
// A line's worth of logos; the rest are a count beside them.
const LOGOS = 4;
const directed = computed(() => (reach.value ?? []).filter(directs).map(({ sandbox }) => sandbox));
const shown = computed(() => directed.value.slice(0, LOGOS));

const open = ref(false);
const anchor = useTemplateRef<HTMLElement>(`anchor`);
</script>

<template>
    <button
        v-if="reach !== undefined && reach.length > 0"
        ref="anchor"
        type="button"
        class="touch-target flex shrink-0 items-center gap-1.5 whitespace-nowrap transition-colors hover:text-content"
        :aria-label="title"
        :aria-expanded="open"
        data-home-reach
        @click="open = !open"
    >
        <template v-if="shown.length > 0">
            <SandboxLogo v-for="sandbox in shown" :key="sandbox.id" :size="16" :image="sandbox.image" :name="sandbox.name" class="shrink-0" />
            <span v-if="directed.length > LOGOS" class="tabular-nums">+{{ directed.length - LOGOS }}</span>
        </template>
        <template v-else>{{ t(`home.reach.connect`) }}</template>
    </button>
    <ResponsiveOverlay v-model="open" :anchor="anchor ?? undefined" :header="title" side="top" cross="end" panel-class="w-pop-sm" padded titled>
        <ul class="flex max-h-80 flex-col overflow-y-auto overscroll-contain">
            <li v-for="each in reach" :key="each.sandbox.id" class="flex min-h-11 items-center gap-3 py-1" :data-reach="each.sandbox.id">
                <SandboxLogo :size="22" :image="each.sandbox.image" :name="each.sandbox.name" class="shrink-0" />
                <span class="min-w-0 flex-1 truncate text-sm text-content">{{ each.sandbox.name }}</span>
                <!-- A thumb's room round the switch alone: a stray tap on the row must not hand a sandbox over. -->
                <label class="touch-target flex shrink-0">
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="directs(each)"
                        :disabled="changing(each.sandbox.id)"
                        :aria-label="each.sandbox.name"
                        @update:model-value="change(each, $event)"
                    />
                </label>
            </li>
        </ul>
        <Notice v-if="notice" class="mt-3" :of="notice" />
    </ResponsiveOverlay>
</template>
