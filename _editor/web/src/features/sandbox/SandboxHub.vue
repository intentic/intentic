<script lang="ts">
import { loadChunk } from "@intentic/ui";
import { type Component, defineAsyncComponent } from "vue";
import { SANDBOX_DEFAULT_SECTION } from "../../models/sandbox/sandboxNav";
import { hubOpensOn, lazySection } from "../../workbench/hub/lazySection";
// Access, Extensions and Activity are drawn as they are: their tabs are their frame, the same whatever they read, so they stand
// while the open tab's code is on its way, and each tab's list is the chunk of its own (lazySection.ts).
import SandboxAccess from "./access/SandboxAccess.vue";
import SandboxExtensions from "./extensions/SandboxExtensions.vue";
import SandboxActivity from "./activity/SandboxActivity.vue";
// Usage's tabs and Data protection's step tiles are their frames in the same way: their parts are the chunks
// (SandboxUsage.vue, SandboxDataProtection.vue).
import SandboxUsage from "./usage/SandboxUsage.vue";
import SandboxDataProtection from "./data-protection/SandboxDataProtection.vue";
// Agent's category tabs are its frame too: each category is the chunk (SandboxAgent.vue).
import SandboxAgent from "./overview/SandboxAgent.vue";
// The outline a section's own first read draws, drawn as well while its code is on its way (lazySection.ts).
import GuardrailsOutline from "./guardrails/GuardrailsOutline.vue";
import OverviewOutline from "./overview/outline/OverviewOutline.vue";
import SecretsOutline from "./secrets/SecretsOutline.vue";
import RetentionOutline from "./retention/RetentionOutline.vue";
import AuditOutline from "./audit/AuditOutline.vue";
import PrivacyShieldOutline from "./privacy-shield/PrivacyShieldOutline.vue";
import EnvironmentOutline from "./environment/EnvironmentOutline.vue";
import MapOutline from "./map/MapOutline.vue";
import RolesOutline from "./roles/RolesOutline.vue";
import ContactsOutline from "./contacts/ContactsOutline.vue";
import ModelsOutline from "./models/ModelsOutline.vue";
import CopyOutline from "./copy/CopyOutline.vue";

// Each section's code is a chunk of its own, fetched when the section is first drawn, so a reload of one page does not
// pay for all of them (workbench/hub/lazySection.ts); the rest are warmed at idle once the open one has drawn. Module
// scope, not setup: a stand-in made once keeps its landed chunk across the hub's remounts, so a section drawn once
// draws at once from then on.
const SandboxOverview = lazySection(`SandboxOverview`, () => import("./overview/SandboxOverview.vue"), OverviewOutline);
const SandboxSecrets = lazySection(`SandboxSecrets`, () => import("./secrets/SandboxSecrets.vue"), SecretsOutline);
const SandboxPrivacyShield = lazySection(`SandboxPrivacyShield`, () => import("./privacy-shield/SandboxPrivacyShield.vue"), PrivacyShieldOutline);
const SandboxGuardrails = lazySection(`SandboxGuardrails`, () => import("./guardrails/SandboxGuardrails.vue"), GuardrailsOutline);
const SandboxRetention = lazySection(`SandboxRetention`, () => import("./retention/SandboxRetention.vue"), RetentionOutline);
const SandboxAudit = lazySection(`SandboxAudit`, () => import("./audit/SandboxAudit.vue"), AuditOutline);
const SandboxEnvironment = lazySection(`SandboxEnvironment`, () => import("./environment/SandboxEnvironment.vue"), EnvironmentOutline);
const SandboxMap = lazySection(`SandboxMap`, () => import("./map/SandboxMap.vue"), MapOutline);
const SandboxRoles = lazySection(`SandboxRoles`, () => import("./roles/SandboxRoles.vue"), RolesOutline);
const SandboxContacts = lazySection(`SandboxContacts`, () => import("./contacts/SandboxContacts.vue"), ContactsOutline);
const SandboxModels = lazySection(`SandboxModels`, () => import("./models/SandboxModels.vue"), ModelsOutline);
const SandboxCopy = lazySection(`SandboxCopy`, () => import("./copy/SandboxCopy.vue"), CopyOutline);
// The jobs under an extension's power to start agent runs, with the Jobs page's own setup panel: Agent settings sit above
// the Extensions and Access sections in the feature graph, so the hub hands it down (models/jobs/agentRunJobs.ts).
const AgentRunJobs = defineAsyncComponent(() => loadChunk(() => import("./agent-settings/jobs/AgentRunJobs.vue")));

