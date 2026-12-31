<script setup lang="ts">
import { extensionIdOf, extensionTitleOf } from "@intentic/extension-manifest";
import type { ExtensionSummary, PendingWorkspaceExtension } from "@intentic/sandbox-contract/schemas/extension-updates";
import { Await, Button, type NoticeModel, Section, ui } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { inTrouble } from "../../extensions/extensionsOwed";
import { type ExtensionEntry, useExtensionList } from "../../extensions/useExtensionList";
import { reloadExtensions } from "../../../extension-host/useExtensionHost";
import { dismissOperation, useOperations } from "../../../workbench/operations/operations";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import ClaudePlugins from "./ClaudePlugins.vue";
import ExtensionsInstalledOutline from "./ExtensionsInstalledOutline.vue";
import ExtensionDetail from "./ExtensionDetail.vue";
import ExtensionRemoveDialog from "./ExtensionRemoveDialog.vue";
import ExtensionUpdatesLine from "./ExtensionUpdatesLine.vue";
import { extensionBusy, ROWS } from "./extensionWork";
import BuiltInExtensions from "./installed/BuiltInExtensions.vue";
import { pluginTiles } from "./installed/claudePlugins";
import ExtensionGrid from "./installed/ExtensionGrid.vue";
import ExtensionsOwed from "./installed/ExtensionsOwed.vue";
import { useT } from "@intentic/ui/i18n";

// Every extension this sandbox has, the half of the Extensions section answering 'what do I have and is it working'
// (Browse is the other half). Ordered by whose business it is: what waits for a person, what somebody added, and, folded
// to a line, what the sandbox comes with (BuiltInExtensions). Drawn as Browse draws the registry, so the section reads
// as one catalog: tiles in the catalog grid under section labels, each opening its own page in the list's place
// (ExtensionDetail) and keeping its switch. A search answers with one flat list instead, since whoever types a name
// knows it and does not care which group it is in.

const t = useT();
// The Claude plugins installed here, a type of extension listed with the rest (ClaudePlugins.vue).
const { capabilities } = useCapabilities();

const { query, open, manage } = defineProps<{
    /** The section's search text: matches what an extension is called, what it does, its id and everything it adds. */
    query: string;
    /** The id of the extension whose page is open in the list's place. */
    open: string | undefined;
    /** Whether this reader may change what is installed; below maintainer the list is read, with nothing to press. */
    manage: boolean;
    /** Whether Browse is offered to this reader, which an empty list points at. */
    browsable: boolean;
}>();
const emit = defineEmits<{
    /** The list's own read failing, raised so the section keeps one notice region above the instrument. */
    notice: [NoticeModel | undefined];
    /** How many the search found here, which the section adds to what Browse found before it says nothing matches. */
    matched: [number];
    /** The reader has added nothing and is asking where extensions come from: switch to Browse. */
    browse: [];
    /** Whether an extension's page stands where the list was, so the section can put away the list's own instrument. */
    detail: [open: boolean];
}>();

const { entries, invalid, pending: waiting, unlisted, setEnabled, startAgain, approve, remove, clearDev, loaded, error } = useExtensionList();
// The list query's own message, in the words of the view that asked for it.
watch(
    () => error.value,
    (failure) =>
        emit(
            `notice`,
            failure === undefined
                ? undefined
                : { tone: `danger`, title: t(`sandbox.extensionsInstalled.couldntListSandboxsExtensions`), detail: failure },
        ),
    { immediate: true },
);

// The open extension rides the URL (`?ext=<id>`, read by the section) beside the `view` tab, so a reload, a pasted link
// or the browser's Back lands on the same page; both opening and the way back push, as Capabilities' tiles do
// (capabilityRoute.ts). Opening names the tab too, since a search shows this list from Browse as well. An id the list
// doesn't hold yet leaves the list showing until it does: a just-created extension, or one just installed from Browse,
// opens by itself once its row arrives.
const route = useRoute();
const router = useRouter();
const opened = computed(() => entries.value.find((entry) => entry.extension.id === open));
const openExtension = (entry: ExtensionEntry): void => {
    void router.push({ query: { ...route.query, view: `installed`, ext: entry.extension.id } });
};
const closeExtension = (): void => {
    void router.push({ query: { ...route.query, ext: undefined } });
};
watch(
    () => opened.value !== undefined,
    (standing) => emit(`detail`, standing),
    { immediate: true },
);

