<script setup lang="ts">
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import type { Loaded } from "@intentic/extension-api";
import { Avatar, Await, NavRail, type NavGroup, Row, RowNote } from "@intentic/ui";
import { countBadgePlate, countBadgeText } from "@intentic/ui/count-badge";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { sandboxAvatar, sandboxFace } from "../../../models/messages/sandboxFace";
import { messagesPath } from "../../../models/sandbox/sandboxNav";
import { type ChatList, type ChatPartner, findPartners, partnerBadge } from "../../../models/messages/conversations";
import { plainLine } from "../../../models/messages/rich/messageMarkdown";
import { type OlderSandbox, olderWaiting } from "../../../models/messages/olderSandboxes";

// THE CONTACTS, as a messenger lists them (the Messages page's index): sandboxes asking to be one first, since they wait on
// a person, then everyone this sandbox talks with, the most recently active first. Each row is a face and a name, the
// last thing said (or what about it needs a look: a key that changed, a task waiting for an Allow, a message not
// delivered), when it last moved, and a count of what waits on the reader there. The filter matches a name or an address.
// Older sandboxes come last, under their own heading: ones on a build from before contacts, reached by a link, which
// trade tasks and no messages (olderSandboxes.ts).

const props = defineProps<{
    list: ChatList;
    /** Sandboxes from before contacts, reached by a link: a maintainer's, so none for anyone else. */
    older?: readonly OlderSandbox[];
    /** The contact whose conversation is open. */
    picked: string | undefined;
    /** The contacts somebody is writing at now. */
    writing: ReadonlySet<string>;
    loaded: Loaded<unknown>;
}>();

const t = useT();
// Each row is a link to its conversation (`messages/<contact>`), so a modified click opens it elsewhere and hover says where.
const linkTo = messagesPath;
const query = ref(``);

type Item =
    | { readonly kind: `request`; readonly contact: S2sContact }
    | { readonly kind: `partner`; readonly partner: ChatPartner }
    | { readonly kind: `older`; readonly older: OlderSandbox };

const groups = computed((): NavGroup<Item>[] => {
    const wanted = query.value.trim().toLowerCase();
    const requests = props.list.requests.filter((contact) => wanted === `` || `${contact.name} ${contact.address}`.toLowerCase().includes(wanted));
    const partners = findPartners(props.list.partners, query.value);
    const shown: NavGroup<Item>[] = [];
    if (requests.length > 0) {
        shown.push({ key: `requests`, label: t(`sandbox.messages.list.requests`), items: requests.map((contact): Item => ({ kind: `request`, contact })) });
    }
    const older = (props.older ?? []).filter((each) => wanted === `` || each.name.toLowerCase().includes(wanted));
    if (partners.length > 0) {
        const items = partners.map((partner): Item => ({ kind: `partner`, partner }));
        // With nothing else listed, one group of rows needs no heading over it.
        const alone = requests.length === 0 && older.length === 0;
        shown.push(alone ? { key: `partners`, items } : { key: `partners`, label: t(`sandbox.messages.list.conversations`), items });
    }
    if (older.length > 0) {
        shown.push({ key: `older`, label: t(`sandbox.messages.older.title`), items: older.map((each): Item => ({ kind: `older`, older: each })) });
    }
    return shown;
});

// The row's second line: what about it needs a look first, else that somebody there is writing, else the last thing said,
// else its address.
interface RowLine {
    readonly text: string;
    readonly tone: `danger` | `warning` | `link` | ``;
}
const lineOf = (partner: ChatPartner): RowLine => {
    if (partner.contact?.state === `key-changed`) {
        return { text: t(`sandbox.messages.list.keyChanged`), tone: `danger` };
    }
    if (partner.waiting > 0) {
        return { text: t(`sandbox.messages.list.taskWaiting`, { count: partner.waiting }, partner.waiting), tone: `warning` };
    }
    if (partner.undelivered > 0) {
        return { text: t(`sandbox.messages.list.undelivered`, { count: partner.undelivered }, partner.undelivered), tone: `danger` };
    }
    if (partner.contact?.state === `pending-out`) {
        return { text: t(`sandbox.messages.list.pendingOut`), tone: `` };
    }
    if (props.writing.has(partner.id)) {
        return { text: t(`sandbox.messages.chat.writing`), tone: `link` };
    }
    const last = partner.last;
    if (last === undefined) {
        return { text: partner.contact?.address ?? ``, tone: `` };
    }
    // Said in one plain line: the words are markdown where they are read (messageMarkdown.ts), and its marks are not words.
    const said = plainLine(last.preview);
    return { text: last.direction === `out` ? t(`sandbox.messages.list.youSaid`, { text: said }) : said, tone: `` };
};
const TONES = { danger: `text-danger`, warning: `text-warning`, link: `text-link`, "": `` } as const;
</script>

