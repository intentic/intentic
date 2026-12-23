<!-- A capability need's own answer: the connection's form inside the card, a new credential, a setting change, or a removal.
     The form asks only for what is missing (needForm.ts): a sign-in leads and connects the card the moment it lands. -->
<script setup lang="ts">
import { type AddCapabilityInput, type CapabilityCatalogEntry, capabilityEffects, type CapabilityEffect } from "@intentic/capability-catalog";
import type { CapabilityField } from "@intentic/extension-manifest";
import type { CapabilityNeed, Need } from "@intentic/sandbox-contract/schemas/needs";
import { type NoticeModel, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, reactive, ref, watch } from "vue";
import CapabilityFieldRow from "../../parts/capabilities/CapabilityFieldRow.vue";
import { slotsOf } from "../capabilities/kinds/kindSlots";
import { guideParts, guideTokenUrl } from "../../models/capabilities/credentialGuide";
import SecretField from "../../parts/capabilities/SecretField.vue";
import { type ConnectRun, followApply } from "../../models/capabilities/connect/connectRun";
import ConnectRunSteps from "../../parts/capabilities/ConnectRunSteps.vue";
import { probeCapability, useCapabilities } from "../../models/capabilities/useCapabilities";
import { buildConfig, cleanName, fieldError, formComplete, inlineField, nameError, seedValues, shownFields, type StoredSecrets, submitAnywayWord } from "../../models/capabilities/form";
import FieldStandIn from "../capabilities/connect/FieldStandIn.vue";
import { useFieldStandIns } from "../capabilities/model/fieldStandIns";
import { catalogEntries, suggestName } from "../../models/capabilities/tiles";
import ChatDecisionButton from "../../components/ChatDecisionButton.vue";
import { useExtensions } from "../../models/extensions/useExtensions";
import { applyNow } from "./applyNow";
import NeedChangeFacts from "./NeedChangeFacts.vue";
import { useNeedAnswer } from "./needAnswer";
import { useNeeds } from "../../models/needs/useNeeds";
import { here, page } from "../../lib/routes/links";
import { connectNeed, prepareNeedSignIn } from "./capability/needConnection";
import { foldNames, inView, isSignIn } from "./needForm";

const t = useT();

const props = defineProps<{ need: Need; subject: CapabilityNeed }>();

const { capabilities, add, remove } = useCapabilities();
const { enabled, contributionOf } = useExtensions();
const needs = useNeeds();
const entry = computed<CapabilityCatalogEntry | undefined>(() =>
    catalogEntries(enabled.value, capabilities.value).find((candidate) => candidate.id === props.subject.entry),
);
const instance = computed(() => capabilities.value.find((capability) => capability.id === props.subject.instance));

// The kinds whose form alone finishes the setup (kindSlots.ts `inlineInNeed`): anything that pairs a device, signs a
// browser in or installs code goes through its own page, where those flows live, with the need's settings carried there.
const inline = computed(() => entry.value !== undefined && slotsOf(entry.value.kind).inlineInNeed === true);

