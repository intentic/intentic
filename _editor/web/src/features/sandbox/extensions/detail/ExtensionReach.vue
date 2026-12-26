<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import { type AgentRunChoice, formatCount, Row, RowGroup, RowNote } from "@intentic/ui";
import { computed } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { startAgent } from "../../../../models/fleet/agentActions";
import StartAgentButton from "../../../../parts/fleet/StartAgentButton.vue";
import { tightenBrief } from "../../../../models/sandbox/extensionBrief";
import type { ExtensionEntry } from "../../../extensions/useExtensionList";
import { changeMethod, routesOf, routeVerb } from "./extensionRoutes";
import NeverCalledExplainer from "./NeverCalledExplainer.vue";
import { useT } from "@intentic/ui/i18n";

// The sandbox reach approved at install, one route a line in the columns an update asks for more of it in (AccessLines):
// whether it reads or changes, where, and how often it has done so, from a per-route call ledger. A route never called
// reads quieter, as declared rather than guessed unneeded; why that is not a verdict waits behind the header's (i). With
// no observations yet (just installed, or never opened), every route reads as declared.

const t = useT();

const { entry } = defineProps<{ entry: ExtensionEntry }>();

const routes = computed(() => routesOf(entry.extension));
const observed = computed(() => entry.extension.usage !== undefined);
const anyUnused = computed(() => routes.value.some((route) => route.unused));

// Only for a workspace extension, whose manifest the owner can actually edit; needs at least one route used and one
// never called, so there's something to act on, and a reader who may start the agent that acts on it.
const { canDrive } = useTier();
const tightenable = computed(
    () => canDrive.value && entry.extension.source === `workspace` && observed.value && anyUnused.value && routes.value.some((route) => route.calls > 0),
);
const tighten = (run: AgentRunChoice | undefined): void => {
    const manifest = entry.extension.manifest;
    startAgent(
        tightenBrief({
            id: extensionIdOf(manifest),
            // A workspace extension's name is its directory (one per subdirectory), so no round trip is needed.
            dir: `.intentic/config/workspace-extensions/${manifest.name}`,
            unused: routes.value.filter((route) => route.unused).map((route) => route.route),
            used: routes.value.filter((route) => route.calls > 0).map(({ route, calls }) => ({ route, calls })),
        }),
        undefined,
        run,
    );
};
</script>

<template>
    <RowGroup v-if="routes.length > 0" id="extension-reach" :label="t(`sandbox.extensionRow.sandboxAccess`)">
        <template v-if="anyUnused" #info><NeverCalledExplainer /></template>
        <!-- Maintainer-owned extensions route review to the owner. -->
        <template v-if="tightenable" #actions>
            <StartAgentButton :label="t(`sandbox.extensionRow.agentGoThrough`)" @run="tighten" />
        </template>
        <Row v-for="route in routes" :key="route.route">
            <template #title>
                <span class="flex min-w-0 items-baseline gap-3 text-xs">
                    <span class="min-w-16 shrink-0 text-muted">{{ routeVerb(route.method) }}</span>
                    <span class="min-w-0 truncate font-mono" :class="route.unused ? `text-subtle` : `text-content`">
                        <span v-if="changeMethod(route.method)" class="text-muted">{{ changeMethod(route.method) }}</span>
                        {{ route.path }}
                    </span>
                </span>
            </template>
            <template v-if="observed" #meta>
                <span v-if="route.calls > 0">{{ t(`sandbox.extensionRow.callCount`, { count: formatCount(route.calls) }, route.calls) }}</span>
                <span v-else>{{ t(`sandbox.extensionRow.neverCalled`) }}</span>
            </template>
        </Row>
        <RowNote v-if="!observed">{{ t(`sandbox.extensionRow.notObservedYet`) }}</RowNote>
    </RowGroup>
</template>
