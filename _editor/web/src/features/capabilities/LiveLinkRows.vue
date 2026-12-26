<script setup lang="ts" generic="K extends LinkKind">
import type { VpnLink } from "@intentic/sandbox-contract/schemas/vpn";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    Button,
    DisclosureRow,
    formatElapsed,
    type IconName,
    Notice,
    type NoticeModel,
    RowGroup,
    RowNote,
    StatusBadge,
    type StatusVariant,
    ui,
} from "@intentic/ui";
import { messageOr, noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useOperations } from "../../workbench/operations/operations";
import { here, page } from "../../lib/routes/links";
import type { RowWork } from "./connectionActions";
import { type LinkKind, type LinkOf, useLiveLinks } from "../../models/sandbox/devices/useLiveLinks";

// Rows come from the capability list, not the live read, which can lag or fail on its own: a row exists before its link.

const t = useT();

const props = defineProps<{
    kind: K;
    /** This card's capabilities of that kind: what exists, and what each is called. */
    instances: readonly CapabilitySummary[];
    /** The one whose settings are open under it (the page's `edit`); the `settings` slot is what they are. */
    openId?: string | undefined;
    /** What the page is doing to one now, what just landed on it, and why one it was asked to remove is still here. */
    workOf?: (id: string) => RowWork | undefined;
    landedOn?: (id: string) => string | undefined;
    troubleOf?: (id: string) => NoticeModel | undefined;
}>();

const emit = defineEmits<{ toggle: [id: string, open: boolean]; rename: [id: string]; remove: [id: string] }>();

interface KindSpec<L> {
    readonly group: () => string;
    readonly listFailed: () => string;
    readonly failed: () => string;
    readonly open: () => string;
    readonly close: () => string;
    // Present tense, for the hub row while the link moves and the receipt if it ends with nobody on this card.
    readonly opening: (name: string) => string;
    readonly closing: (name: string) => string;
    readonly autoNote: () => string;
    // Whether the link is up or on its way, which offers close rather than open.
    readonly up: (link: L) => boolean;
    readonly auto: (link: L) => boolean;
    // A live state that breaks a promise the card makes; outranks every other note.
    readonly drifted: (link: L) => boolean;
    readonly variant: (link: L) => StatusVariant;
    readonly icon: (link: L | undefined) => IconName;
    // Live facts lead over stored ones: an open link starts with where it is, a resting one with what it would open.
    readonly facts: (instance: CapabilitySummary, link: L | undefined) => (string | undefined)[];
    readonly caption: (links: readonly L[]) => string | undefined;
    // A gateway that can ask for a one-time code in its failure.
    readonly otp: boolean;
}

// "14m" / "3h 20m" / "2d 4h": a duration, not an age, so no "ago"; counted in whole minutes, since a link's row does
// not tick and a seconds figure would be stale the moment it drew.
const uptime = (since: number | undefined): string | undefined =>
    since === undefined ? undefined : formatElapsed(Math.floor((Date.now() - since) / 60_000) * 60);

// Config is an open record, not a typed link config, so each value is read defensively.
const text = (instance: CapabilitySummary, key: string): string | undefined => {
    const value = instance.config[key];
    return typeof value === `string` && value !== `` ? value : undefined;
};

const PROVIDER_LABEL: Record<VpnLink[`provider`], string> = { wireguard: `WireGuard`, fortinet: `FortiGate SSL-VPN`, ipsec: `IPsec`, tailscale: `Tailscale` };

const access = (writable: boolean): string => (writable ? t(`common.netdiskMounts.readWrite`) : t(`common.netdiskMounts.readOnly`));

