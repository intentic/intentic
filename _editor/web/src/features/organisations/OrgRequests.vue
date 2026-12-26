<script setup lang="ts">
import type { OrgConsoleAsk, OrgDetail } from "@intentic/api-contract";
import { type OrgAskAnswer, orgAskAnswers } from "@intentic/sandbox-contract/schemas/organisation";
import { Button, ContextMenu, Icon, Row, RowGroup, ui } from "@intentic/ui";
import { formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, ref, useTemplateRef } from "vue";
import { apiClient } from "../../lib/useApi";
import type { OrgChange } from "./orgConsole";

// What the organisation's sandboxes ask its admins for, answered where it is read: somebody who wants a part of theirs
// opened, or an agent there that needs a tool or a secret. The common answer is one press (an hour for a person, this one
// thing for an agent), the wider ones are in the menu beside it, and a no takes a word of why. The ones answered lately
// are read under them by an admin who looks at everything (`answered`).

const { org, answered, busy, act } = defineProps<{
    org: OrgDetail;
    answered: boolean;
    busy: boolean;
    act: (name: string, change: OrgChange) => Promise<OrgDetail | null | undefined>;
}>();

const t = useT();
const waiting = computed(() => (org.asks ?? []).filter((ask) => ask.answer === undefined));
const past = computed(() => (answered ? (org.asks ?? []).filter((ask) => ask.answer !== undefined) : []));

const section = (ask: OrgConsoleAsk): string => t(`organisations.section.${ask.section}`);
// An agent's ask says what it wants in its own title; a person's is for a part of their sandbox, by its name.
const title = (ask: OrgConsoleAsk): string => (ask.need === undefined ? section(ask) : ask.title);
const from = (ask: OrgConsoleAsk): string =>
    [ask.need === undefined ? ask.by : t(`organisations.requests.agentOf`, { email: ask.by }), ask.sandboxName].join(` · `);
const outcome = (ask: OrgConsoleAsk): string =>
    [
        t(`organisations.requests.outcome.${ask.answer ?? `declined`}`),
        ...(ask.answeredBy === undefined ? [] : [ask.answeredBy]),
        ...(ask.answeredAt === undefined ? [] : [formatDateTime(Date.parse(ask.answeredAt))]),
        ...(ask.note === undefined ? [] : [`“${ask.note}”`]),
    ].join(` · `);

const answer = (ask: OrgConsoleAsk, given: OrgAskAnswer, note?: string): Promise<OrgDetail | null | undefined> =>
    act(`ask/${ask.id}`, {
        what: t(`organisations.working.answering`, { name: org.name }),
        failed: t(`organisations.requests.couldntAnswer`),
        call: () => apiClient.org.answerAsk({ orgId: org.id, askId: ask.id, answer: given, ...(note === undefined || note === `` ? {} : { note }) }),
    });

// The narrowest yes is the button; the wider ones are its menu's.
const first = (ask: OrgConsoleAsk): OrgAskAnswer => orgAskAnswers(ask)[0] ?? `declined`;
const menu = ref<{ show: (event: Event) => void } | undefined>();
const opened = ref<OrgConsoleAsk>();
const wider = computed<MenuItem[]>(() => {
    const { value: ask } = opened;
    return ask === undefined
        ? []
        : orgAskAnswers(ask)
              .filter((given) => given !== first(ask) && given !== `declined`)
              .map((given) => ({
                  label: t(`organisations.requests.allow.${given}`, { sandbox: ask.sandboxName }),
                  icon: given === `everyone` ? `users` : `box`,
                  hint: t(`organisations.requests.hint.${given}`, { section: section(ask) }),
                  command: () => void answer(ask, given),
              }));
});
const showWider = (ask: OrgConsoleAsk, event: Event): void => {
    opened.value = ask;
    menu.value?.show(event);
};

// A no, with a word of why if the admin has one: it is all the person who asked gets to go on.
const declining = ref<string>();
const note = ref(``);
const field = useTemplateRef<HTMLInputElement[]>(`field`);
const startDecline = async (ask: OrgConsoleAsk): Promise<void> => {
    declining.value = ask.id;
    note.value = ``;
    await nextTick();
    field.value?.[0]?.focus();
};
const decline = async (ask: OrgConsoleAsk): Promise<void> => {
    if ((await answer(ask, `declined`, note.value.trim())) !== undefined) {
        declining.value = undefined;
    }
};
</script>

<template>
    <RowGroup v-if="waiting.length > 0" :label="t(`organisations.requests.group`)">
        <Row
            v-for="ask in waiting"
            :key="ask.id"
            :icon="ask.need === undefined ? `user` : `robot`"
            :title="title(ask)"
            :description="from(ask)"
            controls="last"
            indent
        >
            <template v-if="declining !== ask.id" #control>
                <Button :label="t(`organisations.requests.decline`)" size="small" tier="quiet" :disabled="busy" @click="startDecline(ask)" />
                <Button :label="t(`organisations.requests.allow.${first(ask)}`)" size="small" tier="accent" :disabled="busy" @click="answer(ask, first(ask))" />
                <Button
                    size="small"
                    tier="quiet"
                    aria-haspopup="menu"
                    :aria-label="t(`organisations.requests.more`)"
                    :disabled="busy"
                    @click="showWider(ask, $event)"
                    ><template #icon><Icon name="chevron-down" class="text-2xs" /></template
                ></Button>
            </template>
            <!-- What they want it for, in full: it is what the answer turns on. -->
            <template v-if="ask.why !== undefined || declining === ask.id" #below>
                <p v-if="ask.why !== undefined" class="text-xs wrap-anywhere">“{{ ask.why }}”</p>
                <form v-if="declining === ask.id" class="mt-2 flex flex-wrap items-center gap-2" @submit.prevent="decline(ask)">
                    <input
                        ref="field"
                        v-model="note"
                        type="text"
                        maxlength="280"
                        :placeholder="t(`organisations.requests.note`)"
                        :aria-label="t(`organisations.requests.note`)"
                        :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)"
                        @keydown.esc.stop="declining = undefined"
                    />
                    <Button type="button" :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="declining = undefined" />
                    <Button type="submit" :label="t(`organisations.requests.decline`)" size="small" tier="boring" :disabled="busy" />
                </form>
            </template>
        </Row>
        <ContextMenu ref="menu" :model="wider" :header="opened === undefined ? undefined : title(opened)" :min-width="16" />
    </RowGroup>
    <RowGroup v-if="past.length > 0" :label="t(`organisations.requests.answered`)">
        <Row v-for="ask in past" :key="ask.id" :icon="ask.need === undefined ? `user` : `robot`" :title="`${title(ask)} · ${ask.by} · ${ask.sandboxName}`" :description="outcome(ask)" />
    </RowGroup>
</template>
