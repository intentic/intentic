<!-- What a queued call would do, exactly as the agent made it: the command, the request or the send, quoted whole, then
     one line of what its title cannot carry, each a glyph and a few words (the phone, the environment and folder on that
     computer, as administrator, who a payment pays and on which network, the card a purchase would make). The yes is kept
     for the call with exactly that environment and folder, so the line shows both wherever the call named them, and
     nothing about money or access goes behind a hover. Drawn on the open card above its answers, and behind the settled
     card's one press, so what was allowed or declined stays one press away. -->
<script setup lang="ts">
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Code } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { callFacts, queuedText } from "./queuedCall";

const t = useT();

const { subject } = defineProps<{ subject: QueuedNeed }>();

const quoted = computed(() => queuedText(subject.call));
const facts = computed(() => callFacts(subject.call));
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1.5" data-queued-call>
        <template v-if="quoted">
            <Code v-if="quoted.shell" :code="quoted.text" lang="bash" wrap :scroll-lines="8" />
            <Code v-else :code="quoted.text" wrap :scroll-lines="8" />
        </template>
        <ul
            v-if="facts.length > 0 || subject.clipped === true"
            class="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-3 gap-y-1 p-0 text-xs text-muted"
        >
            <li v-for="fact in facts" :key="fact.key" class="flex min-w-0 items-center gap-1.5" :data-queued-fact="fact.key">
                <Icon :name="fact.icon" class="shrink-0" :class="fact.tone === `warning` ? `text-warning` : `text-subtle`" aria-hidden="true" />
                <span class="min-w-0" :class="fact.tone === `warning` && `text-content`"
                    >{{ fact.text }}<template v-if="fact.text && fact.code">{{ ` ` }}</template
                    ><code v-if="fact.code" class="font-mono text-2xs break-all text-content/85">{{ fact.code }}</code></span
                >
            </li>
            <li v-if="subject.clipped === true" class="flex min-w-0 items-center gap-1.5" data-queued-fact="clipped">
                <Icon name="cut" class="shrink-0 text-subtle" aria-hidden="true" />
                <span class="min-w-0">{{ t(`needs.queued.clipped`) }}</span>
            </li>
        </ul>
    </div>
</template>
