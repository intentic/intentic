<!-- THE PERSON POINTS AT WHAT IS TO GO FROM A SITE'S PAGES (2026-12-29), said in a row between the address bar and the page
     until they are done: a press on the page takes what is under the pointer, and here it is made more of or brought back. The
     page has the keyboard, and Escape there ends it (the app's browser/hidden.rs). -->
<script setup lang="ts">
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LocalBrowserAct, LocalBrowserHides } from "../../app/environments/localHost";

const { tab, picking, act } = defineProps<{
    tab: number;
    picking: NonNullable<LocalBrowserHides[`picking`]>;
    act: (asked: LocalBrowserAct) => void;
}>();

const t = useT();
</script>

<template>
    <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-card px-3 py-1.5 text-xs">
        <span class="flex items-center gap-1.5 text-content" role="status">
            <Icon name="eraser" class="shrink-0 text-2xs text-muted" />
            {{ picking === 0 ? t(`local.browser.hiding.point`) : t(`local.browser.hiding.gone`, { count: picking }, picking) }}
        </span>
        <span class="ml-auto flex items-center gap-1.5">
            <template v-if="picking > 0">
                <Button size="small" tier="boring" :label="t(`local.browser.hiding.wider`)" @click="act({ do: `hide`, id: tab, how: `wider` })" />
                <Button size="small" tier="boring" :label="t(`ui.action.undo`)" @click="act({ do: `hide`, id: tab, how: `undo` })" />
            </template>
            <Button size="small" tier="accent" :label="t(`ui.action.done`)" @click="act({ do: `hide`, id: tab, how: `done` })" />
        </span>
    </div>
</template>
