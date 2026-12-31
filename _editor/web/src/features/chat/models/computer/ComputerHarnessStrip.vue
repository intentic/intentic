<script setup lang="ts">
import { Button } from "@intentic/ui";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { harnessAttempts } from "../../../../models/conversations/accounts/computerSignIn";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { choosableHarnesses, computerHarness, computerHarnesses, harnessesListed } from "../../../../models/providers/computer/computerHarnesses";
import { defaultModelFor } from "../../../../models/providers/providerCatalog";
import { ACCOUNT_NUDGE } from "../../accounts/accountNudge";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import ChatChooseModelButton from "../ChatChooseModelButton.vue";
import ComputerHarnessChooser from "./ComputerHarnessChooser.vue";
import ComputerHarnessProgress from "./ComputerHarnessProgress.vue";
import ComputerSandboxPress from "./ComputerSandboxPress.vue";
import { useHarnessAttempt, useHarnessPresses } from "./harnessAttempt";
import { SANDBOX_PITCH } from "./sandboxPitch";

// WHAT STANDS BETWEEN THIS CHAT AND ITS FIRST TURN ON THIS COMPUTER, a line of the dock in the seat a sandbox's account gate
// has (ChatAccountPanel.vue). In the order a reader meets it:
// - Nothing on this computer can run yet (a new reader's first chat): a pick between the agents it could set up, side by
//   side, none put first (ComputerHarnessChooser.vue). A fresh chat opens on the sandbox's default provider, which says
//   nothing of what this reader wants, so the chat is not shown as waiting on Claude: a press switches this conversation
//   to the picked one and starts setting it up.
// - Under way: the two steps and how long it has been going, for as long as it takes (ComputerHarnessProgress.vue).
// - It ended without the agent running: one line saying why, with Try again.
// - Another agent here runs and this chat's does not: one sentence, the way to another, and the one press that makes this
//   one run, which a press on the composer's Send shakes (accountNudge.ts).
// - No coding agent here at all, nor one this computer could set up: install one, or (2026-12-13) a sandbox, which runs
//   agents with nothing installed (ComputerSandboxPress.vue). Until then the line ended the reader's way here.
// Nothing while the agent can run. A sandbox's other lines (the privacy shield, hosted hours) have no meaning
// here and are not drawn (ChatPaneNotices.vue).

const t = useT();
const { conversation, provider } = usePaneView();

const harness = computed(() => computerHarness(provider.value));
const blocked = computed(() => (harness.value === undefined || harness.value.standing === `ready` ? undefined : harness.value));
const named = computed(() => ({ harness: blocked.value?.label ?? `` }));
const { busy, failure, pressLabel } = useHarnessAttempt(() => blocked.value);
const presses = useHarnessPresses();
const sentence = computed(() => {
    const standing = blocked.value;
    if (standing === undefined) {
        return ``;
    }
    if (!standing.asked) {
        return t(`chat.computer.harness.terminal`, named.value);
    }
    if (standing.standing === `setUp`) {
        return t(`chat.computer.harness.notSetUp`, named.value);
    }
    // An account the harness still states is a sign-in that stopped working; none at all is one never made.
    return standing.account === undefined ? t(`chat.computer.harness.signedOut`, named.value) : t(`chat.computer.harness.expired`, named.value);
});
// Another coding agent here can run: picking it is a way on that waits for nothing.
const others = computed(() => computerHarnesses.value.some((other) => other.standing === `ready` && other.id !== provider.value));
// None can: the chat waits on a pick between the ones this computer could set up or sign in.
const options = computed(() => choosableHarnesses(computerHarnesses.value));
const choosing = computed(() => harnessesListed.value && !computerHarnesses.value.some((other) => other.standing === `ready`) && options.value.length > 0);
// The listing has answered and names no program at all: nothing here can run until the reader installs one.
const none = computed(() => harnessesListed.value && computerHarnesses.value.length === 0);
const sandboxed = inject(SANDBOX_PITCH, undefined) !== undefined;

// The pick: this conversation onto that agent's default model, as a draft seated on a runnable one is (computerSignIn.ts
// `seatDrafts`), and its set up started, unless a press elsewhere (its lane in the picker) already has it under way.
const choose = (id: AgentProvider): void => {
    if (id !== provider.value) {
        conversation.value.selection.apply({ kind: `selectModel`, pick: { provider: id, value: defaultModelFor(id) } });
    }
    const phase = harnessAttempts.value[id]?.phase;
    if (phase !== `starting` && phase !== `waiting`) {
        void presses.start(id);
    }
};

// Each press on a composer that cannot send shakes the way on, keyed so a second press shakes it again.
const nudge = inject(ACCOUNT_NUDGE, ref(0));
</script>

<template>
    <ComputerHarnessProgress v-if="blocked !== undefined && busy" :harness="blocked" />

    <!-- It ended without the agent running: said once, short, with the way to try again or put it away. -->
    <ChatDockLine
        v-else-if="blocked !== undefined && failure !== undefined"
        seat="account"
        :about="`harness-failed:${blocked.id}`"
        icon="exclamation-circle"
        tone="danger"
        :title="sentence"
        prose
        role="alert"
        data-harness-strip
        data-harness-failed
    >
        <template #detail><p class="line-clamp-2 break-words" v-tooltip.top.overflow="failure">{{ failure }}</p></template>
        <template #actions>
            <Button size="small" thumb tier="quiet" @click="presses.cancel(blocked.id)">{{ t(`ui.action.dismiss`) }}</Button>
            <Button size="small" thumb tier="accent" @click="void presses.start(blocked.id)">{{ t(`ui.action.tryAgain`) }}</Button>
        </template>
    </ChatDockLine>

    <ComputerHarnessChooser v-else-if="choosing" :options="options" :nudge="nudge" @choose="choose" />

    <!-- Not runnable yet while another is: another agent, and the one press that makes this one run. -->
    <ChatDockLine
        v-else-if="blocked !== undefined"
        seat="account"
        :about="`harness:${blocked.id}`"
        :icon="blocked.standing === `setUp` ? `download` : `sign-in`"
        tone="quiet"
        :title="sentence"
        prose
        data-harness-strip
    >
        <template #actions>
            <ChatChooseModelButton
                v-if="others"
                :key="`choose-${nudge}`"
                :label="t(`chat.chatAccountPanel.chooseAnother`)"
                :tier="blocked.asked ? `boring` : `accent`"
                :class="{ 'ui-shake': nudge > 0 && !blocked.asked }"
            />
            <!-- A program the account routes do not answer for (computerHarnesses.ts `asked`) has no sign-in a press can run. -->
            <Button
                v-if="blocked.asked"
                :key="`press-${nudge}`"
                size="small"
                thumb
                tier="accent"
                :label="pressLabel"
                :class="{ 'ui-shake': nudge > 0 }"
                data-harness-press
                @click="void presses.start(blocked.id)"
            >
                <template #icon><Icon :name="blocked.standing === `setUp` ? `download` : `sign-in`" /></template>
            </Button>
        </template>
    </ChatDockLine>

    <ChatDockLine
        v-else-if="none"
        seat="account"
        about="harness-none"
        icon="th-large"
        tone="quiet"
        :title="t(`chat.computer.harness.noneHere`)"
        prose
        data-harness-strip
        data-harness-none
    >
        <template v-if="sandboxed" #actions><ComputerSandboxPress /></template>
    </ChatDockLine>
</template>
