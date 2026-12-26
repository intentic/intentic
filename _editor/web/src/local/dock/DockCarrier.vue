<!-- FROM A NEW TAB TO THE DOCK (local/browser/newTab/systemDock.ts): a sandbox's tile carried to the bottom of the screen,
     drawn under the pointer while this page has it, or put there by its menu. -->
<script setup lang="ts">
import { ContextMenu } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, shallowRef, useTemplateRef } from "vue";
import type { LocalBrowserAct, LocalBrowserListed } from "../../app/environments/localHost";
import type { SystemDock } from "../browser/newTab/systemDock";
import { sandboxPath } from "../browser/sandboxPaths";
import DockLanding from "./DockLanding.vue";
import { TILE } from "./dockLayout";
import DockTile from "./DockTile.vue";
import { useDockCarry } from "./useDockCarry";

const { room } = defineProps<{
    /** How much of the bottom of the screen the dock has, which is none while nothing is in it. */
    room: number;
}>();
const emit = defineEmits<{ ask: [asked: LocalBrowserAct]; go: [path: string] }>();

const t = useT();
const { carried, lift } = useDockCarry(
    () => room,
    (asked) => emit(`ask`, asked),
);
const menu = useTemplateRef<{ show: (event: Event) => void }>(`menu`);
const menuBox = shallowRef<LocalBrowserListed>();
const menuItems = computed<MenuItem[]>(() => {
    const box = menuBox.value;
    if (box === undefined) {
        return [];
    }
    const on = box.docked !== true;
    return [
        { label: t(`ui.action.open`), icon: `arrow-up-right`, command: () => emit(`go`, sandboxPath(box.id)) },
        { label: on ? t(`local.dock.keep`) : t(`local.dock.remove`), icon: `dock`, command: () => emit(`ask`, { do: `dock`, sandbox: box.id, on }) },
    ];
});
const openMenu: SystemDock[`openMenu`] = (event, box) => {
    event.preventDefault();
    menuBox.value = box;
    menu.value?.show(event);
};
const isCarrying = computed(() => carried.value !== undefined);
defineExpose({ isCarrying, lift, openMenu });
</script>

<template>
    <template v-if="carried">
        <DockLanding v-if="room === 0" :thing="carried.thing" :over="carried.isOver" />
        <DockTile
            v-if="room !== 0 || !carried.isOver"
            class="pointer-events-none z-10"
            :thing="carried.thing"
            :size="TILE"
            :style="{ position: `fixed`, left: `${carried.left}px`, top: `${carried.top}px` }"
        />
    </template>
    <ContextMenu ref="menu" :model="menuItems" @hide="menuBox = undefined" />
</template>
