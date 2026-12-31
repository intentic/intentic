<script setup lang="ts">
import { extensionApiVersion, satisfiesEngines } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { Button, Notice, type NoticeTone, Row, RowGroup, RowNote, StatusBadge } from "@intentic/ui";
import { computed } from "vue";
import type { ExtensionEntry } from "../../extensions/useExtensionList";
import ExtensionPlaces from "./detail/ExtensionPlaces.vue";
import ExtensionPublishing from "./detail/ExtensionPublishing.vue";
import ExtensionReach from "./detail/ExtensionReach.vue";
import { routesOf } from "./detail/extensionRoutes";
import ProfileLayout, { type ProfileFact } from "./detail/ProfileLayout.vue";
import { devLineOf, sourceWordsOf } from "./extensionDev";
import ExtensionSettingsForm from "./ExtensionSettingsForm.vue";
import ExtensionSwitch from "./ExtensionSwitch.vue";
import ExtensionUpdatePolicy from "./ExtensionUpdatePolicy.vue";
import ExtensionUpdateAlerts from "./update/ExtensionUpdateAlerts.vue";
import ExtensionUpdateOffer from "./update/ExtensionUpdateOffer.vue";
import { useT } from "@intentic/ui/i18n";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// One installed extension, opened where the Installed list stood. Its card says who it is with its switch beside the
// name, since on and off is the verb for the whole of it, then the release on offer with its own Update, then what the
// switch can't say: which build runs, how much of its reach it uses, how it updates. What is wrong runs the full width
// under that. Below, what the reader sets (settings, update policy), what it may reach, publishing, and last, removing
// it, on one side; where it shows up in the editor on the other, first on a narrow pane.

const t = useT();
// Its own answer for the next release and its publishing checks are the page's Advanced side (SandboxExtensions.vue);
// every extension follows the answer over the list until given one of its own.
const advanced = usePageAdvanced();

// `manage` is whether this reader may change it. Below maintainer the page is a record: what it is, where it shows up and
// what it may reach, with none of the switch, settings, updates or removal the daemon would refuse them.
const { entry, pending, manage } = defineProps<{ entry: ExtensionEntry; pending: boolean; manage: boolean }>();

// Each verb names the extension it acts on, so the list that owns the verbs needs no handle on which page is open.
const emit = defineEmits<{
    toggle: [extension: ExtensionSummary, enabled: boolean];
    startAgain: [extension: ExtensionSummary];
    remove: [extension: ExtensionSummary];
    devClear: [extension: ExtensionSummary];
    back: [];
}>();

const manifest = computed(() => entry.extension.manifest);
const settings = computed(() => manifest.value.contributes?.settings ?? []);
const installed = computed(() => entry.extension.source === `installed`);
const workspace = computed(() => entry.extension.source === `workspace`);

// Where it runs from when that is not its pinned copy (extensionDev.ts).
const dev = computed(() => entry.extension.dev);
const devLine = computed(() => devLineOf(entry.extension));

// The host's explanation in its own tone where it ranked one; anything it explained without ranking it is a fact.
const detailTone = computed<NoticeTone>(() => (entry.state.variant === `danger` || entry.state.variant === `warning` ? entry.state.variant : `info`));
// A registry advisory or an unhealthy update is the detail's source, and the update alerts state both in full with what
// to do about them; the plain sentence would only say it twice.
const registryAlert = computed(() => installed.value && (entry.extension.advisory !== undefined || entry.extension.health?.state === `unhealthy`));
// So is what the sandbox did about its faults, which has a notice of its own for its action.
const detailNotice = computed(() => (registryAlert.value || entry.placement?.stopped === true ? undefined : entry.detail));

// Offered only where removal means something: a baked extension has no files here to delete, and an essential one is
// the control surface for work that carries on regardless. Both refuse daemon-side too; this is what stops the button
// being an invitation to be told no.
const removable = computed(() => manage && entry.extension.source !== `builtin` && entry.extension.essential !== true);
// The one consequence worth naming beside the button, because it is the one nobody expects: connections the owner
// configured themselves go too. The dialog spells out the rest.
const removalHint = computed(() =>
    entry.dependents.length === 0
        ? t(`sandbox.extensionRow.removalHintNone`)
        : t(`sandbox.extensionRow.removalHintConnections`, { count: entry.dependents.length }, entry.dependents.length),
);

const routes = computed(() => routesOf(entry.extension));
// Whether the main column holds anything; a reader who may change nothing of an extension that reaches nothing reads
// where it shows up there instead, rather than beside an empty column.
const hasMain = computed(() => manage || routes.value.length > 0 || (workspace.value && advanced.value));

// Where its code comes from, in words, beside its id.
const sourceWords = computed(() => sourceWordsOf(entry.extension.source));

// What it may reach, and how much of that it has used once anything was observed.
const reach = computed<ProfileFact>(() => {
    const label = t(`sandbox.extensionRow.sandboxAccess`);
    const count = routes.value.length;
    if (count === 0) {
        return { id: `reach`, label, value: t(`sandbox.extensionRow.reachNone`) };
    }
    const used = routes.value.filter((route) => route.calls > 0).length;
    const value =
        entry.extension.usage === undefined
            ? t(`sandbox.extensionRow.reachDeclared`, { count }, count)
            : t(`sandbox.extensionRow.reachUsed`, { used, count }, count);
    return { id: `reach`, label, value, target: `extension-reach` };
});

