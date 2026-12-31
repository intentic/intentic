<script setup lang="ts">
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import type { Loaded } from "@intentic/extension-api";
import { Avatar, Await, ContextMenu, type NavGroup, NavRail, Row, RowNote, SkeletonRows, ui, useDevice, useRemembered } from "@intentic/ui";
import { countBadgePlate, countBadgeText } from "@intentic/ui/count-badge";
import { formatAge } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { contactWork } from "../../../models/contacts/contactWork";
import { draftLine, messageDraft } from "../../../models/contacts/messageDrafts";
import { partnerAvatar, sandboxFace } from "../../../models/contacts/sandboxFace";
import { contactsPath } from "../../../models/sandbox/sandboxNav";
import { callLogWords } from "../../../models/contacts/callLog";
import { type ChatList, type ChatPartner, findPartners, partnerBadge, takesMessages } from "../../../models/contacts/conversations";
import { plainLine } from "../../../models/contacts/rich/messageMarkdown";
import { operationAt } from "../../../workbench/operations/operations";
import { useContactMenu } from "./useContactMenu";

// THE CONTACTS, as a messenger lists them (the Contacts page's index): sandboxes asking to be one first, since they wait on
// a person, then everyone this sandbox talks with, the most recently active first. Each row is a face and a name, the
// last thing said (or what about it needs a look: a removal that failed, a key that changed, a task waiting for an Allow, a message not
// delivered; or what the reader wrote to it and never sent), when it last moved, and a count of what waits on the reader
// there. The filter matches a name or an address. A right-click on a contact's row, a long press on a phone, opens what can
// be done with it (contactMenu.ts).

const props = defineProps<{
    list: ChatList;
    /** The contact whose conversation is open. */
    picked: string | undefined;
    /** The contacts somebody is writing at now. */
    writing: ReadonlySet<string>;
    loaded: Loaded<unknown>;
}>();

const t = useT();
// Each row is a link to its conversation (`contacts/<contact>`), so a modified click opens it elsewhere and hover says where.
const linkTo = contactsPath;
const query = useRemembered(`messages.query`, ``, `filter`);

type Item =
    | { readonly kind: `request`; readonly contact: S2sContact }
    | { readonly kind: `partner`; readonly partner: ChatPartner };

const groups = computed((): NavGroup<Item>[] => {
    // Both reads or neither: rows drawn from one alone are reordered and pushed down under the pointer by the other.
    if (props.loaded.state === `waiting`) {
        return [];
    }
    const wanted = query.value.trim().toLowerCase();
    const requests = props.list.requests.filter((contact) => wanted === `` || `${contact.name} ${contact.address}`.toLowerCase().includes(wanted));
    const partners = findPartners(props.list.partners, query.value);
    const shown: NavGroup<Item>[] = [];
    if (requests.length > 0) {
        shown.push({ key: `requests`, label: t(`sandbox.contacts.list.requests`), items: requests.map((contact): Item => ({ kind: `request`, contact })) });
    }
    if (partners.length > 0) {
        const items = partners.map((partner): Item => ({ kind: `partner`, partner }));
        // With nothing else listed, one group of rows needs no heading over it.
        shown.push(requests.length === 0 ? { key: `partners`, items } : { key: `partners`, label: t(`sandbox.contacts.list.conversations`), items });
    }
    return shown;
});

// What the reader wrote to a contact and never sent; not said of the conversation that is open, whose composer holds it.
const draftTo = (partner: ChatPartner): string | undefined =>
    partner.id === props.picked || activeSandboxId.value === undefined || !takesMessages(partner)
        ? undefined
        : draftLine(messageDraft({ sandbox: activeSandboxId.value, contact: partner.id }));

// The row's second line: what about it needs a look first, else that somebody there is writing, else the reader's own
// unsent words, else the last thing said, else its address.
interface RowLine {
    /** What kind of line it is, said ahead of it. */
    readonly lead?: string;
    readonly text: string;
    readonly tone: `danger` | `warning` | `link` | ``;
}
const lineOf = (partner: ChatPartner): RowLine => {
    // It left the list at the press and is back: until its Info is opened, which says why, or a second try takes it out.
    const work = operationAt(contactWork(partner.id));
    if (work?.tag === `remove` && work.state === `failed`) {
        return { text: t(`sandbox.contacts.list.notRemoved`), tone: `danger` };
    }
    if (partner.contact?.state === `key-changed`) {
        return { text: t(`sandbox.contacts.list.keyChanged`), tone: `danger` };
    }
    if (partner.waiting > 0) {
        return { text: t(`sandbox.contacts.list.taskWaiting`, { count: partner.waiting }, partner.waiting), tone: `warning` };
    }
    if (partner.undelivered > 0) {
        return { text: t(`sandbox.contacts.list.undelivered`, { count: partner.undelivered }, partner.undelivered), tone: `danger` };
    }
    if (partner.contact?.state === `pending-out`) {
        return { text: t(`sandbox.contacts.list.pendingOut`), tone: `` };
    }
    if (props.writing.has(partner.id)) {
        return { text: t(`sandbox.contacts.chat.writing`), tone: `link` };
    }
    const draft = draftTo(partner);
    if (draft !== undefined) {
        return { lead: t(`sandbox.contacts.list.draft`), text: draft, tone: `` };
    }
    const last = partner.last;
    if (last === undefined) {
        return { text: partner.contact?.address ?? ``, tone: `` };
    }
    if (last.call !== undefined) {
        const { words, lasted, missed } = callLogWords(last.call, last.direction, t);
        return { text: lasted === undefined ? words : `${words}, ${lasted}`, tone: missed && partner.unread > 0 ? `danger` : `` };
    }
    // Said in one plain line: the words are markdown where they are read (messageMarkdown.ts), and its marks are not words.
    const said = plainLine(last.preview);
    return { text: last.direction === `out` ? t(`sandbox.contacts.list.youSaid`, { text: said }) : said, tone: `` };
};
const { mobile } = useDevice();
// Android asks for a context menu during the hold that opens this one.
const onContextMenu = (partner: ChatPartner, event: Event): void => {
    event.preventDefault();
    if (!mobile.value) {
        openMenu(partner, event);
    }
};
const { items: menuItems, open: openMenu, name: menuName, closed: menuClosed } = useContactMenu();
const TONES = { danger: `text-danger`, warning: `text-warning`, link: `text-link`, "": `` } as const;
</script>

