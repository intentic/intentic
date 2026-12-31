<!-- Keeps a view that crashed while it was drawn to itself: every page, side tab, poppable panel and window is drawn inside
     one, so the rail, the chat and whatever stands beside it stay usable. A view left with nothing on screen gives its place
     to a card; one that lost a part keeps the rest, with a strip over it. -->
<script setup lang="ts">
import { Button, EmptyState, Notice, type PageBack } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, nextTick, onErrorCaptured, shallowRef, useTemplateRef, watch } from "vue";
import { crashMail, stoppedDrawing, vueFault } from "./viewFault";

defineOptions({ inheritAttrs: false });

const {
    at = ``,
    title = ``,
    parts = true,
    over = false,
    back,
    report,
} = defineProps<{
    /** Where the view is: another place is drawn anew, whatever the last one came to. */
    at?: string;
    /** What the card says of it instead of "This view crashed." */
    title?: string;
    /** Off for a whole window, whose parts have boundaries of their own: only one left empty is answered here. */
    parts?: boolean;
    /** The view fills a cell of a grid, so its strip is laid over its top edge rather than above it. */
    over?: boolean;
    /** The way out of the view where it draws its own, which goes with it: the card offers it then. */
    back?: PageBack;
    /** Keeps the record of every error the view throws, its handlers' too, in place of the app's own. */
    report?: (error: unknown, instance: ComponentPublicInstance | null, info: string) => void;
}>();

const t = useT();

const crash = shallowRef<{ readonly error: unknown; readonly component: string | undefined; readonly empty: boolean }>();
// Counts the tries, so each draws the view from its start.
const drawn = shallowRef(0);
const view = useTemplateRef(`view`);

const SHOWS = `canvas, img, svg, video, iframe, input, textarea, button`;
const nothingDrawn = (): boolean => {
    const box = view.value;
    return box === null || (box.textContent.trim() === `` && box.querySelector(SHOWS) === null);
};

// Looked at once Vue is done with the pass the error came in: until then the rest of the view may not be drawn yet.
const answer = async (error: unknown, component: string | undefined): Promise<void> => {
    await nextTick();
    if (crash.value?.empty === true) {
        return;
    }
    const empty = nothingDrawn();
    if (empty || (parts && crash.value === undefined)) {
        crash.value = { error, component, empty };
    }
};

onErrorCaptured((error, instance, info) => {
    const undrawn = stoppedDrawing(info);
    if (report === undefined && !undrawn) {
        // The app's handler keeps it, as anywhere else.
        return true;
    }
    if (report === undefined) {
        if (vueFault(error, info)) {
            return false;
        }
    } else {
        report(error, instance, info);
    }
    if (undrawn) {
        void answer(error, instance?.$options.name ?? instance?.$options.__name);
    }
    return false;
});

const again = (): void => {
    crash.value = undefined;
    drawn.value += 1;
};
watch(
    () => at,
    () => {
        if (crash.value !== undefined) {
            again();
        }
    },
);
</script>

<template>
    <EmptyState
        v-if="crash?.empty"
        tone="danger"
        role="alert"
        :title="title === `` ? t(`common.viewBoundary.crashed`) : title"
        :line="messageOr(crash.error, String(crash.error))"
        class="h-full flex-1"
        v-bind="$attrs"
    >
        <template #actions>
            <Button tier="accent" size="small" :label="t(`ui.action.tryAgain`)" @click="again()" />
            <Button v-if="back !== undefined" tier="quiet" size="small" :label="back.label" @click="back.go()" />
            <Button tier="quiet" size="small" :label="t(`common.viewBoundary.report`)" as="a" :href="crashMail(crash.error, crash.component)" />
        </template>
    </EmptyState>
    <template v-else>
        <Notice
            v-if="crash !== undefined"
            tone="danger"
            strip
            :class="over ? `z-20 self-start` : `sticky top-0 z-20`"
            :dismiss-label="t(`ui.action.dismiss`)"
            v-bind="$attrs"
            @dismiss="crash = undefined"
        >
            {{ t(`common.viewBoundary.partCrashed`) }}
            <template #actions>
                <Button tier="quiet" size="small" :label="t(`ui.action.tryAgain`)" @click="again()" />
                <Button tier="quiet" size="small" :label="t(`common.viewBoundary.report`)" as="a" :href="crashMail(crash.error, crash.component)" />
            </template>
        </Notice>
        <div ref="view" :key="drawn" class="contents"><slot /></div>
    </template>
</template>
