<!-- One connection: its name, whether it works and what tells it apart, opening in place on its own settings. -->
<script setup lang="ts">
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { Button, ContextMenu, CopyButton, DisclosureRow, type IconName, Notice, type NoticeModel, StatusBadge, ui } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { type ConnectionState, detailSaidByRow, rebuildStep, signsInByHand } from "../../../../models/capabilities/connections";
import { connectedLinks } from "../../../../models/capabilities/credentialGuide";
import { type HubRowView, saveLabel } from "../../../../models/hub/connectionHub";
import { useT } from "@intentic/ui/i18n";
import ConnectionMark from "../../../../parts/capabilities/ConnectionMark.vue";
import { here, page } from "../../../../lib/routes/links";
import { slotsOf } from "../../kinds/kindSlots";
import type { ConnectionMark as Mark } from "../../model/connectionMarks";
import type { RowWork } from "../../connectionActions";
import { capitalized } from "../secrets/secretFacts";
import ConnectionLine from "./ConnectionLine.vue";

const t = useT();

const props = defineProps<{
    entry: CapabilityCatalogEntry;
    instance: CapabilitySummary;
    /** The roster's answer for a peer's connection (a computer, a browser, a phone): whether it has ever paired. */
    peer?: { readonly lastSeen?: number | undefined } | undefined;
    /** The state in the reader's words: read from the same place the Connected inventory reads it. */
    state: ConnectionState;
    /** What it is recognised by: its operating system, its brand, its browser. */
    mark: Mark;
    /** The icon of the site it is signed in to, over the mark. */
    favicon?: string | undefined;
    /** What this connection says about itself beyond its mark: a tunnel's address, a database's host. */
    facts: string;
    /** Its settings are open under it (the page's `edit`); the default slot is what they are. */
    open?: boolean;
    /** Its place in the connections hub, for a kind that travels: the computers it can be saved to, and what it says. */
    hub?: HubRowView | undefined;
    /** What is being done to it right now, over the state it was in: its settings being saved, or the row being taken away. */
    work?: RowWork | undefined;
    /** Said beside its name for a moment after it was connected or saved. */
    landed?: string | undefined;
    /** Why it is still here: its removal was refused, with the press that tries again. */
    trouble?: NoticeModel | undefined;
}>();

const emit = defineEmits<{
    "update:open": [open: boolean];
    connect: [];
    revoke: [];
    browse: [];
    login: [];
    agentLogin: [];
    rename: [];
    remove: [];
    save: [machine: string];
}>();

// A peer pairs through its kind's dialog (kindSlots.ts `pairing`): a device by running a command on it, a browser by
// pasting a code into it, a phone by scanning a code with it. One that's never checked in is waiting on that step; one
// that has is merely asleep, which a fresh pairing won't wake.
const pairing = computed(() => slotsOf(props.entry.kind).pairing);
const pairs = computed(() => pairing.value !== undefined);
// The roster's lastSeen starts over when the sandbox restarts, so a machine the daemon still holds paired (its away
// detail) counts too: its row offers Reconnect, not the first Connect.
const paired = computed(() => Boolean(props.peer?.lastSeen) || pairing.value?.stillPaired?.(props.instance) === true);
// Working as it should: the row then says nothing about its state but its dot, and asks nothing of the reader.
const healthy = computed(() => props.state.tone === `success`);
// The line under the row is amber only where it asks for something: a start on its way is told, not flagged.
const stepInk = computed(() => (props.state.busy === true ? `text-muted` : `text-warning`));

// A browser capability connects via a live login window; once signed in, the same window is how the user acts in it.
const signsIn = computed(() => signsInByHand(props.entry.kind));
const connected = computed(() => props.instance.status.state === `active`);

// An ACP agent with a loginCommand signs in interactively: the daemon starts it and the terminal panel opens on it.
const agentSignIn = computed(() => slotsOf(props.entry.kind).signsInByCommand?.(props.instance) === true);

// What the card's manifest offers to do next on the service's own site (Discord's invite), once the connection holds
// what the link is built from.
const links = computed(() => connectedLinks(props.entry, props.instance.config));

// The one step a row can't offer itself: a rebuild, done on the Sandbox screen.
const needsRebuild = computed(() => rebuildStep(props.entry.kind, props.instance));

// A code the daemon holds out to be typed elsewhere (WhatsApp's link-a-device) gets its own block, easy to find and
// copy, rather than a line inside the row. The waiting sentence shares that block, so the reader knows one is coming.
// A machine the roster knows more about than its stored status (up only through a distro) says that instead; what the
// row itself already says (offline, beside its Reconnect) is not said a second time under it.
const pendingStep = computed(
    () =>
        props.state.note ??
        (props.instance.status.state === `pending` && !needsRebuild.value && !detailSaidByRow(props.entry.kind, props.instance)
            ? props.instance.status.detail
            : undefined),
);
const pairingCode = computed(() => props.instance.status.code);

