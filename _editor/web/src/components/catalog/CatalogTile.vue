<script setup lang="ts">
import { BrandMark } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useAttrs } from "vue";
import { type RouteLocationRaw, RouterLink } from "vue-router";

// One thing in a catalog: a capability to connect (Capabilities), an extension to install or one already installed
// (Sandbox ▸ Extensions ▸ Browse and Installed), a program to install (the Apps view's Get apps). The mark runs down its
// left edge as a band, for scanning a grid of many by logo. The name holds one line with whatever marks state it, and the
// description holds one more. Both truncate: a grid row is as tall as its tallest tile, so any line that grows costs
// every tile beside it. What takes more words than that is a tooltip on the line.
//
// The whole tile is one button, or a link where a press only goes somewhere (`to`), unless it holds a `#control` (an
// installed extension's switch): then the tile is the surface, the button stops where the control starts, and pressing the
// control never also presses the tile. Whatever the caller binds (its `@click`, an aria label) lands on the button either
// way; its class and style on the surface.

defineOptions({ inheritAttrs: false });
const t = useT();

const { idle = false, turnsAs, to } = defineProps<{
    name: string;
    /** Who published it, said after the name in a quieter tone: a trust fact, so only for somebody other than us. */
    by?: string | undefined;
    description?: string | undefined;
    logo?: string | undefined;
    favicon?: string | undefined;
    icon?: string | undefined;
    /** The glyph's own brand colour (an operating system's). */
    tint?: string | undefined;
    art?: string | undefined;
    /** Present but not doing anything (blocked, nothing to install, switched off): the mark and the name go quiet together. */
    idle?: boolean;
    /** What it is of, by its own id (`connection:ssh`): pressed, its mark and name travel to the head of the page it opens
     *  (<CatalogDetail>), and back again. */
    turnsAs?: string | undefined;
    /** Where the tile goes, for one that does nothing else; not with a `#control`. */
    to?: RouteLocationRaw | undefined;
}>();

const attrs = useAttrs();
// Read at render, not cached: a caller's listeners and aria change between renders, and attrs are not reactive.
const pressAttrs = () => {
    const { class: _class, style: _style, ...press } = attrs;
    return press;
};
</script>

<template>
    <!-- Padding belongs to the text, not the tile, so the mark can reach the tile's edges; `overflow-hidden` clips it to the radius. -->
    <component
        :is="$slots[`control`] ? `div` : to === undefined ? `button` : RouterLink"
        v-bind="$slots[`control`] ? {} : { ...(to === undefined ? { type: `button` } : { to }), ...pressAttrs() }"
        class="ui-card ui-card-press flex h-full w-full items-stretch overflow-hidden text-left p-0"
        :class="$attrs.class"
        :style="$attrs.style"
    >
        <component
            :is="$slots[`control`] ? `button` : `span`"
            v-bind="$slots[`control`] ? { type: `button`, ...pressAttrs() } : {}"
            class="flex min-w-0 flex-1 items-stretch text-left"
        >
            <!-- `#mark` for a thing that wears a mark of its own rather than a brand's plate (a program's app icon, Get apps). -->
            <slot name="mark">
                <BrandMark
                    flush
                    :data-turn-as="turnsAs && `${turnsAs}:mark`"
                    class="border-r border-line"
                    :size="44"
                    :name="name"
                    :art="art"
                    :logo="logo"
                    :favicon="favicon"
                    :icon="icon"
                    :tint="tint"
                    :idle="idle"
                />
            </slot>
            <span class="min-w-0 flex-1 px-2.5 py-2">
                <span class="flex items-center gap-x-1.5">
                    <span v-tooltip.top.overflow="name" :data-turn-as="turnsAs && `${turnsAs}:${name}`" class="truncate text-xs font-semibold" :class="idle ? `text-muted` : `text-content`"
                        >{{ name }}</span
                    >
                    <span v-if="by" class="max-w-1/2 shrink-0 truncate text-2xs text-subtle">{{ t(`extensions.catalogTile.byPublisher`, { publisher: by }) }}</span>
                    <!-- State as glyphs, each carrying its sentence in a tooltip: connected, recommended, verified, an update. -->
                    <span v-if="$slots[`marks`]" :data-turn-after="turnsAs" class="inline-flex shrink-0 items-center gap-x-1.5"><slot name="marks" /></span>
                </span>
                <span :data-turn-as="turnsAs && description && `${turnsAs}:about`" class="block w-fit max-w-full truncate text-2xs text-muted"
                    ><slot name="description">{{ description }}</slot></span
                >
            </span>
        </component>
        <!-- Centred on the tile's height and clear of its edge by the text's own inset, so a switch sits where a row's would. -->
        <span v-if="$slots[`control`]" class="flex shrink-0 items-center pr-3 pl-1">
            <slot name="control" />
        </span>
    </component>
</template>
