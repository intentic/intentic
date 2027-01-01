<script lang="ts">
import type { Component } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import AccessPeopleOutline from "./parts/AccessPeopleOutline.vue";

// The tabs are this section's frame, the same whatever the parts read, so the hub imports this file as it is and the
// tabs are drawn for real while a part's code is on its way; each part is a chunk of its own (lazySection.ts), waited for
// under them. Module scope, as the hub's own sections are, so a part drawn once draws at once from then on.
const AccessPeople = lazySection(`AccessPeople`, () => import("./parts/AccessPeople.vue"), AccessPeopleOutline);
const AccessShared = lazySection(`AccessShared`, () => import("./parts/AccessShared.vue"));
const AccessWaysIn = lazySection(`AccessWaysIn`, () => import("./parts/AccessWaysIn.vue"));
const AccessAllowed = lazySection(`AccessAllowed`, () => import("./parts/AccessAllowed.vue"));

const PARTS = {
    people: AccessPeople,
    shared: AccessShared,
    "ways-in": AccessWaysIn,
    allowed: AccessAllowed,
} satisfies Record<AccessPart, Component>;
</script>

<script setup lang="ts">
import { SegmentedControl, Stage } from "@intentic/ui";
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

// ACCESS: everything about getting into this sandbox, in parts drawn as tabs, underlined as Agent's and Activity's are,
// one per question: who has access, people and the bots work runs as when nobody is watching (People), the access they
// and roles can share (Shared access), how a browser or a program gets in (Ways in), and what conversations were allowed
// past their fences (Allowed). There were six until 2026-12-27: a bot holds access as a person does, and a passkey and a
// token are both ways in, so each stood a tab away from what it is read beside. Until 2026-10-19 these were ten groups
// on one page, read top to bottom: an owner come to mint a token scrolled past the roster, the AI notice and every
// passkey, and a standing "allow everything" sat at the very foot, under the people who happened to be online.
//
// The part lives in the query, so a link lands on it (sandboxNav.ts `accessPath`, a search answer's `?section=`); People,
// the first, writes no param. A member below maintainer is drawn their own card and their own passkeys, the two parts the
// daemon answers them; one given People & access is drawn the shared access people can be handed as well.
// Each part mounts only while it is open, so the door counts are read only by whoever asks for them.
//
// The page's one Simple | Advanced switch (parts/sandbox/pageDetail.ts) shapes its two editors: a person's panel on
// People and the shared access form. Simple asks what most owners decide (Full access or not, a shared access, what their
// agents do, and what they reach a row per kind of thing); Advanced adds editing by hand,
// the AI accounts and the extensions, the rights and how they sign in. Bots, Ways in and Allowed are drawn the same
// either way, so the switch is offered on People, to whoever manages people, and on Shared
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

const offered = (part: AccessPart): boolean => part !== `shared` || supportsRoute(`accessProfiles.list`);
const parts = computed<readonly AccessPart[]>(() => {
    if (canShip.value) {
        return ACCESS_PARTS.filter(offered);
    }
    return holds(`people`) ? PEOPLE_ACCESS_PARTS.filter(offered) : MEMBER_ACCESS_PARTS;
});
const first = computed<AccessPart>(() => parts.value[0] ?? `people`);

// Allowed carries a count, so what stands past a role or its folders is seen from whichever part the reader came for.
const { conversations, ownerWide, stacks } = useStandingGrants(canShip);
const allowedCount = computed(() => conversations.value.length + ownerWide.value.length + stacks.value.length);
const COUNTS = computed<Partial<Record<AccessPart, number>>>(() => ({ allowed: allowedCount.value }));

const LABELS = computed<Record<AccessPart, string>>(() => ({
    people: t(`sandbox.sandboxAccess.partPeople`),
    shared: t(`sandbox.accessProfiles.title`),
    "ways-in": t(`sandbox.sandboxAccess.partWaysIn`),
    allowed: t(`sandbox.sandboxAccess.partAllowed`),
}));
// A tab's chip is drawn only above zero, so the parts with nothing to count carry none.
const options = computed(() => parts.value.map((value) => ({ label: LABELS.value[value], value, badge: COUNTS.value[value] ?? 0 })));

// Linked sandboxes moved to Contacts ▸ Older sandboxes (2026-12-19). Two addresses still name where they were: a waiting
// linked task's row named the section's anchor, and an older daemon's push about a task waiting for its owner's yes names
// `?section=links`. Both open the Contacts page, where that task is answered now.
watch(
    () => route.hash === `#${LINKED_SANDBOXES_ANCHOR}` || route.query[`section`] === `links`,
    (moved) => {
        if (moved) {
            void router.replace(here(page.contacts(), route));
        }
    },
    { immediate: true },
);

// A part that is gone opens the one that holds what it held.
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

        <Stage :at="part" by="section" view="flex flex-col gap-6 pointer-coarse:gap-4">
            <AccessPeople v-if="part === `people`" :open="open" />
            <AccessShared v-else-if="part === `shared`" />
            <AccessWaysIn v-else-if="part === `ways-in`" />
            <AccessAllowed v-else />
        </Stage>
    </div>
</template>
