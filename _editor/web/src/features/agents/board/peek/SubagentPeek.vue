<!-- A SUBAGENT ITS CARD'S RUNTIME RAN IN-PROCESS, OR A CHILD STILL WAITING TO START, in the board's peek: no conversation of its
     own, so what it was asked, how it stands and what it runs on, off the same reading its row draws (childLook). A child
     with a conversation is an agent like any other and gets the card's peek (CardPeek). -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { formatElapsed, timeAgo, type Tip } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { childLook } from "../../../../models/fleet/board/childLook";
import { waitTip } from "../../../../models/fleet/launches/childWait";
import PeekFact from "./PeekFact.vue";
import PeekNote from "./PeekNote.vue";

const { session, provider, fact } = defineProps<{ session: SubagentSession; provider: AgentProvider; fact: string | undefined }>();

const t = useT();
const look = computed(() => childLook(session, provider));
const ticking = computed(() => look.value.working || session.waits !== undefined);
const tick = useNow(() => ticking.value);
const now = computed(() => sandboxNow(tick.value));
const said = computed(() => (look.value.working ? look.value.doing : look.value.glyph.label));
const when = computed(() => (ticking.value && look.value.since !== undefined ? formatElapsed((now.value - look.value.since) / 1000) : look.value.at > 0 ? timeAgo(look.value.at, { days: true }) : undefined));
// Why it waits, in figures; else why it stands as it does, where that is more than the standing's word.
const why = computed((): Tip | undefined => {
    if (session.waits !== undefined) {
        return waitTip(session.waits, look.value.run?.provider ?? provider, now.value);
    }
    return look.value.hint === look.value.glyph.label ? undefined : { title: look.value.glyph.label, quote: look.value.hint };
});
</script>

<template>
    <div class="flex flex-col gap-2 text-2xs text-muted">
        <header class="flex flex-col gap-1">
            <p class="line-clamp-4 break-words text-xs font-semibold leading-snug text-content" data-peek-title>{{ look.title }}</p>
            <p class="flex items-start gap-1.5" data-peek-standing>
                <span class="flex h-lh w-3 shrink-0 items-center justify-center" :class="look.glyph.class"><Icon :name="look.glyph.icon" :spin="look.glyph.spin" class="text-2xs" /></span>
                <span class="min-w-0 break-words"><span class="font-medium text-content">{{ said }}</span><template v-if="when !== undefined"> · {{ when }}</template></span>
            </p>
        </header>
        <PeekNote v-if="why !== undefined" :tip="why" :bare="why.title === said" :lit="fact === `standing`" />
        <dl class="flex flex-col border-t border-line-subtle pt-1.5" data-peek-facts>
            <PeekFact v-if="look.titleHint !== undefined" :label="t(`agents.peek.kind`)" :lit="fact === `title`">{{ look.titleHint.title }}</PeekFact>
            <PeekFact v-if="look.run !== undefined" :label="t(`shared.model`)" :lit="fact === `model`"
                >{{ look.run.model }}<span v-if="look.run.effort !== undefined" class="text-subtle"> · {{ look.run.effort.label }}</span></PeekFact
            >
        </dl>
        <p v-if="look.titleHint?.note !== undefined" class="text-subtle">{{ look.titleHint.note }}</p>
    </div>
</template>