// The lazy sections by slug, for the warm-up alone: the template's chain is what draws them. Access, Extensions, Activity,
// Usage, Data protection and Agent warm their own parts once drawn.
const SECTIONS = new Map<string, Component>([
    [`overview`, SandboxOverview],
    [`copy`, SandboxCopy],
    [`secrets`, SandboxSecrets],
    [`privacy-shield`, SandboxPrivacyShield],
    [`guardrails`, SandboxGuardrails],
    [`retention`, SandboxRetention],
    [`audit`, SandboxAudit],
    [`environment`, SandboxEnvironment],
    [`map`, SandboxMap],
    [`roles`, SandboxRoles],
    [`contacts`, SandboxContacts],
    [`models`, SandboxModels],
]);
hubOpensOn(`sandboxSettings`, (tab = SANDBOX_DEFAULT_SECTION) => SECTIONS.get(tab));
</script>

<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import type { NavGroup } from "@intentic/ui";
import { computed, provide } from "vue";
import { useRoute } from "vue-router";
import { AGENT_RUN_JOBS } from "../../models/jobs/agentRunJobs";
import {
    GUEST_SECTION,
    isTabbedRow,
    type SandboxNavRow,
    type SandboxSection,
    sandboxBuiltInSlugs,
    sandboxEmbedOf,
    sandboxKeyAllowed,
    sandboxSectionGroups,
    sandboxSectionOf,
    sectionOpens,
} from "../../models/sandbox/sandboxNav";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { useStandingCopy } from "../../models/copies/useStandingCopy";
import { usePanels } from "../../models/extensions/usePanels";
import { type ExtensionsOwed, extensionsOwed, NOTHING_OWED } from "../extensions/extensionsOwed";
import { useExtensionList } from "../extensions/useExtensionList";
import { useWants } from "./secrets/useWants";
import { useAccess } from "../../client/sandbox/access/useAccess";
import type { AccessReason } from "../../client/sandbox/access/accessReason";
import { useTier } from "../../client/sandbox/useTier";
import { selfSettled } from "../../client/sandbox/useMembers";
import AccessGate from "../../components/access/AccessGate.vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { type ActiveExtension, activationBadge, detectActivations } from "../../workbench/views/registry";
import { extensionsSettling } from "../../workbench/views/extensionStatuses";
import ExtensionView from "../../core-views/ExtensionView.vue";
import HubLayout from "../../workbench/hub/HubLayout.vue";
import { type HubTab, hubRowSections } from "../../workbench/hub/hubNav";
import { hubWorkKey } from "../../workbench/operations/hubSection";
import { hubWorkRunning } from "../../workbench/hub/hubWork";
import { useSectionWarmup } from "../../workbench/hub/lazySection";
import { useHubSearchPanel } from "../../workbench/hub/useHubSearchPanel";
import { sourcesNeedingSomeone } from "./models/modelSources";
import { useModelSources } from "./models/useModelSources";
import { providerDisplayLabel } from "../../models/providers/providerCatalog";
import { useChat } from "../../models/conversations/run/useChat";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import OrgHeldSection from "../organisations/OrgHeldSection.vue";
import { useOrgPolicy } from "../../client/sandbox/access/useOrgPolicy";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../lib/routes/links";
import SectionLink from "../../parts/sandbox/SectionLink.vue";

