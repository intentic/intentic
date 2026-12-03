<!-- The head of every view that names itself over its page rather than at the head of an index: the way back, the name and what the view says about itself (`#info`) on the left, its controls (`#actions`) on the right, and a muted description under them. -->
<script setup lang="ts">
import { ui } from "../../lib/ui.js";
import { usePageBack } from "./pageBack.js";

defineProps<{
    /** The view's name. Empty while the host still waits to learn it: the head holds its place with a bar, never a guess. */
    title: string;
    description?: string;
}>();

const back = usePageBack();
</script>

<template>
    <!-- ONE HEAD FOR EVERY VIEW WITH A TITLE (2026-12-03): Pipelines, Run, Deployments, Workflows, an extension's board, a
         phone's page. It used to be two: a large title like this one for a page that drew PageHeader itself, and the name
         in the window's top bar, 13px and centred, for one drawn through <SplitView>. Side by side the same kind of view
         read as two kinds, and the bar's name was too small to find. The bar holds no view's name now, so this row is
         sized for reading, not for the bar: the page's name at a page title's size, on the left where the eye starts, and
         the view's own controls (a repository picker, a filter, its one call to action) at the right end of the same
         line, the corner every view keeps them in. Not pinned (the owner's call on Pipelines and Maintenance, 2026-11-26):
         it is the page's first row and scrolls away with it, so a long report gets the whole height.
         Always the same distance above the body, with or without a description, so every view's first row starts at the
         same height. `ui-page-header` is how the desktop app's window buttons find the row that meets their corner (web's
         workbench/window/controlsReserve.ts). -->
    <header class="ui-page-header mb-6 flex shrink-0 flex-col gap-1.5">
        <!-- THE TITLE OUTRANKS THE ACTIONS: when both no longer fit one line, the actions take a line of their own under it
             rather than cutting the page's name down to "Workfl…", which on a phone was every page with a button. The row
             is as tall as a control (`min-h-8`), so a view with none starts its body where a view with one does. -->
        <div class="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <!-- THE TITLE CLUSTER TAKES THE ROW'S LEFTOVER WIDTH, and asks for its own content's first (`flex-auto`, a basis of its content), which is what sends the actions to the next line instead of squeezing the title. It wraps too, for the same reason: an `#info` that no longer fits beside the name goes under it. -->
            <div class="flex min-w-0 flex-auto flex-wrap items-center gap-x-4 gap-y-1">
                <!-- The way back and the name never part: a title longer than the whole row truncates here, beside its arrow. -->
                <div class="flex min-w-0 max-w-full items-center gap-2">
                    <!-- A button rather than a link: where it goes is history, not an address (see pageBack.ts). -->
                    <button
                        v-if="back"
                        type="button"
                        :class="ui.iconButton({ size: `lg` }, `-ml-1.5 shrink-0`)"
                        :aria-label="back.label"
                        @click="back.go()"
                    >
                        <Icon name="arrow-left" class="text-base" />
                    </button>
                    <h1 v-if="title !== ``" class="min-w-0 truncate text-2xl font-semibold tracking-tight text-content">{{ title }}</h1>
                    <span v-else class="skeleton my-1.5 block h-5 w-40" aria-hidden="true" />
                </div>
                <slot name="info" />
            </div>
            <!-- `ml-auto` keeps a wrapped cluster on the right edge, where the actions stand when they share the title's line. -->
            <div v-if="$slots['actions']" class="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
                <slot name="actions" />
            </div>
        </div>
        <!-- A reading measure, not the page's: on an 80rem page a sentence across the whole width is two lines no eye can follow. -->
        <p v-if="(description !== undefined && description !== ``) || $slots['description']" class="max-w-read text-sm text-muted">
            <slot name="description">{{ description }}</slot>
        </p>
    </header>
</template>
