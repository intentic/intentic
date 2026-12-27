<!-- A SUBAGENT ITS CARD'S RUNTIME RAN IN-PROCESS, OR A CHILD STILL WAITING TO START, in the board's peek: no conversation of its
     own, so what its row in the tray has no room for, off the same reading that row draws (childLook). A child with a
     conversation is an agent like any other and gets the card's peek (CardPeek). -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { childLook } from "../../../../models/fleet/board/childLook";
import { waitTip } from "../../../../models/fleet/launches/childWait";
import PeekFigures from "./PeekFigures.vue";
import type { PeekFigure } from "./peekFigures";
import PeekLine from "./PeekLine.vue";

// `shown`: the words its row shows whole (shownWords.ts).
const { session, provider, shown } = defineProps<{ session: SubagentSession; provider: AgentProvider; shown: string }>();

const t = useT();
const says = (words: string): boolean => shown.includes(words);
const look = computed(() => childLook(session, provider));
const tick = useNow(() => session.waits !== undefined);
// Why it waits, in figures; else why it stands as it does, where that is more than the standing's word.
const wait = computed(() => (session.waits === undefined ? undefined : waitTip(session.waits, look.value.run?.provider ?? provider, sandboxNow(tick.value))));
const head = computed(() => wait.value?.title ?? (look.value.working ? look.value.doing : look.value.glyph.label));
const why = computed(() => (wait.value !== undefined || [head.value, look.value.glyph.label].includes(look.value.hint) ? undefined : look.value.hint));
const waits = computed((): readonly PeekFigure[] => (wait.value?.rows ?? []).map(({ label, value }) => ({ fact: `standing`, label, value: String(value) })));
const figures = computed((): readonly PeekFigure[] => {
    const { titleHint, run } = look.value;
    return [
        ...(titleHint === undefined ? [] : [{ fact: `kind`, label: t(`agents.peek.kind`), value: titleHint.title }]),
        ...(run === undefined || says(shortModelLabel(run.model)) ? [] : [{ fact: `model`, label: t(`shared.model`), value: shortModelLabel(run.model) }]),
        ...(run?.effort === undefined || says(run.effort.label) ? [] : [{ fact: `effort`, label: t(`shared.effort`), value: run.effort.label }]),
    ];
});
</script>

<template>
    <div class="flex flex-col gap-1.5 text-2xs leading-snug text-muted" data-peek-body>
        <p v-if="!says(look.title)" class="line-clamp-4 break-words text-xs font-medium text-content" data-peek-title>{{ look.title }}</p>
        <PeekLine :icon="look.glyph.icon" :ink="look.glyph.class" :head="head" :quote="why" data-peek-note="standing">
            <PeekFigures v-if="waits.length > 0" :figures="waits" />
        </PeekLine>
        <PeekFigures v-if="figures.length > 0" :figures="figures" />
    </div>
</template>
