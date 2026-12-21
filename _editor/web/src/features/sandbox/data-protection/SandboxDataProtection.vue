<script lang="ts">
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import PlacesOutline from "./PlacesOutline.vue";
import ProtectionsOutline from "./ProtectionsOutline.vue";

// The step tiles are this page's frame, drawn from its reads whatever step is open, so the hub imports this file as it is
// and the tiles stand while a step's code is on its way; each step is a chunk of its own (lazySection.ts), drawn
// meanwhile as its own first read draws it. Documents reads nothing of its own, so it waits in the generic outline.
// Module scope, as the hub's own sections are, so a step drawn once draws at once from then on.
const ProtectionsStep = lazySection(`ProtectionsStep`, () => import("./ProtectionsStep.vue"), ProtectionsOutline);
const PlacesStep = lazySection(`PlacesStep`, () => import("./PlacesStep.vue"), PlacesOutline);
const DocumentsStep = lazySection(`DocumentsStep`, () => import("./DocumentsStep.vue"));
</script>

<script setup lang="ts">
import { Icon, Notice, type NoticeModel, type Tone, toneInk, toneWash } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { useRoute, useRouter } from "vue-router";
import { stepCounts } from "./dataProtection";
import { useComplianceReport, usePreset } from "./useCompliance";
import { useRecommends } from "./useRecommends";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// The data protection page (Ochrona danych): what a sandbox needs before it handles anyone's personal data, as three
// steps in the order they are done. Protections first, since the documents are written from the settings as they are
// at the moment of download; then where data goes, which the officer lists as recipients; then the documents. Each
// step's tile says how that step stands before it is opened, so the tiles are the page's summary as well as its index.
//
// Until 2026-10-13 this was one page about seven screens long: documents, every data path in seven cards, twenty-five
// protections under six GDPR headings, and the public-office preset at the foot as a second list of the same switches.
// A newcomer met the documents first, before anything they describe was set, and read most switches twice.
//
// Every word on it is a short line; what a newcomer needs once and a regular never again (why the order, what a step's
// list means in law) sits behind an (i) beside the line it explains, so the page reads as its controls and counts.
//
// Maintainer and up see it and apply the preset.
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is each step's errand, the protections,
// the places in use and the documents; Advanced adds what else could be switched on, the places not in use, and the
// documents' language and format.
//
// Only under the Secure posture is anything here left to do (useRecommends.ts): the tiles count the recommended changes
// and say the documents are best after them. Under Comfort the protections tile is done as the sandbox stands.

const t = useT();
const detail = usePageDetail(`data-protection`, () => t(`sandbox.sandboxNav.dataProtection`));
const { level } = detail;
const { report, error: reportError } = useComplianceReport();
const { items, error: presetError } = usePreset();
const recommends = useRecommends();

const STEPS = [`protections`, `places`, `documents`] as const;
type Step = (typeof STEPS)[number];
const route = useRoute();
const router = useRouter();
// In the query, as the Agent and Audit tabs' parts are, so a link lands on a step; the first writes no param, and a push
// lets Back return to the step before.
const step = computed<Step>({
    get: () => STEPS.find((entry) => entry === route.query[`step`]) ?? `protections`,
    set: (value) => void router.push({ query: { ...route.query, step: value === `protections` ? undefined : value } }),
});

const counts = computed(() => (report.value === undefined ? undefined : stepCounts(report.value.measures, report.value.flows, items.value ?? [])));

interface Tile {
    readonly key: Step;
    readonly title: string;
    /** Its counts, a line each: in a narrow tile, two joined on one line broke mid-phrase. */
    line?: readonly string[];
    note?: { readonly text: string; readonly tone: Tone };
    /** Nothing left to do in it: its number becomes a tick. */
    done: boolean;
    /** The lines still being read, as the widths of their bars, so the tile is already the height it will be. */
    pending?: readonly string[];
}

