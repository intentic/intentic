<!-- What an action is, under the title that names it: its details, then what the agent carrying it out will be told, folded. -->
<script setup lang="ts">
import type { ActionApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Code, Icon, ui } from "@intentic/extension-ui";
import { ref } from "vue";
import FoldedProse from "./FoldedProse.vue";
import { t } from "./i18n.js";

const { action, folded = false } = defineProps<{
    action: ActionApprovalSummary;
    /** Where the reader has said yes to it once and something else leads the card: all of it behind one press. */
    folded?: boolean;
}>();

const shown = ref(!folded);
const showInstructions = ref(false);
</script>

<template>
    <div class="flex max-w-read flex-col items-start gap-2">
        <button v-if="folded" type="button" :class="ui.textButton({ tone: `quiet` })" :aria-expanded="shown" @click="shown = !shown">
            {{ shown ? t(`actionBody.hideDetails`) : t(`actionBody.showDetails`) }}
            <Icon :name="shown ? `chevron-up` : `chevron-down`" class="text-2xs" />
        </button>
        <template v-if="shown">
            <FoldedProse v-if="action.details" :source="action.details" class="w-full" />
            <button type="button" :class="ui.textButton({ tone: `quiet` })" :aria-expanded="showInstructions" @click="showInstructions = !showInstructions">
                {{ showInstructions ? t(`actionBody.hideWhatAgentTold`) : t(`actionBody.whatAgentTold`) }}
                <Icon :name="showInstructions ? `chevron-up` : `chevron-down`" class="text-2xs" />
            </button>
            <Code v-if="showInstructions" :code="action.instructions" wrap class="w-full" />
        </template>
    </div>
</template>