// One home for the active sandbox, reached from the rail's chip; the selected section lives in the URL, and only it
// mounts (composables are module singletons, so remounting is cheap). Index is the hub's own sections (sandboxNav.ts,
// shared with the palette's "Sandbox: …" destinations), then every extension-contributed `sandbox`-surface view, which
// renders a body through ExtensionView rather than its own Page. A section may draw one first-party extension's view as
// a part of its own (Activity draws the Activity extension's turns), and that view is then no row of its own. A row may
// stand for several sections (Privacy & safety, Records), which the layout draws as tabs above the one open; each is
// still a section of its own here, mounted by its slug, as is a page a section opens (Copy from another sandbox, under
// Environment), which the layout draws with the way back over it.

const t = useT();

provide(AGENT_RUN_JOBS, AgentRunJobs);

const DEFAULT = SANDBOX_DEFAULT_SECTION;
// A role a link names (`?open=<id>`, the chat rail's Edit role), or a thread on Contacts, handed to its page to land on open.
const route = useRoute();
const openRole = computed(() => (typeof route.query[`open`] === `string` ? route.query[`open`] : undefined));

// The route these sections live on, and half of the address their long-running work reports under.
const HUB = `sandbox`;

// The count the index carries, and whatever is running behind the row. Extensions counts what waits for a person there
// (extensionsOwed.ts), in the worst tone it holds: an approval or a broken one, or an update, which is news since the old
// version still runs. Models counts what needs a person (an
// account to sign in again or verify, a seat only an admin can restore, a sign-in that ended without connecting) as a
// warning, since a model that cannot serve is a turn that will not run. Secrets counts the credentials agents asked the
// owner's computers for that wait on an answer (secrets/useWants.ts), as info: the answer is given in Passwords on that
// computer, and the turn that asked is woken by it. A run is not an errand, so it adds no count of its own: it rides
// `running`, which the row draws as a turning mark, and a sign-in waiting on the reader is one.
interface Counts {
    readonly extensions: ExtensionsOwed;
    readonly models: number;
    readonly wants: number;
}
const countOf = (slug: string, counts: Counts): number => {
    switch (slug) {
        case `extensions`:
            return counts.extensions.total;
        case `models`:
            return counts.models;
        case `secrets`:
            return counts.wants;
        default:
            return 0;
    }
};
const sectionBadge = (slug: string, counts: Counts, running: string | undefined): ViewBadge | undefined => {
    const count = countOf(slug, counts);
    if (count === 0 && running === undefined) {
        return undefined;
    }
    const badge: { -readonly [K in keyof ViewBadge]: ViewBadge[K] } = {};
    if (count > 0) {
        badge.count = count;
        badge.tone = slug === `models` ? `warning` : slug === `extensions` ? counts.extensions.tone : `info`;
        if (slug === `models` || slug === `extensions`) {
            badge.tooltip = t(`connect.modelSources.badgeNeedsYou`, { count }, count);
        }
        if (slug === `secrets`) {
            badge.tooltip = t(`sandbox.sandboxSecrets.wantsBadge`, { count }, count);
        }
    }
    if (running !== undefined) {
        badge.running = running;
    }
    return badge;
};

const sandbox = useSandbox();
const { hidden: orgHidden } = useOrgPolicy();
// The hub's own sections, which an organisation's lock wraps; an extension's view is never one an organisation holds.
const builtIn = computed(() => sandboxBuiltInSlugs());
// Operating surfaces need the top revokable grant too; the daemon enforces it, this just keeps the index honest.
const { canShip, isGuest } = useTier();
// A guest's hub is one section, so it opens on it rather than on an overview the daemon would refuse.
const defaultSlug = computed(() => (isGuest.value ? GUEST_SECTION : DEFAULT));

