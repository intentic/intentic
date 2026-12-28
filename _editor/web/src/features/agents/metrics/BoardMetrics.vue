<!-- THE GEEK METRICS ON THE AGENTS BOARD (AgentsView.vue), at the right of its header with night and New agent, the search
     centred between the halves: one line (SandboxMetricsSummary), three small meters at rest and one verdict once
     anything nears a limit, so the line never outgrows its half, with no frame and no line of its own, so they take none
     of the board's height.
     On 2026-11-24 they stood for a day in the board's bottom-left corner instead, where a card filled the empty foot of
     the Attention lane, the room that says nothing more needs the reader. Pressed, the full readout (how full each resource is,
     then who and what uses it, SandboxMetricsDetails) hangs off it as a popover, over the board rather than pushing it up,
     and goes when the reader clicks away or presses Escape. Drawn only while the reader opted in (Settings ▸ Appearance
     ▸ Geek metrics). On the browser's bar (`carried`, workbench/bar/barControls.ts) the line is said there, and the readout
     hangs from under it. -->
<script setup lang="ts">
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, watch } from "vue";
import type { BrowserBarUnder } from "../../../app/environments/presence/intenticBrowser";
import BarAnchor from "../../../workbench/bar/BarAnchor.vue";
import { useBarControls } from "../../../workbench/bar/barControls";
import { metricsAsked } from "./boardMetricsAsk";
import SandboxMetricsDetails from "./SandboxMetricsDetails.vue";
import SandboxMetricsSummary from "./SandboxMetricsSummary.vue";
import { GAUGE_GLYPH, strainRow, useSandboxReadout } from "./sandboxFigures";

const props = defineProps<{
    metrics: SandboxMetrics;
    carried?: boolean;
}>();

const t = useT();
// The hover names what the bare meters are, with their figures, since the line draws only glyphs and meters.
const readout = useSandboxReadout(() => props.metrics);
const tip = computed(() => ({
    title: t(`agents.liveMetrics.sandboxLabel`),
    rows: [...readout.value.gauges.map(strainRow), ...readout.value.strains.filter((strain) => strain.key === `daemon`).map(strainRow)],
}));
const anchor = ref<HTMLElement>();
const open = ref(false);
const under = ref<BrowserBarUnder>();
// The same line as in the header (SandboxMetricsSummary): the meters at rest, and the one thing running short in words.
useBarControls(() => {
    if (!props.carried) {
        return [];
    }
    const { gauges, strains } = readout.value;
    const [worst] = strains;
    return [
        {
            id: `metrics`,
            ...(worst === undefined
                ? {
                      label: t(`agents.liveMetrics.sandboxLabel`),
                      gauges: gauges.map(({ key, label, value, fraction }) => ({
                          icon: GAUGE_GLYPH[key],
                          label,
                          value,
                          full: Math.round((fraction ?? 0) * 100),
                      })),
                  }
                : {
                      icon: worst.key === `daemon` ? `server` : GAUGE_GLYPH[worst.key],
                      label: [[worst.label, worst.value].filter((word) => word !== ``).join(` `), ...worst.notes].join(` · `),
                      title: t(`agents.liveMetrics.sandboxLabel`),
                      tone: `warn` as const,
                  }),
            on: open.value,
            press: (at: BrowserBarUnder | undefined) => {
                under.value = at;
                open.value = !open.value;
            },
        },
    ];
});

// Asked for from the rail (a figure near its limit): open once the board is here, and the ask is spent.
const takeAsk = (): void => {
    if (metricsAsked.value) {
        metricsAsked.value = false;
        open.value = true;
    }
};
onMounted(takeAsk);
watch(metricsAsked, takeAsk);
</script>

<template>
    <BarAnchor v-if="carried" v-model:element="anchor" :under="under" />
    <button
        v-else
        ref="anchor"
        type="button"
        data-board-metrics
        :aria-expanded="open"
        aria-haspopup="dialog"
        class="flex h-7 min-w-0 shrink items-center overflow-hidden rounded-md px-1.5 transition-colors"
        :class="open ? `bg-content/8 text-content` : `text-muted hover:bg-content/5 hover:text-content`"
        v-tooltip.bottom="open ? undefined : tip"
        @click="open = !open"
    >
        <SandboxMetricsSummary :metrics="metrics" class="text-2xs" />
    </button>
    <ResponsiveOverlay
        v-model="open"
        :anchor="anchor"
        side="bottom"
        cross="end"
        :header="t(`agents.liveMetrics.sandboxLabel`)"
        panel-class="w-[46rem] max-w-[calc(100vw-2rem)] max-h-[80vh] overflow-y-auto p-2"
    >
        <section data-panel="metrics" :aria-label="t(`agents.liveMetrics.sandboxLabel`)">
            <SandboxMetricsDetails :metrics="metrics" @leave="open = false" />
        </section>
    </ResponsiveOverlay>
</template>
