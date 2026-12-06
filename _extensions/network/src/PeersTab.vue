<!-- The authors and sandboxes this one follows, by an author's intentic-network/4 envelopes or a sandbox's older
     intentic-network/1 log (and a v2 log or v3 author the backend has not moved to v4 yet): how far each is backed
     (L0–L3), how much of it is held or verified and witnessed, which device keys have gaps or signed twice at one count,
     and any held one with why; follow a new one by author id or address, or find one through the guides this sandbox trusts. -->
<script setup lang="ts">
import { Button, Row, RowGroup, RowNote, SegmentedControl, StatusBadge, timeAgo, ui, useNow } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "./i18n.js";
import type { DiscoverHitView, PeerView } from "./wire";

const { peers, canWrite, busy, hits, searching } = defineProps<{
    peers: readonly PeerView[];
    canWrite: boolean;
    busy: boolean;
    hits: readonly DiscoverHitView[] | undefined;
    searching: boolean;
}>();
// What a follow reads: an author's intentic-network/4 envelopes, or a sandbox's intentic-network/1 log. Nothing new is
// followed as `intentic2` or `intentic3`: the backend moves those sources to v4 by itself when their locator proves one.
type FollowKind = `intentic4` | `intentic`;
const emit = defineEmits<{ follow: [address: string, kind: FollowKind]; release: [sourceId: string]; search: [type: string, keyword: string] }>();
const now = useNow();

const address = ref(``);
const keyword = ref(``);
const type = ref(``);
const kind = ref<FollowKind>(`intentic4`);
const kinds = computed(() => [
    { value: `intentic4` as const, label: t(`peers.protocol.4`) },
    { value: `intentic` as const, label: t(`peers.protocol.1`) },
]);

// A guide answers with a v1 catalog, so a sandbox found there is followed by its v1 log.
const follow = (target: string, as: FollowKind = kind.value): void => {
    if (target.trim() !== ``) {
        emit(`follow`, target.trim(), as);
        address.value = ``;
    }
};

const levelVariant = (level: PeerView[`level`]): `success` | `info` | `neutral` => (level >= 2 ? `success` : level === 1 ? `info` : `neutral`);

// A v4 author is counted in envelopes: `verified` is how many this node holds, `declared` the sum of each device key's
// highest count known. A v1 log, or a v2/v3 source still waiting to move, is counted in entries verified against its checkpoint.
const describe = (peer: PeerView): string => {
    const parts = [
        peer.address,
        peer.protocol === 4 ? t(`peers.holds`, { held: peer.verified, known: peer.declared }) : t(`peers.completeness`, { verified: peer.verified, declared: peer.declared }),
    ];
    if (peer.witnesses > 0) {
        parts.push(t(`peers.witnessed`, { count: peer.witnessed, of: peer.witnesses }));
    }
    if (peer.passkeyShare > 0) {
        parts.push(t(`peers.passkeyShare`, { percent: Math.round(peer.passkeyShare * 100) }));
    }
    if (peer.syncedAt !== null) {
        parts.push(t(`peers.synced`, { when: timeAgo(peer.syncedAt, { now: now.value }) }));
    }
    return parts.join(` · `);
};

// A v4 author's device keys worth a line: one with a gap (fewer envelopes held than its highest count) or flagged (two
// envelopes at one count: a cloned or stolen key; both are kept). Shown, not judged: the author stays followed.
type CoverageKey = NonNullable<PeerView[`coverage`]>[number];
const notableKeys = (peer: PeerView): readonly CoverageKey[] => (peer.coverage ?? []).filter((entry) => entry.flagged || entry.held < entry.max);
const anyFlagged = (peer: PeerView): boolean => (peer.coverage ?? []).some((entry) => entry.flagged);
const shortKey = (key: string): string => (key.length > 16 ? `${key.slice(0, 12)}…` : key);

// The holders a v4 read weighed, best coverage first: each one's role, what it held of the author, whether the read took
// anything from it, and a failed spot check (it ranks last here from then on).
type Ranked = NonNullable<PeerView[`ranked`]>[number];
const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);
const rankedWords = (holder: Ranked): string => {
    const parts = [`${hostOf(holder.url)} · ${t(`roles.holderRole.${holder.role}`)}`, t(`peers.rankedHeld`, { held: holder.held, known: holder.known })];
    if (holder.via !== undefined) {
        parts.push(t(`peers.rankedVia`, { guide: hostOf(holder.via) }));
    }
    if (!holder.answered) {
        parts.push(t(`peers.rankedSilent`));
    }
    return parts.join(` · `);
};

const vouchWords = (peer: PeerView): string =>
    peer.vouches.map((vouch) => `${vouch.trusted ? `✓` : `·`} ${vouch.issuer}: ${Object.entries(vouch.claims).map(([key, value]) => `${key}=${value}`).join(`, `)}`).join(`\n`);
</script>

