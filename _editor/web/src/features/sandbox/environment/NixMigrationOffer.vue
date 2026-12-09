<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { startAgent } from "../../../models/fleet/agentActions";
import { nixMigrationPrompt } from "./nixMigrationPrompt";

// THE WAY FROM THE IMAGE TO THE NIX PROFILE, offered where the image still carries what Nix could (2026-12-09). A
// sandbox made before the profile keeps its tools as hand-written steps, which every Intentic update installs again;
// nothing told its owner there was another way. One line naming them and one press that opens an agent on the move:
// the agent does the judgment, the daemon refuses any step out of the image the profile does not stand in for, and the
// owner still says yes to each one (nixMigrationPrompt.ts).

const t = useT();

const { blocks, names } = defineProps<{
    // The custom section's block names, as `environment retire` takes them.
    blocks: readonly string[];
    // The same blocks as their chips call them.
    names: readonly string[];
}>();
</script>

<template>
    <div data-nix-migration class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
            <p class="text-xs text-content">{{ t(`sandbox.environmentCard.nixOffer`, { names: names.join(`, `) }) }}</p>
            <p class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.nixOfferWhy`) }}</p>
        </div>
        <Button tier="boring" size="small" :label="t(`sandbox.environmentCard.nixMove`)" @click="startAgent(nixMigrationPrompt(blocks))">
            <template #icon><Icon name="robot" /></template>
        </Button>
    </div>
</template>