const needle = computed(() => query.trim().toLowerCase());
const searching = computed(() => needle.value !== ``);
const found = (...words: readonly (string | undefined)[]): boolean =>
    needle.value === `` || words.some((word) => word?.toLowerCase().includes(needle.value) === true);

const matches = computed(() => entries.value.filter((entry) => found(entry.search)));
const plugins = computed(() => pluginTiles(capabilities.value, query));
// What waits for a person, whoever added it: a broken extension shouldn't hide under the heading you'd look for it on a
// good day, nor behind the fold.
const troubled = computed(() => matches.value.filter(inTrouble));
const unapproved = computed(() =>
    waiting.value.filter(({ id, manifest }) => found(id, extensionTitleOf(manifest), manifest.description)),
);
const unreadable = computed(() => invalid.value.filter((entry) => found(entry.dir, entry.error)));
const strays = computed(() => unlisted.value.filter((status) => found(status.extensionId)));
const owed = computed(() => troubled.value.length + unapproved.value.length + unreadable.value.length + strays.value.length);
// A group that IS a state heads itself in that state's ink: danger once anything in it failed, else a warning.
const owedTone = computed(() =>
    unreadable.value.length > 0 || troubled.value.some((entry) => entry.state.variant === `danger`) ? `danger` : `warning`,
);

const healthy = computed(() => matches.value.filter((entry) => !inTrouble(entry)));
const added = computed(() => healthy.value.filter((entry) => entry.extension.source !== `builtin`));
const builtIn = computed(() => healthy.value.filter((entry) => entry.extension.source === `builtin`));
// Only an install from a registry has updates to take; without one the line would answer a question nobody has.
const fromRegistry = computed(() => added.value.some((entry) => entry.extension.source === `installed`));
// Nobody added anything yet, whatever state it is in: the moment to answer where extensions come from.
const bare = computed(
    () => owed.value === 0 && plugins.value.length === 0 && entries.value.every((entry) => entry.extension.source === `builtin`),
);

watch(
    () => matches.value.length + plugins.value.length + unapproved.value.length + unreadable.value.length + strays.value.length,
    (count) => emit(`matched`, count),
    { immediate: true },
);

// The row verbs, kept in the operations ledger under the extension's id (extensionWork.ts) rather than here: switching to
// Browse unmounts this list while the daemon stops, starts or removes what the press asked, and the section's notice
// region (SandboxExtensions) reads how each ended from the ledger. Each answers its own sentence, which is also its
// receipt when it ends with the section closed, or nothing where the tile says it by itself (the switch, which then
// raises none). A press puts the earlier answers away, as the one notice region it speaks in always did.
const rows = useOperations<NoticeModel | undefined>(ROWS);
const verb = async (id: string, what: string, failed: string, task: () => Promise<NoticeModel | undefined>, quiet = false) => {
    for (const operation of rows.all.value) {
        dismissOperation(operation.key);
    }
    return rows.run(id, { what, failed, task, done: (said) => said?.title, quiet });
};

// What the list calls it, for a sentence about it.
const nameOf = (extension: ExtensionSummary): string =>
    entries.value.find((entry) => entry.extension.id === extension.id)?.title ?? extensionTitleOf(extension.manifest);