<template>
    <NavRail v-model="query" :groups="groups" filterable :placeholder="t(`sandbox.contacts.list.filter`)" :aria-label="t(`sandbox.contacts.list.label`)">
        <template #row="{ item }">
            <RouterLink v-if="item.kind === `request`" :to="linkTo(item.contact.id)" class="block rounded-md" :data-request="item.contact.id">
                <!-- allow(row-lines): what waits on the reader, where a contact's last words stand on every other row -->
                <Row
                    interactive
                    lead="face"
                    density="dense"
                    :title="item.contact.name"
                    :description="t(`sandbox.contacts.list.wantsToConnect`)"
                    :selected="item.contact.id === picked"
                    class="rounded-md"
                >
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="item.contact.name" :src="sandboxFace(item.contact.fingerprint)" />
                    </template>
                    <template #meta>
                        <span :class="ui.dot({ size: `md`, tone: `primary` })" :aria-label="t(`sandbox.contacts.list.waitsOnYou`)" />
                    </template>
                </Row>
            </RouterLink>
            <RouterLink
                v-else
                v-longpress="mobile ? (event: PointerEvent) => openMenu(item.partner, event) : undefined"
                :to="linkTo(item.partner.id)"
                class="block rounded-md"
                :data-partner="item.partner.id"
                @contextmenu="onContextMenu(item.partner, $event)"
            >
                <Row
                    interactive
                    lead="face"
                    density="dense"
                    :selected="item.partner.id === picked"
                    class="rounded-md"
                >
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="item.partner.name" v-bind="partnerAvatar(item.partner)" />
                    </template>
                    <!-- When it last moved stands on the name's line and what waits on the last words' own, so both lines
                         run the row's whole width: a name and a sentence, cut only where the row ends. -->
                    <template #title>
                        <span class="flex min-w-0 items-baseline gap-2">
                            <span class="min-w-0 flex-1 truncate" :class="partnerBadge(item.partner) > 0 ? `font-semibold` : ``">{{ item.partner.name }}</span>
                            <span v-if="item.partner.lastAt > 0" class="shrink-0 text-2xs font-normal text-subtle tabular-nums">{{ formatAge(item.partner.lastAt) }}</span>
                        </span>
                    </template>
                    <template #description>
                        <span class="flex min-w-0 items-center gap-2">
                            <span class="flex min-w-0 flex-1 items-baseline gap-2">
                                <span class="min-w-0 flex-1 truncate" :class="TONES[lineOf(item.partner).tone]">
                                    <span v-if="lineOf(item.partner).lead" class="mr-1 font-medium text-link" data-draft>{{ lineOf(item.partner).lead }}</span>{{ lineOf(item.partner).text }}
                                </span>
                                <Icon
                                    v-if="item.partner.attention && partnerBadge(item.partner) === 0"
                                    name="exclamation-circle"
                                    class="shrink-0 text-xs text-warning"
                                    :aria-label="t(`sandbox.contacts.list.lookAtIt`)"
                                />
                            </span>
                            <span
                                v-if="partnerBadge(item.partner) > 0"
                                class="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums"
                                :class="countBadgePlate()"
                                :aria-label="t(`sandbox.contacts.list.waitingCount`, { count: partnerBadge(item.partner) }, partnerBadge(item.partner))"
                                >{{ countBadgeText(partnerBadge(item.partner)) }}</span
                            >
                        </span>
                    </template>
                </Row>
            </RouterLink>
        </template>
        <template #empty>
            <Await :of="loaded" imprint="contacts.list">
                <!-- Until it has been seen once: a few contacts as the list draws them, a face beside a name over its last
                     words. -->
                <template #fallback>
                    <div class="flex flex-col gap-0.5" role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
                        <SkeletonRows :rows="4" density="dense" lead="face" description />
                    </div>
                </template>
                <RowNote variant="empty">{{ query.trim() === `` ? t(`sandbox.contacts.list.empty`) : t(`sandbox.contacts.list.noMatch`) }}</RowNote>
            </Await>
        </template>
    </NavRail>
    <ContextMenu ref="menu" :model="menuItems" :header="menuName" @hide="menuClosed" />
</template>
