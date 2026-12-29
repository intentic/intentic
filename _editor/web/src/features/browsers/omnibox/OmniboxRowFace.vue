<!-- What one suggestion says of itself: its mark, its name and where it is, with what was typed of either in bold, and whether
     it is bookmarked or open already. The address bar's list (OmniboxDropdown.vue) and the + of the browser on this computer
     (local/browser/opener/) draw it; the row round it, and its presses, are theirs. -->
<script setup lang="ts">
import { Icon, type IconName, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { OmniboxRow, Segment } from "./rank";

defineProps<{ row: OmniboxRow }>();
defineSlots<{
    /** The mark of what the caller knows more of than its name: an app's own. */
    mark?: () => unknown;
}>();

const t = useT();

// What stands in a row's slot where its site's icon is not known.
const glyphOf = (row: OmniboxRow): IconName => {
    switch (row.kind) {
        case `history`:
        case `address`:
            return `globe`;
        case `tab`:
            return `window-maximize`;
        case `suggestion`:
            return row.past ? `history` : `search`;
        case `search`:
        case `keyword`:
            return `search`;
        case `place`:
            return `box`;
        case `command`:
            return row.command.icon;
        case `sum`:
            return `equals`;
    }
};

const plain = (text: string): Segment[] => [{ text, match: false }];

const faviconOf = (row: OmniboxRow): string | undefined => (row.kind === `history` ? row.favicon : row.kind === `tab` ? row.tab.favicon : undefined);

// The row's first line and the quieter part after it, an address drawn as a link.
interface RowParts {
    readonly main: Segment[];
    readonly note: Segment[] | undefined;
    readonly link: boolean;
}

const textOf = (segments: readonly Segment[]): string => segments.map((segment) => segment.text).join(``);

const partsOf = (row: OmniboxRow): RowParts => {
    switch (row.kind) {
        case `history`:
            // A page with no title of its own shows its address once, not twice.
            return { main: row.title, note: textOf(row.title) === textOf(row.address) ? undefined : row.address, link: true };
        case `address`:
            return { main: row.address, note: undefined, link: false };
        case `tab`:
            return { main: row.title, note: row.address, link: true };
        case `search`:
            return { main: plain(row.query), note: plain(t(`browsers.omnibox.engineSearch`, { engine: row.engine })), link: false };
        case `keyword`:
            return { main: plain(row.query), note: plain(t(`browsers.omnibox.siteSearch`, { site: row.site.name })), link: false };
        case `suggestion`:
            return { main: row.text, note: undefined, link: false };
        case `place`:
            return { main: row.name, note: plain(row.place.note ?? t(`agents.words.sandbox`)), link: false };
        case `command`:
            return { main: row.name, note: undefined, link: false };
        case `sum`:
            return { main: plain(row.sum), note: undefined, link: false };
    }
};
</script>

<template>
    <!-- The site's icon where a bookmark or an open tab carries one, else the row's glyph: a fixed square, so rows
         line up whatever fills it. -->
    <span class="flex size-4 shrink-0 items-center justify-center text-subtle" aria-hidden="true">
        <slot v-if="$slots[`mark`]" name="mark" />
        <span v-else-if="row.kind === `place`" class="flex size-4 items-center justify-center overflow-hidden rounded-sm text-3xs">
            <SandboxLogo :image="row.place.image ?? null" :name="row.place.name" />
        </span>
        <img v-else-if="faviconOf(row)" :src="faviconOf(row)" alt="" class="size-4 rounded-sm object-contain" />
        <Icon v-else :name="glyphOf(row)" class="text-2xs" />
    </span>
    <span class="flex min-w-0 flex-1 items-baseline gap-1.5 truncate">
        <span class="truncate text-content">
            <template v-for="(segment, at) in partsOf(row).main" :key="at">
                <b v-if="segment.match" class="font-semibold">{{ segment.text }}</b>
                <template v-else>{{ segment.text }}</template>
            </template>
        </span>
        <template v-if="partsOf(row).note">
            <span class="shrink-0 text-subtle" aria-hidden="true">–</span>
            <span class="truncate" :class="partsOf(row).link ? 'text-link' : 'text-muted'">
                <template v-for="(segment, at) in partsOf(row).note" :key="at">
                    <b v-if="segment.match" class="font-semibold">{{ segment.text }}</b>
                    <template v-else>{{ segment.text }}</template>
                </template>
            </span>
        </template>
    </span>
    <Icon
        v-if="row.kind === `history` && row.bookmarked"
        name="star-fill"
        class="shrink-0 text-3xs text-warning"
        :aria-label="t(`browsers.bookmarks.bookmarked`)"
    />
    <span v-if="row.kind === `tab` || row.kind === `sum`" :class="ui.chip({ size: `sm` }, `shrink-0 text-content`)">{{
        row.kind === `tab` ? t(`browsers.omnibox.switchToTab`) : t(`ui.action.copy`)
    }}</span>
</template>
