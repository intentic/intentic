<!-- Where the phone's Files are: up one folder, then every folder on the way here, each a press, the last always in sight. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, watch } from "vue";
import WorkspaceDirChip from "../../explorer/WorkspaceDirChip.vue";

const { dir, root } = defineProps<{
    dir: string;
    /** The folder the screen starts at: the open project, or the whole workspace (``). */
    root: string;
}>();
const emit = defineEmits<{ up: []; open: [dir: string] }>();

const t = useT();

const crumbs = computed(() => {
    const names = dir === root ? [] : (root === `` ? dir : dir.slice(root.length + 1)).split(`/`);
    return names.map((name, index) => ({ name, path: [...(root === `` ? [] : [root]), ...names.slice(0, index + 1)].join(`/`) }));
});

// A deep folder outgrows the bar: it is the folder the reader is in that must show, not where the path began.
const strip = ref<HTMLElement>();
const showLast = (): void => {
    if (strip.value !== undefined) {
        strip.value.scrollLeft = strip.value.scrollWidth;
    }
};
onMounted(showLast);
watch(() => dir, showLast, { flush: `post` });
</script>

<template>
    <div class="flex h-11 shrink-0 items-center gap-1 border-b border-line px-1 pr-2">
        <button
            v-if="crumbs.length > 0"
            type="button"
            :class="ui.iconButton({ size: `xl` })"
            :aria-label="t(`workspace.workspaceMobile.upOneDirectory`)"
            @click="emit(`up`)"
        >
            <Icon name="arrow-left" class="text-base" />
        </button>
        <nav
            ref="strip"
            class="scrollbar-none flex h-full min-w-0 flex-1 items-center overflow-x-auto"
            :aria-label="t(`workspace.homeView.folderPath`)"
        >
            <template v-for="(crumb, index) in crumbs" :key="crumb.path">
                <span v-if="index > 0" class="shrink-0 text-xs text-subtle" aria-hidden="true">/</span>
                <span v-if="index === crumbs.length - 1" class="shrink-0 px-1.5 text-sm font-medium text-content" aria-current="page">{{
                    crumb.name
                }}</span>
                <button
                    v-else
                    type="button"
                    class="h-full shrink-0 px-1.5 text-sm text-muted transition-colors active:text-content"
                    @click="emit(`open`, crumb.path)"
                >
                    {{ crumb.name }}
                </button>
            </template>
        </nav>
        <!-- Which project this screen is rooted at, and the way back to everything; absent on the whole tree. -->
        <WorkspaceDirChip :compact="false" />
    </div>
</template>