// The daemon has already stopped or started the processes; reloadExtensions activates or retires the row here, without
// a page reload.
const flip = (entry: ExtensionEntry, enabled: boolean): void => void toggle(entry.extension, enabled);
const toggle = async (extension: ExtensionSummary, enabled: boolean): Promise<void> => {
    if (extensionBusy(extension.id, extensionIdOf(extension.manifest))) {
        return;
    }
    const manifest = nameOf(extension);
    await verb(
        extension.id,
        enabled ? t(`sandbox.extensionsInstalled.enabling`, { manifest }) : t(`sandbox.extensionsInstalled.disabling`, { manifest }),
        enabled ? t(`sandbox.extensionsInstalled.couldNotEnable`, { manifest }) : t(`sandbox.extensionsInstalled.couldNotDisable`, { manifest }),
        async () => {
            await setEnabled(extension.id, enabled);
            await reloadExtensions();
            return undefined;
        },
        true,
    );
};

// One the sandbox stopped for failing, told to try again; the tile says how that went by what it says next.
const start = async (extension: ExtensionSummary): Promise<void> => {
    if (extensionBusy(extension.id, extensionIdOf(extension.manifest))) {
        return;
    }
    const manifest = nameOf(extension);
    await verb(
        extension.id,
        t(`sandbox.extensionsInstalled.startingAgain`, { manifest }),
        t(`sandbox.extensionsInstalled.couldntStartAgain`, { manifest }),
        async () => {
            await startAgain(extension.id);
            return undefined;
        },
        true,
    );
};

// Back from a source checkout to the pinned copy: the daemon moves its processes and backend, the reload swaps the bundle
// this browser runs. Said afterwards, since the row's dev line simply disappears.
const leaveDev = async (extension: ExtensionSummary): Promise<void> => {
    if (extensionBusy(extension.id, extensionIdOf(extension.manifest))) {
        return;
    }
    const manifest = nameOf(extension);
    await verb(
        extension.id,
        t(`sandbox.extensionsInstalled.leavingDev`, { manifest }),
        t(`sandbox.extensionsInstalled.couldntLeaveDev`, { manifest }),
        async () => {
            await clearDev(extension.id);
            await reloadExtensions();
            return { tone: `info`, title: t(`sandbox.extensionsInstalled.backToPinned`, { manifest }) };
        },
    );
};

// The yes a workspace extension waits for, given for the powers on screen; the daemon starts what it runs, and the reload
// loads its UI here. The button spins on the ledger, so a list drawn again mid-approval still shows it under way.
const approveExtension = async (extension: PendingWorkspaceExtension): Promise<void> => {
    if (extensionBusy(extension.id)) {
        return;
    }
    const manifest = extensionTitleOf(extension.manifest);
    await verb(
        extension.id,
        t(`sandbox.extensionsInstalled.approving`, { manifest }),
        t(`sandbox.extensionsInstalled.couldntApprove`, { manifest }),
        async () => {
            await approve(extension.id, extension.digest);
            await reloadExtensions();
            return { tone: `info`, title: t(`sandbox.extensionsInstalled.approvedNow`, { manifest }) };
        },
    );
};

