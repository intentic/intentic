<script setup lang="ts">
import { keyBeside } from "@intentic/sandbox-contract/models/key-providers";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import type { ModelSourceStanding } from "./modelSources";
import { LOCAL_TILE, type TileKey, tileTerms, type TileTone } from "./providerGrid";

// One tile of Sandbox ▸ Models' grid, the same three lines whatever it holds: a provider's mark (or this machine's), its
// name, and one line of standing. That line is how many accounts it holds with the worst any of them is in, on a tile that
// holds none what it takes to connect one, and what is happening with it while something is. A tile that holds something
// is inked in full, one that holds nothing is muted, so what is connected is seen before a word is read. Pressing it opens
// its panel below the grid, as a role's tile opens its editor; pressing the open one closes it.
// 2026-12-29: "Free" was a second line under some names only, its green dot the same as the one that says connected.

const t = useT();

const { tile, selected, line, count, standing, known, found, keyFound, controls } = defineProps<{
    tile: TileKey;
    selected: boolean;
    line: { readonly text: string; readonly tone: TileTone } | undefined;
    // How many accounts or models it holds; none, no number.
    count: number | undefined;
    // The worst its connections are in.
    standing: ModelSourceStanding | undefined;
    // Whether the lists have landed: until then its last line says nothing rather than "not connected".
    known: boolean;
    // The desktop app found it signed in on this computer.
    found: boolean;
    // Find API keys found a key for it on the owner's computers, offered in its panel.
    keyFound: boolean;
    // The panel this tile opens, for assistive tech.
    controls: string;
}>();
const emit = defineEmits<{ select: [] }>();

// The corner mark, and what it means, since a glyph alone does not say it. A sign-in found here outranks a key: a key is
// never the default (keys/ApiKeyForm.vue), so the tile offers the plan first, and the panel holds both.
const corner = computed(() => {
    if (found) {
        return {
            icon: `desktop` as const,
            tip: { title: t(`connect.providerGrid.onThisComputer`), note: t(`connect.connect.foundConnectHint`) },
            said: t(`connect.connect.foundSignedIn`),
        };
    }
    if (keyFound) {
        return {
            icon: `key` as const,
            tip: { title: t(`connect.providerGrid.keyFound`), note: t(`connect.providerGrid.keyFoundHint`) },
            said: t(`connect.providerGrid.keyFoundOn`),
        };
    }
    return undefined;
});

const TERMS = computed(() => ({ free: t(`connect.connect.free`), plan: t(`connect.providerGrid.plan`), key: t(`connect.providerGrid.key`) }));
const terms = computed(() => TERMS.value[tileTerms(tile)]);

// This machine's name is cut to the one word a tile has room for; assistive tech hears it whole.
const vendor = computed(() => (tile === LOCAL_TILE ? undefined : (providerSpec(tile)?.accountLabel ?? keyBeside(tile)?.label ?? tile)));
const name = computed(() => vendor.value ?? t(`connect.providerGrid.localShort`));
const label = computed(() => {
    const full = vendor.value ?? t(`connect.providerGrid.local`);
    if (!known) {
        return full;
    }
    const held = count === undefined ? terms.value : tile === LOCAL_TILE ? String(count) : t(`connect.modelSources.accounts`, { count }, count);
    return `${full} · ${line?.text ?? held}`;
});

// The same tones a connection row draws, so the tile and the rows behind it agree on what a colour means. One that waits on
// a person is told by its shape as well as its colour.
const MARK = {
    attention: { icon: `exclamation-triangle`, class: `text-warning` },
    blocked: { icon: `exclamation-circle`, class: `text-danger` },
    ready: { icon: undefined, class: `bg-success` },
    waiting: { icon: undefined, class: `bg-content/30` },
} as const satisfies Record<ModelSourceStanding, { readonly icon: string | undefined; readonly class: string }>;
const mark = computed(() => (standing === undefined ? undefined : MARK[standing]));

const LINE = { live: `text-accent`, danger: `text-danger` } as const satisfies Record<TileTone, string>;
</script>

<template>
    <button
        v-tooltip.top="corner?.tip"
        type="button"
        class="ui-row-select group relative flex min-w-0 flex-col items-center gap-1 rounded-xl px-0.5 pb-2 pt-2.5"
        :class="{ 'ui-row-select-on': selected }"
        :aria-label="label"
        :aria-pressed="selected"
        :aria-controls="controls"
        :aria-description="corner?.said"
        @click="emit(`select`)"
    >
        <span v-if="corner" class="absolute right-1.5 top-1.5 flex size-4 items-center justify-center text-xs text-accent" aria-hidden="true">
            <Icon :name="corner.icon" />
        </span>
        <!-- The mark itself, no plate: the provider's logo is what the tile is recognised by. It is a glyph drawn in
             `currentColor`, so the pick inks it in the accent like any glyph (`data-select-glyph`). A tile that holds
             nothing wears the kit's `--ui-off-dim` fade (`opacity-50`) on `text-content`, keeping every look above the
             3:1 mark floor (`semantic-colors.css`); hover wakes it back to full ink. -->
        <span
            class="flex shrink-0 items-center justify-center py-0.5 text-3xl text-content"
            :class="selected ? `` : count === undefined ? `opacity-50 group-hover:opacity-100` : ``"
            data-select-glyph
        >
            <Icon v-if="tile === LOCAL_TILE" name="cpu" />
            <ProviderLogo v-else :provider="tile" />
        </span>
        <span
            class="max-w-full truncate text-xs leading-tight"
            :class="count === undefined ? `font-normal text-subtle group-hover:text-content` : `font-medium text-content`"
            data-select-title
            >{{ name }}</span
        >
        <!-- Every tile keeps this line's height, said or not, so nothing moves as the lists land or a sign-in starts. -->
        <span class="flex h-4 max-w-full items-center justify-center gap-1 text-2xs leading-4 text-subtle" data-tile-line>
            <span v-if="line" class="truncate" :class="LINE[line.tone]">{{ line.text }}</span>
            <template v-else-if="known && count !== undefined">
                <Icon v-if="mark?.icon" :name="mark.icon" class="shrink-0" :class="mark.class" />
                <span v-else-if="mark" :class="ui.dot({ size: `md` }, mark.class)" />
                <span class="tabular-nums text-muted">{{ count }}</span>
            </template>
            <span v-else-if="known" class="truncate">{{ terms }}</span>
        </span>
    </button>
</template>
