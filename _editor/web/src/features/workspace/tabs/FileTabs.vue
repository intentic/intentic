<script setup lang="ts">
import { workspaceView } from "../../../app/workspaceScope";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import {
    type IconName,
    type Tip,
    type TooltipValue,
    ChangeStatusMark,
    explorerColorClass,
    iconForEntry,
    ui,
    vMiddleclick,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEditBuffers } from "../../../models/workspace/files/useEditBuffers";
import type { WorkspaceTab } from "../../../models/workspace/tabs/workspaceTabs";
import { basename } from "@intentic/ui/path";

// Open-item tab strip (VSCode-style): one pill per open file, snapshot diff, or workspace surface. Presentational:
// selection/close emit up to Workspace.vue by tab id (useWorkspaceTabs drives the list). The preview-slot tab draws
// italic and is promoted permanent by double-click.

// `preview`: the one transient tab, if any, drawn italic until replaced by the next file looked at.
const { tabs, active, preview } = defineProps<{ tabs: readonly WorkspaceTab[]; active?: string | null; preview?: string | null }>();
// `contextmenu` id is undefined when the click lands on empty strip space; the parent decides that menu's rows.
// `keep` is the double-click that makes a preview tab permanent.
const emit = defineEmits<{
    select: [id: string];
    keep: [id: string];
    close: [id: string];
    contextmenu: [id: string | undefined, event: Event];
}>();

const t = useT();
const { isDirty } = useEditBuffers(workspaceView);

// Locked files show a padlock in the tab too, matching the row that opened them (isLockedWorkspacePath).
const fileIcon = (path: string): IconName => (isLockedWorkspacePath(path) ? `lock` : iconForEntry(basename(path), `file`));

const tabLabel = (tab: WorkspaceTab): string => {
    if (tab.kind === `directory`) {
        return basename(tab.dir);
    }
    // Named for the directory it explains, not the family, or every 'Architecture' tab looks the same.
    if (tab.kind === `document`) {
        return basename(tab.path);
    }
    return basename(tab.path);
};
// A card naming what kind of surface a tab is and what it is of. A file reaches it only as the preview tab: a kept one
// hovers with its bare path.
const tabSubject = (tab: WorkspaceTab): Tip => {
    if (tab.kind === `directory`) {
        return { title: t(`workspace.fileTabs.management`), rows: [{ label: t(`workspace.fileTabs.folder`), value: tab.dir }] };
    }
    if (tab.kind === `document`) {
        return { title: tab.title, rows: [{ label: t(`workspace.fileTabs.folder`), value: tab.path }] };
    }
    if (tab.kind === `diff`) {
        return { title: t(`views.vocabulary.diff`), rows: [{ label: t(`workspace.fileTabs.file`), value: tab.label }] };
    }
    return { title: t(`workspace.fileTabs.preview`), rows: [{ label: t(`workspace.fileTabs.path`), value: tab.path }] };
};
// The hover: a kept file tab's whole path, else the card. A preview tab's names the double-click gesture that keeps
// it, since italic alone doesn't say how.
const tabHint = (tab: WorkspaceTab): TooltipValue => {
    if (tab.id !== preview) {
        return tab.kind === `file` ? tab.path : tabSubject(tab);
    }
    return { ...tabSubject(tab), note: t(`workspace.fileTabs.doubleClickToKeep`) };
};

const onClose = (event: Event, id: string): void => {
    // The × sits inside the tab, so stop the click from also selecting it.
    event.stopPropagation();
    emit(`close`, id);
};

// Overlay scrollbar: native bar hidden (it would shove the tab text up), so the strip scrolls via scrollLeft
// (wheel or dragging this thumb). `thumbWidth === 0` means no overflow, thumb hidden.
const scroller = ref<HTMLElement>();
const thumbLeft = ref(0); // %
const thumbWidth = ref(0); // %, 0 ⇒ everything fits, no thumb

const updateThumb = (): void => {
    const el = scroller.value;
    if (el === undefined) {
        return;
    }
    if (el.scrollWidth <= el.clientWidth) {
        thumbWidth.value = 0;
        return;
    }
    thumbWidth.value = (el.clientWidth / el.scrollWidth) * 100;
    thumbLeft.value = (el.scrollLeft / el.scrollWidth) * 100;
};

const onWheel = (event: WheelEvent): void => {
    const el = scroller.value;
    if (el === undefined || el.scrollWidth <= el.clientWidth) {
        return; // nothing to scroll horizontally: let the event bubble (page scroll)
    }
    event.preventDefault();
    el.scrollLeft += event.deltaY + event.deltaX;
    updateThumb();
};

// Drag the thumb: travel maps to content by scrollWidth/clientWidth (inverse of the thumb's ratio).
const dragging = ref(false);
let startX = 0;
let startLeft = 0;
const onThumbDown = (event: PointerEvent): void => {
    const el = scroller.value;
    if (el === undefined) {
        return;
    }
    dragging.value = true;
    startX = event.clientX;
    startLeft = el.scrollLeft;
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
};
const onThumbMove = (event: PointerEvent): void => {
    const el = scroller.value;
    if (!dragging.value || el === undefined) {
        return;
    }
    el.scrollLeft = startLeft + (event.clientX - startX) * (el.scrollWidth / el.clientWidth);
    updateThumb();
};
const onThumbUp = (event: PointerEvent): void => {
    dragging.value = false;
    (event.target as HTMLElement).releasePointerCapture(event.pointerId);
};