const SPECS: { readonly [P in LinkKind]: KindSpec<LinkOf[P]> } = {
    vpn: {
        group: () => t(`shared.connections`),
        listFailed: () => t(`common.vpnConnections.couldntReadWhatTunnels`),
        failed: () => t(`common.vpnConnections.actionFailed`),
        open: () => t(`ui.action.connect`),
        close: () => t(`ui.action.disconnect`),
        opening: (name) => t(`common.vpnConnections.connecting`, { name }),
        closing: (name) => t(`common.vpnConnections.disconnecting`, { name }),
        autoNote: () => t(`common.vpnConnections.connectsAutomaticallyAfterSandbox`),
        up: (link) => link.state === `connected` || link.state === `connecting`,
        auto: (link) => link.autoConnect,
        drifted: () => false,
        variant: (link) =>
            link.state === `connected` ? `success` : link.state === `failed` ? `danger` : link.state === `connecting` ? `info` : `neutral`,
        icon: (link) => (link?.state === `connected` ? `vpn` : `globe`),
        facts: (instance, link) => {
            const provider = link?.provider ?? text(instance, `provider`);
            return [
                ...(link === undefined
                    ? []
                    : [
                          link.address,
                          // Full-tunnel is named, since 0.0.0.0/0 is the most consequential thing a VPN can do here.
                          link.routes.includes(`0.0.0.0/0`) ? t(`capabilities.words.allTraffic`) : link.routes.length > 0 ? link.routes.join(`, `) : undefined,
                          link.interface,
                          uptime(link.since),
                      ]),
                provider !== undefined && provider in PROVIDER_LABEL ? PROVIDER_LABEL[provider as VpnLink[`provider`]] : provider,
                link?.gateway ?? text(instance, `gateway`),
            ];
        },
        caption: (links) =>
            links.some((link) => link.state === `connected`)
                ? t(`common.vpnConnections.routesCaption`)
                : undefined,
        otp: true,
    },
    netdisk: {
        group: () => t(`common.netdiskMounts.disks`),
        listFailed: () => t(`common.netdiskMounts.couldntReadWhatDisks`),
        failed: () => t(`common.netdiskMounts.actionFailed`),
        open: () => t(`common.netdiskMounts.mount`),
        close: () => t(`common.netdiskMounts.unmount`),
        opening: (name) => t(`common.netdiskMounts.mounting`, { name }),
        closing: (name) => t(`common.netdiskMounts.unmounting`, { name }),
        autoNote: () => t(`common.netdiskMounts.mountsAutomaticallyAfterSandbox`),
        up: (link) => link.state === `mounted`,
        auto: (link) => link.autoMount,
        drifted: (link) => link.state === `mounted` && link.writable === true && link.access === `read`,
        variant: (link) => (link.state === `mounted` ? `success` : `neutral`),
        icon: (link) => (link?.state === `mounted` ? `network-drive` : `database`),
        facts: (instance, link) => {
            const server = text(instance, `server`);
            return [
                ...(link?.state === `mounted`
                    ? [link.mountPoint, access(link.writable === true), uptime(link.since)]
                    : [access(link === undefined ? text(instance, `access`) === `readwrite` : link.access === `readwrite`)]),
                link?.target ?? (server === undefined ? undefined : `//${server}/${text(instance, `share`) ?? ``}`),
            ];
        },
        caption: (links) =>
            links.some((link) => link.state === `mounted` && link.writable === true) ? t(`common.netdiskMounts.agentCanWriteCaption`) : undefined,
        otp: false,
    },
};

const spec = computed(() => SPECS[props.kind]);
const { links, open, close, error: listError } = useLiveLinks(props.kind);
// The list query reports a bare message; this card knows what the user came to see.
const listNotice = computed<NoticeModel | undefined>(() =>
    listError.value === undefined ? undefined : { tone: `danger`, title: spec.value.listFailed(), detail: listError.value },
);

// THE DIAL IS THE LINK'S, NOT THIS CARD'S. A tunnel can take tens of seconds to come up, and its refusal is where the
// gateway asks for a one-time code, so each link's run, its last progress line and the client's own failure text live in
// the operations ledger under its id: a reader who leaves mid-dial comes back to it still dialling, or to the refusal
// with the code field one press away. One failing link never blanks another's row.
const ops = useOperations<void, LinkFailure>(() => `capabilities/${props.kind}/links`);

