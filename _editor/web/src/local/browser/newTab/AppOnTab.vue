<!-- One program on a new tab, as any desktop has it, a dot under it while it runs. At its corner, there while it is pointed
     at, the other thing that can be done with it: bring one from another sandbox to this PC, or open the one another sandbox
     has too. -->
<script setup lang="ts">
import { ContextMenu, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import AppMark from "../../../features/run/apps/AppMark.vue";
import type { AppElsewhere, AppOnTab } from "./tabApps";

const {
    of,
    running,
    copies = false,
} = defineProps<{
    of: AppOnTab;
    running: boolean;
    /** It is another sandbox's and this PC has one to bring it to. */
    copies?: boolean;
}>();
const emit = defineEmits<{ open: []; copy: []; elsewhere: [other: AppElsewhere] }>();

const t = useT();
const words = computed(() => {
    if (copies) {
        return t(`local.browser.newTab.copyHere`, { app: of.app.name });
    }
    const [only, ...more] = of.elsewhere;
    return only === undefined
        ? undefined
        : more.length === 0
          ? t(`local.browser.newTab.openThere`, { app: of.app.name, name: only.box.name })
          : t(`local.browser.newTab.openElsewhere`, { app: of.app.name });
});

const menu = ref<{ show: (event: Event) => void }>();
const items = computed((): MenuItem[] => of.elsewhere.map((other) => ({ label: other.box.name, command: () => emit(`elsewhere`, other) })));
const press = (event: Event): void => {
    const [only, ...more] = of.elsewhere;
    if (copies) {
        emit(`copy`);
    } else if (only !== undefined && more.length === 0) {
        emit(`elsewhere`, only);
    } else {
        menu.value?.show(event);
    }
};
</script>

<template>
    <div class="group relative mx-1 w-28">
        <button
            type="button"
            class="tab-app flex w-full cursor-pointer flex-col items-center gap-2.5 rounded-2xl px-1.5 py-2 focus-visible:outline-2 focus-visible:outline-primary-500"
            @click="emit(`open`)"
        >
            <span class="relative flex">
                <AppMark :mark="of.app.mark" :name="of.app.name" :size="48" class="tab-app-mark" />
                <span v-if="running" class="absolute -bottom-2 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-success" data-running></span>
            </span>
            <span class="max-w-full truncate text-xs text-content">{{ of.app.name }}</span>
        </button>
        <button
            v-if="words !== undefined"
            type="button"
            class="tab-app-corner absolute top-0 left-1/2 ml-3.5 flex size-6 cursor-pointer items-center justify-center rounded-full bg-card text-2xs text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:text-content focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary-500 pointer-coarse:opacity-100"
            :aria-label="words"
            :aria-haspopup="of.elsewhere.length > 1 ? `menu` : undefined"
            v-tooltip.top="words"
            @click="press"
        >
            <Icon :name="copies ? `download` : `arrow-up-right`" />
        </button>
        <ContextMenu v-if="of.elsewhere.length > 1" ref="menu" :model="items" :min-width="11" />
    </div>
</template>

<style scoped>
.tab-app-mark,
.tab-app-corner {
    box-shadow: var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
}

.tab-app-mark {
    transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.tab-app:hover .tab-app-mark {
    transform: translateY(-2px);
}

.tab-app:active .tab-app-mark {
    transform: scale(0.96);
}

:root[data-motion="reduced"] .tab-app-mark {
    transition: none;
}
</style>