// Keeps the focused tab in view: most things that focus a tab (file tree, Changes, a reload) live outside this
// strip, so an overflowing strip can leave it off-screen. `nearest` moves least and no-ops if already visible.
const tabEls = new Map<string, HTMLElement>();
const setTabEl = (id: string, el: unknown): void => {
    if (el) {
        tabEls.set(id, el as HTMLElement);
    } else {
        tabEls.delete(id);
    }
};

// A newly opened tab is one tick from existing; reveal waits for the DOM the focus change produced.
const revealActive = async (): Promise<void> => {
    await nextTick();
    if (active === null || active === undefined) {
        return;
    }
    tabEls.get(active)?.scrollIntoView({ block: `nearest`, inline: `nearest` });
};
// `immediate` covers reload: the strip can mount already focused on a tab past the right edge.
watch(() => active, revealActive, { immediate: true });

let observer: ResizeObserver | undefined;
onMounted(() => {
    updateThumb();
    observer = new ResizeObserver(() => {
        updateThumb();
        // A narrower strip (explorer reopened, window resized) can leave the focused tab behind.
        void revealActive();
    });
    if (scroller.value !== undefined) {
        observer.observe(scroller.value);
    }
});
onBeforeUnmount(() => observer?.disconnect());
// Opening/closing a tab changes the total width → recompute after the DOM updates.
watch(
    () => tabs.length,
    () => void nextTick(updateThumb),
);
</script>

<template>
    <div class="group/tabs relative flex min-w-0 flex-1">
<!-- Right-click past the last tab (on the scroller itself) is the strip's own menu; a tab stops its own event first. -->
        <div
            ref="scroller"
            class="scrollbar-none flex min-w-0 flex-1 items-stretch overflow-x-auto"
            @scroll="updateThumb"
            @wheel="onWheel"
            @contextmenu="emit('contextmenu', undefined, $event)"
        >
            <!-- allow(substitutes): open files' tabs, each closable and middle-clickable: documents, not the parts of one view -->
            <!-- The open tab is the kit's pick: its glyph and name inked over the tab rule, no plate of its own. -->
            <div
                v-for="tab in tabs"
                :key="tab.id"
                :ref="(el) => setTabEl(tab.id, el)"
                data-tab
                class="group flex shrink-0 items-center gap-1.5 border-r border-r-line px-3 py-1.5 text-xs"
                :class="ui.tab(tab.id === active, tab.id === active ? `ui-row-select-on` : `hover:bg-content/6`)"
                v-tooltip.bottom="tabHint(tab)"
                v-middleclick="() => emit('close', tab.id)"
                @click="emit('select', tab.id)"
                @dblclick="emit('keep', tab.id)"
                @contextmenu.prevent.stop="emit('contextmenu', tab.id, $event)"
            >
                <Icon
                    v-if="tab.kind === 'file'"
                    :name="fileIcon(tab.path)"
                    data-select-glyph
                    class="text-2xs"
                    :class="tab.id === active ? `` : explorerColorClass(basename(tab.path), 'file', false)"
                />
                <Icon name="cog" v-else-if="tab.kind === 'directory'" data-select-glyph class="text-2xs text-link" />
                <!-- Provider's own glyph, an open string; an unknown name falls back in the icon set rather than erroring. -->
                <Icon v-else-if="tab.kind === 'document'" :name="tab.icon as IconName" data-select-glyph class="text-2xs text-link" />
                <ChangeStatusMark v-else :status="tab.status" />
                <!-- Italic slants past its box; truncate would clip the last glyph without room on the right. The invisible line
                     after the name is the name in the pick's weight, so a tab is as wide open or not and the strip never shifts. -->
                <span
                    data-select-title
                    :data-label="tabLabel(tab)"
                    class="block max-w-40 truncate after:invisible after:block after:h-0 after:font-semibold after:content-[attr(data-label)]"
                    :class="tab.id === preview ? `pr-[0.2em] italic` : ``"
                    >{{ tabLabel(tab) }}</span
                >
                <!-- A real button, named for the tab it closes, so the × a pointer sees is a control a keyboard and a screen
                     reader reach too; drawn while it has focus as well as on hover. -->
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `group/close relative -mr-1 shrink-0`)"
                    :aria-label="t(`workspace.fileTabs.closeTab`, { title: tabLabel(tab) })"
                    @click="onClose($event, tab.id)"
                >
                    <Icon
                        name="circle-fill"
                        v-if="tab.kind === 'file' && isDirty(tab.path)"
                        class="text-[0.4rem] text-warning transition-opacity group-hover:opacity-0 group-focus-visible/close:opacity-0"
                    />
                    <Icon
                        name="times"
                        class="absolute rounded text-[0.6rem] opacity-0 transition hover:text-content group-focus-visible/close:opacity-100"
                        :class="tab.kind === 'file' && isDirty(tab.path) ? 'group-hover:opacity-100' : 'group-hover:opacity-60'"
                    />
                </button>
            </div>
        </div>
        <!-- Overlay scrollbar: hidden until the strip overflows, faint by default, highlighted on strip hover. -->
        <div
            v-if="thumbWidth"
            class="absolute bottom-px h-0.75 rounded-full transition-colors"
            :class="
                dragging
                    ? `cursor-grabbing bg-muted`
                    : `cursor-grab group-hover/tabs:bg-line-strong group-hover/tabs:hover:cursor-grabbing group-hover/tabs:hover:bg-muted`
            "
            :style="{ left: `${thumbLeft}%`, width: `${thumbWidth}%` }"
            @pointerdown="onThumbDown"
            @pointermove="onThumbMove"
            @pointerup="onThumbUp"
        ></div>
    </div>
</template>
