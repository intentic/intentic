<script lang="ts">
export type ReachFacet = `folders` | `connections` | `ai` | `tools` | `extensions`;
</script>

<script setup lang="ts">
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import { DisclosureRow, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { HeldReach } from "../../../../models/sandbox/access/heldReach";
import { postureOf, toolSlots, withShelves } from "../../../../models/sandbox/access/toolShelves";
import { useExtensions } from "../../../../models/extensions/useExtensions";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import AiAccountsPicker from "../../access/ai-accounts/AiAccountsPicker.vue";
import { useAiAccountRows } from "../../access/ai-accounts/useAiAccountRows";
import FoldersField from "../../access/folders/FoldersField.vue";
import { ceilingExtensions } from "../../access/profiles/extensionCeiling";
import ExtensionReach from "../../access/profiles/ExtensionReach.vue";
import ReachPicker from "../../access/ReachPicker.vue";
import { useConnections } from "../../access/useConnections";
import FacetMarks, { type FacetMark } from "./FacetMarks.vue";
import { postureWord } from "./postureWord";
import { connectionMarks, namesPicked, providerMarks } from "./reachFacets";
import RoleTools from "./RoleTools.vue";

// WHAT A ROLE REACHES, ONE ROW PER KIND OF THING: the folders, the connections and secrets, the AI accounts, the tools
// and the extensions' tools, each saying its answer in a line and drawing it as marks, lit where the role reaches and
// faint where it does not. The rows stand the same whether anything limits the role or not, so a limit is read as what
// went dark. A row opens on the picker that answers it, where there is an access to change (`access`). Simple leaves
// out the AI accounts and the extensions while every one is reached, and asks the tools as one of three answers.

const {
    reach,
    access,
    disabled = false,
} = defineProps<{
    /** What the role reaches under everything holding it: what the rows say. */
    reach: HeldReach;
    /** The access the rows change; absent, they only say. */
    access?: AccessProfile | undefined;
    disabled?: boolean;
}>();
const emit = defineEmits<{ change: [change: Partial<AccessProfile>] }>();
const open = defineModel<ReachFacet | undefined>("open");
const t = useT();
const advanced = usePageAdvanced();

const { connections } = useConnections();
const { extensions: installed } = useExtensions();
const ai = useAiAccountRows();
const offered = computed(() => ceilingExtensions(installed.value, reach.tools?.extensions));

interface Facet {
    readonly key: ReachFacet;
    readonly icon: IconName;
    readonly title: string;
    readonly line: string;
    readonly limited: boolean;
    readonly marks: readonly FacetMark[];
}

const named = (names: string, none: string): string => (names === `` ? none : names);

const folders = computed<Facet>(() => ({
    key: `folders`,
    icon: `folder`,
    title: t(`sandbox.sandboxAccess.seeSection`),
    line:
        reach.folders === undefined
            ? t(`sandbox.roleForm.wholeWorkspace`)
            : named(reach.folders.join(`, `), t(`sandbox.sandboxAccess.noFolderPicked`)),
    limited: reach.folders !== undefined,
    marks: [],
}));
const spends = computed<Facet>(() => {
    const held = reach.credentials;
    return {
        key: `connections`,
        icon: `key`,
        title: t(`sandbox.sandboxAccess.reachSection`),
        line:
            held === undefined
                ? t(`sandbox.roleAccess.everyConnection`)
                : named([...held.capabilities, ...held.secrets].join(`, `), t(`sandbox.roleAccess.noConnection`)),
        limited: held !== undefined,
        marks: connectionMarks(connections.value, held?.capabilities),
    };
});
const aiAccounts = computed<Facet>(() => {
    const { entries, providerOf } = ai.value;
    return {
        key: `ai`,
        icon: `sparkles`,
        title: t(`sandbox.sandboxAccess.aiAccountsSection`),
        line:
            reach.aiAccounts === undefined
                ? t(`sandbox.sandboxAccess.tipAiAllTitle`)
                : named(namesPicked(entries, reach.aiAccounts), t(`sandbox.roleAccess.noAiAccount`)),
        limited: reach.aiAccounts !== undefined,
        marks: providerMarks(entries, providerOf, providerLabel, reach.aiAccounts),
    };
});

const tools = computed<Facet>(() => {
    const slots = toolSlots(reach.tools);
    const off = slots.filter((slot) => !slot.on).map((slot) => slot.word);
    const posture = postureOf(reach.tools);
    return {
        key: `tools`,
        icon: `wrench`,
        title: t(`sandbox.accessProfiles.tools`),
        line: posture === undefined ? t(`sandbox.roleAccess.toolsOff`, { names: off.join(`, `) }) : postureWord(posture),
        limited: off.length > 0,
        marks: slots.map((slot) => ({ key: slot.key, name: slot.word, on: slot.on, glyph: slot.icon })),
    };
});
const extensions = computed<Facet>(() => {
    const held = reach.tools?.extensions;
    return {
        key: `extensions`,
        icon: `extensions`,
        title: t(`sandbox.accessProfiles.extensions`),
        line:
            held === undefined
                ? t(`sandbox.roleAccess.everyExtension`)
                : named(
                      offered.value
                          .filter((entry) => held.includes(entry.id))
                          .map((entry) => entry.name)
                          .join(`, `),
                      t(`sandbox.roleAccess.noExtension`),
                  ),
        limited: held !== undefined,
        marks: offered.value.map((entry) => ({ key: entry.id, name: entry.name, on: held === undefined || held.includes(entry.id), brand: entry })),
    };
});

const shown = computed(() =>
    [folders.value, spends.value, aiAccounts.value, tools.value, extensions.value].filter(
        (facet) => advanced.value || facet.limited || (facet.key !== `ai` && facet.key !== `extensions`),
    ),
);
</script>

<template>
    <DisclosureRow
        v-for="facet in shown"
        :key="facet.key"
        :icon="facet.icon"
        :title="facet.title"
        :description="facet.line"
        :open="access !== undefined && open === facet.key"
        :disabled="access === undefined"
        body="drawer"
        :data-facet="facet.key"
        @update:open="(on: boolean) => (open = on ? facet.key : undefined)"
    >
        <template v-if="facet.marks.length > 0" #meta><FacetMarks :marks="facet.marks" /></template>
        <template v-if="access !== undefined" #below>
            <fieldset :disabled="disabled" class="m-0 min-w-0 border-0 p-0" :class="{ 'pointer-events-none': disabled }">
                <FoldersField
                    v-if="facet.key === `folders`"
                    :picked="access.areas"
                    :disabled="disabled"
                    @change="(areas) => emit(`change`, { areas })"
                />
                <ReachPicker
                    v-else-if="facet.key === `connections`"
                    :reach="access.credentials ?? `all`"
                    :disabled="disabled"
                    @change="(next) => emit(`change`, { credentials: next === `all` ? undefined : next })"
                />
                <AiAccountsPicker
                    v-else-if="facet.key === `ai`"
                    :accounts="access.aiAccounts ?? `all`"
                    :disabled="disabled"
                    @change="(next) => emit(`change`, { aiAccounts: next === `all` ? undefined : [...next] })"
                />
                <RoleTools
                    v-else-if="facet.key === `tools`"
                    :tools="access.tools"
                    :disabled="disabled"
                    @change="(next) => emit(`change`, { tools: next })"
                />
                <ExtensionReach
                    v-else
                    :extensions="access.tools?.extensions"
                    :installed="installed"
                    :disabled="disabled"
                    @change="(next) => emit(`change`, { tools: withShelves(access?.tools, { extensions: next }) })"
                />
            </fieldset>
        </template>
    </DisclosureRow>
</template>