<template>
    <NavRail v-model="query" :groups="groups" filterable :placeholder="t(`sandbox.messages.list.filter`)" :aria-label="t(`sandbox.messages.list.label`)">
        <template #row="{ item }">
            <RouterLink v-if="item.kind === `request`" :to="linkTo(item.contact.id)" class="block rounded-md" :data-request="item.contact.id">
                <Row
                    interactive
                    lead="face"
                    density="dense"
                    :title="item.contact.name"
                    :description="t(`sandbox.messages.list.wantsToConnect`)"
                    :selected="item.contact.id === picked"
                    class="rounded-md"
                >
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="item.contact.name" :src="sandboxFace(item.contact.fingerprint)" />
                    </template>
                    <template #meta>
                        <span class="inline-flex size-2 rounded-full bg-primary" :aria-label="t(`sandbox.messages.list.waitsOnYou`)" />
                    </template>
                </Row>
            </RouterLink>
            <RouterLink v-else-if="item.kind === `older`" :to="linkTo(item.older.key)" class="block rounded-md" :data-older-row="item.older.key">
                <Row
                    interactive
                    lead="face"
                    density="dense"
                    :title="item.older.name"
                    :selected="item.older.key === picked"
                    class="rounded-md"
                >
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="item.older.name" />
                    </template>
                    <template #description>
                        <span class="flex min-w-0 items-center gap-2">
                            <span class="min-w-0 flex-1 truncate">{{
                                olderWaiting(item.older) > 0
                                    ? t(`sandbox.messages.list.taskWaiting`, { count: olderWaiting(item.older) }, olderWaiting(item.older))
                                    : item.older.kind === `card`
                                      ? t(`sandbox.messages.older.takes`)
                                      : t(`sandbox.messages.older.hands`)
                            }}</span>
                            <span
                                v-if="olderWaiting(item.older) > 0"
                                class="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums"
                                :class="countBadgePlate()"
                                :aria-label="t(`sandbox.messages.list.waitingCount`, { count: olderWaiting(item.older) }, olderWaiting(item.older))"
                                >{{ countBadgeText(olderWaiting(item.older)) }}</span
                            >
                        </span>
                    </template>
                </Row>
            </RouterLink>
            <RouterLink v-else :to="linkTo(item.partner.id)" class="block rounded-md" :data-partner="item.partner.id">
                <Row
                    interactive
                    lead="face"
                    density="dense"
                    :selected="item.partner.id === picked"
                    class="rounded-md"
                >
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="item.partner.name" v-bind="sandboxAvatar(item.partner.contact?.fingerprint, item.partner.id)" />
                    </template>
                    <!-- When it last moved stands on the name's line and what waits on the last words' own, so both lines
                         run the row's whole width: a name and a sentence, cut only where the row ends. -->
                    <template #title>
                        <span class="flex min-w-0 items-baseline gap-2">
                            <span class="min-w-0 flex-1 truncate" :class="partnerBadge(item.partner) > 0 ? `font-semibold` : ``">{{ item.partner.name }}</span>
                            <span v-if="item.partner.lastAt > 0" class="shrink-0 text-2xs font-normal text-subtle tabular-nums">{{ timeAgo(item.partner.lastAt, { days: true }) }}</span>
                        </span>
                    </template>
                    <template #description>
                        <span class="flex min-w-0 items-center gap-2">
                            <span class="flex min-w-0 flex-1 items-baseline gap-2">
                                <span class="min-w-0 flex-1 truncate" :class="TONES[lineOf(item.partner).tone]">{{ lineOf(item.partner).text }}</span>
                                <Icon
                                    v-if="item.partner.attention && partnerBadge(item.partner) === 0"
                                    name="exclamation-circle"
                                    class="shrink-0 text-xs text-warning"
                                    :aria-label="t(`sandbox.messages.list.lookAtIt`)"
                                />
                            </span>
                            <span
                                v-if="partnerBadge(item.partner) > 0"
                                class="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums"
                                :class="countBadgePlate()"
                                :aria-label="t(`sandbox.messages.list.waitingCount`, { count: partnerBadge(item.partner) }, partnerBadge(item.partner))"
                                >{{ countBadgeText(partnerBadge(item.partner)) }}</span
                            >
                        </span>
                    </template>
                </Row>
            </RouterLink>
        </template>
        <template #empty>
            <Await :of="loaded">
                <RowNote variant="empty">{{ query.trim() === `` ? t(`sandbox.messages.list.empty`) : t(`sandbox.messages.list.noMatch`) }}</RowNote>
            </Await>
        </template>
    </NavRail>
</template>
