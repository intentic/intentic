<!-- WHERE A PERSON'S ASSISTANT LIVES, asked once they have a second sandbox: until then each had an assistant of its own, and
     which to ask was theirs to think about. One press answers it: the place suggested is said, and the others are behind
     Change. One yes covers every sandbox they own, awake or not (models/home/assistantJoining.ts connects them). Afterwards
     it says which it works in, until it is put away.
     A sheet of Home's room (room/RequestList.vue), and on a phone the foot of the list of sandboxes too (HomeSandboxes.vue). -->
<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { Button, CHOICE_MARK, type ChoiceRow, ChoiceRows, Icon, SandboxLogo, ui } from "@intentic/ui";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, useId, watch } from "vue";
import { useRouter } from "vue-router";
import { useOwnSandbox } from "../../../../app/environments/presence/ownSandbox";
import { useAuth } from "../../../../client/auth/useAuth";
import { recentSandboxes } from "../../../../client/sandbox/recentSandboxes";
import { autoSandboxName } from "../../../../client/sandbox/sandboxName";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { toHome } from "../../../../lib/routes/links";
import { type AssistantHome, assistantHomes, suggestedHome } from "../../../../models/home/assistantHomes";
import { isJoining } from "../../../../models/home/assistantJoining";
import { joinWaits, moveAssistantTo } from "../../../../models/home/assistantJoins";
import { assistantSandbox, leaveAssistantUnsaid, ownSandboxes } from "../../../../models/home/assistantSandbox";
import { useRequestAddSandbox } from "../../../../models/sandbox/addSandbox";
import AssistantNewMark from "./AssistantNewMark.vue";
import { assistantAnswer, assistantAnswered, assistantAsked, assistantMoving } from "../../../../models/home/assistantQuestion";

const t = useT();
const router = useRouter();
const { sandboxes, activeSandboxId } = useSandbox();
const { user } = useAuth();
const cameWithPc = useOwnSandbox();

const NEW = `new`;
// As many as are told apart at a glance; the rest are one press away.
const SHOWN = 3;
const NAMED = 3;

const own = computed(() => ownSandboxes(sandboxes.value));
const listed = (rows: readonly SandboxSummary[]): string => {
    const names = rows.map(({ name }) => name);
    return names.length <= NAMED ? formatList(names) : formatList([...names.slice(0, NAMED - 1), t(`home.offer.more`, { count: names.length - NAMED + 1 })]);
};

// Read once the question is up, and again for a sandbox more or fewer. Nothing is drawn before every one has answered or
// run out of time: a suggestion that changed under the reader's hand would be answered wrong.
const homes = shallowRef<readonly AssistantHome[]>();
watch(
    () => (assistantAsked.value ? JSON.stringify([user.value?.email, own.value.map(({ id }) => id)]) : undefined),
    async (key, _before, onCleanup) => {
        let late = false;
        onCleanup(() => (late = true));
        const person = user.value?.email;
        if (key === undefined || person === undefined) {
            return;
        }
        const read = await assistantHomes(sandboxes.value, person);
        if (!late) {
            homes.value = read;
        }
    },
    { immediate: true },
);
const suggested = computed(() => {
    const places = (homes.value ?? []).filter(({ sandbox }) => !assistantMoving.value || sandbox.id !== assistantSandbox.value?.id);
    return suggestedHome(places, { own: cameWithPc.value?.id, recent: recentSandboxes.value }) ?? NEW;
});

const picked = ref<string>();
const pick = computed({ get: () => picked.value ?? suggested.value, set: (value) => (picked.value = value) });
const newName = computed(() => autoSandboxName(sandboxes.value.map(({ name }) => name), t(`home.offer.personal`)));