// A section held for maintainers, reached by a link or a bookmark by someone below: it is still an address, which draws
// who it is for and the way to ask in the section's place, never the section itself (its reads would only be refused).
// A guest's fence keeps it off every section but its own (shell/guestFence.ts), so nothing is withheld for one here.
// Until the tier is known, a held section draws nothing rather than mounting for whoever this turns out to be.
// A part of the sandbox given to someone below (sandboxNav.ts `right`) opens its section for them, so their tier is not
// known until their own answer, which names those parts, has landed.
const MAINTAINERS: AccessReason = { kind: `tier`, floor: `maintainer` };
const { tier: knownTier, holds } = useAccess();
const settled = selfSettled();
const tierKnown = computed(() => knownTier.value !== undefined && settled.value);
const held = (slug: string): boolean => sandboxSectionOf(slug)?.maintainer === true;
const opens = (row: SandboxSection): boolean => sectionOpens(row, canShip.value, holds);
const withheld = computed<readonly string[]>(() =>
    tierKnown.value && !isGuest.value && !canShip.value
        ? [...builtIn.value].filter((slug) => {
              const section = sandboxSectionOf(slug);
              return section !== undefined && !opens(section) && !orgHidden.value.has(slug);
          })
        : [],
);
const placeOf = (slug: string): string => sandboxSectionOf(slug)?.label ?? slug;
const { allPanels: panels, isLoading } = usePanels();
const { capabilities } = useCapabilities();
// What Extensions' row says without being opened, read off the daemon's own list, for whoever may act on it.
const { entries: extensionEntries, pending: unapproved, invalid, unlisted } = useExtensionList();
const extensionsWaiting = computed(() =>
    canShip.value
        ? extensionsOwed({ entries: extensionEntries.value, pending: unapproved.value, invalid: invalid.value, unlisted: unlisted.value })
        : NOTHING_OWED,
);

// What Models' row says without being opened: sources that need a person, plus a sign-in that ended badly, and the one in
// flight as the row's turning mark.
const sources = useModelSources();
const { liveSignIn, signInFailure } = useChat();
const modelsNeedingSomeone = computed(() => sourcesNeedingSomeone(sources.value) + (signInFailure.value === undefined ? 0 : 1));

// What Secrets' row says without being opened: the wants still waiting, read only by a reader the section opens for,
// since the daemon refuses the read to anyone else.
const secretsOpen = computed(() => {
    const section = sandboxSectionOf(`secrets`);
    return section !== undefined && !isGuest.value && opens(section);
});
const { needs: wantNeeds } = useWants(secretsOpen);
const wantsWaiting = computed(() => wantNeeds.value.filter((need) => need.state === `pending`).length);

// What a section started reports itself through the ledger as it runs (hubWork.ts), the environment build the platform
// runs for a hosted sandbox included.
// The daemon's own copying goes on with no window open, so it is read rather than reported.
const copyOpen = computed(() => {
    const section = sandboxSectionOf(`copy`);
    return section !== undefined && !isGuest.value && opens(section);
});
const { going: copying } = useStandingCopy(copyOpen);
const runningIn = (slug: string): string | undefined => {
    const reported = hubWorkRunning(hubWorkKey(HUB, slug), sandbox.activeSandboxId.value);
    if (reported !== undefined) {
        return reported;
    }
    if (slug === `models` && liveSignIn.value !== undefined) {
        return t(`connect.modelSources.signingInTo`, { provider: providerDisplayLabel(liveSignIn.value.provider) });
    }
    return slug === `copy` && copying.value !== undefined ? t(`sandbox.copy.copyingFrom`, { name: copying.value.from.name }) : undefined;
};

const activations = computed<readonly ActiveExtension[]>(() =>
    detectActivations(panels.value, capabilities.value).filter(({ extension }) => extension.surface === `sandbox`),
);
// A colliding activation key is dropped, not shadowed by the v-if chain: built-ins own their names.
const contributed = computed<readonly ActiveExtension[]>(() =>
    activations.value.filter(({ activation }) => sandboxKeyAllowed(activation.key, isGuest.value)),
);
const extensionFor = (slug: string): ActiveExtension | undefined => contributed.value.find(({ activation }) => activation.key === slug);

