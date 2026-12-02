<!-- What a queued call would do, exactly as the agent made it: the command, the request or the send, quoted whole, and
     the facts its card's title cannot carry (the phone a command would run on, the environment and folder on that
     computer, who a payment pays and on which network). The yes is kept for the call with exactly that environment and
     folder, so the card shows both wherever the call named them. Drawn on the open card above its answers, and behind
     the settled card's one press, so what was allowed or declined stays one press away. -->
<script setup lang="ts">
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Code } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { queuedAmount, queuedEnvironment, queuedText } from "./queuedCall";

const t = useT();

const { subject } = defineProps<{ subject: QueuedNeed }>();

// Where the title stops short: the phone behind a computer, or who a payment pays.
const fact = computed((): string | undefined => {
    const call = subject.call;
    if (call.gate === `device-command` && call.how === `phone-command`) {
        return t(`needs.queued.onPhone`, { device: call.device });
    }
    if (call.gate === `payment`) {
        return t(`needs.queued.pays`, { amount: queuedAmount(call.amountUsd), payTo: call.payTo, network: call.network });
    }
    return undefined;
});
// Where on that computer a command would run, wherever the call named it: the environment (a WSL distro, or Windows
// from inside one), then the folder, which is read inside that environment.
const environment = computed((): string | undefined => {
    const call = subject.call;
    if (call.gate !== `device-command` || call.in === undefined) {
        return undefined;
    }
    const named = queuedEnvironment(call.in);
    if (named.kind === `wsl`) {
        return named.distro === undefined ? t(`needs.queued.inWslDefault`) : t(`needs.queued.inWsl`, { distro: named.distro });
    }
    return named.kind === `windows` ? t(`needs.queued.inWindows`) : t(`needs.queued.inNamed`, { environment: named.name });
});
const folder = computed((): string | undefined => (subject.call.gate === `device-command` ? subject.call.cwd : undefined));
const quoted = computed(() => queuedText(subject.call));
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1.5" data-queued-call>
        <p v-if="fact" class="text-xs text-content/85" data-queued-fact>{{ fact }}</p>
        <p v-if="environment" class="text-xs text-content/85" data-queued-environment>{{ environment }}</p>
        <p v-if="folder" class="min-w-0 text-xs text-content/85" data-queued-folder>
            {{ t(`needs.queued.inFolder`) }} <code class="font-mono break-all">{{ folder }}</code>
        </p>
        <template v-if="quoted">
            <Code v-if="quoted.shell" :code="quoted.text" lang="bash" wrap :scroll-lines="8" />
            <Code v-else :code="quoted.text" wrap :scroll-lines="8" />
        </template>
        <p v-if="subject.clipped === true" class="text-2xs text-subtle">{{ t(`needs.queued.clipped`) }}</p>
    </div>
</template>