<template>
    <div class="flex flex-col gap-4">
        <RowGroup v-if="canWrite" :label="t(`peers.follow`)">
            <RowNote variant="block"><div class="flex flex-col gap-2">
                <SegmentedControl v-model="kind" :options="kinds" size="xs" :aria-label="t(`peers.protocolLabel`)" />
                <div class="flex flex-wrap gap-2">
                    <input v-model="address" :class="ui.input({ size: `sm` }, `min-w-64 flex-1`)" :placeholder="kind === `intentic4` ? t(`peers.authorPlaceholder`) : t(`peers.addressPlaceholder`)" spellcheck="false" @keydown.enter="follow(address)" />
                    <Button :label="t(`peers.followButton`)" size="small" tier="accent" :loading="busy" :disabled="address.trim() === ``" @click="follow(address)" />
                </div>
                <p class="text-2xs text-subtle">{{ t(`peers.protocolHint.${kind === `intentic4` ? 4 : 1}`) }}</p>
            </div></RowNote>
        </RowGroup>

        <RowGroup :label="t(`peers.title`)">
            <Row v-for="peer in peers" :key="peer.sourceId" :title="peer.name" :description="describe(peer)" :tone="peer.state === `ok` ? undefined : `danger`">
                <template #meta>
                    <StatusBadge variant="neutral" :label="t(`peers.version.${peer.protocol}`)" size="sm" />
                    <StatusBadge :variant="levelVariant(peer.level)" :label="t(`peers.level.${peer.level}`)" size="sm" />
                    <StatusBadge v-if="peer.state === `equivocation`" variant="danger" :label="t(`peers.equivocation`)" size="sm" />
                    <StatusBadge v-else-if="peer.state === `held`" variant="warning" :label="t(`peers.held`)" size="sm" />
                    <StatusBadge v-if="anyFlagged(peer)" variant="warning" :label="t(`peers.flagged`)" size="sm" />
                </template>
                <template v-if="canWrite && peer.state !== `ok` && peer.protocol !== 4" #control>
                    <Button :label="t(`peers.release`)" size="small" tier="quiet" :disabled="busy" @click="emit(`release`, peer.sourceId)" />
                </template>
                <template v-if="peer.problem !== null || peer.vouches.length > 0 || peer.protocol === 4" #below>
                    <p v-if="peer.problem !== null" :class="[`text-2xs`, peer.state === `ok` ? `text-warning` : `text-danger`]">{{ peer.problem.replace(/\.?$/u, `.`) }}{{ peer.hasEvidence ? ` ${t(`peers.evidenceKept`)}` : `` }}</p>
                    <template v-if="peer.protocol === 4">
                        <ul v-if="(peer.ranked ?? []).length > 0" class="flex flex-col gap-0.5" :aria-label="t(`peers.rankedLabel`)">
                            <li v-for="holder in peer.ranked" :key="holder.url" class="flex flex-wrap items-center gap-1.5 break-all text-2xs text-muted">
                                <span>{{ rankedWords(holder) }}</span>
                                <StatusBadge v-if="holder.used" variant="success" :label="t(`peers.rankedUsed`)" size="sm" />
                                <StatusBadge v-if="holder.check === `passed`" variant="neutral" :label="t(`peers.checkPassed`)" size="sm" />
                                <StatusBadge v-else-if="holder.check === `failed`" variant="danger" :label="t(`peers.checkFailed`, { counts: (holder.missed ?? []).join(`, `) })" size="sm" />
                            </li>
                        </ul>
                        <p v-else-if="(peer.holders ?? []).length > 0" class="break-all text-2xs text-muted">{{ t(`peers.holders`, { holders: (peer.holders ?? []).join(`, `) }) }}</p>
                        <p v-for="entry in notableKeys(peer)" :key="entry.key" :class="[`break-all text-2xs`, entry.flagged ? `text-warning` : `text-muted`]" :title="entry.key">
                            {{ t(`peers.keyCoverage`, { key: shortKey(entry.key), held: entry.held, max: entry.max }) }}{{ entry.flagged ? ` · ${t(`peers.keyFlagged`)}` : `` }}
                        </p>
                    </template>
                    <p v-if="peer.vouches.length > 0" class="whitespace-pre-line text-2xs text-muted">{{ vouchWords(peer) }}</p>
                </template>
            </Row>
            <RowNote v-if="peers.length === 0">{{ t(`peers.empty`) }}</RowNote>
        </RowGroup>

        <RowGroup :label="t(`discover.title`)">
            <RowNote variant="block"><div class="flex flex-col gap-2">
                <div class="flex flex-wrap gap-2">
                    <select v-model="type" :class="ui.input({ size: `sm` }, `w-auto`)">
                        <option value="">{{ t(`discover.anyType`) }}</option>
                        <option value="SocialMediaPosting">{{ t(`discover.types.posts`) }}</option>
                        <option value="Article">{{ t(`discover.types.articles`) }}</option>
                        <option value="BlogPosting">{{ t(`discover.types.blogPosts`) }}</option>
                    </select>
                    <input v-model="keyword" :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)" :placeholder="t(`discover.keyword`)" @keydown.enter="emit(`search`, type, keyword)" />
                    <Button :label="t(`discover.search`)" size="small" tier="quiet" :loading="searching" @click="emit(`search`, type, keyword)" />
                </div>
                <p class="text-2xs text-subtle">{{ t(`discover.hint`) }}</p>
            </div></RowNote>
            <Row v-for="hit in hits ?? []" :key="hit.address" :title="hit.name" :description="`${hit.address} · ${hit.types.join(`, `)}${hit.keywords.length ? ` · ${hit.keywords.join(`, `)}` : ``} · ${t(`discover.via`, { guide: hit.via })}`">
                <template v-if="canWrite" #control>
                    <Button :label="t(`peers.followButton`)" size="small" tier="quiet" :disabled="busy || peers.some((peer) => peer.protocol === 1 && peer.address === hit.address)" @click="follow(hit.address, `intentic`)" />
                </template>
            </Row>
            <RowNote v-if="hits !== undefined && hits.length === 0">{{ t(`discover.none`) }}</RowNote>
        </RowGroup>
    </div>
</template>