// A connection's name: the site's when the entry holds one per site, else the one the Connections page would pick (a
// singleton's own id, which it has no box to change).
const suggestedName = (): string => {
    const host = props.subject.target?.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ``).replace(/[/:?#].*$/, ``) ?? ``;
    if (host !== `` && entry.value?.singleton !== true) {
        return cleanName(`${props.subject.entry}-${host.split(`.`)[0] ?? ``}`);
    }
    return entry.value === undefined ? cleanName(props.subject.entry) : suggestName(entry.value, capabilities.value);
};
const name = ref(suggestedName());
// What is actually saved: the typed name repaired (an e-mail's `@` and dots to hyphens), never refused for its characters.
const savedName = computed(() => cleanName(name.value));
const namePreview = computed(() => (savedName.value !== `` && savedName.value !== name.value.trim() ? savedName.value : undefined));
const values = reactive<Record<string, string>>(entry.value === undefined ? {} : seedValues(entry.value, undefined, props.subject.prefill ?? {}));
const fields = computed(() => (entry.value === undefined ? [] : shownFields(entry.value, values)));
const complete = computed(() => entry.value !== undefined && formComplete(entry.value, values, name.value));

// What stands in for a box, as the Connections page draws it: a sign-in, a key the sandbox makes. A new connection
// keeps nothing yet, and the card raises no alarm of its own: its Connect waits until the form is complete.
const form = {
    selected: entry,
    editing: ref(undefined),
    values,
    kept: ref<StoredSecrets>(new Set()),
    alarm: () => undefined,
    signIn: { need: props.need.id, prepare: () => prepareNeedSignIn(connection(), lead.value?.key) },
};
const standIns: ReturnType<typeof useFieldStandIns> & { forgetSignIns?: () => void } = useFieldStandIns(form);
const standInOf = (field: CapabilityField) => standIns.of(field)?.kind;
// The answers the card opened with, which decide what stays in view (needForm.ts) without a box moving while it is typed in.
const opened = { ...values };
// The sign-in the setup is, when the tile has one that applies: the card's one press.
const lead = computed(() => fields.value.find((field) => field.advanced !== true && isSignIn(standInOf(field))));
const leadKind = computed(() => (lead.value === undefined ? undefined : standInOf(lead.value)));
const leadDone = computed(() => lead.value !== undefined && (values[lead.value.key] ?? ``) !== ``);
const shownHere = computed(() => fields.value.filter((field) => inView(field, standInOf(field), opened, leadKind.value)));
const folded = computed(() => fields.value.filter((field) => !inView(field, standInOf(field), opened, leadKind.value)));
const foldLabels = computed(() => [...(entry.value?.singleton === true ? [] : [t(`needs.capability.name`)]), ...folded.value.map((field) => field.label)]);
const foldLine = computed(() => foldNames(foldLabels.value));
const foldOpen = ref(nameError(name.value) !== undefined);

// What saving it does beyond storing a credential, said before the press: a rebuild, a restart, a privilege.
const consequences = computed<string[]>(() => {
    if (entry.value === undefined) {
        return [];
    }
    const config = props.subject.mode === `change` ? { ...instance.value?.config, ...props.subject.changes } : values;
    return capabilityEffects({ kind: entry.value.kind, config }).flatMap((effect: CapabilityEffect) => {
        switch (effect.kind) {
            case `image`:
                return [t(`needs.capability.effectRebuild`)];
            case `restart`:
                return [t(`needs.capability.effectRestart`, { process: effect.process })];
            case `gpu`:
                return [t(`needs.capability.effectGpu`)];
            case `runtime`:
                return effect.level === `privileged` ? [t(`needs.capability.effectPrivileged`)] : [];
            default:
                return [];
        }
    });
});

// The answer is the need's, not this card's (needAnswer.ts): an install can take minutes, and after the accept the need
// reads `working` on the daemon, so a refused add has to outlive the card or the need stays working with nobody told
// why; and a change pressed again over one still applying is refused by the daemon.
const { busy, notice, run, meter, refused, answer } = useNeedAnswer(props.need);
// The answers the service said no to: over the same ones, saving them all the same is the reader's call.
const refusedWith = ref<string>();
const answersNow = computed(() => JSON.stringify(values));
const offersAnyway = computed(() => refused.value && refusedWith.value === answersNow.value);
// A write with no question first: a change to a connection that exists, the fleet's own token.
const writing = (id: string, adding: boolean): ConnectRun => ({ id, adding, service: props.subject.name, checks: false, step: `apply` });

// What `applyNow` reads and sends for one need.
const applyDeps = (id: string) => ({
    current: () => needs.byId(id),
    fresh: () => needs.fresh(id),
    apply: async () => {
        await needs.answer.mutateAsync({ id, answer: { kind: `apply` } });
    },
});

// The need id and form belong to the press, including while a provider has the reader in another tab.
const connection = () => {
    const id = props.need.id;
    return {
        tile: entry.value,
        name: name.value,
        values,
        title: props.subject.name,
        answer,
        accept: () => needs.answer.mutateAsync({ id, answer: { kind: `accept` } }),
        add,
        apply: () => applyNow(applyDeps(id), true),
        contribution: entry.value === undefined ? undefined : contributionOf(entry.value.kind, entry.value.id),
        ask: probeCapability,
    };
};
const connect = async (anyway = false): Promise<void> => {
    const forget = standIns.forgetSignIns;
    refusedWith.value = answersNow.value;
    if (await connectNeed({ ...connection(), anyway })) {
        forget?.();
    }
};

// Only the fold follows the displayed grant. A restored grant may still need another field filled in.
watch(
    () => leadDone.value && !complete.value,
    (missing) => {
        if (missing) {
            foldOpen.value = true;
        }
    },
    { immediate: true },
);

// A change applied the way an edit is: every stored credential kept by its marker, only the named settings moved.
const change = async (): Promise<void> => {
    const tile = entry.value;
    const connection = instance.value;
    if (tile === undefined || connection === undefined) {
        return;
    }
    const id = props.need.id;
    const answers = seedValues(tile, connection.config, props.subject.changes ?? {});
    const input = { id: connection.id, kind: tile.kind, config: buildConfig(tile, answers, new Set(connection.secrets)) };
    await answer({
        what: t(`needs.capability.applying`, { id: connection.id }),
        tag: `change`,
        progress: writing(connection.id, false),
        failed: t(`needs.capability.couldNotApply`),
        task: async (report) => {
            await add(input, followApply(report, writing(connection.id, false)));
            await applyNow(applyDeps(id));
        },
    });
};

// The fleet's Allow, in the card (FleetAllow.vue): the token is minted under the reader's own session and saved as a
// connect is. A save that did not end connected throws, so Allow takes back the token it minted.
const allowFleet = async (input: AddCapabilityInput): Promise<void> => {
    const id = props.need.id;
    const ended = await answer({
        what: t(`needs.capability.connecting`, { name: props.subject.name }),
        tag: `connect`,
        progress: writing(input.id, true),
        failed: t(`needs.capability.couldNotConnect`),
        task: async (report) => {
            await needs.answer.mutateAsync({ id, answer: { kind: `accept` } });
            await add(input, followApply(report, writing(input.id, true)));
            await applyNow(applyDeps(id), true);
        },
    });
    if (ended?.state !== `done`) {
        throw new Error(t(`needs.capability.couldNotConnect`));
    }
};

// A kind added in one press (the fleet's Allow; kindSlots.ts `needLead`), in the card, and what that press raised.
const allowNotice = ref<NoticeModel | null>(null);
const selfAdd = computed(() =>
    props.subject.mode !== `connect` || entry.value === undefined
        ? undefined
        : slotsOf(entry.value.kind).needLead?.({
              allow: allowFleet,
              notice: (raised) => {
                  allowNotice.value = raised;
              },
          }),
);

// A removal, done the way the Connections page's Remove does it; the daemon meets the need once the connection is gone.
const removeIt = async (): Promise<void> => {
    const connection = instance.value;
    if (connection === undefined) {
        return;
    }
    const id = props.need.id;
    await answer({
        what: t(`needs.capability.removing`, { id: connection.id }),
        tag: `remove`,
        failed: t(`needs.capability.couldNotRemove`),
        task: async () => {
            await remove.mutateAsync(connection.id);
            await applyNow(applyDeps(id));
        },
    });
};

// The person's word that the new credential is in; the daemon checks the connection answers before it takes it. A need
// the daemon met by itself first (the connection came up after a rebuild) is no refusal: applyNow reads it again.
const fixed = async (): Promise<void> => {
    const id = props.need.id;
    await answer({
        tag: `fixed`,
        failed: t(`needs.capability.notWorkingYet`),
        task: () => applyNow(applyDeps(id)),
    });
};

// The form draws its own refusal, over its own button.
const formShown = computed(() => props.subject.mode === `connect` && inline.value && entry.value !== undefined && selfAdd.value === undefined);
const setupAt = computed(() => here(page.capabilities(props.subject.entry, { query: { need: props.need.id } })));

// Where the credential comes from, folded: the provider's token page first, then the catalog's own steps.
const tokenUrl = computed(() => (entry.value === undefined ? undefined : guideTokenUrl(entry.value, values)));
const guideSteps = computed<readonly string[]>(() => entry.value?.guide?.steps ?? []);
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <span v-if="subject.reason" class="text-2xs text-muted">{{ subject.reason }}</span>
        <ul v-if="consequences.length > 0" class="flex flex-col gap-0.5 text-2xs text-warning">
            <li v-for="line in consequences" :key="line" class="flex items-center gap-1.5"><Icon name="exclamation-triangle" />{{ line }}</li>
        </ul>

        <!-- Added in one press: the fleet, allowed with nothing to paste. -->
        <div v-if="selfAdd" class="flex flex-col gap-2">
            <component :is="selfAdd.is" v-bind="selfAdd.props" />
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="secondary" icon="external-link" :to="setupAt">{{ t(`needs.capability.fullForm`) }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
            <!-- Where a refused save is the need's own notice, below, this one is only the mint's. -->
            <Notice v-if="allowNotice && !(selfAdd.quietUnderAnswer && notice)" :of="allowNotice" />
        </div>

        <!-- A new connection whose form finishes it, asking only for what is missing: a sign-in that is the whole setup,
             or the credential, with what the agent filled in and what rarely changes folded under More settings. -->
        <form v-else-if="subject.mode === `connect` && inline && entry" class="flex flex-col gap-3" :aria-busy="run !== undefined" @submit.prevent="connect()">
            <!-- Held while it is being connected: a box that still takes typing says the save will take it too. -->
            <fieldset :disabled="run !== undefined" class="flex min-w-0 flex-col gap-3 transition-opacity" :class="run ? `opacity-60` : ``">
                <!-- Where the credential comes from, for a card that is pasted into; a sign-in says what it opens itself. -->
                <details v-if="!lead && (tokenUrl || guideSteps.length > 0)" class="text-2xs text-muted">
                    <summary class="cursor-pointer text-xs text-link">{{ t(`needs.capability.howToGet`) }}</summary>
                    <div class="mt-1.5 flex flex-col gap-1.5">
                        <a v-if="tokenUrl" :href="tokenUrl" target="_blank" rel="noreferrer" class="inline-flex items-center gap-1 text-link hover:underline">
                            {{ entry.guide?.linkLabel ?? t(`needs.capability.createToken`) }} <Icon name="external-link" />
                        </a>
                        <ol v-if="guideSteps.length > 0" class="flex list-decimal flex-col gap-1 pl-4 leading-relaxed break-words marker:text-subtle">
                            <li v-for="(step, index) in guideSteps" :key="index">
                                <span v-for="(part, partIndex) in guideParts(step)" :key="partIndex" :class="part.literal ? `font-medium text-content` : ``">{{ part.text }}</span>
                            </li>
                        </ol>
                    </div>
                </details>
                <template v-for="field in shownHere" :key="field.key">
                    <!-- A box answered by doing rather than typing: a sign-in (the card's lead), a key the sandbox makes. -->
                    <FieldStandIn v-if="standIns.of(field)" v-bind="standIns.of(field)!" :lead="field === lead" @paste="standIns.paste()" />
                    <SecretField v-else-if="field.secret" v-model="values[field.key]" :secret-key="field.label" :multiline="field.multiline === true" collect no-hint />
                    <CapabilityFieldRow v-else :field="field" :values="values" :inline="inlineField(field)" :alarm="values[field.key] ? fieldError(field, values[field.key]) : undefined" />
                </template>
                <details v-if="foldLabels.length > 0" :open="foldOpen" @toggle="foldOpen = ($event.target as HTMLDetailsElement).open">
                    <summary class="cursor-pointer text-xs text-muted">
                        <span class="text-content">{{ t(`needs.capability.moreSettings`) }}</span>
                        <span v-if="!foldOpen" class="text-subtle"> · {{ foldLine.more > 0 ? t(`needs.capability.foldMore`, { names: foldLine.named, count: foldLine.more }) : foldLine.named }}</span>
                    </summary>
                    <div class="mt-2 flex flex-col gap-3">
                        <!-- A singleton has no name to choose: its one connection is the entry itself. -->
                        <label v-if="entry.singleton !== true" class="ui-field">
                            <span class="ui-field-label">{{ t(`needs.capability.name`) }}</span>
                            <input v-model="name" :class="ui.input('w-full font-mono')" autocapitalize="off" spellcheck="false" />
                            <span v-if="nameError(name)" class="text-2xs text-warning">{{ nameError(name) }}</span>
                            <span v-else-if="namePreview" class="text-2xs text-muted">
                                {{ t(`capabilities.capabilities.saved`) }} <span class="font-mono text-content">{{ namePreview }}</span>
                            </span>
                        </label>
                        <template v-for="field in folded" :key="field.key">
                            <FieldStandIn v-if="standIns.of(field)" v-bind="standIns.of(field)!" @paste="standIns.paste()" />
                            <SecretField v-else-if="field.secret" v-model="values[field.key]" :secret-key="field.label" :multiline="field.multiline === true" collect no-hint />
                            <CapabilityFieldRow v-else :field="field" :values="values" :inline="inlineField(field)" :alarm="values[field.key] ? fieldError(field, values[field.key]) : undefined" />
                        </template>
                        <div>
                            <ChatDecisionButton tone="quiet" icon="external-link" :to="setupAt">{{ t(`needs.capability.fullForm`) }}</ChatDecisionButton>
                        </div>
                    </div>
                </details>
            </fieldset>
            <!-- Why it did not go through, right over the press that can go again. -->
            <Notice v-if="notice && !run" :of="notice" />
            <ConnectRunSteps v-if="run" :run="run" :meter="meter" />
            <div v-else class="flex flex-wrap items-center gap-2">
                <!-- Under a sign-in, the press comes only once it landed: the retry of a connect that did not go through. -->
                <ChatDecisionButton v-if="!lead || leadDone" tone="primary" icon="bolt" type="submit" :disabled="!complete || busy">{{
                    t(`needs.capability.connect`, { name: subject.name })
                }}</ChatDecisionButton>
                <ChatDecisionButton v-if="offersAnyway" tone="secondary" :disabled="busy" @click="connect(true)">{{ submitAnywayWord(false) }}</ChatDecisionButton>
                <ChatDecisionButton v-if="foldLabels.length === 0" tone="secondary" icon="external-link" :to="setupAt">{{ t(`needs.capability.fullForm`) }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </form>

        <!-- One whose setup lives on its page (a device to pair, a browser to sign in): carried there with the need. -->
        <div v-else-if="subject.mode === `connect`" class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-content/85">{{ t(`needs.capability.setUpOnPage`) }}</span>
            <ChatDecisionButton tone="primary" icon="bolt" :to="setupAt">{{ t(`needs.capability.setUp`, { name: subject.name }) }}</ChatDecisionButton>
            <slot name="decline" />
        </div>

        <!-- A connection that is not working: only the credential, in place, when it has one; one with none (Docker
             waiting on its rebuild) has nothing to paste, and closes by itself once it comes up. -->
        <div v-else-if="subject.mode === `reconnect` && instance" class="flex flex-col gap-2">
            <span class="text-xs text-content/85">{{
                instance.secrets.length > 0 ? t(`needs.capability.newCredential`, { id: instance.id }) : t(`needs.capability.notUpYet`, { id: instance.id })
            }}</span>
            <SecretField v-if="instance.secrets.length > 0" :secret-key="instance.secrets[0] ?? ``" :capability-id="instance.id" no-hint @saved="fixed" />
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="secondary" icon="check" :disabled="busy" @click="fixed">{{ t(`needs.capability.itWorks`) }}</ChatDecisionButton>
                <ChatDecisionButton tone="secondary" icon="external-link" :to="here(page.capabilities(subject.entry, { query: { edit: instance.id } }))">{{
                    t(`needs.capability.editConnection`)
                }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </div>

        <!-- A setting on a connected one: each change as it would land, applied in one press. -->
        <div v-else-if="subject.mode === `change` && instance" class="flex flex-col gap-2">
            <div class="flex flex-col gap-1 text-xs">
                <NeedChangeFacts :subject="subject" :current="instance.config" />
            </div>
            <ConnectRunSteps v-if="run" :run="run" :meter="meter" />
            <div v-else class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="change">{{ t(`needs.capability.apply`) }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </div>

        <!-- A connection to take away: what goes with it, removed in one press. -->
        <div v-else-if="subject.mode === `remove` && instance" class="flex flex-col gap-2">
            <span class="text-xs text-content/85">{{ t(`needs.capability.removeWhat`, { id: instance.id, name: subject.name }) }}</span>
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="primary" icon="trash" :disabled="busy" @click="removeIt">{{ t(`needs.capability.remove`, { id: instance.id }) }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </div>

        <Notice v-if="notice && !formShown" :of="notice" />
    </div>
</template>