const noteOf = ({ not, projects }: AssistantHome): string => {
    if (not !== undefined) {
        return { asleep: t(`home.offer.asleep`), silent: t(`home.offer.silent`), shared: t(`home.offer.shared`) }[not];
    }
    if (projects.length === 0) {
        return t(`home.offer.noProject`);
    }
    return projects.length <= NAMED
        ? formatList(projects)
        : formatList([...projects.slice(0, NAMED - 1), t(`home.offer.more`, { count: projects.length - NAMED + 1 })]);
};
const place = computed(() => (homes.value ?? []).find(({ sandbox }) => sandbox.id === pick.value));

// The suggested one first, then those it could live in, then those it could not, with why.
const places = computed<readonly ChoiceRow<string>[]>(() => {
    const rank = (home: AssistantHome): number => (home.sandbox.id === suggested.value ? 0 : home.not === undefined ? 1 : 2);
    return (homes.value ?? [])
        .filter(({ sandbox }) => !assistantMoving.value || sandbox.id !== assistantSandbox.value?.id)
        .toSorted((a, b) => rank(a) - rank(b))
        .map((home) => ({
            value: home.sandbox.id,
            title: home.sandbox.name,
            note: noteOf(home),
            ...(home.sandbox.id === suggested.value ? { tag: t(`home.offer.suggested`) } : {}),
            ...(home.not === undefined ? {} : { disabled: true }),
        }));
});
const isUnfolded = ref(false);
// The rows to choose from: asked for with Change, or what moving it is about.
const isChanging = ref(false);
const chooses = computed(() => isChanging.value || assistantMoving.value);
watch(assistantAsked, () => {
    isChanging.value = false;
    isUnfolded.value = false;
    picked.value = undefined;
});
const options = computed<readonly ChoiceRow<string>[]>(() => {
    const made: ChoiceRow<string> = {
        value: NEW,
        title: t(`home.offer.newOne`, { name: newName.value }),
        note: t(`home.offer.newNote`),
        ...(suggested.value === NEW ? { tag: t(`home.offer.suggested`) } : {}),
    };
    const shown = isUnfolded.value ? places.value : places.value.slice(0, SHOWN);
    return suggested.value === NEW ? [made, ...shown] : [...shown, made];
});
const rowOf = (id: string): SandboxSummary | undefined => sandboxes.value.find((row) => row.id === id);

const title = computed(() => {
    if (assistantMoving.value) {
        return t(`home.offer.titleMove`);
    }
    return own.value.length === 2 ? t(`home.offer.titleBoth`) : t(`home.offer.titleAll`);
});
const lead = computed(() => t(`home.offer.lead`, { names: listed(own.value.filter(({ id }) => id !== pick.value)) }));
const whereId = useId();

const makeOne = useRequestAddSandbox(`assistant`);
const yes = (): void => {
    if (pick.value === NEW) {
        // Its dialog says the rest, and it lives there once that is made: put away, the question is still up.
        makeOne();
        return;
    }
    const id = pick.value;
    moveAssistantTo(id, sandboxes.value);
    assistantAnswer(true);
    if (id !== activeSandboxId.value) {
        void router.push(toHome(id));
    }
};
const notNow = (): void => {
    if (!assistantMoving.value) {
        leaveAssistantUnsaid();
    }
    assistantAnswer(false);
};
// Moved into a sandbox made for it: the move is over once it has left.
watch(
    () => assistantSandbox.value === undefined && assistantMoving.value,
    (over) => over && assistantAnswer(false),
);

// WHAT THE YES SET GOING, in the sandbox it lives in now.
const works = computed(() => own.value.filter(({ id }) => id !== assistantSandbox.value?.id));
const said = computed(() => assistantAnswered.value && assistantSandbox.value !== undefined && assistantSandbox.value.id === activeSandboxId.value);
</script>

