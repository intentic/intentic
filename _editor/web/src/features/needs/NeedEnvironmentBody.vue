<!-- An environment need's own answer: this one tool's steps, approved alone, then the step that brings it; or, for an
     app installed by name and removed again (`environment remove`), the approved steps that come back out; or a
     hand-written block the Nix profile now stands in for (`environment retire`), with what replaces it and what the agent
     chose to do without.

     Approved and not in yet, the card takes that step itself: the Environment card's own (DeviceApplyStep, and
     HostedRebuild as main.ts hands it in, hostedRebuildStep.ts), pressed here, so a button never names a rebuild and then
     only opens another page. Only a lane with nothing to press in a chat (a Compose file to edit, a checkout's rebuild, a
     container nobody here started) links to the Environment card, and says so on the button. -->
<script setup lang="ts">
import type { EnvironmentNeed } from "@intentic/sandbox-contract/schemas/environment";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { Code, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, watch } from "vue";
import { rpcPrefix } from "../../lib/queryKeys";
import { ENVIRONMENT_KEY } from "../../models/sandbox/environment/useEnvironment";
import ChatDecisionButton from "../../components/ChatDecisionButton.vue";
import DeviceApplyStep from "../capabilities/connect/hosts/DeviceApplyStep.vue";
import { useLiveApply } from "../capabilities/connect/hosts/useLiveApply";
import { hostedRebuildStep } from "../../models/sandbox/environment/hostedRebuildStep";
import { useRebuildRoute } from "../../models/sandbox/environment/useRebuildRoute";
import { REBUILD_ANCHOR } from "../../models/sandbox/environment/rebuildAnchor";
import { useOneSwap } from "../../models/sandbox/environment/useOneSwap";
import { useNeedAnswer } from "./needAnswer";
import { useNeeds } from "../../models/needs/useNeeds";
import { here, page } from "../../lib/routes/links";

const t = useT();

const props = defineProps<{ need: Need; subject: EnvironmentNeed }>();

const needs = useNeeds();
const queryClient = useQueryClient();
// The need's answer, wherever it is drawn (needAnswer.ts).
const { busy, notice, answer } = useNeedAnswer(() => props.need);
const approve = async (): Promise<void> => {
    const id = props.need.id;
    await answer({
        failed: t(`needs.card.couldNotAnswer`),
        task: async () => {
            await needs.answer.mutateAsync({ id, answer: { kind: `approve` } });
            // The yes rewrote the recipe: read it again now, so the step it leaves waiting is drawn under this press rather
            // than whenever the sandbox next says its environment moved.
            await queryClient.invalidateQueries({ queryKey: ENVIRONMENT_KEY });
        },
    });
};

// Approved: how the change gets into this sandbox, read exactly as the Environment card reads it. Nothing pending any
// more is the moment between the change landing and this card hearing it is met, which says nothing.
const { route, pending, slug, hosted } = useRebuildRoute();
const { applies } = useLiveApply(() => slug.value);
// A newer release waiting as well goes in with it: the step below is then that update, and the sentence says so.
const { swap, version } = useOneSwap();
const HostedRebuild = hostedRebuildStep();
const finish = computed(() => {
    const { tool } = props.subject;
    if (route.value === undefined) {
        return undefined;
    }
    if (swap.value !== undefined) {
        return t(`needs.environment.updateToFinish`, { tool, version: version.value });
    }
    return route.value === `device` && applies.value ? t(`needs.environment.applyToFinish`, { tool }) : t(`needs.environment.rebuildToFinish`, { tool });
});
const environmentStep = computed(() => here(page.sandboxSettings(`environment`, { hash: REBUILD_ANCHOR })));
// The change went in under this card (an apply here, a rebuild anywhere): the need is met by it, so the list is read again
// now rather than left saying nothing until the sandbox next pushes it.
watch(
    () => pending.value !== undefined,
    (waiting, waited) => {
        if (waited === true && !waiting && props.need.status === `working`) {
            void queryClient.invalidateQueries({ queryKey: rpcPrefix(`needs.list`) });
        }
    },
);
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <!-- Approved: the step leads, and the steps, read before the yes, follow it shorter. -->
        <template v-if="need.status !== `open` && finish">
            <span class="text-xs text-content/85">{{ finish }}</span>
            <DeviceApplyStep v-if="route === `device` && pending && slug" :slug="slug" :hash="pending.hash" :names="subject.remove === true ? `` : subject.tool" />
            <component
                :is="HostedRebuild"
                v-else-if="route === `hosted` && pending && hosted && HostedRebuild" :sandbox-id="hosted" :hash="pending.hash" :content="pending.content" :update="swap !== undefined" />
            <div v-else class="flex">
                <ChatDecisionButton tone="secondary" icon="arrow-right" :to="environmentStep">{{ t(`needs.environment.openEnvironment`) }}</ChatDecisionButton>
            </div>
        </template>
        <Code :code="subject.steps" lang="docker" :scroll-lines="need.status === `open` ? 12 : 6" />
        <template v-if="need.status === `open`">
            <template v-if="subject.replacedBy">
                <span class="text-2xs text-subtle">{{ t(`needs.environment.retireOne`, { tool: subject.tool, by: subject.replacedBy.join(`, `) }) }}</span>
                <span v-if="subject.without?.length" class="text-2xs text-warning">{{ t(`needs.environment.retireWithout`, { names: subject.without.join(`, `) }) }}</span>
            </template>
            <span v-else-if="subject.remove === true" class="text-2xs text-subtle">{{ t(`needs.environment.removeOne`, { tool: subject.tool }) }}</span>
            <span v-else class="text-2xs text-subtle">{{ t(`needs.environment.approveOne`, { tool: subject.tool }) }}</span>
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="approve">{{ t(`needs.environment.approve`) }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </template>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
