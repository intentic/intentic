<!-- Why a queued call waited, in one line: where the outside content came from, a payment's own reason (over the cap, off
     the allow list), or the owner's guardrail, then the guardrail that held it, one press from the Guardrails page. The
     reason opens the card's one hover card: how the outside content reached this agent, then what a yes lets through and
     what it does not, with the daemon's whole sentence under it where the line's words leave a figure out. -->
<script setup lang="ts">
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import HintLanes from "../../../components/hint/HintLanes.vue";
import { here, page } from "../../../lib/routes/links";
import { useCaseTitle } from "../../../models/sandbox/guardrails/guardrailWords";
import { queuedLanes, queuedWhy } from "./queuedCall";

const t = useT();

const { subject } = defineProps<{ subject: QueuedNeed }>();

// A pointer crosses the line on its way to the answers under it: the card waits for one that rests, as a row's name does.
const REST_MS = 250;

const why = computed(() => queuedWhy(subject));
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
const lanes = computed(() => queuedLanes(subject));
// The guardrail that held it: after outside content that is the risky steps' own row, whichever use case the call is
// (a delete is a device command, a send a secret's), since that row is what answered queue and where it changes.
const guardrail = computed(() => useCaseTitle(subject.source === `outside` ? `outside.risky` : subject.useCase));
</script>

<template>
    <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-queued-why>
        <InfoHint :label="why.text" :delay="REST_MS" wide class="max-w-full min-w-0">
            <template #trigger>
                <span class="flex min-w-0 items-center gap-1.5" data-queued-because>
                    <Icon :name="why.icon" class="shrink-0 text-subtle" aria-hidden="true" />
                    <span class="min-w-0 text-content/85 underline decoration-subtle decoration-dotted underline-offset-4">{{ why.text }}</span>
                </span>
            </template>
            <HintLanes :title="t(`needs.queued.hint.title`)" :lanes="lanes">
                <p v-if="why.told" class="m-0 flex items-start gap-1.5 text-2xs leading-snug text-muted">
                    <Icon :name="why.icon" class="shrink-0 text-subtle" aria-hidden="true" />{{ sentence(why.told) }}
                </p>
            </HintLanes>
        </InfoHint>
        <RouterLink
            :to="here(page.sandboxSettings(`guardrails`))"
            class="flex min-w-0 items-center gap-1.5 rounded-sm text-muted transition-colors hover:text-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-link"
            :aria-label="t(`needs.queued.guardrailNamed`, { guardrail })"
            v-tooltip.top="t(`needs.queued.guardrail`)"
            data-queued-rule
        >
            <Icon name="approvals" class="shrink-0 text-subtle" aria-hidden="true" />
            <span class="min-w-0">{{ guardrail }}</span>
        </RouterLink>
    </div>
</template>