// Which sections there are is not known until the repositories are read and every extension has run: a section not found
// before that is late, not missing. It waits as the view it will be (ExtensionView `waiting`), and its address is left
// alone. Until 2026-12-23 a cold load of Ports or Public drew nothing at all until its extension had registered.
const viewsPending = computed(() => isLoading.value || extensionsSettling());
// Remembered apart from the same view at its own address (`ext/<id>`), which is a page wide where a section is a column.
const viewImprint = (slug: string): string => `hub:ext/${slug}`;

// The view a section draws as a part of its own, if the one extension it names contributes it now: switched off or not
// yet loaded, the section goes without that part.
const embedded = (slug: string): ActiveExtension | undefined => {
    const owner = sandboxEmbedOf(slug);
    return owner === undefined ? undefined : activations.value.find((active) => active.owner === owner && active.activation.key === slug);
};

// Activation's own icon and badge, no room for them in the rail strip. Unknown or missing icon falls back to the icon
// set's generic glyph.
const contributedRow = (active: ActiveExtension): HubTab => ({
    slug: active.activation.key,
    label: active.activation.title,
    icon: (active.activation.icon ?? `th-large`) as HubTab[`icon`],
    badge: activationBadge(active),
});

// One section as this reader's index draws it: a built-in with this reader's gating, the two live counts and whatever
// is running laid over it.
const sectionOf = (row: SandboxSection): readonly HubTab[] => {
    if (isGuest.value ? row.slug !== GUEST_SECTION : !opens(row)) {
        return [];
    }
    // Below maintainer, a section that embeds a view is that view alone (Activity is a member's turns), so without it the
    // reader would open an empty page.
    if (row.embeds !== undefined && !canShip.value && embedded(row.slug) === undefined) {
        return [];
    }
    // A section the sandbox's organisation hides leaves the index (client/sandbox/access/useOrgPolicy.ts), as does one drawn from a
    // route this sandbox's daemon does not serve.
    if (orgHidden.value.has(row.slug) || (row.route !== undefined && !supportsRoute(row.route))) {
        return [];
    }
    return [
        {
            ...row,
            badge: sectionBadge(
                row.slug,
                { extensions: extensionsWaiting.value, models: modelsNeedingSomeone.value, wants: wantsWaiting.value },
                runningIn(row.slug),
            ),
        },
    ];
};

// One table row: a section with the pages opened from inside it, or a tabbed row of the parts this reader may open, which
// leaves the index with none of them. The index shows nothing of a part or a page but its row, so whatever runs behind one
// turns the row's mark; none carries a count, so a run is all it has to pass up. A page whose section this reader has not
// (an organisation that hides Environment still lets files be copied in) stands in its place.
const runningAmong = (sections: readonly HubTab[]): string | undefined =>
    sections.find((section) => section.badge?.running !== undefined)?.badge?.running;
const rowOf = (row: SandboxNavRow): readonly HubTab[] => {
    if (isTabbedRow(row)) {
        const parts = row.parts.flatMap(sectionOf);
        const running = runningAmong(parts);
        return parts.length === 0
            ? []
            : [{ slug: row.key, label: row.label, icon: row.icon, parts, badge: running === undefined ? undefined : { running } }];
    }
    const pages = (row.pages ?? []).flatMap(sectionOf);
    const [section] = sectionOf(row);
    if (section === undefined || pages.length === 0) {
        return section === undefined ? pages : [section];
    }
    const running = section.badge?.running ?? runningAmong(pages);
    return [{ ...section, pages, badge: running === undefined ? section.badge : { ...section.badge, running } }];
};

// The table's own grouping, kept intact, then whatever extensions add.
const groups = computed<readonly NavGroup<HubTab>[]>(() => [
    ...sandboxSectionGroups()
        .map((group) => ({ key: group.key, label: group.label, items: group.items.flatMap(rowOf) }))
        .filter((group) => group.items.length > 0),
    ...(contributed.value.length === 0
        ? []
        : [{ key: `contributed`, label: t(`sandbox.sandboxHub.addedByExtensions`), items: contributed.value.map(contributedRow) }]),
]);

