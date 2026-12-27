<script setup lang="ts">
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { DisclosureRow, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useExtensions } from "../../../../models/extensions/useExtensions";
import { postureOf, toolSlots, withShelves } from "../../../../models/sandbox/access/toolShelves";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import SandboxOutdatedNotice from "../../../../parts/sandbox/SandboxOutdatedNotice.vue";
import { settingHash } from "../../../../workbench/hub/hubSearch";
import AiAccountsPicker from "../ai-accounts/AiAccountsPicker.vue";
import { useAiAccountRows } from "../ai-accounts/useAiAccountRows";
import ReachPicker from "../ReachPicker.vue";
import { useConnections } from "../useConnections";
import { useRoleReach } from "../useRoleReach";
import { ACCESS_FACETS, type AccessAnswers, type AccessFacet, folderNames, withFolders } from "./accessAnswers";
import AssistantsField from "./AssistantsField.vue";
import EditPicker from "./EditPicker.vue";
import { ceilingExtensions } from "./extensionCeiling";
import ExtensionReach from "./ExtensionReach.vue";
import FacetMarks, { type FacetMark } from "./FacetMarks.vue";
import FoldersField from "./FoldersField.vue";
import { postureWord } from "./postureWord";
import { connectionMarks, namesPicked, providerMarks } from "./reachFacets";
import ToolsField from "./ToolsField.vue";

// WHAT AN ACCESS REACHES, ONE ROW PER KIND OF THING, for a person, a shared access and a role alike: each row says its
// answer in a line and draws it as marks, lit where it reaches and faint where it does not, and opens on the picker that
// changes it. Until 2026-12-27 a person's panel and the shared access form drew every picker open, one under the other,
// and only a role had the rows. Simple leaves out what is asked rarely (editing by hand, the AI accounts, the
// extensions) until it holds an answer of its own, and asks the tools as one of three.

const {
    answers,
    facets,
    readonly = false,
    disabled = false,
    person = false,
} = defineProps<{
    answers: AccessAnswers;
    /** Which rows there are; what an access answers for depends on who holds it. */
    facets: readonly AccessFacet[];
    /** The rows say, and open on nothing: an access read where it cannot be changed. */
    readonly?: boolean;
    /** A write on its way: the open picker holds still. */
    disabled?: boolean;
    /** One person's own rows, which the Review of what they asked for opens at the row answering it (sandboxNav.ts). */
    person?: boolean;
}>();
const emit = defineEmits<{ change: [change: AccessAnswers] }>();
const open = defineModel<AccessFacet | undefined>("open");
const t = useT();
const advanced = usePageAdvanced();

const route = useRoute();
watch(
    () => route.hash,
    (hash) => {
        open.value = (person ? ACCESS_FACETS.find((facet) => hash === settingHash(`access-person-${facet}`)) : undefined) ?? open.value;
    },
    { immediate: true },
);

const { connections } = useConnections();
const { extensions: installed } = useExtensions();
const ai = useAiAccountRows();
const { reach } = useRoleReach();
const chat = computed(() => answers.agents === `chat`);
// The assistants these folders hand over, each lit unless a list leaves it out.
const assistants = computed(() => reach(answers.areas).map((role) => ({ role, on: answers.assistants?.includes(role.id) !== false })));
const offered = computed(() => ceilingExtensions(installed.value, answers.tools?.extensions));
// compat(daemon<1.481.0): an older sandbox takes areas here, which this app no longer makes, and refuses a folder.
const takesFolders = computed(() => supportsRoute(`accessProfiles.hold`));

interface Facet {
    readonly icon: IconName;
    readonly title: string;
    readonly line: string;
    /** Holds an answer of its own, so Simple draws it too. */
    readonly limited: boolean;
    readonly marks?: readonly FacetMark[];
}

const named = (names: readonly string[], none: string): string => (names.length === 0 ? none : names.join(`, `));

