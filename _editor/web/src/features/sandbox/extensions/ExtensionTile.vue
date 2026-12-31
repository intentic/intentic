<script setup lang="ts">
import { Button, type IconName, type Tip } from "@intentic/ui";
import { computed } from "vue";
import { extensionIdOf } from "@intentic/extension-manifest";
import CatalogTile from "../../../components/catalog/CatalogTile.vue";
import { publisherShown } from "../../../models/sandbox/discoverListing";
import { inTrouble } from "../../extensions/extensionsOwed";
import type { ExtensionEntry } from "../../extensions/useExtensionList";
import { devLineOf, sourceWordsOf } from "./extensionDev";
import ExtensionSwitch from "./ExtensionSwitch.vue";
import { useT } from "@intentic/ui/i18n";

// One installed extension, drawn as Browse draws a published one (<CatalogTile>, in the same grid), so the section's two
// halves read as one catalog: its mark, its name, who published it when that is somebody else, and one line under it.
// That line is what it does, unless something about it is more urgent: what is wrong, or where it runs from when that is
// not its pinned copy. A coloured state is a glyph beside the name with its words in a tooltip, as Browse marks its
// listings. Pressing the tile opens the extension's page in the list's place (ExtensionDetail). The one control it keeps
// sits outside the press: its switch, because on and off is what people come to this list to do, or Update while a
// release waits for them, which opens that page too, where the release is read before it is taken. One the sandbox
// stopped has Start again there: its switch is on, and pressing that would answer nothing.

const t = useT();

// `manage` is whether this reader may switch it: below maintainer the tile is a fact, with no switch to press.
const { entry, pending, manage } = defineProps<{ entry: ExtensionEntry; pending: boolean; manage: boolean }>();

const emit = defineEmits<{ toggle: [enabled: boolean]; startAgain: []; open: [] }>();

const extension = computed(() => entry.extension);
const manifest = computed(() => entry.extension.manifest);

// The host's own colour where it ranked the state; anything it explained without ranking is a fact, in the line's grey.
const ink = computed(() => (entry.state.variant === `danger` ? `text-danger` : entry.state.variant === `warning` ? `text-warning` : `text-muted`));

// Where its code comes from, for an extension that shows up nowhere a reader can point at.
const sourceWords = computed(() => sourceWordsOf(entry.extension.source));

// The one line under the name: what it says, and in which ink.
interface TileLine {
    readonly text: string;
    readonly ink: string;
}

const line = computed((): TileLine => {
    const ranked = entry.state.variant === `danger` || entry.state.variant === `warning`;
    if (entry.detail && ranked) {
        return { text: entry.detail, ink: ink.value };
    }
    const dev = devLineOf(entry.extension);
    if (dev !== undefined) {
        return { text: dev, ink: entry.extension.dev?.held === undefined ? `text-muted` : `text-warning` };
    }
    if (entry.placement !== undefined) {
        return { text: entry.placement.line, ink: `text-muted` };
    }
    // A coloured state with no sentence behind it is said in its own word, so a glyph is never the only place it is.
    if (entry.state.label !== undefined && ranked) {
        return { text: entry.state.label, ink: ink.value };
    }
    // Off, it goes quiet with its name and mark: still true, just not doing anything.
    const quiet = entry.extension.enabled ? `text-muted` : `text-subtle`;
    if (entry.description !== undefined) {
        return { text: entry.description, ink: quiet };
    }
    if (entry.detail) {
        return { text: entry.detail, ink: quiet };
    }
    // Nobody said what it does (a manifest from before it could): where it shows up, ordered by facetsOf's visibility
    // ranking, so what a reader can point at comes first and the cut falls on plumbing. A fact merely worth knowing
    // ("agent-only", "reload to load") follows them: it is what a reader scans for least, and its page says it too.
    const places = entry.facets.filter((facet) => facet.surface).map((facet) => facet.label);
    const said = [...places, ...(entry.state.label === undefined ? [] : [entry.state.label])];
    return { text: said.length === 0 ? sourceWords.value : said.join(` · `), ink: quiet };
});

// The state's glyph: a registry block is the ban Browse draws for one, anything else its severity's sign.
const stateMark = computed((): { icon: IconName; ink: string; tip: Tip } | undefined => {
    const { badge, label, variant } = entry.state;
    if (!badge || label === undefined) {
        return undefined;
    }
    const danger = variant === `danger`;
    return {
        icon: entry.extension.advisory === undefined ? (danger ? `exclamation-circle` : `exclamation-triangle`) : `ban`,
        ink: ink.value,
        tip: { title: `${label.charAt(0).toLocaleUpperCase()}${label.slice(1)}`, tone: danger ? `danger` : `warning` },
    };
});

// An update on offer, unless something worse already pins the tile: its page says both, and the trouble comes first.
const offer = computed(() => (inTrouble(entry) ? undefined : entry.extension.update));

// Whoever published it, on an install from a repository: what comes with the sandbox or was written in it is ours or yours.
const by = computed(() => (entry.extension.source === `installed` ? publisherShown(manifest.value.publisher) : undefined));
</script>

<template>
    <CatalogTile
        :name="entry.title"
        :turns-as="`extension:${extensionIdOf(manifest)}`"
        :by="by"
        :art="manifest.art"
        :logo="manifest.logo"
        :icon="manifest.icon"
        :idle="!extension.enabled"
        @click="emit(`open`)"
    >
        <template #marks>
            <Icon
                v-if="stateMark"
                v-tooltip.top="stateMark.tip"
                :name="stateMark.icon"
                class="shrink-0 text-2xs"
                :class="stateMark.ink"
                :aria-label="stateMark.tip.title"
            />
        </template>
        <!-- Cut to the tile's width like every tile's line; the whole of it shows on hover only when it was cut. -->
        <template #description>
            <span v-tooltip.overflow="line.text" class="block truncate first-letter:uppercase" :class="line.ink">{{ line.text }}</span>
        </template>
        <template v-if="manage" #control>
            <Button
                v-if="entry.placement?.stopped"
                tier="boring"
                size="small"
                :label="t(`sandbox.extensionRow.startAgain`)"
                :loading="pending"
                @click="emit(`startAgain`)"
            />
            <Button
                v-else-if="offer"
                v-tooltip.top="offer.securityFix ? { title: t(`sandbox.extensionUpdateOffer.securityUpdateAvailable`), tone: `danger` } : undefined"
                tier="boring"
                size="small"
                :tone="offer.securityFix ? `danger` : undefined"
                :label="t(`sandbox.extensionUpdateOffer.update`)"
                :loading="pending"
                @click="emit(`open`)"
            />
            <ExtensionSwitch v-else :extension="extension" :name="entry.title" :pending="pending" @toggle="(enabled) => emit(`toggle`, enabled)" />
        </template>
    </CatalogTile>
</template>