// Finds a page or a single setting here or in Settings, by name: a setting is often a page and a category deep, and
// sometimes in the other hub (useHubSearchPanel.ts).
const search = useHubSearchPanel(HUB);

// Warms the sections this reader's index offers, in its order, after the open one: a guest's one section, or a member's
// handful, never the ones they cannot open.
useSectionWarmup(() => groups.value.flatMap((group) => group.items.flatMap(hubRowSections)).map((tab) => SECTIONS.get(tab.slug)));
</script>

<template>
    <HubLayout
        :title="t(`shared.settings`)"
        :route-name="HUB"
        :default-slug="defaultSlug"
        :addressable="isGuest"
        :groups="groups"
        :withheld="withheld"
        :ready="!viewsPending"
        :search="search"
        :section-icons="true"
    >
        <template #default="{ slug }">
            <AccessGate v-if="withheld.includes(slug)" :reason="MAINTAINERS" :place="placeOf(slug)" />
            <!-- Nothing until the tier is known: a maintainer's section must not send its reads for someone below. -->
            <template v-else-if="held(slug) && !tierKnown" />
            <!-- An organisation's lock draws the section read-only; every personal sandbox passes straight through. -->
            <OrgHeldSection v-else-if="builtIn.has(slug)" :slug="slug">
                <SandboxOverview v-if="slug === `overview`" />
                <SandboxCopy v-else-if="slug === `copy`" />
                <SandboxUsage v-else-if="slug === `usage`" />
                <SandboxSecrets v-else-if="slug === `secrets`" />
                <SandboxDataProtection v-else-if="slug === `data-protection`" />
                <SandboxPrivacyShield v-else-if="slug === `privacy-shield`" />
                <SandboxGuardrails v-else-if="slug === `guardrails`" />
                <SandboxRetention v-else-if="slug === `retention`" />
                <SandboxActivity v-else-if="slug === `activity`" :turns="embedded(`activity`) !== undefined || viewsPending">
                    <template #turns>
                        <ExtensionView
                            :extension="embedded(`activity`)?.extension"
                            :activation="embedded(`activity`)?.activation"
                            :imprint="viewImprint(`activity`)"
                            :waiting="viewsPending"
                            section
                        />
                    </template>
                </SandboxActivity>
                <!-- The audit log, then the way to how it is kept (Keeping), as each of Activity's records ends on its settings. -->
                <div v-else-if="slug === `audit`" class="flex flex-col gap-6">
                    <SandboxAudit />
                    <SectionLink :text="t(`sandbox.sandboxAudit.keepingSettings`)" :to="here(page.sandboxSettings(`retention`, { hash: `setting-retention-audit` }))" :label="t(`sandbox.sandboxNav.retention`)" />
                </div>
                <SandboxEnvironment v-else-if="slug === `environment`" />
                <SandboxMap v-else-if="slug === `map`" :models="sources" />
                <SandboxAccess v-else-if="slug === `access`" :open="openRole" />
                <SandboxRoles v-else-if="slug === `roles`" :open="openRole" />
                <SandboxContacts v-else-if="slug === `contacts`" />
                <SandboxModels v-else-if="slug === `models`" />
                <SandboxAgent v-else-if="slug === `agent`" />
                <SandboxExtensions v-else-if="slug === `extensions`" />
            </OrgHeldSection>
            <!-- Extension-contributed sections, with the same error boundary and lazy-view cache the rail's routed host uses. -->
            <ExtensionView
                v-else-if="extensionFor(slug) !== undefined || viewsPending"
                :extension="extensionFor(slug)?.extension"
                :activation="extensionFor(slug)?.activation"
                :imprint="viewImprint(slug)"
                :waiting="viewsPending"
                section
            />
        </template>
    </HubLayout>
</template>