// Removal lives in the ledger rather than on the row: the row is torn down by the refetch that removal causes, so a
// component that unmounts mid-call is the wrong place to hold the call's outcome. The dialog stays up until it lands.
const removing = ref<ExtensionSummary | undefined>(undefined);
const removingNow = computed(() => removing.value !== undefined && rows.at(removing.value.id)?.state === `running`);
const confirmRemove = async (): Promise<void> => {
    const extension = removing.value;
    if (extension === undefined || extensionBusy(extension.id, extensionIdOf(extension.manifest))) {
        return;
    }
    const manifest = nameOf(extension);
    const ended = await verb(
        extension.id,
        t(`sandbox.extensionsInstalled.removing`, { manifest }),
        t(`sandbox.extensionsInstalled.couldNotRemove`, { manifest }),
        async () => {
            const removed = await remove(extension.id);
            // Retires its views and commands in this browser without a page reload, the same reconcile the switch performs.
            await reloadExtensions();
            // Said plainly and afterwards: the dialog stated the plan, this states what the plan turned out to be. A
            // pending rebuild is a warning rather than a note, since until it runs the image still carries what it baked.
            const said = [
                ...(removed.connections.length === 0
                    ? []
                    : [
                          t(
                              `sandbox.extensionsInstalled.connectionsWent`,
                              { count: removed.connections.length, names: removed.connections.join(`, `) },
                              removed.connections.length,
                          ),
                      ]),
                ...(removed.rebuildNeeded === true ? [t(`sandbox.extensionsInstalled.imageStillHas`)] : []),
            ];
            return {
                tone: removed.rebuildNeeded === true ? `warning` : `info`,
                title: t(`sandbox.extensionsInstalled.removed`, { manifest }),
                ...(said.length === 0 ? {} : { detail: said.join(` `) }),
            };
        },
    );
    if (ended?.state === `done` && removing.value?.id === extension.id) {
        removing.value = undefined;
        // Its page goes with it: back to the list, where the receipt is said.
        if (open === extension.id) {
            closeExtension();
        }
    }
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- A picked extension takes the list's place, as a picked listing does in Browse. -->
        <ExtensionDetail
            v-if="opened"
            :key="opened.extension.id"
            :entry="opened"
            :pending="extensionBusy(opened.extension.id, extensionIdOf(opened.extension.manifest))"
            :manage="manage"
            @toggle="toggle"
            @start-again="start"
            @remove="(extension) => (removing = extension)"
            @dev-clear="leaveDev"
            @back="closeExtension"
        />
        <!-- Nothing is drawn while the read is out, so the wait takes the list's own shape instead of a sentence: the list as
             it last looked in this sandbox, or until then its outline. A failed read says so in the section's notice
             region (`notice`), so nothing is drawn here for it. -->
        <Await v-else :of="loaded" imprint="sandbox.extensions.installed" :label="t(`sandbox.extensionsInstalled.readingSandboxsExtensions`)">
            <template #fallback><ExtensionsInstalledOutline /></template>
            <template #failed />
            <div class="flex flex-col gap-6">
                <ExtensionsOwed
                    v-if="owed > 0"
                    :waiting="unapproved"
                    :invalid="unreadable"
                    :unlisted="strays"
                    :troubled="troubled"
                    :tone="owedTone"
                    :manage="manage"
                    @approve="approveExtension"
                    @toggle="flip"
                    @start-again="(entry) => start(entry.extension)"
                    @open="openExtension"
                />

                <template v-if="searching">
                    <Section v-if="healthy.length > 0" :label="t(`sandbox.words.installed`)">
                        <ExtensionGrid :entries="healthy" :manage="manage" @toggle="flip" @open="openExtension" />
                    </Section>
                    <ClaudePlugins :query="query" :capabilities="capabilities" />
                </template>
                <template v-else>
                    <Section v-if="added.length > 0 || bare" :label="t(`sandbox.extensionsInstalled.addedByYou`)">
                        <template v-if="fromRegistry" #actions><ExtensionUpdatesLine :manage="manage" /></template>
                        <ExtensionGrid v-if="added.length > 0" :entries="added" :manage="manage" @toggle="flip" @open="openExtension" />
                        <!-- An empty list is the moment to answer 'where do extensions come from'. -->
                        <div v-else :class="ui.emptyState(`flex flex-col items-center gap-2 py-6`)">
                            <span>{{ t(`sandbox.extensionsInstalled.nothingInstalled`) }}</span>
                            <Button v-if="browsable" tier="boring" size="small" :label="t(`ui.action.browse`)" @click="emit(`browse`)" />
                        </div>
                    </Section>
                    <!-- A type of extension with no switch (ClaudePlugins.vue). -->
                    <ClaudePlugins :query="query" :capabilities="capabilities" />
                    <BuiltInExtensions :entries="builtIn" :manage="manage" :alone="bare" @toggle="flip" @open="openExtension" />
                </template>
            </div>
        </Await>

        <!-- Removal takes state the owner configured themselves, so it is never one click: the dialog reads the plan
             first and names every connection, credential and file that goes with it. -->
        <ExtensionRemoveDialog
            :extension="removing"
            :name="removing === undefined ? undefined : nameOf(removing)"
            :busy="removingNow"
            @close="removing = undefined"
            @confirm="void confirmRemove()"
        />
    </div>
</template>