<template>
    <section v-if="assistantAsked && homes !== undefined" class="flex flex-col gap-4 rounded-2xl bg-card p-5 shadow-(--wallpaper-card-drop)" data-assistant-offer>
        <div class="flex flex-col gap-1">
            <h2 class="text-base font-semibold text-content">{{ title }}</h2>
            <p class="text-sm text-muted">{{ lead }}</p>
        </div>
        <div v-if="!chooses" class="flex items-center gap-3" data-assistant-place>
            <SandboxLogo v-if="place" :size="CHOICE_MARK" :image="place.sandbox.image" :name="place.sandbox.name" class="shrink-0" />
            <AssistantNewMark v-else :size="CHOICE_MARK" />
            <span class="flex min-w-0 flex-1 flex-col">
                <span class="break-words text-sm font-medium text-content">{{
                    place ? t(`home.offer.livesInOne`, { name: place.sandbox.name }) : t(`home.offer.livesInNewOne`, { name: newName })
                }}</span>
                <span class="truncate text-xs text-muted">{{ place ? noteOf(place) : t(`home.offer.newNote`) }}</span>
            </span>
            <button type="button" :class="ui.textButton({ size: `sm` }, `shrink-0`)" data-assistant-change @click="isChanging = true">{{ t(`home.offer.change`) }}</button>
        </div>
        <div v-else class="flex flex-col gap-1.5">
            <span :id="whereId" class="ui-field-label">{{ t(`home.offer.where`) }}</span>
            <ChoiceRows v-model="pick" :options="options" :labelled-by="whereId" across="never">
                <template #lead="{ option, mark }">
                    <SandboxLogo v-if="rowOf(option.value)" :size="mark" :image="rowOf(option.value)?.image ?? null" :name="option.title" :class="{ 'opacity-40 grayscale': option.disabled }" />
                    <AssistantNewMark v-else :size="mark" />
                </template>
            </ChoiceRows>
            <button v-if="places.length > SHOWN && !isUnfolded" type="button" :class="ui.textButton({ size: `sm` }, `self-start`)" @click="isUnfolded = true">
                {{ t(`home.offer.another`) }}
            </button>
        </div>
        <div class="flex flex-wrap items-center justify-end gap-2">
            <Button :label="assistantMoving ? t(`ui.action.cancel`) : t(`home.offer.notNow`)" tier="quiet" data-assistant-not-now @click="notNow" />
            <Button
                :label="pick === NEW ? t(`home.offer.create`, { name: newName }) : assistantMoving ? t(`home.offer.move`) : t(`home.offer.yes`)"
                tier="accent"
                data-assistant-yes
                @click="yes"
            />
        </div>
    </section>
    <section v-else-if="said" class="flex flex-col gap-3 rounded-2xl bg-card p-5 shadow-(--wallpaper-card-drop)" role="status" data-assistant-said>
        <div class="flex items-start gap-3">
            <h2 class="min-w-0 flex-1 text-base font-semibold text-content">{{ t(`home.offer.livesIn`, { name: assistantSandbox?.name ?? `` }) }}</h2>
            <button type="button" :class="ui.iconButton({ size: `sm`, tone: `subtle` })" :aria-label="t(`ui.action.dismiss`)" @click="assistantAnswer(false)">
                <Icon name="times" />
            </button>
        </div>
        <ul class="flex flex-col gap-2">
            <li v-for="box in works" :key="box.id" class="flex items-center gap-3 text-sm" :data-assistant-works="joinWaits(box.id) ? `waits` : `in`">
                <SandboxLogo :size="22" :image="box.image" :name="box.name" class="shrink-0" />
                <span class="min-w-0 flex-1 truncate text-content">{{ box.name }}</span>
                <Icon v-if="isJoining(box.id)" name="spinner" spin class="shrink-0 text-xs text-muted" :aria-label="t(`home.offer.connecting`)" />
                <span v-else-if="joinWaits(box.id)" class="shrink-0 text-xs text-muted">{{ t(`home.reach.waits`) }}</span>
                <Icon v-else name="check" class="shrink-0 text-xs text-success" :aria-label="t(`home.offer.connected`)" />
            </li>
        </ul>
    </section>
</template>