// A computer's access in the words of the form that sets it, so the row answers "what may the agent do there" closed.
const access = computed(() => pairing.value?.access?.(props.entry, props.instance));
const line = computed(() => [access.value, props.facts].filter((fact) => fact !== undefined && fact !== ``).join(` · `));

// The row's one button, only where the reader has something to do: a connection that can't be used shows the way to
// fix it; one that works shows nothing, its Reconnect moving into its open settings. A signed-in browser keeps the way
// into it, since using it is what the row is for.
const primary = computed<{ label: string; icon?: IconName; run: () => void } | undefined>(() => {
    if (props.work !== undefined) {
        return undefined;
    }
    if (pairs.value) {
        if (paired.value && healthy.value) {
            return undefined;
        }
        return {
            label: paired.value ? t(`ui.action.reconnect`) : t(`ui.action.connect`),
            run: () => emit(`connect`),
        };
    }
    if (signsIn.value) {
        return connected.value
            ? { label: t(`capabilities.capabilityInstanceRow.openBrowser`), icon: `globe`, run: () => emit(`browse`) }
            : { label: t(`capabilities.capabilityInstanceRow.logIn`), icon: `sign-in`, run: () => emit(`login`) };
    }
    if (agentSignIn.value) {
        return { label: t(`ui.action.signIn`), icon: `sign-in`, run: () => emit(`agentLogin`) };
    }
    return undefined;
});

// The open row's own verbs, after its settings, in place of the ⋯ menu: the kind's own first, then Rename and Remove.
interface Verb {
    readonly key: string;
    readonly label: string;
    readonly icon: IconName;
    readonly run: (event: Event) => void;
}
// Saving to one of several computers is a pick, kept in a menu under its one press.
const saveMenu = ref<{ show: (event: Event) => void } | undefined>();
const saveTo = computed(() => (props.hub?.busy === true ? [] : (props.hub?.saveTo ?? [])));
const saveItems = computed<MenuItem[]>(() => saveTo.value.map((machine) => ({ label: machine, command: () => emit(`save`, machine) })));
const verbs = computed<Verb[]>(() => {
    const kind: Verb[] = [];
    if (pairs.value && paired.value && healthy.value) {
        kind.push({ key: `reconnect`, label: t(`ui.action.reconnect`), icon: `refresh`, run: () => emit(`connect`) });
    }
    // Also how to re-log-in once a session expires; an identity's window points at its email provider instead.
    if (signsIn.value && connected.value) {
        kind.push({ key: `login`, label: t(`capabilities.capabilityInstanceRow.reLogIn`), icon: `sign-in`, run: () => emit(`login`) });
    }
    // Kept on the owner's computer for their other sandboxes: the one computer by name, or a pick when there are several.
    // A connection that cannot travel offers nothing, rather than a press the sandbox would refuse.
    const [only] = saveTo.value;
    if (only !== undefined) {
        kind.push({
            key: `save`,
            label: saveLabel(saveTo.value),
            icon: `desktop`,
            run: (event) => (saveTo.value.length === 1 ? emit(`save`, only) : saveMenu.value?.show(event)),
        });
    }
    // Revoke cuts the machine off without removing the capability (name and permissions stay, Connect re-pairs);
    // removing does both.
    if (pairs.value && paired.value) {
        kind.push({ key: `revoke`, label: t(`sandbox.words.revokeAccess`), icon: `sign-out`, run: () => emit(`revoke`) });
    }
    return [...kind, { key: `rename`, label: t(`ui.action.renameEllipsis`), icon: `pencil`, run: () => emit(`rename`) }];
});
</script>

