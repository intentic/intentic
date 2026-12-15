<script setup lang="ts">
import { Button, Icon, toneTint } from "@intentic/ui";
import type { DeviceAgentOp } from "@intentic/sandbox-contract/schemas/devices";
import { inject } from "vue";
import { type RouteLocationRaw, RouterLink } from "vue-router";
import { MAP_JUMP } from "../map/machineMap";
import type { DeviceConcern } from "../../../../models/sandbox/devices/deviceAttention";
import { useT } from "@intentic/ui/i18n";

// One thing a machine wants from the reader, drawn as a line rather than a slab: the glyph says which kind of want
// it is, the sentence carries it, and the one control that closes it sits at the end, where this page keeps its
// actions. The tone tints the edge and the glyph, never the sentence — a paragraph printed entirely in a signal
// colour is harder to read than the fact it is signalling, and these sentences are long enough to need reading.

const t = useT();

const { concern } = defineProps<{
    concern: DeviceConcern;
    /** Where a `card` fix leads; built by the page, since this module holds no router knowledge. */
    route?: RouteLocationRaw;
    /** Whether this page is already running something on a machine: the row knows, this line only draws it. */
    busy?: boolean;
    /** Whether the thing it is running is THIS fix, which is the difference between a spinner and a dead button. */
    running?: boolean;
}>();

// `agent` carries the op rather than running it here: this component holds no client, and the row above it already owns
// the machine every verb would be sent to.
const emit = defineEmits<{ connect: []; agent: [op: DeviceAgentOp] }>();
// On a computer's page the section may be a part the inspector has not opened yet: the page opens it first.
const mapJump = inject(MAP_JUMP, undefined);
const jump = (): void => {
    if (concern.jump !== undefined && mapJump?.(concern.jump.id) !== true) {
        const section = document.getElementById(concern.jump.id);
        section?.focus({ preventScroll: true });
        section?.scrollIntoView({ block: `start` });
    }
};

// The two that signal keep <Notice>'s own tint (the strong one, tone.ts), so they are recognisable as the same rank
// of thing; `info` is a machine state rather than a fault and takes the page's own surface, which is what stops a
// sleeping laptop shouting.
const SURFACE: Record<DeviceConcern[`tone`], string> = {
    info: `border-line-subtle bg-content/5`,
    warning: toneTint(`warning`),
    danger: toneTint(`danger`),
};

const GLYPH: Record<DeviceConcern[`tone`], string> = { info: `text-muted`, warning: `text-warning`, danger: `text-danger` };
</script>

<template>
    <!-- `alert` for the tones the reader must act on, `status` for the one they don't, as <Notice> ranks them. -->
    <div
        class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5"
        :class="SURFACE[concern.tone]"
        :role="concern.tone === `info` ? `status` : `alert`"
    >
        <Icon :name="concern.icon" class="shrink-0 text-sm" :class="GLYPH[concern.tone]" aria-hidden="true" />
        <!-- `basis-64`: the control drops to a line of its own below that width instead of squeezing the sentence. -->
        <!-- The sentence states the errand; `hint` carries the why, on hover, so the strip stays one line per want. -->
        <p v-tooltip.top="concern.hint" class="min-w-0 grow basis-64 text-xs text-muted">
            {{ concern.text }}
            <!-- Kept on one line and in the content ink: a command broken across a wrap can't be copied by eye. -->
            <template v-if="concern.command">
                {{ t(`sandbox.deviceConcern.run`) }}
                <code class="rounded bg-content/10 px-1 py-0.5 font-mono text-2xs whitespace-nowrap text-content">{{ concern.command }}</code>
                {{ t(`sandbox.deviceConcern.onDevice`) }}
            </template>
        </p>
        <Button
            v-if="concern.jump"
            as="a"
            :href="`#${concern.jump.id}`"
            size="small"
            tier="quiet"
            :label="concern.jump.label"
            class="ml-auto shrink-0"
            @click.prevent="jump"
        />
        <!-- A link wearing the button's clothes, since this fix has an address: hoverable and Ctrl/⌘-clickable. -->
        <Button
            v-else-if="concern.fix?.kind === `card` && route !== undefined"
            :as="RouterLink"
            :to="route"
            size="small"
            tier="boring"
            :label="concern.fix.label"
            class="ml-auto shrink-0"
        >
            <template #icon><Icon name="arrow-up-right" /></template>
        </Button>
        <!-- An agent verb, sent over the connection the machine is already holding: the errand and the thing that
             closes it, on one line, rather than a sentence here and a command to go and type. -->
        <Button
            v-else-if="concern.fix?.kind === `agent`"
            size="small"
            tier="boring"
            :label="concern.fix.label"
            :loading="running"
            :disabled="busy"
            v-tooltip.top="concern.fix.hint"
            class="ml-auto shrink-0"
            @click="emit(`agent`, concern.fix.op)"
        />
        <!-- Connect actions request a command for the machine without running one locally. -->
        <Button
            v-else-if="concern.fix?.kind === `connect`"
            size="small"
            tier="boring"
            :label="concern.fix.label"
            v-tooltip.top="concern.fix.hint"
            class="ml-auto shrink-0"
            @click="emit(`connect`)"
        >
            <template #icon><Icon name="desktop" /></template>
        </Button>
    </div>
</template>
