<!-- A secret need's own answer: one masked field whose value goes straight to the sandbox's store, never the chat, and
     under it the way that value takes in one line, "Kept in this sandbox → Only to netflix.com", each stop changed where
     it is read. What the agent sees and what it said of the value is the (i)'s, drawn (SecretAskHint). -->
<script setup lang="ts">
import type { KeyringShareMode } from "@intentic/sandbox-contract/schemas/keyring";
import type { Need, SecretNeed } from "@intentic/sandbox-contract/schemas/needs";
import { ChoiceRows, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import SecretField from "../../../parts/capabilities/SecretField.vue";
import { capitalized } from "../../capabilities/connect/secrets/secretFacts";
import { keyringModeExplained, keyringModeWords } from "../../capabilities/connect/secrets/keyringWords";
import { useKeyrings } from "../../capabilities/connect/secrets/useKeyrings";
import ChatDecisionButton from "../../../components/ChatDecisionButton.vue";
import type { LaneStep } from "../../../components/hint/hintLanes";
import { RULE_ICONS } from "../../../models/sandbox/guardrails/guardrailWords";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { useNeedAnswer } from "../needAnswer";
import { useNeeds } from "../../../models/needs/useNeeds";
import SecretAskHint from "./SecretAskHint.vue";
import SecretRouteStep from "./SecretRouteStep.vue";
import { secretSites } from "./secretSites";

const t = useT();

const props = defineProps<{ need: Need; subject: SecretNeed }>();

const needs = useNeeds();
const { say } = useNotifications();
// Held only until the press; cleared whether or not it was taken.
const value = ref(``);
// The need's answer, wherever it is drawn (needAnswer.ts).
const { busy, notice, answer } = useNeedAnswer(() => props.need);

// WHERE IT IS KEPT. A computer is offered only while its keyring answers, since a value sent to one that does not is a
// value nobody can take in; the sandbox unless the person picks one, and for as long as the one picked does not answer.
const { online } = useKeyrings();
const HERE = ``;
const picked = ref(HERE);
const keyring = computed(() => online.value.find(({ machine }) => machine === picked.value));
const device = computed(() => keyring.value?.machine);
const place = computed({
    get: () => device.value ?? HERE,
    set: (choice: string) => {
        picked.value = choice;
    },
});
// A locked keyring takes a value in only once it is unlocked: its inbox key is inside the vault.
const lockedThere = computed(() => keyring.value?.locked === true);
const places = computed(() => [
    { value: HERE, title: t(`needs.secret.placeHere`), note: t(`needs.secret.placeHereNote`) },
    ...online.value.map(({ machine, locked }) => ({
        value: machine,
        title: machine,
        note: locked === true ? t(`needs.secret.lockedThere`) : t(`needs.secret.placeThereNote`),
    })),
]);

// Asking each time is the default: the strongest of the three, and the one a person can loosen later on that computer.
const mode = ref<KeyringShareMode>(`each-use`);
const modes = computed(() => [
    { value: `each-use` as const, title: t(`needs.secret.modeEachUse`), note: keyringModeExplained(`each-use`, device.value ?? ``) },
    { value: `while-here` as const, title: t(`needs.secret.modeWhileHere`), note: keyringModeExplained(`while-here`, device.value ?? ``) },
    { value: `copy` as const, title: t(`needs.secret.modeCopy`), note: keyringModeExplained(`copy`, device.value ?? ``) },
]);

// WHERE IT MAY GO. The hosts the agent said it goes to start the secret's host guard on, so a use anywhere else asks
// first. "Any host" is an answer of its own: until 2026-12-27 it was what dropping the last host quietly came to, so
// the last one now stays. A computer's keyring keeps its own list, so none are offered for a value kept there.
const sites = secretSites(props.subject.hosts ?? []);
const reach = ref<`only` | `any`>(`only`);
const dropped = ref<ReadonlySet<string>>(new Set());
const kept = computed(() => sites.filter(({ label }) => !dropped.value.has(label)));
const guarded = computed(() => device.value === undefined && sites.length > 0 && reach.value === `only`);
const last = (label: string): boolean => kept.value.length === 1 && !dropped.value.has(label);
const toggleSite = (label: string): void => {
    if (last(label)) {
        return;
    }
    const next = new Set(dropped.value);
    if (!next.delete(label)) {
        next.add(label);
    }
    dropped.value = next;
};
const onlyTo = computed(() => t(`needs.secret.onlyTo`, { hosts: kept.value.map(({ label }) => label).join(`, `) }));
// The named hosts last, as the Secrets page has them, so the hosts themselves stand right under their own answer.
const reaches = computed(() => [
    { value: `any` as const, title: t(`capabilities.secretHosts.anyHost`), note: t(`needs.secret.anyHostNote`) },
    { value: `only` as const, title: sites.length > 1 ? t(`capabilities.secretHosts.onlyThese`) : onlyTo.value, note: t(`needs.secret.onlyTheseNote`) },
]);

// The same way as the (i) draws it, every host by its own name.
const way = computed<LaneStep[]>(() => {
    if (device.value !== undefined) {
        return [
            { icon: `desktop`, text: device.value },
            { icon: RULE_ICONS.ask, text: capitalized(keyringModeWords(mode.value)), tone: `good` },
        ];
    }
    return [
        { icon: `box`, text: t(`needs.secret.placeHere`) },
        guarded.value
            ? { icon: `globe`, text: kept.value.flatMap(({ hosts }) => hosts).join(`, `), tone: `good` }
            : { icon: `globe`, text: t(`capabilities.secretHosts.anyHost`) },
    ];
});

const save = async (): Promise<void> => {
    // A value asked for with lines (a key file, a .env) is kept exactly, trailing newline included; a single line loses
    // the whitespace a paste drags along.
    const given = props.subject.multiline === true ? value.value : value.value.trim();
    if (given.trim() === `` || busy.value) {
        return;
    }
    // Out of the field at the press: the value goes to the store and nowhere else, taken or not.
    value.value = ``;
    const id = props.need.id;
    const keepOn = device.value === undefined ? undefined : { device: device.value, mode: mode.value };
    const hosts = guarded.value ? kept.value.flatMap((site) => site.hosts) : undefined;
    const waits = lockedThere.value;
    const ended = await answer({
        tag: `save`,
        failed: t(`needs.secret.couldNotSave`),
        task: () => needs.provideSecret.mutateAsync({ id, value: given, keepOn, hosts }),
    });
    // The card folds once the need is met, so where the value is waiting is said where the reader will still see it.
    if (ended?.state === `done` && keepOn !== undefined && waits) {
        say(t(`needs.secret.waitsForUnlock`, { machine: keepOn.device }));
    }
};

// The field only collects (`collect`), and no form surrounds it here to submit: Enter in it is this card's Save. Only from
// the field itself, so Enter on its show/hide toggle still just toggles. A box with lines keeps plain Enter for its line
// breaks and saves on Ctrl+Enter (⌘+Enter), as SecretField's own does.
const onFieldEnter = (event: KeyboardEvent): void => {
    if (event.target instanceof HTMLTextAreaElement && !event.ctrlKey && !event.metaKey) {
        return;
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        event.preventDefault();
        void save();
    }
};

// A new value put in some other way (the Secrets view, a deploy), offered only for a replacement: a secret nobody had is
// seen the moment it is stored and closes its card by itself, while a second value under a name looks like the first.
const replacedElsewhere = async (): Promise<void> => {
    const id = props.need.id;
    await answer({ tag: `elsewhere`, failed: t(`needs.secret.notStoredYet`), task: () => needs.answer.mutateAsync({ id, answer: { kind: `apply` } }) });
};

// Whose page the link opens, said before it is pressed: the agent wrote the link.
const linkHost = computed(() => (props.subject.link === undefined ? undefined : new URL(props.subject.link).host));
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <span v-if="subject.replace" class="flex items-center gap-1.5 text-xs text-warning">
            <Icon name="exclamation-triangle" class="shrink-0" aria-hidden="true" />{{ t(`needs.secret.replace`) }}
        </span>

        <!-- What a good one looks like is the field's own placeholder, read where the value goes in. -->
        <SecretField
            v-model="value"
            :secret-key="subject.name"
            :placeholder="subject.hint === undefined ? undefined : capitalized(subject.hint)"
            :multiline="subject.multiline === true"
            collect
            no-hint
            @keydown.enter="onFieldEnter"
        />

        <!-- The way breaks between its stops; the (i) keeps the first line's end, under the field's own glyph. -->
        <div class="flex items-start gap-3" data-secret-way>
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
                <SecretRouteStep
                    v-slot="{ close }"
                    :icon="lockedThere ? `lock` : device === undefined ? `box` : `desktop`"
                    :text="device === undefined ? t(`needs.secret.keptHere`) : t(`needs.secret.keptOn`, { machine: device })"
                    :warning="lockedThere ? t(`capabilities.keyring.locked`) : undefined"
                    :header="t(`needs.secret.placeTitle`)"
                    :fixed="online.length === 0"
                    data-keep-on
                >
                    <ChoiceRows v-model="place" :options="places" :label="t(`needs.secret.placeTitle`)" across="never" @press="close">
                        <template #lead="{ option, on }">
                            <Icon :name="option.value === HERE ? `box` : `desktop`" class="w-4 text-base" :class="on ? `text-accent` : `text-subtle`" />
                        </template>
                    </ChoiceRows>
                </SecretRouteStep>

                <!-- The arrow goes to the next line with the stop it points at. -->
                <span v-if="device !== undefined || sites.length > 0" class="flex min-w-0 items-center gap-3">
                    <Icon name="arrow-right" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
                    <SecretRouteStep
                        v-if="device !== undefined"
                        v-slot="{ close }"
                        :icon="RULE_ICONS.ask"
                        :text="capitalized(keyringModeWords(mode))"
                        :header="t(`needs.secret.modeTitle`)"
                    >
                        <ChoiceRows v-model="mode" :options="modes" :label="t(`needs.secret.modeTitle`)" across="never" @press="close" />
                    </SecretRouteStep>
                    <SecretRouteStep
                        v-else
                        icon="globe"
                        :text="guarded ? onlyTo : t(`needs.secret.toAnyHost`)"
                        :warning="guarded ? undefined : t(`needs.secret.unasked`)"
                        :header="t(`needs.secret.reachTitle`)"
                        data-goes-to
                    >
                        <ChoiceRows v-model="reach" :options="reaches" :label="t(`needs.secret.reachTitle`)" across="never" />
                        <!-- One of several left out: it then asks first, like any other. The last one stays. -->
                        <div v-if="sites.length > 1 && reach === `only`" class="mt-2 flex flex-wrap gap-1" role="group" :aria-label="t(`capabilities.secretHosts.onlyThese`)">
                            <button
                                v-for="site of sites"
                                :key="site.label"
                                type="button"
                                :class="ui.chip({ on: !dropped.has(site.label) })"
                                :aria-pressed="!dropped.has(site.label)"
                                :aria-disabled="last(site.label) || undefined"
                                @click="toggleSite(site.label)"
                            >
                                <Icon :name="dropped.has(site.label) ? `plus` : `check`" class="text-2xs" />{{ site.label }}
                            </button>
                        </div>
                    </SecretRouteStep>
                </span>
            </div>
            <SecretAskHint class="py-1 pr-2.5" :name="subject.name" :way="way" :guarded="guarded" :used-for="subject.where" :looks-like="subject.hint" />
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>

    <!-- The no quiet and the yes last, as every card the chat asks with has them (ChatCard). -->
    <div class="chat-card-row chat-card-actions flex flex-wrap items-center justify-end gap-2">
        <a
            v-if="subject.link"
            v-tooltip.top="linkHost"
            :href="subject.link"
            target="_blank"
            rel="noopener noreferrer"
            :class="ui.textButton({}, `mr-auto`)"
        >
            {{ t(`needs.secret.getOne`) }}<Icon name="external-link" class="text-2xs" />
        </a>
        <ChatDecisionButton v-if="subject.replace" tone="quiet" :disabled="busy" @click="replacedElsewhere">{{ t(`needs.secret.alreadyReplaced`) }}</ChatDecisionButton>
        <slot name="decline" />
        <ChatDecisionButton tone="primary" icon="check" :disabled="busy || value.trim() === ``" @click="save">{{ t(`needs.secret.save`) }}</ChatDecisionButton>
    </div>
</template>
