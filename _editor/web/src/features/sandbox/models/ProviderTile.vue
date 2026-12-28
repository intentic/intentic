<script setup lang="ts">
import { keyBeside } from "@intentic/sandbox-contract/models/key-providers";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { Icon, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import type { ModelSourceStanding } from "./modelSources";
import { isFreeTile, LOCAL_TILE, type TileKey, type TileTone } from "./providerGrid";

// One tile of Sandbox ▸ Models' grid: a provider's mark (or this machine's), its name, and a status line only while
// something is happening with it. Pressing it opens its panel below the grid,
// as a role's tile opens its editor; pressing the open one closes it.

const t = useT();

const { tile, selected, line, standing, found, keyFound, controls } = defineProps<{
    tile: TileKey;
    selected: boolean;
    line: { readonly text: string; readonly tone: TileTone } | undefined;
    // What its connections are in, drawn as a dot on the mark; nothing connected, no dot.
    standing: ModelSourceStanding | undefined;
    // The desktop app found it signed in on this computer.
    found: boolean;
    // Find API keys found a key for it on the owner's computers, offered in its panel.
    keyFound: boolean;
    // The panel this tile opens, for assistive tech.
    controls: string;
}>();
const emit = defineEmits<{ select: [] }>();

// The corner mark, and what it means, since a glyph alone does not say it. A sign-in found here outranks a key: a key is
// never the default (keys/ApiKeyOption.vue), so the tile offers the plan first, and the panel holds both.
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

const name = computed(() => (tile === LOCAL_TILE ? t(`connect.providerGrid.local`) : (providerSpec(tile)?.accountLabel ?? keyBeside(tile)?.label ?? tile)));
const free = computed(() => isFreeTile(tile));
const label = computed(() => (free.value ? `${name.value} · ${t(`connect.connect.free`)}` : name.value));

// The same four tones a connection row draws, so the tile and the rows behind it agree on what a colour means.
const DOT = {
    attention: `bg-warning`,
    blocked: `bg-danger`,
    ready: `bg-success`,
    waiting: `bg-content/30`,
} as const satisfies Record<ModelSourceStanding, string>;

const LINE = {
    muted: `text-subtle`,
    live: `text-accent`,
    warning: `text-warning`,
    danger: `text-danger`,
} as const satisfies Record<TileTone, string>;

// The line last said, kept while it fades out, so its words do not vanish a frame before their fade.
const shown = ref(line);
watch(
    () => line,
    (next) => {
        if (next !== undefined) {
            shown.value = next;
        }
    },
);
</script>

<template>
    <button
        v-tooltip.top="corner?.tip"
        type="button"
        class="ui-row-select group relative flex aspect-square min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5"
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
             `currentColor`, so the pick inks it in the accent like any glyph (`data-select-glyph`). -->
        <span
            class="relative flex shrink-0 items-center justify-center px-1 py-0.5 text-3xl"
            :class="selected ? `` : `text-muted group-hover:text-content`"
            data-select-glyph
        >
            <Icon v-if="tile === LOCAL_TILE" name="cpu" />
            <ProviderLogo v-else :provider="tile" />
            <span
                v-if="standing"
                class="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-canvas"
                :class="DOT[standing]"
                aria-hidden="true"
            />
        </span>
        <span class="flex w-full min-w-0 flex-wrap items-center justify-center gap-x-1 gap-y-0.5 text-center">
            <span class="line-clamp-2 min-w-0 break-words text-xs font-medium leading-tight text-muted" data-select-title>{{ name }}</span>
            <StatusBadge
                v-if="free"
                variant="success"
                size="xs"
                :label="t(`connect.connect.free`)"
                class="w-full shrink-0 justify-center transition-opacity"
                :class="line ? `opacity-0` : ``"
            />
        </span>
        <!-- The line sits on the square's bottom edge, out of the flow: a sign-in starting must not grow the tile and shove the
             whole grid and the panel under it down, then up again when it landed. Its words fade in where they will stand, over the Free badge's place, which holds a tile's last line. -->
        <span
            class="absolute inset-x-2 bottom-1 h-4 truncate text-center text-[0.65rem] leading-4 transition-opacity"
            :class="[shown === undefined ? `` : LINE[shown.tone], line ? `opacity-100` : `opacity-0`]"
            :aria-hidden="line === undefined"
            >{{ shown?.text }}</span
        >
    </button>
</template>