const tiles = computed<readonly Tile[]>(() => {
    const count = counts.value;
    // The recommendations are known only once the posture and the preset have answered; until then the tiles say nothing
    // about them, and under Comfort there are none to say.
    const recommended = recommends.value !== true || items.value === undefined ? undefined : count?.changes;
    const protections: Tile = {
        key: `protections`,
        title: t(`sandbox.dataProtection.step.protections`),
        done: recommends.value === false ? count !== undefined : recommended === 0,
    };
    const places: Tile = { key: `places`, title: t(`sandbox.dataProtection.step.places`), done: false };
    const documents: Tile = {
        key: `documents`,
        title: t(`sandbox.dataProtection.step.documents`),
        line: [t(`sandbox.dataProtection.tile.documents`)],
        done: false,
    };
    // Unread, the tiles keep the room their lines take: their counts, and the note under them (a new sandbox's places
    // usually leave a question open).
    if (count === undefined && reportError.value === undefined) {
        protections.pending = recommends.value === true ? [`w-16`, `w-20`] : [`w-16`];
        places.pending = [`w-16`, `w-24`, `w-28`];
    }
    if (recommends.value === true && recommended === undefined && reportError.value === undefined && presetError.value === undefined) {
        documents.pending = [`w-24`];
    }
    if (count !== undefined) {
        // Out of a total only where the rest is recommended: "12 of 25" reads as thirteen left to do.
        protections.line = [
            recommends.value === true
                ? t(`sandbox.dataProtection.tile.protectionsOn`, { on: count.protectionsOn, total: count.protections })
                : t(`sandbox.dataProtection.tile.protectionsInPlace`, { count: count.protectionsOn }),
        ];
        places.line = [
            t(`sandbox.dataProtection.tile.places`, { count: count.places }),
            t(`sandbox.dataProtection.tile.outsideEea`, { count: count.outsideEea }, count.outsideEea),
        ];
        if (count.questions > 0) {
            places.note = { text: t(`sandbox.dataProtection.tile.questions`, { count: count.questions }, count.questions), tone: `warning` };
        }
    }
    if (recommended !== undefined) {
        protections.note =
            recommended > 0
                ? { text: t(`sandbox.dataProtection.tile.recommended`, { count: recommended }), tone: `warning` }
                : { text: t(`sandbox.dataProtection.tile.allApplied`), tone: `success` };
        if (recommended > 0) {
            documents.note = { text: t(`sandbox.dataProtection.tile.bestAfter`), tone: `neutral` };
        }
    }
    return [protections, places, documents];
});

// The number's disc: a tick once the step is done, the accent while it is open, and otherwise only a disc, since a
// step not opened yet is no signal of anything.
const discOf = (tile: Tile): string => (tile.done ? toneWash(`success`) : step.value === tile.key ? `bg-content/10 text-link` : `bg-content/10 text-muted`);

// The tiles are a tab list: arrows move between them, as between any tabs.
const panelId = useId();
const tabId = (key: Step): string => `${panelId}-${key}`;
const focusTile = (event: KeyboardEvent, index: number): void => {
    const next = event.key === `ArrowRight` || event.key === `ArrowDown` ? index + 1 : event.key === `ArrowLeft` || event.key === `ArrowUp` ? index - 1 : undefined;
    if (next === undefined) {
        return;
    }
    event.preventDefault();
    const target = STEPS[(next + STEPS.length) % STEPS.length] ?? `protections`;
    step.value = target;
    document.getElementById(tabId(target))?.focus();
};

// The other steps, warmed at idle once the open one has drawn, so moving between tiles draws at once.
useSectionWarmup(() => [ProtectionsStep, PlacesStep, DocumentsStep]);

const pageNotice = computed<NoticeModel | undefined>(() =>
    reportError.value === undefined ? undefined : { tone: `danger`, title: t(`sandbox.dataProtection.couldntRead`), detail: reportError.value },
);
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.dataProtection`)" />
        </div>
        <Notice v-if="pageNotice" :of="pageNotice" />

        <!-- allow(substitutes): a wizard's steps, each a tile of several lines with its done state, which a segment cannot hold -->
        <div role="tablist" :aria-label="t(`sandbox.dataProtection.steps`)" class="grid grid-cols-1 gap-2 @md:grid-cols-3">
            <button
                v-for="(tile, index) in tiles"
                :id="tabId(tile.key)"
                :key="tile.key"
                type="button"
                role="tab"
                :aria-selected="step === tile.key"
                :aria-controls="panelId"
                :tabindex="step === tile.key ? 0 : -1"
                class="ui-row-select flex min-w-0 items-start gap-3 rounded-xl border border-line px-3 py-2.5 text-left"
                :class="{ 'ui-row-select-on': step === tile.key }"
                @click="step = tile.key"
                @keydown="(event: KeyboardEvent) => focusTile(event, index)"
            >
                <span class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold" :class="discOf(tile)">
                    <Icon v-if="tile.done" name="check" class="text-2xs" />
                    <template v-else>{{ index + 1 }}</template>
                </span>
                <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-sm font-medium text-content" data-select-title>{{ tile.title }}</span>
                    <span v-for="part in tile.line" :key="part" class="text-xs text-muted">{{ part }}</span>
                    <span v-if="tile.note !== undefined" :class="toneInk(tile.note.tone, `text-xs`)">{{ tile.note.text }}</span>
                    <span v-for="width in tile.pending" :key="width" class="flex h-4 items-center" aria-hidden="true"><span class="skeleton block h-2.5" :class="width" /></span>
                </span>
            </button>
        </div>

        <section :id="panelId" role="tabpanel" :aria-labelledby="tabId(step)">
            <ProtectionsStep v-if="step === `protections`" />
            <PlacesStep v-else-if="step === `places`" />
            <DocumentsStep v-else @back="step = `protections`" />
        </section>
    </div>
</template>
