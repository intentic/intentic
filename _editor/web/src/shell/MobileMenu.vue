<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { Avatar, PageHeader, Row, RowGroup, SandboxLogo, StatusBadge, SurfaceGround } from "@intentic/ui";
import { computed, onMounted } from "vue";
import { useSandboxAttention } from "../features/sandbox/overview/sandboxAttention";
import { useRebuildOffer } from "../features/sandbox/environment/rebuild/useRebuildOffer";
import { useDiskPressure } from "../features/sandbox/overview/storage/useDiskPressure";
import { identityHue } from "../lib/identityHue";
import { here, page, toHome } from "../lib/routes/links";
import { presenceActivity, presenceOthers } from "../workbench/presence/usePresence";
import { useSandbox } from "../client/sandbox/useSandbox";
import { unfinishedSandboxes } from "../models/sandbox/live/roster";
import { arrangedSandboxes } from "../models/home/sandboxOrder";
import { useRequestAddSandbox } from "../models/sandbox/addSandbox";
import { sandboxAvailabilityVisual } from "../features/sandbox/overview/availability";
import type { SandboxPlacement } from "../features/sandbox/overview/placement";
import { rowPlacement, useSandboxPlacement } from "../features/sandbox/overview/useSandboxPlacement";
import { useSandboxAvailability } from "../features/sandbox/overview/useSandboxAvailability";
import { useWorkspaceTree } from "../models/workspace/tree/useWorkspaceTree";
import { usePushNotifications } from "../workbench/push/usePushNotifications";
import { pushMenuRow } from "./pushMenuRow";
import MenuRow from "./MenuRow.vue";
import GettingStartedList from "../features/gettingStarted/GettingStartedList.vue";
import { useGettingStarted } from "../features/gettingStarted/useGettingStarted";
import { useT } from "@intentic/ui/i18n";
import { finishOnHome } from "../models/sandbox/finishOnHome";

// The phone's Menu: what the desktop rail's sandbox switcher holds, as one page — what the sandbox needs, sandbox
// switching, the presence roster. Opened from the sandbox's logo (shell/rail/phone/PhoneSandboxTile.vue), atop the phone's
// rail or plated in the sandbox bar along the board's foot; the rail and its More sheet hold the sections and the account
// is at the rail's foot (AccountPanel.vue, as on the desktop), so neither is listed here twice. Same state singletons,
// different presentation.

const t = useT();
const tour = useGettingStarted();

const sandbox = useSandbox();
const requestAddSandbox = useRequestAddSandbox();
const { hasSnapshot } = useWorkspaceTree();
const availability = useSandboxAvailability(hasSnapshot);
const availabilityVisual = computed(() => sandboxAvailabilityVisual(availability.value));
const connectionWords = computed(() => (availability.value === `live` || availability.value === `stale` ? undefined : availabilityVisual.value.label));
// What the rail's sandbox tile badges, one row per item, so the badge that brought the reader here is answered first.
const { needs: sandboxAttention, notes: sandboxNotes } = useSandboxAttention();
// "Rebuild needed" carries its own press where one press is the whole errand (useRebuildOffer); the row still links to
// the card's step, which says why wherever the press is not offered.
const rebuildOffer = useRebuildOffer();
const { offered: rebuildOffered, busy: rebuildBusy, notice: rebuildNotice } = rebuildOffer;
// The disk row's press: settled checkouts' build output, removed from here without opening the Disk card.
const disk = useDiskPressure();
const { cleaning: diskCleaning, cleanNotice: diskCleanNotice } = disk;

onMounted(() => {
    if (sandbox.sandboxes.value.length === 0) {
        void sandbox.list();
    }
});

// Whether THIS phone can be reached when an agent needs its owner; the settings page does the enabling.
const { state: pushState } = usePushNotifications();
const pushRow = computed(() => pushMenuRow(pushState.value));

// The account's deleted sandboxes that can still come back, a row at the foot of its list while there is one.

