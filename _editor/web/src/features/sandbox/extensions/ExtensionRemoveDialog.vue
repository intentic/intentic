<script setup lang="ts">
import type { ExtensionRemovalPlan, ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { useLoaded } from "@intentic/extension-api";
import { Await, Button, Modal, Notice, Section, StatusBadge } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { computed, ref, watch } from "vue";
import { facetsOf } from "../../extensions/extensionFacets";
import { removalPlan } from "../../../models/extensions/useExtensions";
import { useT } from "@intentic/ui/i18n";

// The read before an uninstall. Removing an extension is the one act that also removes things the owner configured
// themselves — connections added from its cards, with their credentials — so this dialog exists to make that visible
// BEFORE the click rather than reportable after it. The daemon's plan supplies everything the browser cannot know
// (which entries came from which card, which settings actually hold values, what is on disk); the manifest supplies
// the surfaces, which it already has on the row.

const t = useT();

const { extension, busy } = defineProps<{
    /** The row being removed, undefined while the dialog is closed. */
    extension: ExtensionSummary | undefined;
    /** What the list calls it. */
    name: string | undefined;
    /** The removal is in flight; owned by the list, which is where the call and its failure live. */
    busy: boolean;
}>();
const emit = defineEmits<{ close: []; confirm: [] }>();

const plan = ref<ExtensionRemovalPlan>();
const failure = ref<string>();

// Re-read per opening, never cached: a connection added in another tab since the last look is exactly the one this
// dialog must not omit.
watch(
    () => extension?.id,
    async (id) => {
        plan.value = undefined;
        failure.value = undefined;
        if (id === undefined) {
            return;
        }
        try {
            plan.value = await removalPlan(id);
        } catch (error) {
            failure.value = messageOr(error, t(`sandbox.extensionRemoveDialog.couldntWorkOut`));
        }
    },
    { immediate: true },
);
// The plan as the dialog draws it: read once per opening (above), so an open dialog with neither answer is the wait.
const loaded = useLoaded(() => ({ data: plan.value, error: failure.value, fetching: false, wanted: extension !== undefined }));

// What disappears from the app itself, read off the manifest the row already holds: places, not state, so it belongs
// beside the plan rather than in it.
const surfaces = computed(() =>
    extension === undefined
        ? []
        : facetsOf(extension.manifest)
              .filter((facet) => facet.surface)
              .map((facet) => facet.label),
);

// What removal does not reach at once, for the same reason the row states it before a switch-off: an agent's tools are
// rebuilt per turn and the image only at a rebuild, so "removed" is true of different things at different moments.
const deferredNote = (kind: string): string[] => {
    switch (kind) {
        case `agent`:
            return [t(`sandbox.extensionRemoveDialog.deferredAgent`)];
        case `bin`:
            return [t(`sandbox.extensionRemoveDialog.deferredBin`)];
        case `environment`:
            return [t(`sandbox.extensionRemoveDialog.deferredEnvironment`)];
        default:
            return [];
    }
};
const deferred = computed(() => Object.keys(extension?.manifest.contributes ?? {}).flatMap(deferredNote));

// Credentials are counted rather than listed per connection: the count is the consequence (you will be entering these
// again), the field names are not.
const credentials = computed(() => (plan.value?.connections ?? []).reduce((total, connection) => total + connection.secrets.length, 0));
const secretSettings = computed(() => (plan.value?.settings ?? []).filter((setting) => setting.secret).length);
// Every credential the click destroys, from both halves: a connection's fields and the extension's own secret
// settings are the same loss to whoever has to enter them again.
const credentialsLost = computed(() => credentials.value + secretSettings.value);

// Counted prose built here rather than assembled from interpolations in the template, where a line break between two
// mustaches renders as a space and puts one in front of the comma.
const settingsLine = computed(() => {
    const settings = plan.value?.settings ?? [];
    const keys = settings.map((setting) => setting.key).join(`, `);
    return { lead: t(`sandbox.extensionRemoveDialog.settingsEntered`, { count: settings.length }, settings.length), keys };
});
const secretsAside = computed(() =>
    secretSettings.value === 0
        ? undefined
        : `, ${t(`sandbox.extensionRemoveDialog.ofThemCredentials`, { count: secretSettings.value }, secretSettings.value)}`,
);
const processesLine = computed(() => {
    const processes = plan.value?.processes ?? [];
    return t(`sandbox.extensionRemoveDialog.servicesStop`, { count: processes.length, names: processes.join(`, `) }, processes.length);
});
</script>

<template>
    <Modal
        :open="extension !== undefined"
        size="md"
        :header="t(`sandbox.extensionRemoveDialog.remove`, { name })"
        @update:open="emit(`close`)"
    >
        <!-- Waits again at every opening, drawn as the last plan read, whichever extension it was for: every plan has the same
             sections, and one kept per extension would mostly belong to extensions already removed. -->
        <Await :of="loaded" imprint="sandbox.extensions.remove" :label="t(`sandbox.extensionRemoveDialog.workingOutWhatRemoving`)">
            <!-- Until it has been seen once: the plan an ordinary extension gets, its version line, then what is deleted, what stops
                 and what is left alone under their real headings, each a few short lines. -->
            <template #fallback>
                <div role="status" aria-busy="true" class="flex flex-col gap-4">
                    <span class="sr-only">{{ t(`sandbox.extensionRemoveDialog.workingOutWhatRemoving`) }}</span>
                    <span class="flex h-[1lh] items-center" aria-hidden="true"><span class="skeleton block h-3 w-56" /></span>
                    <Section
                        v-for="[label, lines] in [
                            [`alsoDeleted`, [`w-64`, `w-48`, `w-72`]],
                            [`whatStopsBeing`, [`w-56`]],
                            [`leftAlone`, [`w-40`, `w-52`]],
                        ] as const"
                        :key="label"
                        :label="t(`sandbox.extensionRemoveDialog.${label}`)"
                    >
                        <span class="flex flex-col gap-1 text-2xs" aria-hidden="true">
                            <span v-for="width in lines" :key="width" class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 max-w-full" :class="width" /></span>
                        </span>
                    </Section>
                </div>
            </template>
            <template #failed="{ error, retry }">
                <Notice :of="{ tone: `danger`, title: t(`sandbox.extensionRemoveDialog.couldntRead`), detail: error }" :retry />
            </template>
            <template #default="{ data: plan }">
                <div class="flex flex-col gap-4">
                    <!-- Refusals are shown, not hidden behind a missing button: the row hides the affordance, but a plan read
                         while an image changed underneath still has to say why. -->
                    <Notice
                        v-if="plan.blocked"
                        :of="{ tone: `warning`, title: t(`sandbox.extensionRemoveDialog.cantBeRemoved`), detail: plan.blocked }"
                    />

                    <p>
                        v{{ plan.version }} ·
                        {{
                            plan.source === `workspace`
                                ? t(`sandbox.extensionRemoveDialog.writtenInWorkspace`)
                                : plan.source === `installed`
                                  ? t(`sandbox.extensionRemoveDialog.installedRepository`)
                                  : t(`sandbox.words.builtIntoSandboxImage`)
                        }}
                    </p>

                    <!-- Nothing below this point renders for a refusal. Every line of it is written in the present tense about
                         what goes, and none of it is going anywhere: "2 connections are removed with it" under a notice saying
                         it cannot be removed is a false claim, not extra information. -->
                    <template v-if="plan.blocked === undefined">
                        <!-- The connections lead, because they are the part nobody expects: entries the owner configured
                         themselves, with credentials in them, that cannot outlive the extension supplying their card. -->
                        <Section
                            v-if="plan.connections.length > 0"
                            :label="t(`sandbox.extensionRemoveDialog.connectionsRemoved`, { count: plan.connections.length }, plan.connections.length)"
                            tone="danger"
                        >
                            <!-- Entries divided by hairlines on the dialog's ground; the danger is the label's, not a tinted box round each. -->
                            <ul class="flex flex-col divide-y divide-line-subtle">
                                <li v-for="connection in plan.connections" :key="connection.id" class="py-2 first:pt-0 last:pb-0">
                                    <div class="flex flex-wrap items-baseline gap-x-2">
                                        <span class="font-mono text-xs font-medium text-content">{{ connection.id }}</span>
                                        <StatusBadge variant="neutral" :label="connection.kind" size="xs" verbatim />
                                        <span class="text-2xs text-subtle">{{
                                            t(`sandbox.extensionRemoveDialog.added`, { entry: connection.entry })
                                        }}</span>
                                    </div>
                                    <p class="mt-0.5 text-2xs text-muted">{{ connection.effect }}.</p>
                                    <p v-if="connection.secrets.length > 0" class="mt-0.5 text-2xs text-warning">
                                        {{
                                            t(
                                                `sandbox.extensionRemoveDialog.credentialsGoWithIt`,
                                                { count: connection.secrets.length, names: connection.secrets.join(`, `) },
                                                connection.secrets.length,
                                            )
                                        }}
                                    </p>
                                </li>
                            </ul>
                        </Section>

                        <!-- Files, settings and processes: the rest of the state, compact because none of it is a surprise. -->
                        <Section
                            v-if="plan.files.length > 0 || plan.settings.length > 0 || plan.processes.length > 0"
                            :label="t(`sandbox.extensionRemoveDialog.alsoDeleted`)"
                        >
                            <!-- `pl-3 -indent-3` hangs the wrap under the text rather than under the dash; several of these lines
                             are long enough to wrap in a narrow modal. -->
                            <ul class="flex flex-col gap-1 text-2xs text-muted">
                                <li v-for="file in plan.files" :key="file.path" class="-indent-3 pl-3">
                                    — <span class="font-mono text-content">{{ file.path }}</span> · {{ file.detail }}
                                </li>
                                <li v-if="plan.settings.length > 0" class="-indent-3 pl-3">
                                    — {{ settingsLine.lead }}<span v-if="secretsAside" class="text-warning">{{ secretsAside }}</span
                                    >: {{ settingsLine.keys }}
                                </li>
                                <li v-if="plan.processes.length > 0" class="-indent-3 pl-3">— {{ processesLine }}</li>
                                <li class="-indent-3 pl-3">{{ t(`sandbox.extensionRemoveDialog.switchUpdateRecordWhat`) }}</li>
                            </ul>
                        </Section>

                        <Section v-if="surfaces.length > 0 || deferred.length > 0" :label="t(`sandbox.extensionRemoveDialog.whatStopsBeing`)">
                            <p v-if="surfaces.length > 0" class="text-2xs text-muted">{{ surfaces.join(` · `) }}.</p>
                            <ul v-if="deferred.length > 0" class="mt-1 flex flex-col gap-0.5">
                                <li v-for="note in deferred" :key="note" class="-indent-3 pl-3 text-2xs text-subtle">— {{ note }}.</li>
                            </ul>
                        </Section>

                        <!-- Automations are the quiet failure this whole dialog is for: nothing deletes them, they simply stop. -->
                        <Section
                            v-if="plan.automations.length > 0"
                            :label="t(`sandbox.extensionRemoveDialog.automationsStop`, { count: plan.automations.length }, plan.automations.length)"
                            tone="warning"
                        >
                            <p class="text-2xs text-muted">
                                {{ t(`sandbox.extensionRemoveDialog.automationsWakeOn`, { names: plan.automations.join(`, `) }) }}
                            </p>
                        </Section>

                        <Section v-if="plan.keeps.length > 0" :label="t(`sandbox.extensionRemoveDialog.leftAlone`)">
                            <ul class="flex flex-col gap-0.5">
                                <li v-for="keep in plan.keeps" :key="keep" class="-indent-3 pl-3 text-2xs text-subtle">— {{ keep }}.</li>
                            </ul>
                        </Section>

                        <p v-if="credentialsLost > 0" class="text-danger">
                            {{ t(`sandbox.extensionRemoveDialog.credentialsLost`, { count: credentialsLost }, credentialsLost) }}
                        </p>
                    </template>
                </div>
            </template>
        </Await>

        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="emit(`close`)" />
            <Button
                tier="accent"
                :label="t(`ui.action.remove`)"
                tone="danger"
                autofocus
                :disabled="plan === undefined || plan.blocked !== undefined"
                :loading="busy"
                @click="emit(`confirm`)"
            >
                <template #icon><Icon name="trash" /></template>
            </Button>
        </template>
    </Modal>
</template>
