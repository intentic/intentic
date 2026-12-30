<script setup lang="ts">
import { ui } from "@intentic/ui";
import { namesThinking } from "@intentic/sandbox-contract/models/model-order";
import type { DescribedPin } from "../../../../models/providers/modelPins";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { useT } from "@intentic/ui/i18n";
import { modelsPath } from "../../../../lib/routes/modelsPath";

// Ordered list of pinned models (numbered in try order, and said to be one once there are two); the shared body of every
// role row in Sandbox ▸ Agent ▸ Jobs.
// The row label is itself the button back into the model picker (re-point the pin, adjust its effort); per-row
// differences (`noteThinking`, `detail`) stay on the row rather than a shared control beside the list.

const t = useT();

const { entries, noteThinking = false, bare = false } = defineProps<{
    // As written, not resolved: a disconnected pin still shows, greyed. `detail` names how it runs, if set.
    entries: readonly (DescribedPin & { readonly key: string; readonly index: number; readonly detail?: string | undefined })[];
    // Flags a reasoning pin, meaningful for one-shot jobs where the added latency matters; noise for a session.
    noteThinking?: boolean;
    // Rows drawn straight on the surface they sit on (a setup's card), a wash only under the pointer. Off, each row is
    // its own outlined field, as it reads among a form's other fields.
    bare?: boolean;
}>();
const emit = defineEmits<{ promote: [number]; remove: [number]; edit: [number, HTMLElement] }>();
</script>

<template>
    <div class="flex flex-col gap-1">
        <!-- A second entry is a fallback, not a second opinion: numbers alone read as a set, and a job was left on the model
             its owner meant to replace. Said on hover over the rank numbers rather than as a caption, which repeated the same
             sentence over every list on the page; screen readers still get it once per list. -->
        <p v-if="entries.length > 1" class="sr-only">{{ t(`sandbox.modelPinList.triedInOrder`) }}</p>
        <ol class="flex flex-col" :class="bare ? `gap-0.5` : `gap-1`">
            <li
                v-for="entry in entries"
                :key="entry.key"
                class="flex items-center gap-2 rounded-md px-2 py-1 text-xs pointer-coarse:gap-3 pointer-coarse:py-2"
                :class="[entry.ready ? `text-content` : `text-subtle`, bare ? `-mx-2 transition-colors hover:bg-overlay` : `border border-line bg-canvas`]"
            >
                <span
                    class="w-3 shrink-0 text-2xs tabular-nums text-subtle"
                    :class="entries.length > 1 && `cursor-help`"
                    aria-hidden="true"
                    v-tooltip.top="entries.length > 1 ? t(`sandbox.modelPinList.orderTip`) : undefined"
                    >{{ entry.index + 1 }}</span
                >
                <!-- The whole name is the trigger (and the picker's anchor), not just an icon beside it. -->
                <button
                    type="button"
                    class="flex min-w-0 flex-1 items-center gap-2 rounded text-left transition-colors hover:text-link"
                    :aria-label="t(`sandbox.modelPinList.change`, { label: entry.label })"
                    @click="emit(`edit`, entry.index, $event.currentTarget as HTMLElement)"
                >
                    <ProviderLogo v-if="entry.choice" :provider="entry.choice.provider" class="shrink-0 text-xs text-muted" />
                    <!-- Minimum width on the name: without it, a long `detail` (flex-1, zero basis) would squeeze the name away first.
                         Under a finger, which cannot ask for the rest of a cut name, the detail goes under it. -->
                    <span class="flex min-w-0 flex-1 items-center gap-2 pointer-coarse:flex-col pointer-coarse:items-start pointer-coarse:gap-0">
                        <span class="truncate-hover min-w-[6rem] flex-1" v-tooltip.top.overflow="entry.latest === undefined ? entry.label : `${entry.label} · ${entry.latest}`"
                            >{{ entry.label }}<span v-if="entry.latest" class="ml-2 text-2xs text-subtle">{{ entry.latest }}</span></span
                        >
                        <!-- Shows only fields actually set, so provider defaults add nothing to read; truncates with its own tooltip. -->
                        <span v-if="entry.detail" class="min-w-0 shrink truncate text-2xs text-subtle" v-tooltip.top.overflow="entry.detail">{{
                            entry.detail
                        }}</span>
                    </span>
                </button>
                <!-- Stays listed rather than dropped: the resolver skips it at runtime, but hiding it would look like a lost setting.
                     A pin can be written for a provider with no credential (the picker's locked rows are pickable), so this
                     is the one place that state is ever seen: it carries the way out rather than only naming the fault. -->
                <RouterLink
                    v-if="!entry.ready && entry.choice"
                    :to="modelsPath({ provider: entry.choice.provider })"
                    :class="ui.textButton({ tone: `warning`, size: `xs`, inline: true }, `shrink-0`)"
                >
                    <!-- An entry naming an account that is gone: the provider may well be connected, the account is not. -->
                    {{ entry.accountGone ? t(`sandbox.modelPinList.accountGone`) : t(`sandbox.modelPinList.notConnected`) }}
                </RouterLink>
                <span v-else-if="!entry.ready" class="shrink-0 text-2xs text-warning">{{ t(`sandbox.modelPinList.notConnected`) }}</span>
                <!-- A one-shot pin reasons before answering; routed ids do not show native account controls. -->
                <span
                    v-else-if="noteThinking && entry.choice && namesThinking(entry.choice.model)"
                    class="shrink-0 text-2xs text-subtle"
                    v-tooltip.top="{ title: t(`sandbox.modelPinList.reasonsFirst`), note: t(`sandbox.modelPinList.slowerSharper`) }"
                >
                    {{ t(`sandbox.modelPinList.thinks`) }}
                </span>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs`, tone: `subtle` })"
                    :disabled="entry.index === 0"
                    @click="emit(`promote`, entry.index)"
                    v-tooltip.top="t(`sandbox.modelPinList.moveUp`)"
                    :aria-label="t(`sandbox.modelPinList.moveEarlier`, { label: entry.label })"
                >
                    <Icon name="chevron-up" class="text-2xs" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xs`, tone: `danger` })"
                    @click="emit(`remove`, entry.index)"
                    v-tooltip.top="t(`ui.action.remove`)"
                    :aria-label="t(`sandbox.modelPinList.remove`, { label: entry.label })"
                >
                    <Icon name="times" class="text-2xs" />
                </button>
            </li>
        </ol>
    </div>
</template>