// Split so an unreachable sandbox isn't offered beside ones that can actually be switched to.
// In the reader's own order, as Home's rail and the switcher draw it (sandboxOrder.ts).
const switchable = computed(() => arrangedSandboxes(sandbox.sandboxes.value));
const unfinished = computed(() => unfinishedSandboxes(sandbox.sandboxes.value));

// Where each box runs. The active row borrows the refined answer (a named device, this very computer); the others
// have what the platform lists plus this browser's memory of reaching them over loopback (onThisComputer.ts).
const placement = useSandboxPlacement();
const isActive = (option: SandboxSummary): boolean => option.id === sandbox.activeSandboxId.value;
const placementFor = (option: SandboxSummary): SandboxPlacement =>
    isActive(option) && placement.value !== undefined ? placement.value : rowPlacement(option);

// A place, so a link; switching sandboxes re-points the daemon, so that stays a button.
const resumeSetup = (id: string) => finishOnHome(id);
</script>

<template>
    <!-- Every band is a group of the kit's own rows (MenuRow), the shape a phone's Sandbox and Settings indexes take too, so
         the Menu reads as one list of places in labelled cards rather than a flat run of lines in three type sizes. -->
    <div class="mx-auto w-full max-w-lg p-4" data-area="mobile-menu">
        <!-- The way back to the board, drawn by the shell (providePageBack), beside the page's name. -->
        <PageHeader :title="t(`shared.menu`)" />
        <div class="flex flex-col gap-6">
            <!-- A first run's checklist, the phone's door to it as the rail's ring is the desktop's: on top while it lasts,
                 since on a first run there is nothing else here yet to put first. -->
            <div v-if="tour.visible.value" class="rounded-xl border border-line bg-card" data-tour="ring">
                <SurfaceGround><GettingStartedList fill /></SurfaceGround>
            </div>
            <!-- First on the page: the rail's sandbox badge is what brought the reader here, one row per pending item. -->
            <RowGroup v-if="sandboxAttention.length > 0" :label="t(`shared.needsALook`)">
                <template v-for="item in sandboxAttention" :key="item.message">
                    <MenuRow :to="item.to" :icon="item.icon" :tone="item.tone" :title="item.message" />
                    <MenuRow
                        v-if="(item.action === `rebuild` || item.action === `update`) && rebuildOffered"
                        :icon="rebuildBusy ? `spinner` : item.action === `update` ? `arrow-circle-up` : `bolt`"
                        :tone="rebuildNotice ? `danger` : `default`"
                        :title="item.action === `update` ? t(`sandbox.autoUpdate.updateNow`) : t(`sandbox.words.rebuildNow`)"
                        :description="rebuildNotice?.title ?? t(`sandbox.hostedRebuild.buildMinutesCountAgainst`)"
                        @press="rebuildBusy || rebuildOffer.start()"
                    />
                    <MenuRow
                        v-if="item.action === `clean`"
                        :icon="diskCleaning ? `spinner` : `trash`"
                        :tone="diskCleanNotice ? `danger` : `default`"
                        :title="t(`sandbox.sandboxAttention.cleanBuildOutput`)"
                        :description="diskCleanNotice?.title ?? t(`sandbox.sandboxAttention.cleanBuildOutputDetail`)"
                        @press="diskCleaning || disk.clean()"
                    />
                </template>
            </RowGroup>

            <!-- Quieter ink; none of these carry the rail's badge, so none should read as the reason it's flagged. -->
            <RowGroup v-if="sandboxNotes.length > 0" :label="t(`shared.worthKnowing`)">
                <MenuRow v-for="item in sandboxNotes" :key="item.message" :to="item.to" :icon="item.icon">
                    <template #title
                        ><span class="font-normal text-muted">{{ item.message }}</span></template
                    >
                </MenuRow>
            </RowGroup>

            <!-- This device, not the sandbox: push is registered per phone, so the ask belongs on the phone's own page. -->
            <RowGroup v-if="pushRow !== undefined" :label="t(`shell.mobileMenu.phone`)">
                <MenuRow
                    :to="here(page.account(`notifications`))"
                    icon="bell"
                    :tone="pushRow.tone"
                    :title="pushRow.message"
                    :description="pushRow.detail"
                />
            </RowGroup>

            <!-- Sandboxes: tap to switch; the active one's placement mark carries its live status. -->
            <RowGroup :label="t(`shared.sandboxes`)">
                <!-- Out to the master view (features/home/), quietly, on the header of the list it zooms out of. -->
                <template #actions>
                    <RouterLink :to="toHome()" class="flex min-h-9 min-w-9 items-center justify-center text-subtle" :aria-label="t(`home.open`)">
                        <Icon name="th-large" class="text-sm" />
                    </RouterLink>
                </template>
                <MenuRow v-for="option in switchable" :key="option.id" :selected="isActive(option)" @press="sandbox.select(option.id)">
                    <template #lead="{ mark }"><SandboxLogo :size="mark" :image="option.image ?? null" :name="option.name" /></template>
                    <template #title>{{ option.name }}</template>
                    <template #meta>
                        <!-- Same mark, same meaning as the desktop rail's tile: which machine this box is on, inked on the
                             active row by whether that machine answers. Drawn there even under a "Shared" tag, which says
                             whose the box is and not whether it is up. No tooltip on a phone, so the sentence is the icon's
                             own label and the row reads it out in full. -->
                        <Icon
                            v-if="isActive(option) || placementFor(option).kind !== 'shared'"
                            :name="placementFor(option).icon"
                            class="shrink-0 text-xs"
                            :class="isActive(option) ? availabilityVisual.inkClass : 'text-subtle'"
                            :aria-label="
                                isActive(option) ? `${placementFor(option).detail} · ${availabilityVisual.label}` : placementFor(option).detail
                            "
                        />
                        <!-- Its words beside it wherever it is not simply online: a phone has no hover to ask the ink what it means. -->
                        <span v-if="isActive(option) && connectionWords !== undefined" class="truncate text-2xs" :class="availabilityVisual.inkClass" aria-hidden="true">{{
                            connectionWords
                        }}</span>
                        <StatusBadge v-if="option.tier !== 'owner'" variant="neutral" size="xs" :label="t(`shared.shared`)" class="shrink-0" />
                    </template>
                </MenuRow>
                <!-- The first and every later sandbox use the same dialog over this place. -->
                <MenuRow icon="plus" :title="t(`sandbox.words.addSandbox`)" @press="requestAddSandbox" />
            </RowGroup>

            <!-- Same wording as the desktop switcher: offers the move left, not a machine that doesn't exist yet. -->
            <RowGroup v-if="unfinished.length > 0" :label="t(`shared.unfinishedSetup`)">
                <MenuRow
                    v-for="option in unfinished"
                    :key="option.id"
                    :to="resumeSetup(option.id)"
                    icon="wrench"
                    :title="t(`sandbox.words.finishSettingUp`, { name: option.name })"
                />
            </RowGroup>

            <!-- The other members connected right now: same roster the desktop rail stacks. -->
            <RowGroup v-if="presenceOthers.length > 0" :label="t(`shared.hereNow`)">
                <Row
                    v-for="member in presenceOthers"
                    :key="member.email"
                    lead="face"
                    :title="member.name ?? member.email"
                    :description="`${presenceActivity(member)}${member.idle ? t(`shell.mobileMenu.away`) : ``}`"
                >
                    <template #lead="{ mark }">
                        <Avatar
                            :size="mark"
                            :name="member.name ?? member.email"
                            :src="member.picture"
                            :hue="identityHue(member.email)"
                            :idle="member.idle"
                        />
                    </template>
                </Row>
            </RowGroup>
        </div>
    </div>
</template>