<template>
    <!-- One on its way out answers nothing: a press on it would act on what is being taken down. -->
    <div :inert="work?.kind === `remove` || undefined" class="transition-opacity" :class="work?.kind === `remove` ? `opacity-60` : ``" :aria-busy="work !== undefined">
        <DisclosureRow body="drawer" lead="face" :open="open" @update:open="emit(`update:open`, $event)">
            <!-- What it is, drawn, with its state on the corner; the state's word joins the row's line only when it is not fine. -->
            <template #lead="{ mark: size }">
                <ConnectionMark
                    :mark="mark"
                    :favicon="favicon"
                    :name="instance.id"
                    :size="size"
                    :tone="state.tone"
                    :label="capitalized(work?.words ?? state.label)"
                    :busy="work !== undefined || state.busy === true"
                />
            </template>
            <template #title>
                <span class="flex min-w-0 items-center gap-2">
                    <span class="min-w-0 truncate">{{ instance.id }}</span>
                    <!-- What is happening to it now, or just did: beside the name, so the row keeps its height while it is said. -->
                    <span v-if="work" class="shrink-0 text-2xs font-normal text-muted" role="status">{{ work.words }}</span>
                    <StatusBadge v-else-if="landed" size="xs" variant="success" icon="check" :label="landed" class="ui-enter-fade shrink-0" role="status" />
                    <!-- Where the hub keeps it, quietly: saved to a computer, waiting for a yes there, or taken from one. The
                         name keeps its room; this is the one cut short. -->
                    <span v-if="hub?.note && !work" class="flex min-w-0 flex-1 items-center gap-1 text-2xs font-normal text-subtle">
                        <Icon v-if="hub.busy" name="spinner" spin class="shrink-0" /><span class="truncate" v-tooltip.overflow="hub.note">{{ hub.note }}</span>
                    </span>
                </span>
            </template>
            <!-- For a computer what the agent may do there, then what tells this connection apart. -->
            <template v-if="line || !healthy" #description>
                <ConnectionLine :state="healthy ? undefined : state" :facts="line" :settling="work !== undefined" />
            </template>
            <template v-if="links.length > 0 || primary" #control>
                <div class="flex shrink-0 items-center gap-1">
                    <a
                        v-for="link in links"
                        :key="link.url"
                        :href="link.url"
                        target="_blank"
                        rel="noreferrer"
                        :class="ui.textButton({ flush: true }, `inline-flex px-1 whitespace-nowrap`)"
                    >
                        {{ link.label }} <Icon name="external-link" />
                    </a>
                    <Button v-if="primary" :label="primary.label" size="small" tier="quiet" @click="primary.run()">
                        <template v-if="primary.icon" #icon><Icon :name="primary.icon" /></template>
                    </Button>
                </div>
            </template>

            <template #below>
                <slot />
                <!-- The row's own verbs, after the settings they would otherwise sit among: quiet, and Remove apart at the end. -->
                <div class="mt-4 flex flex-wrap items-center gap-1 border-t border-line-subtle pt-3">
                    <Button v-for="verb in verbs" :key="verb.key" :label="verb.label" size="small" tier="quiet" :disabled="work !== undefined" @click="verb.run($event)">
                        <template #icon><Icon :name="verb.icon" /></template>
                    </Button>
                    <Button
                        class="ml-auto"
                        :label="t(`ui.action.remove`)"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="work !== undefined"
                        @click="emit(`remove`)"
                    >
                        <template #icon><Icon name="trash" /></template>
                    </Button>
                    <ContextMenu ref="saveMenu" :model="saveItems" :header="saveLabel(saveTo)" :min-width="11" />
                </div>
            </template>
        </DisclosureRow>

        <!-- The step this connection still waits on, under it whether or not it is open: the pairing itself while one is
             under way, else what the daemon says is missing. Recessed against the group's surface so it reads as a step
             on the row, not a second row. -->
        <div v-if="trouble && !work" class="border-t border-line-subtle bg-canvas px-3 py-3">
            <Notice :of="trouble" />
        </div>
        <div v-else-if="$slots[`pairing`]" class="border-t border-line-subtle bg-canvas px-3 py-3">
            <slot name="pairing" />
        </div>
        <div v-else-if="!work && (pendingStep || needsRebuild)" class="flex flex-col gap-2 border-t border-line-subtle bg-canvas px-3 py-2.5">
            <!-- Connection codes use selectable, fixed-width digits. -->
            <div v-if="pairingCode" class="flex flex-wrap items-center gap-3">
                <span class="select-all font-mono text-xl font-semibold tracking-[0.3em] text-content tabular-nums">{{ pairingCode }}</span>
                <CopyButton :text="pairingCode" :label="t(`ui.action.copy`)" />
            </div>
            <!-- Shows whatever the daemon actually said: the phone's menu path, a refusal, or "waiting…" in between. -->
            <span v-if="pendingStep" class="text-xs" :class="stepInk">{{ pendingStep }}</span>
            <!-- The tail is the way out of the state it describes, so it stays visible rather than clamped into the row. -->
            <RouterLink v-if="needsRebuild" :to="here(page.sandboxSettings(`environment`))" :class="ui.textButton({ tone: `warning`, size: `xs`, inline: true })">
                {{ t(`capabilities.capabilityInstanceRow.finishSetup`, { detail: instance.status.detail ?? t(`capabilities.words.needsSandboxRebuild`) }) }}
            </RouterLink>
        </div>
    </div>
</template>