// The client's text verbatim for the row, and the app's sentence over it for a receipt raised elsewhere.
interface LinkFailure {
    readonly notice: NoticeModel;
    readonly said: string;
}
// Worded at the press: the run outlives this card.
const refusal = (failed: string) => (caught: unknown): LinkFailure => ({ notice: noticeFrom(caught, failed), said: messageOr(caught, failed) });
const busy = (id: string): boolean => ops.at(id)?.state === `running`;
// The line the client is on, while it is on one.
const progressOf = (id: string): string | undefined => {
    const operation = ops.at(id);
    return operation?.state === `running` ? operation.progress : undefined;
};
const failureOf = (id: string): string | undefined => ops.at(id)?.failure?.said;
// A progress line carrying a link (a tailnet's sign-in, which the dial then waits on) offers it as one to open.
interface ProgressPart {
    readonly text: string;
    readonly url: boolean;
}
const progressParts = (line: string): ProgressPart[] =>
    line
        .split(/(https?:\/\/[^\s)]+)/u)
        .filter((piece) => piece !== ``)
        .map((piece) => ({ text: piece, url: /^https?:\/\//u.test(piece) }));
// Which tunnel's code field is open, and its value; never stored, it goes straight into the dial.
const otpFor = ref<string>();
const otp = ref(``);

interface LinkRow {
    readonly id: string;
    /** ONE truncated line, the whole value one hover away. */
    readonly facts: string;
    /** The one thing worth a second line under this row: rebuild whenever true, auto only while resting. */
    readonly note: `rebuild` | `drifted` | `auto` | undefined;
    /** Undefined until the live read answers for this one. */
    readonly link: LinkOf[K] | undefined;
    readonly work: RowWork | undefined;
    readonly landed: string | undefined;
    readonly trouble: NoticeModel | undefined;
}

const noteOf = (link: LinkOf[K] | undefined): LinkRow[`note`] => {
    if (link === undefined) {
        return undefined;
    }
    if (link.state === `unavailable`) {
        return `rebuild`;
    }
    if (spec.value.drifted(link)) {
        return `drifted`;
    }
    return spec.value.auto(link) && !spec.value.up(link) ? `auto` : undefined;
};

const rows = computed<LinkRow[]>(() =>
    props.instances.map((instance) => {
        const link = links.value.find((candidate) => candidate.id === instance.id);
        const facts = spec.value.facts(instance, link).filter((fact): fact is string => fact !== undefined && fact !== ``);
        return {
            id: instance.id,
            facts: facts.join(` · `),
            note: noteOf(link),
            link,
            work: props.workOf?.(instance.id),
            landed: props.landedOn?.(instance.id),
            trouble: props.troubleOf?.(instance.id),
        };
    }),
);

// Per link, not globally: opening one while another is mid-open is fine, opening the same one twice is not (the ledger
// refuses a second run under a key still running).
const onClose = async (id: string): Promise<void> => {
    ops.dismiss(id);
    await ops.run(id, {
        what: spec.value.closing(id),
        failed: refusal(spec.value.failed()),
        // The row's own state says how it went.
        quiet: true,
        task: () => close(id),
    });
};

const onOpen = async (id: string): Promise<void> => {
    if (busy(id)) {
        return;
    }
    const code = otpFor.value === id ? otp.value.trim() : ``;
    ops.dismiss(id);
    await ops.run(id, {
        what: spec.value.opening(id),
        failed: refusal(spec.value.failed()),
        task: (report) => open(id, report.progress, code === `` ? undefined : code),
    });
    if (otpFor.value === id) {
        otpFor.value = undefined;
        otp.value = ``;
    }
};

// A gateway that wants a token says so in the failure; the code field opens right where the user just failed.
const wantsCode = (id: string): boolean => spec.value.otp && /one-time code|2FA|token/i.test(failureOf(id) ?? ``);

</script>

<template>
    <RowGroup :label="spec.group()">
        <template v-if="$slots[`actions`]" #actions><slot name="actions" /></template>
        <!-- What the live links mean for the agent, said on the group's surface rather than beside its header. -->
        <RowNote v-if="spec.caption(links) !== undefined" :label="spec.caption(links)" />
        <!-- The links stay listed: this says the live half is missing, not the capabilities. -->
        <Notice v-if="listNotice" :of="listNotice" class="m-4" />
        <!-- A link being added, as the open row it will become, above the ones that exist. -->
        <slot name="draft" />
        <!-- One on its way out answers nothing: a press on it would act on what is being taken down. -->
        <div
            v-for="row in rows"
            :key="row.id"
            :inert="row.work?.kind === `remove` || undefined"
            class="transition-opacity"
            :class="row.work?.kind === `remove` ? `opacity-60` : ``"
            :aria-busy="row.work !== undefined"
        >
            <DisclosureRow body="drawer" :icon="spec.icon(row.link)" :open="openId === row.id" @update:open="emit(`toggle`, row.id, $event)">
                <template #title>
                    <span class="flex min-w-0 items-center gap-2">
                        <span class="min-w-0 truncate">{{ row.id }}</span>
                        <span v-if="row.work" class="flex shrink-0 items-center gap-1 text-2xs font-normal text-muted" role="status">
                            <Icon name="spinner" spin class="text-info" />{{ row.work.words }}
                        </span>
                        <StatusBadge v-else-if="row.landed" size="xs" variant="success" icon="check" :label="row.landed" class="ui-enter-fade shrink-0" role="status" />
                    </span>
                </template>
                <!-- Status rides the row's line after its facts, as elsewhere in the app, not beside the controls, which have the
                     least space to spare. The facts ellipsise rather than wrap, or three routes would push it under the row's button. -->
                <template v-if="row.facts || row.link" #description>
                    <span class="flex min-w-0 items-center gap-x-3">
                        <span v-if="row.facts" class="truncate font-mono" v-tooltip.top.overflow="row.facts">{{ row.facts }}</span>
                        <StatusBadge
                            v-if="row.link"
                            size="xs"
                            class="shrink-0"
                            :variant="spec.variant(row.link)"
                            :label="row.link.state"
                            v-tooltip.top="row.link.detail"
                        />
                    </span>
                </template>
                <!-- No button until the link arrives; guessing open vs close from stored config risks the wrong link. -->
                <template v-if="row.link" #control>
                    <Button v-if="spec.up(row.link)" :label="spec.close()" size="small" tier="quiet" :loading="busy(row.id)" @click="onClose(row.id)" />
                    <Button
                        v-else
                        :label="spec.open()"
                        size="small"
                        tier="quiet"
                        :disabled="row.link.state === 'unavailable'"
                        :loading="busy(row.id)"
                        @click="onOpen(row.id)"
                    />
                </template>
                <!-- Its settings, opened in place, then its own verbs: quiet, and Remove apart at the end. -->
                <template #below>
                    <slot name="settings" :id="row.id" />
                    <div class="mt-4 flex flex-wrap items-center gap-1 border-t border-line-subtle pt-3">
                        <Button :label="t(`ui.action.renameEllipsis`)" size="small" tier="quiet" :disabled="row.work !== undefined" @click="emit(`rename`, row.id)">
                            <template #icon><Icon name="pencil" /></template>
                        </Button>
                        <Button
                            class="ml-auto"
                            :label="t(`ui.action.remove`)"
                            size="small"
                            tier="quiet"
                            tone="danger"
                            :disabled="row.work !== undefined"
                            @click="emit(`remove`, row.id)"
                        >
                            <template #icon><Icon name="trash" /></template>
                        </Button>
                    </div>
                </template>
            </DisclosureRow>

            <div v-if="row.trouble && !row.work" class="border-t border-line-subtle bg-canvas px-3 py-2.5"><Notice :of="row.trouble" /></div>
            <!-- What the link is doing or refused, under it whether or not it is open: recessed, a step on the row. -->
            <div
                v-if="row.note !== undefined || progressOf(row.id) || failureOf(row.id) || otpFor === row.id || wantsCode(row.id)"
                class="flex flex-col gap-2 border-t border-line-subtle bg-canvas px-3 py-2.5"
            >
                <!-- A line of its own, never clamped into the description: the tail here is the way out of the state, not
                     text an ellipsis should hide. -->
                <p v-if="row.note === 'rebuild'" class="text-2xs text-warning">
                    {{ t(`common.vpnConnections.needsSandboxRebuildTo`) }}
                    <RouterLink :to="here(page.sandboxSettings(`environment`))" class="text-link hover:underline">{{ t(`common.vpnConnections.finishSetup`) }}</RouterLink>
                </p>
                <p v-else-if="row.note === 'drifted'" class="text-2xs text-danger">{{ t(`common.netdiskMounts.mountedWritableThoughReadOnly`) }}</p>
                <p v-else-if="row.note === 'auto'" class="text-2xs text-muted">{{ spec.autoNote() }}</p>
                <p v-if="progressOf(row.id)" class="break-all font-mono text-2xs text-subtle">
                    <template v-for="(part, index) in progressParts(progressOf(row.id) ?? ``)" :key="index">
                        <a v-if="part.url" :href="part.text" target="_blank" rel="noopener noreferrer" class="text-link hover:underline">{{ part.text }}</a>
                        <template v-else>{{ part.text }}</template>
                    </template>
                </p>
                <!-- The client's own text (a --servercert digest, mount.cifs's advice); preserved verbatim and wrapped, not truncated. -->
                <Notice v-if="failureOf(row.id)" tone="danger">
                    <pre class="max-h-32 overflow-auto whitespace-pre-wrap font-mono text-2xs">{{ failureOf(row.id) }}</pre>
                </Notice>
                <div v-if="otpFor === row.id" class="flex items-center gap-2">
                    <!-- Prevents on keydown, not keyup: an open row's settings form is a press away, and a bare Enter must dial, not submit. -->
                    <input
                        v-model="otp"
                        :class="ui.input('w-32 font-mono')"
                        placeholder="123456"
                        inputmode="numeric"
                        autocomplete="one-time-code"
                        @keydown.enter.prevent="onOpen(row.id)"
                    />
                    <Button tier="accent" :label="t(`common.vpnConnections.connectCode`)" size="small" :loading="busy(row.id)" @click="onOpen(row.id)" />
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="otpFor = undefined" />
                </div>
                <button
                    v-else-if="wantsCode(row.id)"
                    type="button"
                    :class="ui.textButton({ size: `xs` }, `self-start`)"
                    @click="
                        otpFor = row.id;
                        otp = ``;
                    "
                >
                    <Icon name="key" /> {{ t(`common.vpnConnections.enterOneTimeCode`) }}
                </button>
            </div>
        </div>
    </RowGroup>
</template>