const FACETS: Readonly<Record<AccessFacet, () => Facet>> = {
    folders: () => ({
        icon: `folder`,
        title: t(`sandbox.sandboxAccess.seeSection`),
        line:
            answers.areas === undefined
                ? t(`sandbox.roleForm.wholeWorkspace`)
                : named(folderNames(answers.areas), t(`sandbox.sandboxAccess.noFolderPicked`)),
        limited: true,
    }),
    edit: () => ({
        icon: `pencil`,
        title: t(`sandbox.sandboxAccess.editSection`),
        line:
            answers.edit === undefined
                ? t(`sandbox.sandboxAccess.editNothing`)
                : answers.edit === `all`
                  ? t(`sandbox.sandboxAccess.editEverything`)
                  : named(folderNames(answers.edit), t(`sandbox.sandboxAccess.noFolderPicked`)),
        limited: answers.edit !== undefined,
    }),
    assistants: () => ({
        icon: `comments`,
        title: t(`sandbox.accessProfiles.assistants`),
        line: named(
            assistants.value.filter(({ on }) => on).map(({ role }) => role.label ?? role.id),
            t(`sandbox.sandboxAccess.noAssistant`),
        ),
        limited: true,
        marks: assistants.value.map(({ role, on }) => ({ key: role.id, name: role.label ?? role.id, on, role })),
    }),
    connections: () => ({
        icon: `key`,
        title: t(`sandbox.sandboxAccess.reachSection`),
        line:
            answers.credentials === undefined
                ? t(`sandbox.roleAccess.everyConnection`)
                : named([...answers.credentials.capabilities, ...answers.credentials.secrets], t(`sandbox.roleAccess.noConnection`)),
        limited: true,
        marks: connectionMarks(connections.value, answers.credentials?.capabilities),
    }),
    ai: () => ({
        icon: `sparkles`,
        title: t(`sandbox.sandboxAccess.aiAccountsSection`),
        line:
            answers.aiAccounts === undefined
                ? t(`sandbox.sandboxAccess.tipAiAllTitle`)
                : namesPicked(ai.value.entries, answers.aiAccounts) || t(`sandbox.roleAccess.noAiAccount`),
        limited: answers.aiAccounts !== undefined,
        marks: providerMarks(ai.value.entries, ai.value.providerOf, providerLabel, answers.aiAccounts),
    }),
    tools: () => {
        const slots = toolSlots(answers.tools);
        const off = slots.filter((slot) => !slot.on).map((slot) => slot.word);
        const posture = postureOf(answers.tools);
        return {
            icon: `wrench`,
            title: t(`sandbox.accessProfiles.tools`),
            line: posture === undefined ? t(`sandbox.roleAccess.toolsOff`, { names: off.join(`, `) }) : postureWord(posture),
            limited: true,
            marks: slots.map((slot) => ({ key: slot.key, name: slot.word, on: slot.on, glyph: slot.icon })),
        };
    },
    extensions: () => {
        const held = answers.tools?.extensions;
        return {
            icon: `extensions`,
            title: t(`sandbox.accessProfiles.extensions`),
            line:
                held === undefined
                    ? t(`sandbox.roleAccess.everyExtension`)
                    : named(
                          offered.value.filter((entry) => held.includes(entry.id)).map((entry) => entry.name),
                          t(`sandbox.roleAccess.noExtension`),
                      ),
            limited: held !== undefined,
            marks: offered.value.map((entry) => ({ key: entry.id, name: entry.name, on: held === undefined || held.includes(entry.id), brand: entry })),
        };
    },
};
const shown = computed(() => facets.map((key) => ({ key, ...FACETS[key]() })).filter((facet) => advanced.value || facet.limited || open.value === facet.key));

const change = (next: AccessAnswers): void => emit(`change`, next);
const pickFolders = (areas: string[] | undefined): void => change(withFolders(answers, areas, new Set(reach(areas).map((role) => role.id))));
</script>

<template>
    <DisclosureRow
        v-for="facet in shown"
        :key="facet.key"
        :icon="facet.icon"
        :title="facet.title"
        :description="facet.line"
        :open="!readonly && open === facet.key"
        :disabled="readonly"
        body="drawer"
        :data-facet="facet.key"
        @update:open="(on: boolean) => (open = on ? facet.key : undefined)"
    >
        <template v-if="facet.marks !== undefined && facet.marks.length > 0" #meta><FacetMarks :marks="facet.marks" /></template>
        <template v-if="!readonly" #below>
            <SandboxOutdatedNotice
                v-if="!takesFolders && (facet.key === `folders` || facet.key === `edit`)"
                :missing="t(`sandbox.sandboxAccess.foldersOutdated`)"
            />
            <fieldset v-else :disabled="disabled" class="m-0 min-w-0 border-0 p-0" :class="{ 'pointer-events-none': disabled }">
                <FoldersField v-if="facet.key === `folders`" :picked="answers.areas" :chat="chat" :disabled="disabled" @change="pickFolders" />
                <EditPicker
                    v-else-if="facet.key === `edit`"
                    data-setting="access-person-edit"
                    :edit="answers.edit"
                    :see="answers.areas"
                    :disabled="disabled"
                    @change="(edit) => change({ edit })"
                />
                <AssistantsField
                    v-else-if="facet.key === `assistants`"
                    :picked="answers.assistants"
                    :offered="assistants.map(({ role }) => role)"
                    :disabled="disabled"
                    @change="(assistants) => change({ assistants })"
                />
                <ReachPicker
                    v-else-if="facet.key === `connections`"
                    :reach="answers.credentials"
                    :disabled="disabled"
                    @change="(credentials) => change({ credentials })"
                />
                <AiAccountsPicker
                    v-else-if="facet.key === `ai`"
                    data-setting="access-person-ai"
                    :accounts="answers.aiAccounts"
                    :disabled="disabled"
                    @change="(aiAccounts) => change({ aiAccounts })"
                />
                <ToolsField v-else-if="facet.key === `tools`" :tools="answers.tools" :disabled="disabled" @change="(tools) => change({ tools })" />
                <ExtensionReach
                    v-else
                    :extensions="answers.tools?.extensions"
                    :installed="installed"
                    :disabled="disabled"
                    @change="(extensions) => change({ tools: withShelves(answers.tools, { extensions }) })"
                />
            </fieldset>
        </template>
    </DisclosureRow>
</template>
