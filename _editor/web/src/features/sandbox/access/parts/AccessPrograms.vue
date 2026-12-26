<script setup lang="ts">
import { Await, type IconName, Row, RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { formatCount } from "@intentic/ui/format";
import { computed } from "vue";
import HintLanes from "../../../../components/hint/HintLanes.vue";
import type { HintLane } from "../../../../components/hint/hintLanes";
import ControlTokensSection from "../ControlTokensSection.vue";
import { useAccessInventory } from "../useAccessInventory";

// ACCESS ▸ PROGRAMS: what reaches this sandbox with nobody signing in. The credentials minted here (API tokens) come
// first, since each is made and revoked on its own row; then the doors other pages
// manage, counted rather than managed, so the question "what else can get in?" has its whole answer in one place.
// A maintainer's, as the daemon refuses every read here below.

const t = useT();

// Other doors, counted, not managed here.
const { inventory, loaded } = useAccessInventory();

// Only doors in use are listed: a count of zero is a door nobody opened, so it says nothing here. A count the daemon
// could not read stays, since an unread door is not a closed one.
// "2 devices", "1 runner", or both: a kind nobody paired is left out of the sentence rather than counted as zero.
const pairedWhat = (devices: number, runners: number): string => {
    const devicesPart = t(`sandbox.sandboxAccess.pairedDevices`, { count: devices }, devices);
    const runnersPart = t(`sandbox.sandboxAccess.pairedRunners`, { count: runners }, runners);
    if (devices > 0 && runners > 0) {
        return t(`sandbox.sandboxAccess.pairedBoth`, { devices: devicesPart, runners: runnersPart });
    }
    return devices > 0 ? devicesPart : runnersPart;
};
const notReadable = (): string => t(`sandbox.sandboxAccess.notReadableRightNow`);
interface Door {
    readonly key: string;
    readonly icon: IconName;
    readonly title: string;
    /** How many stand open, or that they could not be counted: all the row says past its name. */
    readonly count: string;
    /** How one is let in, drawn on the name under the page that manages it. */
    readonly hint: { readonly title: string; readonly lanes: readonly HintLane[] };
}
const doors = computed(() => {
    const { webhooks, gates, ciRepos, paired } = inventory.value;
    const rows: Door[] = [];
    const ownKey = { icon: `key`, text: t(`sandbox.sandboxAccess.doorHint.ownKey`) } as const;
    if (webhooks !== 0) {
        rows.push({
            key: `webhooks`,
            icon: `bolt`,
            title: t(`sandbox.sandboxAccess.webhooks`),
            count: webhooks === undefined ? notReadable() : formatCount(webhooks),
            hint: {
                title: t(`sandbox.sandboxAccess.doorHint.webhooksTitle`),
                lanes: [
                    {
                        steps: [
                            { icon: `globe`, text: t(`sandbox.sandboxAccess.doorHint.service`) },
                            ownKey,
                            { icon: `bolt`, text: t(`sandbox.sandboxAccess.doorHint.automation`) },
                        ],
                    },
                ],
            },
        });
    }
    if (gates !== 0) {
        rows.push({
            key: `gates`,
            icon: `shield`,
            title: t(`sandbox.sandboxAccess.releaseGates`),
            count: gates === undefined ? notReadable() : formatCount(gates),
            hint: {
                title: t(`sandbox.sandboxAccess.doorHint.gatesTitle`),
                lanes: [
                    {
                        steps: [
                            { icon: `sitemap`, text: t(`sandbox.sandboxAccess.doorHint.pipeline`) },
                            ownKey,
                            { icon: `list-check`, text: t(`sandbox.sandboxAccess.doorHint.steps`) },
                        ],
                    },
                ],
            },
        });
    }
    if (ciRepos?.total !== 0) {
        rows.push({
            key: `ci`,
            icon: `sitemap`,
            title: t(`sandbox.sandboxAccess.ciNotifications`),
            count: ciRepos === undefined ? notReadable() : formatCount(ciRepos.total),
            hint: {
                title: t(`sandbox.sandboxAccess.doorHint.ciTitle`),
                lanes:
                    ciRepos === undefined
                        ? []
                        : [
                              {
                                  apart: true,
                                  steps: [
                                      { icon: `lock`, text: t(`sandbox.sandboxAccess.doorHint.signed`, { count: formatCount(ciRepos.hooked) }) },
                                      { icon: `refresh`, text: t(`sandbox.sandboxAccess.doorHint.polled`, { count: formatCount(ciRepos.total - ciRepos.hooked) }) },
                                  ],
                              },
                          ],
            },
        });
    }
    if (paired === undefined || paired.devices + paired.runners > 0) {
        rows.push({
            key: `paired`,
            icon: `desktop`,
            title: t(`sandbox.sandboxAccess.pairedDevicesRunners`),
            count: paired === undefined ? notReadable() : pairedWhat(paired.devices, paired.runners),
            hint: {
                title: t(`sandbox.sandboxAccess.doorHint.pairedTitle`),
                lanes: [
                    {
                        steps: [
                            { icon: `desktop`, text: t(`sandbox.sandboxAccess.doorHint.machine`) },
                            { icon: `key`, text: t(`sandbox.sandboxAccess.doorHint.enrollment`) },
                            { icon: `box`, text: t(`sandbox.sandboxAccess.doorHint.here`) },
                        ],
                    },
                ],
            },
        });
    }
    return rows;
});
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- Program credentials, every sandbox token whoever minted it. -->
        <ControlTokensSection />

        <!-- Machine access other than sign-ins and tokens. The whole group stands in while it is read, drawn as it last
             looked in this sandbox: its rows sit straight in it. -->
        <Await :of="loaded" imprint="sandbox.access.other-ways-in">
            <RowGroup v-if="doors.length > 0" :label="t(`sandbox.sandboxAccess.otherWaysIn`)">
                <Row v-for="door in doors" :key="door.key" :icon="door.icon" :title="door.title">
                    <template #hint><HintLanes :title="door.hint.title" :lanes="door.hint.lanes" /></template>
                    <template #meta>{{ door.count }}</template>
                </Row>
            </RowGroup>
            <template #fallback>
                <RowGroup :label="t(`sandbox.sandboxAccess.otherWaysIn`)" role="status" aria-busy="true">
                    <SkeletonRows :rows="3" meta />
                </RowGroup>
            </template>
        </Await>
    </div>
</template>
