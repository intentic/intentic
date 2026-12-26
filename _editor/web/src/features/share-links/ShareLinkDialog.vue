<!-- The one Share panel, for whatever is shared: a file, a folder, a conversation, a chat's page, a running app. It asks
     what (the head: the thing under the name its readers see, renamed where it is read), then how (2026-12-19):
     - Live, from this sandbox and only while it runs: a file or folder copied into `public/`, a conversation as a shared
       link this sandbox keeps itself, an app's port forwarded.
     - Snapshot: a shared link the platform keeps, which opens while this sandbox is off. An app has none; a sandbox the
       platform keeps no copies for says why.
     A shared link opens to anyone who has it, with a password, or (a Snapshot's) to the people invited to sign in.
     Above the answers, what it is shared as already, each to copy, update or stop. A link already made opens here too, to
     change who may open it. It hangs off the press that opened it where there is one (ShareLinkFrame.vue). -->
<script setup lang="ts">
import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { AddressField, Button, ChoiceRows, type ChoiceRow, explorerColorClass, Icon, type IconName, iconForEntry, InlineRename, LeaveAsk, Notice, shownAddress, useAddressShare, writeClipboard } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, useId, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../lib/queryKeys";
import { here, page } from "../../lib/routes/links";
import { answerShareLink, awaitShareLink, shareLinkAsk, type ShareLinkTarget } from "../../models/share-links/shareLinkAsk";
import { defaultHow, liveHeld, type ShareHow, type ShareSource, snapshotHeld } from "../../models/share-links/shareHow";
import { createPage, sharesPages } from "../../models/share-links/olderPages";
import { createInput, defaultTitle, draftOf, draftProblem, keptHere, newDraft, type ShareDraft, settingsInput, TITLE_MAX } from "../../models/share-links/shareLinkDraft";
import { HOW_GLYPH, heldWords, shareHeading } from "../../models/share-links/shareLinkWords";
import { howOf } from "../../models/share-links/sharedAlready";
import { shareLinks, useShareLinks } from "../../models/share-links/useShareLinks";
import { useOperation } from "../../workbench/operations/operations";
import ShareAlready from "./ShareAlready.vue";
import ShareLinkForm from "./ShareLinkForm.vue";
import ShareLinkFrame from "./ShareLinkFrame.vue";

const t = useT();
// The Share dialog speaks to the sandbox it was opened in: the active one, where the shell mounts it.
const queryClient = useQueryClient();

const { target, anchor } = defineProps<{ target: ShareLinkTarget; anchor?: HTMLElement | undefined }>();
const emit = defineEmits<{ close: [link: ShareLink | undefined] }>();

const { list, error, retry, invalidate, answered } = useShareLinks();
// The ask this dialog was opened for, which a press in the air answers once it lands (shareLinkAsk.ts).
const ask = shareLinkAsk.value;

const editId = `id` in target ? target.id : undefined;
const editing = computed(() => (editId === undefined ? undefined : list.value?.links.find((link) => link.id === editId)));
const source = computed((): ShareSource | undefined => (`source` in target ? target.source : editing.value?.source));
const subject = computed(() => {
    const at = source.value;
    if (at === undefined) {
        return ``;
    }
    if (at.kind === `app`) {
        return `app:${at.runner ?? ``}:${at.port ?? at.url ?? ``}`;
    }
    return at.kind === `conversation` ? at.conversationId : at.path;
});

// Each act is the subject's rather than the dialog's (ChatShareDialog's reason): closed mid-way and opened again, a press
// still in the air is still held, and a share once made waits here until Done puts it away, being a link to pass on.
// A Create pressed before the sandbox said whether it can make the link is this run too, waiting for that answer: it
// makes nothing (undefined) where the answer is no, and the form says why. What is Live without a link record (a copy in
// `public/`, a forwarded port) is a run of its own, answering the address.
const making = useOperation<ShareLink | undefined>(() => `share-links/new/${subject.value}`);
const changing = useOperation<ShareLink>(() => `share-links/${editId ?? ``}/settings`);
const retrying = useOperation<ShareLink>(() => `share-links/${making.value.value?.id ?? ``}/update`);
const going = useOperation<{ readonly url: string | undefined }>(() => `share/live/${subject.value}`);

const draft = ref<ShareDraft>(`source` in target ? newDraft(target.source, target.title) : newDraft({ kind: `file`, path: `-` }));
// A link being changed is read into the form once its list has answered, and never again: a refresh on focus must not
// wipe what the reader is typing.
const seeded = ref(editId === undefined);
// What it opened on: a password and the people invited are typed here and kept nowhere, so closing it changed asks.
const opened = ref(JSON.stringify(draft.value));
watch(
    editing,
    (link) => {
        if (link !== undefined && !seeded.value) {
            draft.value = draftOf(link);
            opened.value = JSON.stringify(draft.value);
            seeded.value = true;
        }
    },
    { immediate: true },
);

// HOW: the reader's pick, else Snapshot where one can be made (shareHow.ts). A pick the sandbox then turns out unable to
// make falls to the other; a press already in the air keeps the way it was pressed for.
const held = computed(() => ({ snapshot: snapshotHeld(source.value, list.value), live: liveHeld(source.value, list.value) }));
const picked = ref<ShareHow>();
const how = computed((): ShareHow => {
    if (editId !== undefined) {
        return editing.value === undefined ? `snapshot` : howOf(editing.value);
    }
    const pick = picked.value ?? defaultHow(source.value, list.value);
    const other = pick === `live` ? `snapshot` : `live`;
    return held.value[pick] !== undefined && held.value[other] === undefined ? other : pick;
});
const nothingToDo = computed(() => editId === undefined && held.value.live !== undefined && held.value.snapshot !== undefined);

// Whether this is about a shared link, with a title, someone to open it and a date: one already made, a Snapshot, or a
// conversation shared Live, which this sandbox then keeps itself (`fromHere`).
const chat = computed(() => source.value?.kind === `conversation`);
const linked = computed(() => editId !== undefined || chat.value || how.value === `snapshot`);
const fromHere = computed(() => linked.value && how.value === `live`);
// compat(daemon<1.470.0): its page opens to anyone with the link, so nothing about that is asked.
const paged = computed(() => chat.value && sharesPages(list.value));
const asked = computed((): ShareDraft => {
    if (!fromHere.value) {
        return draft.value;
    }
    return paged.value ? { ...keptHere(draft.value), access: `link` } : keptHere(draft.value);
});

const howId = useId();
const HOWS = computed((): ChoiceRow<ShareHow>[] => [
    {
        value: `live`,
        title: t(`shareLinks.how.live`),
        note:
            held.value.live !== undefined
                ? heldWords(held.value.live)
                : chat.value && !paged.value
                  ? t(`shareLinks.shareLinkDialog.liveMade`)
                  : t(`shareLinks.how.liveNote`),
        disabled: held.value.live !== undefined,
    },
    {
        value: `snapshot`,
        title: t(`shareLinks.how.snapshot`),
        note: held.value.snapshot === undefined ? t(`shareLinks.how.snapshotNote`) : heldWords(held.value.snapshot),
        disabled: held.value.snapshot !== undefined,
    },
]);

const pressed = ref(false);
const problem = computed(() => (source.value === undefined || !linked.value ? undefined : draftProblem(asked.value, editing.value?.access)));

type Phase = `asking` | `failed` | `missing` | `form` | `made`;
const phase = computed((): Phase => {
    if (making.value.value !== undefined || going.value.value !== undefined) {
        return `made`;
    }
    if (list.value === undefined) {
        // A new share's form is drawn at once, a press for a link held until the sandbox says whether it can make one.
        return error.value !== undefined ? `failed` : editId === undefined ? `form` : `asking`;
    }
    if (editId !== undefined && editing.value === undefined) {
        return `missing`;
    }
    return `form`;
});

const made = computed(() => retrying.value.value ?? making.value.value);
const address = computed(() => made.value?.url ?? going.value.value?.url);
const madeHow = computed((): ShareHow => (made.value === undefined ? `live` : howOf(made.value)));
const heading = computed(() => (editId !== undefined ? t(`shareLinks.shareLinkDialog.changeAccess`) : shareHeading(source.value?.kind ?? `file`)));

// THE HEAD OF EVERY STEP: what is shared, as its own glyph (the tree's, for a file or folder), under the title its
// readers will see. Renamed in place while the answers are open and a title goes with it, as with any shared link. A file
// or folder shared live keeps its own name, an app the name it runs under.
const naming = useTemplateRef<InstanceType<typeof InlineRename>>(`naming`);
const subjectGlyph = computed((): { readonly icon: IconName; readonly tint: string } | undefined => {
    const at = source.value;
    if (at === undefined) {
        return undefined;
    }
    if (at.kind === `conversation`) {
        return { icon: `comments`, tint: `text-subtle` };
    }
    if (at.kind === `app`) {
        return { icon: `apps`, tint: `text-subtle` };
    }
    const type = at.kind === `folder` ? `dir` : `file`;
    const name = at.path.split(`/`).at(-1) ?? at.path;
    return { icon: iconForEntry(name, type), tint: explorerColorClass(name, type, false) };
});
const subjectTitle = computed(() => {
    const at = source.value;
    if (made.value !== undefined || linked.value || at === undefined) {
        return made.value?.title ?? draft.value.title;
    }
    return defaultTitle(at, `source` in target ? target.title : undefined);
});
const frame = useTemplateRef<InstanceType<typeof ShareLinkFrame>>(`frame`);
watch(phase, () => frame.value?.refocus(), { flush: `post` });
const renamable = computed(() => phase.value === `form` && linked.value);
const rename = async (title: string): Promise<void> => {
    draft.value = { ...draft.value, title };
};

const busy = computed(() => making.busy.value || changing.busy.value || going.busy.value || retrying.busy.value);
const failure = computed(() => making.failure.value ?? changing.failure.value ?? going.failure.value ?? retrying.failure.value);

// THE LINK GOES STRAIGHT TO THE CLIPBOARD once it is made, a link being made to be pasted somewhere (2026-12-15): the
// field still shows it to copy again, and a line says it is already there. A browser that refuses the write says nothing.
const copied = ref(false);
const copyMade = async (url: string | undefined): Promise<void> => {
    copied.value = url !== undefined && (await writeClipboard(shownAddress(url), anchor));
};

// The press waits in its run for the list, if the sandbox has not answered yet: closed meanwhile, the link is still made,
// kept to pass on, and answers whoever asked for it.
const create = async (): Promise<void> => {
    const at = source.value;
    if (at === undefined || at.kind === `app` || problem.value !== undefined || held.value[how.value] !== undefined) {
        return;
    }
    const live = fromHere.value;
    const asPage = live && paged.value;
    const input = createInput(at, live ? `sandbox` : `platform`, asked.value);
    awaitShareLink(ask);
    const ended = await making.run({
        what: t(`shareLinks.shareLinkDialog.sharing`, { title: input.title }),
        failed: t(`shareLinks.shareLinkDialog.couldNotShare`),
        keep: true,
        quietWhen: (link) => link === undefined,
        task: async () => {
            let link: ShareLink | undefined;
            try {
                const known = list.value ?? (await answered());
                if ((live ? liveHeld : snapshotHeld)(at, known) === undefined) {
                    if (asPage && input.source.kind === `conversation`) {
                        link = await createPage(input.source, input.title);
                    } else if (!live || !sharesPages(known)) {
                        // compat(daemon<1.470.0): asked to keep the link itself, it would hand it to the platform. Pressed
                        // before it answered, the form still offered what a page cannot have, so nothing is made either.
                        link = await shareLinks.create(input);
                    }
                }
            } finally {
                answerShareLink(ask, link, false);
            }
            void invalidate();
            return link;
        },
    });
    const link = ended?.state === `done` ? ended.value : undefined;
    if (link !== undefined && link.state !== `failed`) {
        await copyMade(link.url);
    }
};

// Saved: the run's end answers the ask and puts the dialog away (shareLinkAsk.ts), wherever the reader is by then.
const save = (): void => {
    const link = editing.value;
    if (link === undefined || problem.value !== undefined) {
        return;
    }
    const input = settingsInput(link, asked.value);
    if (input === undefined) {
        emit(`close`, link);
        return;
    }
    awaitShareLink(ask);
    void changing.run({
        what: t(`shareLinks.shareLinkDialog.changing`, { title: link.title }),
        failed: t(`shareLinks.shareLinkDialog.couldNotChange`),
        task: async () => {
            let saved: ShareLink | undefined;
            try {
                saved = await sandboxRpc.shareLinks.settings(input);
            } finally {
                answerShareLink(ask, saved, true);
            }
            void invalidate();
            return saved;
        },
    });
};

// An upload that did not finish is tried again behind the same link, which is already in the reader's hands.
const tryAgain = async (): Promise<void> => {
    const link = made.value;
    if (link === undefined) {
        return;
    }
    await retrying.run({
        what: t(`shareLinks.shareLinkDialog.sharing`, { title: link.title }),
        failed: t(`shareLinks.shareLinkDialog.couldNotShare`),
        keep: true,
        task: () => shareLinks.update({ id: link.id }),
    });
    void invalidate();
};

const refresh = (procedure: `public.list` | `ports.list`): void => {
    void queryClient.invalidateQueries({ queryKey: rpcKey(procedure) });
};

// Live without a shared link: a file or folder copied into `public/`, an app's port forwarded (or the address it already
// has).
const goLive = async (at: Exclude<ShareSource, { kind: `conversation` }>): Promise<{ readonly url: string | undefined }> => {
    if (at.kind === `app`) {
        if (at.url !== undefined || at.port === undefined) {
            return { url: at.url };
        }
        const { previewUrl } = await sandboxRpc.ports.forward(at.runner === undefined ? { port: at.port } : { port: at.port, runner: at.runner });
        refresh(`ports.list`);
        return { url: previewUrl };
    }
    const placed = await sandboxRpc.public.publish({ path: at.path });
    refresh(`public.list`);
    return { url: placed.url };
};

const shareLive = async (): Promise<void> => {
    const at = source.value;
    if (at === undefined || at.kind === `conversation` || held.value.live !== undefined) {
        return;
    }
    const ended = await going.run({
        what: t(`shareLinks.shareLinkDialog.sharing`, { title: subjectTitle.value }),
        failed: t(`shareLinks.shareLinkDialog.couldNotShare`),
        keep: true,
        task: () => goLive(at),
    });
    if (ended?.state === `done`) {
        await copyMade(ended.value?.url);
    }
};

const submit = (): void => {
    pressed.value = true;
    if (problem.value === `title`) {
        naming.value?.begin();
    }
    if (editId !== undefined) {
        save();
    } else if (linked.value) {
        void create();
    } else {
        void shareLive();
    }
};

const close = (): void => {
    const link = made.value;
    making.dismiss();
    retrying.dismiss();
    going.dismiss();
    emit(`close`, link);
};

// A failure read here goes with the dialog; only a share is worth keeping past it.
onBeforeUnmount(() => {
    for (const run of [making, changing, going, retrying]) {
        if (run.operation.value?.state === `failed`) {
            run.dismiss();
        }
    }
});

// On a phone the link is made to be sent: its share sheet is the step, and Done puts the panel away beside it.
const share = useAddressShare();
const sendOn = computed(() => {
    const url = address.value;
    const send = share.value;
    return url === undefined || send === undefined ? undefined : (): void => send({ url, title: subjectTitle.value });
});

const appShared = computed(() => source.value?.kind === `app`);
</script>

<template>
    <ShareLinkFrame ref="frame" :anchor="anchor" :header="heading" @close="close">
        <div class="flex flex-col gap-4">
            <LeaveAsk :when="phase === `form` && !busy && JSON.stringify(draft) !== opened" @leave="opened = JSON.stringify(draft)" />
            <!-- One line however long the name: it truncates, and the whole of it is the tooltip and the field. -->
            <div v-if="subjectGlyph && phase !== `missing`" class="flex min-w-0 items-center gap-2">
                <Icon :name="subjectGlyph.icon" class="shrink-0 text-base" :class="subjectGlyph.tint" />
                <InlineRename
                    ref="naming"
                    :value="subjectTitle"
                    :write="rename"
                    :editable="renamable"
                    :label="t(`shareLinks.shareLinkForm.title`)"
                    :maxlength="TITLE_MAX"
                    class="-ml-1 min-w-0 flex-1 text-base font-medium text-content"
                />
            </div>

            <!-- Before a new one, first: what it is shared as already, each to copy again, update or stop sharing. -->
            <ShareAlready v-if="editId === undefined && phase === `form`" :source="source" />

            <!-- After: the link, and the two facts that decide how it is used. -->
            <div v-if="phase === `made`" class="flex flex-col gap-3">
                <AddressField
                    v-if="address"
                    :value="address"
                    openable
                    :copy-label="t(`shareLinks.shareLinkDialog.copyLink`)"
                    :open-label="t(`shareLinks.shareLinkDialog.openLink`)"
                />
                <Notice v-else tone="warning" size="sm">{{ t(`shareLinks.shareLinkDialog.noAddress`) }}</Notice>
                <Notice v-if="made?.state === `failed`" tone="danger" size="sm">
                    {{ made.error ?? t(`shareLinks.shareLinkDialog.couldNotShare`) }}
                    <template #actions>
                        <Button size="small" tier="accent" :label="t(`shareLinks.shareLinkDialog.tryAgain`)" :loading="retrying.busy.value" @click="tryAgain" />
                    </template>
                </Notice>
                <Notice v-else-if="failure" :of="failure" size="sm" />
                <ul v-else class="flex flex-col gap-1.5 text-xs text-muted">
                    <li v-if="copied" class="flex items-baseline gap-2">
                        <Icon name="check" class="shrink-0 text-success" />
                        <span>{{ t(`shareLinks.shareLinkDialog.copied`) }}</span>
                    </li>
                    <li class="flex items-baseline gap-2">
                        <Icon :name="HOW_GLYPH[madeHow]" class="shrink-0 text-subtle" />
                        <span>{{ madeHow === `live` ? t(`shareLinks.shareLinkDialog.liveMade`) : t(`shareLinks.shareLinkDialog.opensWhileOff`) }}</span>
                    </li>
                    <li v-if="!appShared" class="flex items-baseline gap-2">
                        <Icon name="refresh" class="shrink-0 text-subtle" />
                        <span>{{ t(`shareLinks.shareLinkDialog.editsNeedUpdate`) }}</span>
                    </li>
                </ul>
            </div>

            <div v-else-if="phase === `asking`" class="flex flex-col gap-3" role="status" aria-busy="true">
                <span class="sr-only">{{ t(`shareLinks.shareLinkDialog.reading`) }}</span>
                <span v-for="row in 4" :key="row" class="skeleton block h-9 rounded-lg" aria-hidden="true" />
            </div>

            <Notice v-else-if="phase === `failed`" tone="danger" size="sm">
                <span class="block font-medium">{{ t(`shareLinks.words.unreachable`) }}</span>
                {{ error }}
            </Notice>

            <Notice v-else-if="phase === `missing`" tone="info" size="sm">{{ t(`shareLinks.shareLinkDialog.gone`) }}</Notice>

            <!-- Before: how, then the answers that way asks. -->
            <form v-else class="flex flex-col gap-5" @submit.prevent="submit">
                <Notice v-if="failure" :of="failure" size="sm" />
                <div v-if="editId === undefined" class="flex flex-col gap-1.5">
                    <span :id="howId" class="sr-only">{{ t(`shareLinks.how.label`) }}</span>
                    <ChoiceRows
                        :model-value="how"
                        :options="HOWS"
                        :labelled-by="howId"
                        across="never"
                        @update:model-value="$event !== undefined && (picked = $event)"
                    >
                        <template #lead="{ option, on }">
                            <Icon :name="HOW_GLYPH[option.value]" class="w-4 text-base" :class="on ? `text-accent` : `text-subtle`" />
                        </template>
                    </ChoiceRows>
                </div>
                <ShareLinkForm
                    v-if="source && source.kind !== `app` && linked"
                    :model-value="asked"
                    :conversation="chat"
                    :conversation-id="editId === undefined && source.kind === `conversation` ? source.conversationId : undefined"
                    :editing="editing"
                    :problem="pressed ? problem : undefined"
                    :here="fromHere"
                    :paged="fromHere && paged"
                    @update:model-value="draft = $event"
                />
                <!-- Enter in a field submits; the buttons are the frame's, outside this form. -->
                <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
            </form>
        </div>

        <template #actions="{ small }">
            <template v-if="phase === `made`">
                <Button
                    :as="RouterLink"
                    :to="here(page.sandboxSettings(`public`))"
                    tier="quiet"
                    :size="small ? `small` : undefined"
                    class="mr-auto"
                    :label="t(`shareLinks.shareLinkDialog.allShared`)"
                    @click="close"
                />
                <Button :tier="sendOn === undefined ? `accent` : `quiet`" :size="small ? `small` : undefined" :label="t(`ui.action.done`)" @click="close" />
                <Button v-if="sendOn" tier="accent" :size="small ? `small` : undefined" :label="t(`ui.action.share`)" @click="sendOn">
                    <template #icon><Icon name="share" /></template>
                </Button>
            </template>
            <template v-else-if="phase === `failed`">
                <Button tier="quiet" :size="small ? `small` : undefined" :label="t(`ui.action.cancel`)" @click="close" />
                <Button tier="accent" :size="small ? `small` : undefined" :label="t(`shareLinks.shareLinkDialog.tryAgain`)" @click="retry" />
            </template>
            <template v-else-if="phase === `missing`">
                <Button tier="accent" :size="small ? `small` : undefined" :label="t(`ui.action.done`)" @click="close" />
            </template>
            <template v-else>
                <Button tier="quiet" :size="small ? `small` : undefined" :label="t(`ui.action.cancel`)" @click="close" />
                <Button
                    tier="accent"
                    :size="small ? `small` : undefined"
                    :label="
                        editId !== undefined
                            ? t(`ui.action.save`)
                            : how === `live`
                              ? t(`shareLinks.shareLinkDialog.shareLive`)
                              : t(`shareLinks.shareLinkDialog.createLink`)
                    "
                    :loading="busy"
                    :disabled="phase === `asking` || nothingToDo"
                    @click="submit"
                />
            </template>
        </template>
    </ShareLinkFrame>
</template>
