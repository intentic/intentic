<!-- An open need's own way of being answered, wherever it is drawn: inside its chat card, or in the Needs you inbox's
     detail. The kind's yes, and "Not now" beside it with an optional word back to the agent. -->
<script setup lang="ts">
import type { Need, NeedAnswer, NeedKind } from "@intentic/sandbox-contract/schemas/needs";
import { Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type Component, computed, ref } from "vue";
import NeedAutomationBody from "./NeedAutomationBody.vue";
import NeedCapabilityBody from "./NeedCapabilityBody.vue";
import NeedClaimBody from "./routing/NeedClaimBody.vue";
import NeedContactBody from "./contacts/NeedContactBody.vue";
import NeedContactPairBody from "./contacts/NeedContactPairBody.vue";
import NeedRouteBody from "./routing/NeedRouteBody.vue";
import NeedRedirectBody from "./routing/NeedRedirectBody.vue";
import NeedDecline from "./NeedDecline.vue";
import NeedDeployBody from "./NeedDeployBody.vue";
import NeedEnvironmentBody from "./NeedEnvironmentBody.vue";
import NeedGrantBody from "./NeedGrantBody.vue";
import NeedHostPowerBody from "./NeedHostPowerBody.vue";
import NeedWslMemoryBody from "./NeedWslMemoryBody.vue";
import NeedInstructionBody from "./NeedInstructionBody.vue";
import NeedPhoneRulesBody from "./phone-rules/NeedPhoneRulesBody.vue";
import NeedQueuedBody from "./queued/NeedQueuedBody.vue";
import NeedReleaseBody from "./NeedReleaseBody.vue";
import NeedSecretBody from "./secret/NeedSecretBody.vue";
import { useNeedAnswer } from "./needAnswer";
import { useNeeds } from "../../models/needs/useNeeds";

const t = useT();

const props = defineProps<{ need: Need }>();

// Each kind's own yes. A call a gate asks about is answered on a card of its own, never here.
const BODIES: Readonly<Record<Exclude<NeedKind, `asked`>, Component>> = {
    capability: NeedCapabilityBody,
    secret: NeedSecretBody,
    grant: NeedGrantBody,
    release: NeedReleaseBody,
    automation: NeedAutomationBody,
    instruction: NeedInstructionBody,
    "host-power": NeedHostPowerBody,
    "wsl-memory": NeedWslMemoryBody,
    claim: NeedClaimBody,
    route: NeedRouteBody,
    redirect: NeedRedirectBody,
    contact: NeedContactBody,
    "contact-pair": NeedContactPairBody,
    deploy: NeedDeployBody,
    "phone-rules": NeedPhoneRulesBody,
    queued: NeedQueuedBody,
    environment: NeedEnvironmentBody,
};
// Whose "Not now" is one press, with no line for a word back: no agent hears a power or a WSL memory card's answer (its
// conversation is never woken for it), and keeping a redirected message here is a choice, not a refusal to explain.
const WORDLESS: ReadonlySet<NeedKind> = new Set<NeedKind>([`host-power`, `wsl-memory`, `redirect`]);
const wordless = computed(() => WORDLESS.has(props.need.subject.kind));
// A queued call's no refuses that call: "Not now" would read as later, so it says Decline.
const declineLabel = computed(() => {
    const { kind } = props.need.subject;
    return kind === `queued` ? t(`needs.queued.decline`) : kind === `redirect` ? t(`needs.redirect.keep`) : undefined;
});

const needs = useNeeds();

// A decline, with an optional word for the agent; the note goes back with it. The decline is the need's, beside its yes
// (needAnswer.ts): held while either runs, and its refusal kept for whichever card draws the need next.
const declining = ref(false);
const note = ref(``);
const { busy, declineNotice: notice, decline: send } = useNeedAnswer(() => props.need);
const decline = async (): Promise<void> => {
    const said = note.value.trim();
    const answer: NeedAnswer = said === `` ? { kind: `decline` } : { kind: `decline`, note: said };
    const id = props.need.id;
    const ended = await send({ failed: t(`needs.card.couldNotAnswer`), task: () => needs.answer.mutateAsync({ id, answer }) });
    if (ended?.state === `done`) {
        declining.value = false;
    }
};
</script>

<template>
    <!-- "Not now" rides in the same row as the kind's yes. A release's no is its approvers' alone, so its body keeps its own. -->
    <component :is="BODIES[need.subject.kind]" v-if="need.subject.kind !== `asked`" :key="need.id" :need="need" :subject="need.subject">
        <template #decline
            ><NeedDecline
                :busy="busy"
                :declining="declining"
                :label="declineLabel"
                @open="wordless ? decline() : (declining = true)"
                @send="decline"
                @cancel="declining = false"
        /></template>
    </component>

    <div v-if="declining || notice" class="chat-card-row flex flex-col gap-2">
        <input v-if="declining" v-model="note" :placeholder="t(`needs.card.declineNote`)" :class="ui.input('w-full')" @keydown.enter.prevent="decline" />
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
