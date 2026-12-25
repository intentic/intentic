<script lang="ts">
import type { Component } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import AccessPeopleOutline from "./parts/AccessPeopleOutline.vue";

// The tabs are this section's frame, the same whatever the parts read, so the hub imports this file as it is and the
// tabs are drawn for real while a part's code is on its way; each part is a chunk of its own (lazySection.ts), waited for
// under them. Module scope, as the hub's own sections are, so a part drawn once draws at once from then on.
const AccessPeople = lazySection(`AccessPeople`, () => import("./parts/AccessPeople.vue"), AccessPeopleOutline);
const AccessBots = lazySection(`AccessBots`, () => import("./parts/AccessBots.vue"));
const AccessShared = lazySection(`AccessShared`, () => import("./parts/AccessShared.vue"));
const AccessSignIn = lazySection(`AccessSignIn`, () => import("./parts/AccessSignIn.vue"));
const AccessPrograms = lazySection(`AccessPrograms`, () => import("./parts/AccessPrograms.vue"));
const AccessAllowed = lazySection(`AccessAllowed`, () => import("./parts/AccessAllowed.vue"));

const PARTS = {
    people: AccessPeople,
    bots: AccessBots,
    shared: AccessShared,
    "sign-in": AccessSignIn,
    programs: AccessPrograms,
    allowed: AccessAllowed,
} satisfies Record<AccessPart, Component>;
</script>

<script setup lang="ts">
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import { here, page } from "../../../lib/routes/links";
import {
    ACCESS_ADVANCED_CARDS,
    ACCESS_PARTS,
    type AccessPart,
    FORMER_ACCESS_PARTS,
    LINKED_SANDBOXES_ANCHOR,
    MEMBER_ACCESS_PARTS,
    PEOPLE_ACCESS_PARTS,
} from "../../../models/sandbox/sandboxNav";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useStandingGrants } from "./useStandingGrants";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// ACCESS: everything about getting into this sandbox, in parts drawn as tabs, underlined as Agent's and Activity's are:
// who may come in (People), who work runs as when nobody is watching (Bots), the access people, bots and roles can share
// (Shared access), how people prove who they are (Sign-in), what reaches the box with nobody signing in (Programs), and
// what conversations were allowed past their fences (Allowed). Areas were a part of their own until 2026-12-19; the
// folders an access reaches are a field of it now (FoldersField.vue). Until 2026-10-19 these were ten groups on one page, read top to bottom: an
// owner come to mint a token scrolled past the roster, the AI notice and every passkey, and a standing "allow everything"
// sat at the very foot, under the people who happened to be online.
//
// The part lives in the query, so a link lands on it (sandboxNav.ts `accessPath`, a search answer's `?section=`); People,
// the first, writes no param. A member below maintainer is drawn their own card and their own passkeys, the two parts the
// daemon answers them; one given People & access is drawn the shared access people can be handed as well.
// Each part mounts only while it is open, so the door counts are read only by whoever asks for them.
//
// The page's one Simple | Advanced switch (parts/sandbox/pageDetail.ts) shapes its two editors: a person's panel on
// People and the shared access form. Simple asks what most owners decide (Full access or not, a shared access, what their
// agents do and which folders they reach) and sums up what they may spend in one line; Advanced adds editing by hand,
// the AI accounts, connections and tools themselves, the rights and how they sign in. Bots, Sign-in, Programs and
// Allowed are drawn the same either way, so the switch is offered on People, to whoever manages people, and on Shared
// access only. A request's review that names a card only Advanced draws opens Advanced for that visit.

const { open = undefined } = defineProps<{
    // A person a link names (`?open=<email>`), handed down by the hub so a reload lands on them.
    open?: string;
}>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();
const { holds } = useAccess();

const offered = (part: AccessPart): boolean => (part !== `shared` || supportsRoute(`accessProfiles.list`)) && (part !== `bots` || supportsRoute(`services.list`));
const parts = computed<readonly AccessPart[]>(() => {
    if (canShip.value) {
        return ACCESS_PARTS.filter(offered);
    }
    return holds(`people`) ? PEOPLE_ACCESS_PARTS.filter(offered) : MEMBER_ACCESS_PARTS;
});
const first = computed<AccessPart>(() => parts.value[0] ?? `people`);

// Allowed carries a count, so what stands past a role or an area is seen from whichever part the reader came for.
const { conversations, ownerWide, stacks } = useStandingGrants(canShip);
const allowedCount = computed(() => conversations.value.length + ownerWide.value.length + stacks.value.length);
const COUNTS = computed<Partial<Record<AccessPart, number>>>(() => ({ allowed: allowedCount.value }));

const LABELS = computed<Record<AccessPart, string>>(() => ({
    people: t(`sandbox.sandboxAccess.partPeople`),
    bots: t(`sandbox.accessServices.title`),
    shared: t(`sandbox.accessProfiles.title`),
    "sign-in": t(`sandbox.sandboxAccess.partSignIn`),
    programs: t(`sandbox.sandboxAccess.partPrograms`),
    allowed: t(`sandbox.sandboxAccess.partAllowed`),
}));
// A tab's chip is drawn only above zero, so the parts with nothing to count carry none.
const options = computed(() => parts.value.map((value) => ({ label: LABELS.value[value], value, badge: COUNTS.value[value] ?? 0 })));

// Linked sandboxes moved to Messages ▸ Older sandboxes (2026-12-19). Two addresses still name where they were: a waiting
// linked task's row named the section's anchor, and an older daemon's push about a task waiting for its owner's yes names
// `?section=links`. Both open the Messages page, where that task is answered now.
watch(
    () => route.hash === `#${LINKED_SANDBOXES_ANCHOR}` || route.query[`section`] === `links`,
    (moved) => {
        if (moved) {
            void router.replace(here(page.messages(), route));
        }
    },
    { immediate: true },
);

// A part that is gone (Profiles, Areas) opens the one that holds what it held.
const former = (): AccessPart | undefined => {
    const asked = route.query[`section`];
    const now = typeof asked === `string` ? FORMER_ACCESS_PARTS[asked] : undefined;
    return parts.value.find((entry) => entry === now);
};

// Pushed, not replaced, so Back returns to the part before.
const part = computed<AccessPart>({
    get: () => parts.value.find((entry) => entry === route.query[`section`]) ?? former() ?? first.value,
    set: (value) => void router.push({ query: { ...route.query, section: value === first.value ? undefined : value }, hash: `` }),
});

const detail = usePageDetail(`access`, () => t(`sandbox.words.access`), ACCESS_ADVANCED_CARDS, {
    shown: () => part.value === `shared` || (part.value === `people` && holds(`people`)),
});
const { level } = detail;

// The other parts this reader is offered, warmed at idle once the open one has drawn, so moving between tabs draws at once.
useSectionWarmup(() => parts.value.map((entry) => PARTS[entry]));
</script>

<template>
    <!-- `@container`: every part thins against this pane, which the docked chat can leave a third of the window's width. -->
    <div class="@container flex flex-col gap-6 pointer-coarse:gap-4">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted && detail.offered.value" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.words.access`)" />
        </div>
        <SegmentedControl v-model="part" :options="options" variant="underline" class="pointer-coarse:-mt-4" :aria-label="t(`sandbox.sandboxAccess.parts`)" />

        <AccessPeople v-if="part === `people`" :open="open" />
        <AccessBots v-else-if="part === `bots`" />
        <AccessShared v-else-if="part === `shared`" />
        <AccessSignIn v-else-if="part === `sign-in`" />
        <AccessPrograms v-else-if="part === `programs`" />
        <AccessAllowed v-else />
    </div>
</template>
