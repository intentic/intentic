<script setup lang="ts">
import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import type { CheckoutChangeKind, CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import { Button, Notice, Row, RowNote, type Tip, toneInk, toneRim, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import RunCommand from "../../../../components/RunCommand.vue";
import { runSeveringDeviceCommand, useDevices, useHostHolding } from "../../../../models/sandbox/devices/useDevices";
import ConnectDeviceHint from "../../../../parts/sandbox/ConnectDeviceHint.vue";
import { useOperation } from "../../../../workbench/operations/operations";

// Checkout staleness rows for SandboxUpdateCard's "Built from your checkout" group: tells a developer at a glance
// whether the checkout moved in a way a quick `dev-restart.sh` picks up (`restart`) or in a way only a full image
// build carries (`rebuild`), and names what changed as short chips.

const props = defineProps<{
    checkout: CheckoutFreshness;
    slug?: string | undefined;
    root?: string | undefined;
    /** VersionDrift above already offers the Restart sandbox button, so a restart-only row would duplicate it. */
    driftOffersRestart?: boolean;
}>();

const t = useT();

const REBUILD_KINDS: ReadonlySet<CheckoutChangeKind> = new Set([`no-dev-mounts`, `dependencies`, `dockerfile`, `bins`, `skills`, `policy`]);

const showRow = computed(() => props.checkout.state === `rebuild` || (props.checkout.state === `restart` && !props.driftOffersRestart));
const isRebuild = computed(() => props.checkout.state === `rebuild`);

const restartCommand = computed(() => `sh _sandbox/sandbox/scripts/dev-restart.sh${props.slug === undefined ? `` : ` ${props.slug}`}`);

const running = useHostHolding(
    () => props.slug,
    () => props.root,
);
const { devices } = useDevices({ poll: false });
const onlineDevices = computed(() => devices.value.filter((device) => device.hostId !== undefined && device.online === true));
const unixDoors = computed(() => onlineDevices.value.filter((device) => device.platform !== `windows`));
const hostId = computed(
    () => running.value ?? (machinesOf(onlineDevices.value).length === 1 ? (unixDoors.value[0] ?? onlineDevices.value[0])?.hostId : undefined),
);

// Shared operation key with VersionDrift so a restart started from either row locks both buttons.
const restart = useOperation(`sandbox/dev-restart`);
const restarting = restart.busy;
const restarted = computed(() => restart.operation.value?.state === `done`);
const failed = computed(() => restart.failure.value);

const restartTip = computed<Tip | undefined>(() =>
    hostId.value === undefined || restarting.value || restarted.value
        ? undefined
        : {
              title: t(`sandbox.sandboxBehindCard.restartTipTitle`),
              rows: [
                  { label: t(`sandbox.sandboxBehindCard.restartTipOn`), value: hostId.value },
                  { label: t(`sandbox.sandboxBehindCard.restartTipTakes`), value: t(`sandbox.sandboxBehindCard.restartTipAboutMinute`) },
                  { label: t(`sandbox.sandboxBehindCard.restartTipKeeps`), value: t(`sandbox.sandboxBehindCard.restartTipKeepsWhat`) },
              ],
              note: t(`sandbox.sandboxBehindCard.restartTipNote`),
          },
);

const showCommand = computed(() => !isRebuild.value && (hostId.value === undefined || failed.value !== undefined));
const hasFooter = computed(() => !isRebuild.value && ((hostId.value !== undefined && restarted.value) || failed.value !== undefined || showCommand.value));

const restartOnDevice = async (): Promise<void> => {
    const id = hostId.value;
    if (id === undefined || restarting.value) {
        return;
    }
    const what = t(`sandbox.sandboxBehindCard.restartingTheSandbox`);
    await restart.run({
        what,
        failed: (error) => noticeFrom(error, t(`sandbox.sandboxBehindCard.couldntRestart`), { tone: `warning` }),
        endsInRestart: { quiet: { title: what, detail: t(`sandbox.sandboxBehindCard.restartingOn`, { hostId: id }) }, untilAnswered: true },
        task: async () => {
            await runSeveringDeviceCommand(id, `dev-restart`);
        },
    });
};

const CHANGE_LABELS = {
    "no-dev-mounts": () => t(`sandbox.checkoutFreshness.changes.noDevMounts`),
    dependencies: () => t(`sandbox.checkoutFreshness.changes.dependencies`),
    dockerfile: () => t(`sandbox.checkoutFreshness.changes.dockerfile`),
    bins: () => t(`sandbox.checkoutFreshness.changes.bins`),
    skills: () => t(`sandbox.checkoutFreshness.changes.skills`),
    policy: () => t(`sandbox.checkoutFreshness.changes.policy`),
    dist: () => t(`sandbox.checkoutFreshness.changes.dist`),
    source: () => t(`sandbox.checkoutFreshness.changes.source`),
    netd: () => t(`sandbox.checkoutFreshness.changes.netd`),
} as const satisfies Readonly<Record<CheckoutChangeKind, () => string>>;

const changeLabel = (kind: CheckoutChangeKind): string => CHANGE_LABELS[kind]();
const chipClass = (kind: CheckoutChangeKind): string =>
    isRebuild.value && REBUILD_KINDS.has(kind)
        ? ui.chip({ size: `sm` }, toneRim(`warning`, `soft`), toneInk(`warning`))
        : ui.chip({ size: `sm` }, toneRim(`warning`, `soft`));
</script>

<template>
    <template v-if="showRow">
        <Row
            :icon="isRebuild ? `hammer` : `refresh`"
            tone="warning"
            indent
            :data-checkout-freshness="checkout.state"
        >
            <template #title>{{ isRebuild ? t(`sandbox.checkoutFreshness.rebuildHeading`) : t(`sandbox.checkoutFreshness.restartHeading`) }}</template>
            <template v-if="!isRebuild && hostId !== undefined" #control>
                <Button
                    tier="accent"
                    :label="restarting ? t(`sandbox.sandboxBehindCard.restarting`) : t(`sandbox.sandboxBehindCard.restartSandbox`)"
                    size="small"
                    v-tooltip.top="restartTip"
                    :loading="restarting"
                    @click="void restartOnDevice()"
                >
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </template>
            <template v-if="checkout.changes.length > 0 || checkout.head !== undefined" #below>
                <div class="flex flex-col gap-1.5">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span v-for="kind in checkout.changes" :key="kind" :class="chipClass(kind)">{{ changeLabel(kind) }}</span>
                        <span v-if="checkout.head !== undefined" class="font-mono text-2xs text-subtle">{{ checkout.head }}</span>
                    </div>
                    <p v-if="checkout.missingDeps && checkout.missingDeps.length > 0" class="font-mono text-2xs text-muted">
                        {{ checkout.missingDeps.join(`, `) }}
                    </p>
                </div>
            </template>
        </Row>

        <RowNote v-if="hasFooter" variant="block">
            <div class="flex flex-col gap-2">
                <p v-if="hostId && restarted" class="text-2xs text-subtle">{{ t(`sandbox.sandboxBehindCard.rebuiltOnReloadPage`, { hostId }) }}</p>
                <Notice v-if="failed" :of="failed" class="text-2xs" />
                <RunCommand
                    v-if="showCommand"
                    :command="restartCommand"
                    :explanation="t(`sandbox.sandboxBehindCard.run`)"
                    :label="t(`sandbox.sandboxBehindCard.restartCommand`)"
                />
                <ConnectDeviceHint v-if="!hostId" :slug="slug" :gains="t(`sandbox.sandboxBehindCard.restartBecomesButton`)" />
            </div>
        </RowNote>
    </template>
</template>