// The standing answer for the next release. One on offer now is drawn in the card above the facts, so it is not said here too.
const POLICY_WORDS = {
    notify: () => t(`sandbox.extensionUpdatePolicy.notify`),
    agent: () => t(`sandbox.extensionUpdatePolicy.agentPrepared`),
    auto: () => t(`sandbox.extensionUpdatePolicy.auto`),
} as const;

const facts = computed<ProfileFact[]>(() => {
    const range = manifest.value.engines.intentic;
    return [
        {
            id: `version`,
            label: t(`sandbox.extensionRow.versionLabel`),
            value: `v${manifest.value.version}`,
            commit: installed.value ? entry.extension.commit.slice(0, 7) : undefined,
        },
        // Only where it doesn't fit: a switched-off one has no state of its own to say so before it is turned on.
        ...(satisfiesEngines(range, extensionApiVersion)
            ? []
            : [
                  {
                      id: `requires`,
                      label: t(`sandbox.extensionRow.requires`),
                      value: t(`sandbox.extensionRow.requiresApp`, { range }),
                      tone: `warning`,
                  } satisfies ProfileFact,
              ]),
        reach.value,
        ...(installed.value
            ? [
                  {
                      id: `updates`,
                      label: t(`sandbox.extensionRow.onNewRelease`),
                      value: POLICY_WORDS[entry.extension.updatePolicy?.updates ?? `notify`](),
                      target: manage && advanced.value ? `extension-updates` : undefined,
                  } satisfies ProfileFact,
              ]
            : []),
    ];
});
</script>

<template>
    <ProfileLayout
        :back="t(`sandbox.words.installed`)"
        :id="extensionIdOf(manifest)"
        :name="entry.title"
        :description="entry.description"
        :origin="sourceWords"
        :art="manifest.art"
        :logo="manifest.logo"
        :icon="manifest.icon"
        :idle="!entry.extension.enabled"
        :facts="facts"
        aside-leads
        @back="emit(`back`)"
    >
        <template v-if="entry.state.badge" #badge>
            <!-- Loud for a state that pins the extension to "Needs attention": the one thing on its page that asks for a hand. -->
            <StatusBadge :variant="entry.state.variant" :label="entry.state.label" :loud="entry.state.attention" />
        </template>
        <template v-if="manage" #actions>
            <ExtensionSwitch :extension="entry.extension" :name="entry.title" :pending="pending" @toggle="(enabled) => emit(`toggle`, entry.extension, enabled)" />
        </template>

        <!-- The release on offer: what it changes, with the Update that takes it. -->
        <template v-if="manage && installed && entry.extension.update" #hero>
            <ExtensionUpdateOffer :extension="entry.extension" />
        </template>

        <!-- What is wrong, each in its own tone; an ordinary extension has none of them. -->
        <template #alerts>
            <Notice v-if="detailNotice" :tone="detailTone" size="sm">{{ detailNotice }}</Notice>
            <Notice v-if="entry.placement" :tone="entry.placement.stopped ? `danger` : `info`" size="sm">
                {{ entry.placement.line }}
                <template v-if="manage && entry.placement.stopped" #actions>
                    <Button
                        size="small"
                        tier="accent"
                        :label="t(`sandbox.extensionRow.startAgain`)"
                        :loading="pending"
                        @click="emit(`startAgain`, entry.extension)"
                    />
                </template>
            </Notice>
            <!-- Where it runs from, and the way back; the checkout itself is never touched from here. -->
            <Notice v-if="devLine !== undefined" :tone="dev?.held === undefined ? `info` : `warning`" size="sm">
                {{ devLine }}
                <template v-if="manage" #actions>
                    <Button
                        size="small"
                        :tier="dev?.held === undefined ? `boring` : `accent`"
                        :label="t(`sandbox.extensionRow.devBackToPinned`)"
                        :disabled="pending"
                        @click="emit(`devClear`, entry.extension)"
                    >
                        <template #icon><Icon name="undo" /></template>
                    </Button>
                </template>
            </Notice>
            <ExtensionUpdateAlerts v-if="manage && installed" :extension="entry.extension" />
        </template>

        <div class="flex flex-col gap-6">
            <!-- What the reader sets, then what it may reach, then publishing, and apart and last, removing it. -->
            <RowGroup v-if="manage && settings.length > 0" id="extension-settings" :label="t(`shared.settings`)">
                <RowNote variant="block"><ExtensionSettingsForm :extension-id="entry.extension.id" :settings="settings" /></RowNote>
            </RowGroup>

            <!-- Only git-installed extensions have an update lifecycle to set a policy for. -->
            <ExtensionUpdatePolicy v-if="advanced && manage && installed" :extension="entry.extension" />

            <ExtensionReach :entry="entry" />

            <!-- The same checks against an installed one would flag somebody else's commit the owner can't change. -->
            <ExtensionPublishing v-if="advanced && workspace" :extension="entry.extension" />

            <!-- Uninstalling is not the errand this page is opened for; the dialog it raises spells out the consequences. -->
            <RowGroup v-if="removable">
                <Row icon="trash" tone="danger" :title="t(`sandbox.extensionRow.removeTitle`)" :description="removalHint">
                    <template #control>
                        <Button
                            tier="quiet"
                            size="small"
                            tone="danger"
                            :label="t(`sandbox.extensionRow.remove`)"
                            @click="emit(`remove`, entry.extension)"
                        />
                    </template>
                </Row>
            </RowGroup>

            <ExtensionPlaces v-if="!hasMain" :entry="entry" />
        </div>

        <template v-if="hasMain" #aside>
            <ExtensionPlaces :entry="entry" />
        </template>
    </ProfileLayout>
</template>
