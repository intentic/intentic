<script setup lang="ts">
import { BrandMark } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { startAgent } from "../../../models/fleet/agentActions";
import StartAgentButton from "../../../parts/fleet/StartAgentButton.vue";
import type { EnvironmentVisual } from "./environmentVisual";
import { nixMigrationPrompt } from "./nixMigrationPrompt";

// THE WAY FROM THE IMAGE TO THE NIX PROFILE, offered where the image still carries what Nix could (2026-12-09). A
// sandbox made before the profile keeps its tools as hand-written steps, which every Intentic update installs again.
// Read as a pitch, not a mechanism (2026-12-10: "too technical, does not explain why I would even want it"): what the
// reader gains as a headline and two icon-led facts, which tools as their marks (named in full in Contents below), and
// one press that opens an agent on the move. The agent does the judgment, the daemon refuses any step out of the image
// the profile does not stand in for, and the owner still says yes to each one (nixMigrationPrompt.ts).

const t = useT();

// Marks shown after the count before the rest fold into "+N", so the line stays one line.
const SHOWN = 5;

const { blocks, tools } = defineProps<{
    // The custom section's block names, as `environment retire` takes them.
    blocks: readonly string[];
    // The same blocks as their chips draw them.
    tools: readonly { name: string; visual: EnvironmentVisual }[];
}>();

const shown = computed(() => tools.slice(0, SHOWN));
const more = computed(() => tools.length - shown.value.length);
</script>

<template>
    <div data-nix-migration class="flex flex-wrap items-center gap-x-4 gap-y-3">
        <BrandMark :size="32" name="Nix" logo="nixos" icon="box" />
        <div class="flex min-w-0 grow basis-60 flex-col gap-1">
            <p class="text-sm font-medium text-content">{{ t(`sandbox.environmentCard.nixTitle`) }}</p>
            <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-subtle">
                <li class="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <Icon name="bolt" />{{ t(`sandbox.environmentCard.nixFaster`, { count: tools.length }, tools.length) }}
                    <span class="inline-flex items-center gap-1" data-nix-tools>
                        <span v-for="tool in shown" :key="tool.name" v-tooltip.top="tool.name" :aria-label="tool.name" role="img">
                            <BrandMark :size="18" :name="tool.name" :logo="tool.visual.logo" :icon="tool.visual.icon" />
                        </span>
                        <span v-if="more > 0" class="tabular-nums">+{{ more }}</span>
                    </span>
                </li>
                <li class="inline-flex items-center gap-1.5"><Icon name="refresh" />{{ t(`sandbox.environmentCard.nixLive`) }}</li>
            </ul>
        </div>
        <StartAgentButton icon="robot" :label="t(`sandbox.environmentCard.nixMove`)" @run="(run) => startAgent(nixMigrationPrompt(blocks), undefined, run)" />
    </div>
</template>
