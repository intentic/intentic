<script lang="ts">
import type { Component } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import AccessPeopleOutline from "./parts/AccessPeopleOutline.vue";

// The tabs are this section's frame, the same whatever the parts read, so the hub imports this file as it is and the
// tabs are drawn for real while a part's code is on its way; each part is a chunk of its own (lazySection.ts), waited for
// under them. Module scope, as the hub's own sections are, so a part drawn once draws at once from then on.
const AccessPeople = lazySection(`AccessPeople`, () => import("./parts/AccessPeople.vue"), AccessPeopleOutline);
const AccessProfiles = lazySection(`AccessProfiles`, () => import("./parts/AccessProfiles.vue"));
const SandboxAreas = lazySection(`SandboxAreas`, () => import("../areas/SandboxAreas.vue"));
const AccessSignIn = lazySection(`AccessSignIn`, () => import("./parts/AccessSignIn.vue"));
const AccessPrograms = lazySection(`AccessPrograms`, () => import("./parts/AccessPrograms.vue"));
const AccessAllowed = lazySection(`AccessAllowed`, () => import("./parts/AccessAllowed.vue"));

const PARTS = {
    people: AccessPeople,
    profiles: AccessProfiles,
    areas: SandboxAreas,
    "sign-in": AccessSignIn,
    programs: AccessPrograms,
    allowed: AccessAllowed,
} satisfies Record<AccessPart, Component>;
</script>

<script setup lang="ts">
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import { ACCESS_PARTS, type AccessPart, LINKED_SANDBOXES_ANCHOR, MEMBER_ACCESS_PARTS, PEOPLE_ACCESS_PARTS } from "../../../models/sandbox/sandboxNav";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import OrgHeldSection from "../../organisations/OrgHeldSection.vue";
import { useOrgPolicy } from "../../organisations/useOrgPolicy";
import { useWaitingLinkTasks } from "../../../models/sandbox/useInboundLinks";
import { useStandingGrants } from "./useStandingGrants";

// ACCESS: everything about getting into this sandbox, in parts drawn as tabs, underlined as Agent's and Activity's are:
// who may come in (People), the reach they can be handed whole (Profiles), the named folders that reach is drawn in
// (Areas), how they prove it (Sign-in), what reaches the box with nobody signing in (Programs), and what conversations
// were allowed past their fences (Allowed). Until 2026-10-19 these were ten groups on one page, read top to bottom: an
// owner come to mint a token scrolled past the roster, the AI notice and every passkey, and a standing "allow everything"
// sat at the very foot, under the people who happened to be online.
//
// The part lives in the query, so a link lands on it (sandboxNav.ts `accessPath`, a search answer's `?section=`); People,
// the first, writes no param. A member below maintainer is drawn their own card and their own passkeys, the two parts the
// daemon answers them; one given People & access is drawn the profiles and areas that access is built from as well.
// Each part mounts only while it is open, so the door counts are read only by whoever asks for them.

const { open = undefined } = defineProps<{
    // A person a link names (`?open=<email>`), handed down by the hub so a reload lands on them.
    open?: string;
}>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();
const { holds } = useAccess();
// Areas is an organisation section of its own (sandbox-contract schemas/organisation.ts), from when it was a hub row: a
// hidden one leaves the tabs, a locked one is drawn read-only under its own notice, as Activity's parts held by another
// section are.
const { modeOf } = useOrgPolicy();

const offered = (part: AccessPart): boolean => (part !== `profiles` || supportsRoute(`accessProfiles.list`)) && (part !== `areas` || modeOf(`areas`) !== `hidden`);
const parts = computed<readonly AccessPart[]>(() => {
    if (canShip.value) {
        return ACCESS_PARTS.filter(offered);
    }
    return holds(`people`) ? PEOPLE_ACCESS_PARTS.filter(offered) : MEMBER_ACCESS_PARTS;
});
const first = computed<AccessPart>(() => parts.value[0] ?? `people`);

// Two parts carry a count, so what waits on them is seen from whichever part the reader came for: Programs the tasks a
// linked sandbox handed over that wait for the owner's yes, Allowed what stands past a role or an area.
const waitingTasks = useWaitingLinkTasks(canShip);
const { conversations, ownerWide } = useStandingGrants(canShip);
const allowedCount = computed(() => conversations.value.length + ownerWide.value.length);
const COUNTS = computed<Partial<Record<AccessPart, number>>>(() => ({ programs: waitingTasks.value, allowed: allowedCount.value }));

const LABELS = computed<Record<AccessPart, string>>(() => ({
    profiles: t(`sandbox.accessProfiles.title`),
    areas: t(`sandbox.words.areas`),
    people: t(`sandbox.sandboxAccess.partPeople`),
    "sign-in": t(`sandbox.sandboxAccess.partSignIn`),
    programs: t(`sandbox.sandboxAccess.partPrograms`),
    allowed: t(`sandbox.sandboxAccess.partAllowed`),
}));
// A tab's chip is drawn only above zero, so the parts with nothing to count carry none.
const options = computed(() => parts.value.map((value) => ({ label: LABELS.value[value], value, badge: COUNTS.value[value] ?? 0 })));

// Two addresses made before the parts had names land on the one that holds Linked sandboxes: a waiting linked task's row
// (sandboxNav.ts `linkedSandboxesHref`) named only the section's anchor, and a daemon's push about a task waiting for its
// owner's yes names `?section=links` (sandbox links/link-tasks.ts, until it says `programs`).
const legacy = (): AccessPart | undefined =>
    route.hash === `#${LINKED_SANDBOXES_ANCHOR}` || route.query[`section`] === `links` ? parts.value.find((entry) => entry === `programs`) : undefined;

// Pushed, not replaced, so Back returns to the part before.
const part = computed<AccessPart>({
    get: () => parts.value.find((entry) => entry === route.query[`section`]) ?? legacy() ?? first.value,
    set: (value) => void router.push({ query: { ...route.query, section: value === first.value ? undefined : value }, hash: `` }),
});

// The other parts this reader is offered, warmed at idle once the open one has drawn, so moving between tabs draws at once.
useSectionWarmup(() => parts.value.map((entry) => PARTS[entry]));
</script>

<template>
    <!-- `@container`: every part thins against this pane, which the docked chat can leave a third of the window's width. -->
    <div class="@container flex flex-col gap-6">
        <SegmentedControl v-model="part" :options="options" variant="underline" :aria-label="t(`sandbox.sandboxAccess.parts`)" />

        <AccessPeople v-if="part === `people`" :open="open" />
        <AccessProfiles v-else-if="part === `profiles`" />
        <OrgHeldSection v-else-if="part === `areas`" slug="areas"><SandboxAreas /></OrgHeldSection>
        <AccessSignIn v-else-if="part === `sign-in`" />
        <AccessPrograms v-else-if="part === `programs`" />
        <AccessAllowed v-else />
    </div>
</template>
