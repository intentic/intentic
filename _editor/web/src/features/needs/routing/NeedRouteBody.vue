<!-- A route need's own answer: one person's leave for this sandbox to act as them in another of their sandboxes
     (docs/architecture/account-routing.md). It is their own contact there, so the press is theirs alone and runs from this
     editor, signed in to both: it pairs the two sandboxes as that person's contacts (components/contactPairing.ts), then
     answers the need, which the daemon meets once it holds the contact. Anyone but the person reads whom it waits on. -->
<script setup lang="ts">
import type { Need, RouteNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ChatDecisionButton from "../../../components/ChatDecisionButton.vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { ASKER_GRANTS, pairContact, PERSON_ROUTE_GRANTS, useContactPairingApi } from "../../../components/contactPairing";
import { useNeeds } from "../../../models/needs/useNeeds";
import { useNeedAnswer } from "../needAnswer";
import { farSandboxOf } from "./routeTarget";

const t = useT();

const props = defineProps<{ need: Need; subject: RouteNeed }>();

const needs = useNeeds();
const { user } = useAuth();
const { sandboxes } = useSandbox();
const { canShip } = useTier();
const contacts = useContactPairingApi();
// The leave is the person's own: the daemon's answer checks the same address.
const theirs = computed(() => user.value?.email.toLowerCase() === props.subject.person.toLowerCase());
const far = computed(() => farSandboxOf(sandboxes.value, props.subject));
const scopes = computed(() => props.subject.scopes.map((scope) => t(`needs.route.scopes.${scope}`)).join(`, `));

const { busy, notice, answer } = useNeedAnswer(() => props.need);
const allow = async (): Promise<void> => {
    const target = far.value;
    if (target === undefined) {
        return;
    }
    const id = props.need.id;
    await answer({
        failed: t(`needs.card.couldNotAnswer`),
        task: async () => {
            await pairContact(contacts, { far: target, scope: `person`, here: ASKER_GRANTS, there: PERSON_ROUTE_GRANTS }, canShip.value, {
                tooOld: t(`needs.route.tooOld`, { target: target.name }),
            });
            await needs.answer.mutateAsync({ id, answer: { kind: `approve` } });
        },
    });
};
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <p class="text-xs text-content/85">{{ t(`needs.route.lead`, { person: subject.person, target: subject.targetName, scopes }) }}</p>
        <div v-if="need.status === `open`" class="flex flex-wrap items-center gap-2">
            <template v-if="theirs">
                <ChatDecisionButton v-if="far" tone="primary" icon="check" :disabled="busy" @click="allow">{{ t(`needs.route.approve`) }}</ChatDecisionButton>
                <span v-else class="text-2xs text-subtle" data-route-unreachable>{{ t(`needs.route.unreachable`, { target: subject.targetName }) }}</span>
            </template>
            <span v-else class="text-2xs text-subtle" data-route-waits>{{ t(`needs.route.personOnly`, { person: subject.person }) }}</span>
            <slot name="decline" />
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
