<!-- The Share panel: a file, a folder or a conversation as a link that keeps opening while this sandbox is off, or a link
     already made with who may open it changed. Where no link can be made it says why, and offers what `public/` can do
     instead: a conversation becomes a page there, a file or folder is put there, served while the sandbox is on. It hangs
     off the press that opened it where there is one (ShareLinkFrame.vue), and heads every step with what is shared, under
     the name its readers will see, renamed where it is read. -->
<script setup lang="ts">
import type { PublishResult } from "@intentic/sandbox-contract/schemas/public";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { AddressField, Button, explorerColorClass, Icon, type IconName, iconForEntry, InlineRename, Notice, writeClipboard } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { here, page } from "../../lib/routes/links";
import { answerShareLink, awaitShareLink, shareLinkAsk, type ShareLinkTarget } from "../../models/share-links/shareLinkAsk";
import {
    canOfferPublicCopy,
    createInput,
    draftOf,
    draftProblem,
    newDraft,
    type ShareDraft,
    settingsInput,
    TITLE_MAX,
} from "../../models/share-links/shareLinkDraft";
import { shareHeading, unavailableWords } from "../../models/share-links/shareLinkWords";
import { useShareLinks } from "../../models/share-links/useShareLinks";
import { useOperation } from "../../workbench/operations/operations";
import ShareAlready from "./ShareAlready.vue";
import ShareLinkForm from "./ShareLinkForm.vue";
import ShareLinkFrame from "./ShareLinkFrame.vue";

const t = useT();
// The Share dialog speaks to the sandbox it was opened in: the active one, where the shell mounts it.
const scope = useSandboxScope();

const { target, anchor } = defineProps<{ target: ShareLinkTarget; anchor?: HTMLElement | undefined }>();
const emit = defineEmits<{ close: [link: ShareLink | undefined] }>();

const { list, error, retry, invalidate, answered } = useShareLinks();
// The ask this dialog was opened for, which a press in the air answers once it lands (shareLinkAsk.ts).
const ask = shareLinkAsk.value;

const editId = `id` in target ? target.id : undefined;
const editing = computed(() => (editId === undefined ? undefined : list.value?.links.find((link) => link.id === editId)));
const source = computed(() => (`source` in target ? target.source : editing.value?.source));
const subject = computed(() => {
    const at = source.value;
    return at === undefined ? `` : at.kind === `conversation` ? at.conversationId : at.path;
});

// Each act is the subject's rather than the dialog's (ChatShareDialog's reason): closed mid-way and opened again, a press
// still in the air is still held, and a link once made waits here until Done puts it away, being a link to pass on.
// A Create pressed before the sandbox said whether it can make a link is this run too, waiting for that answer: it makes
// nothing (undefined) where the answer is no, and the form says why.
const making = useOperation<ShareLink | undefined>(() => `share-links/new/${subject.value}`);
const changing = useOperation<ShareLink>(() => `share-links/${editId ?? ``}/settings`);
const retrying = useOperation<ShareLink>(() => `share-links/${making.value.value?.id ?? ``}/update`);
const paging = useOperation<SharedConversation>(() => `chat/${subject.value}/share`);
const placing = useOperation<PublishResult>(() => `public/${subject.value}`);

const draft = ref<ShareDraft>(`source` in target ? newDraft(target.source, target.title) : newDraft({ kind: `file`, path: `-` }));
// A link being changed is read into the form once its list has answered, and never again: a refresh on focus must not
// wipe what the reader is typing.
const seeded = ref(editId === undefined);
watch(
    editing,
    (link) => {
        if (link !== undefined && !seeded.value) {
            draft.value = draftOf(link);
            seeded.value = true;
        }
    },
    { immediate: true },
);

const pressed = ref(false);
const problem = computed(() => draftProblem(draft.value, editing.value?.access));
const publicCopy = computed(() => editId === undefined && canOfferPublicCopy(list.value?.unavailable, draft.value.access));

type Phase = `asking` | `failed` | `missing` | `unavailable` | `page` | `form` | `made` | `paged` | `placed`;
const phase = computed((): Phase => {
    if (making.value.value !== undefined) {
        return `made`;
    }
    if (paging.value.value !== undefined) {
        return `paged`;
    }
    if (placing.value.value !== undefined) {
        return `placed`;
    }
    const answer = list.value;
    if (answer === undefined) {
        // A new link's form is drawn at once, its press held until the sandbox says whether it can make one.
        return error.value !== undefined ? `failed` : editId === undefined ? `form` : `asking`;
    }
    if (editId !== undefined && editing.value === undefined) {
        return `missing`;
    }
    if (!answer.available) {
        return publicCopy.value && source.value?.kind === `conversation` ? `page` : `unavailable`;
    }
    return `form`;
});

const why = computed(() => unavailableWords(list.value?.unavailable));
// The live copy in `public/` is the way forward only where the sandbox cannot keep one elsewhere; offline, it is to wait.
const placeable = computed(() => publicCopy.value && source.value !== undefined && source.value.kind !== `conversation`);

const made = computed(() => retrying.value.value ?? making.value.value);
const heading = computed(() => {
    if (editId !== undefined) {
        return t(`shareLinks.shareLinkDialog.changeAccess`);
    }
    return shareHeading(source.value?.kind ?? `file`);
});

// THE HEAD OF EVERY STEP: what is shared, as its own glyph (the tree's, for a file or folder), under the title its
// readers will see. Renamed in place while the answers are still open; once the link is made it is the link's.
const naming = useTemplateRef<InstanceType<typeof InlineRename>>(`naming`);
const subjectGlyph = computed((): { readonly icon: IconName; readonly tint: string } | undefined => {
    const at = source.value;
    if (at === undefined) {
        return undefined;
    }
    if (at.kind === `conversation`) {
        return { icon: `comments`, tint: `text-subtle` };
    }
    const type = at.kind === `folder` ? `dir` : `file`;
    const name = at.path.split(`/`).at(-1) ?? at.path;
    return { icon: iconForEntry(name, type), tint: explorerColorClass(name, type, false) };
});
const subjectTitle = computed(() => made.value?.title ?? draft.value.title);
const frame = useTemplateRef<InstanceType<typeof ShareLinkFrame>>(`frame`);
watch(phase, () => frame.value?.refocus(), { flush: `post` });
const renamable = computed(() => phase.value === `form` || phase.value === `page`);
const rename = async (title: string): Promise<void> => {
    draft.value = { ...draft.value, title };
};

const busy = computed(
    () => making.busy.value || changing.busy.value || paging.busy.value || placing.busy.value || retrying.busy.value,
);
const failure = computed(
    () => making.failure.value ?? changing.failure.value ?? paging.failure.value ?? placing.failure.value ?? retrying.failure.value,
);

// THE LINK GOES STRAIGHT TO THE CLIPBOARD once it is made, a link being made to be pasted somewhere (2026-12-15): the
// field still shows it to copy again, and a line says it is already there. A browser that refuses the write says nothing.
const copied = ref(false);
const copyMade = async (url: string | undefined): Promise<void> => {
    copied.value = url !== undefined && (await writeClipboard(url, anchor));
};

// The press waits in its run for the list, if the sandbox has not answered yet: closed meanwhile, the link is still made,
// kept to pass on, and answers whoever asked for it.
const create = async (): Promise<void> => {
    const at = source.value;
    pressed.value = true;
    if (problem.value === `title`) {
        naming.value?.begin();
    }
    if (at === undefined || problem.value !== undefined || list.value?.available === false) {
        return;
    }
    const input = createInput(at, draft.value);
    awaitShareLink(ask);
    const ended = await making.run({
        what: t(`shareLinks.shareLinkDialog.sharing`, { title: input.title }),
        failed: t(`shareLinks.shareLinkDialog.couldNotShare`),
        keep: true,
        quietWhen: (link) => link === undefined,
        task: async () => {
            let link: ShareLink | undefined;
            try {
                link = (list.value ?? (await answered())).available ? await scope.rpc.shareLinks.create(input) : undefined;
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
    pressed.value = true;
    if (link === undefined || problem.value !== undefined) {
        return;
    }
    const input = settingsInput(link, draft.value);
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
                saved = await scope.rpc.shareLinks.settings(input);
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
        task: () => scope.rpc.shareLinks.update({ id: link.id }),
    });
    void invalidate();
};

// No platform to keep a copy: a conversation becomes a page in `public/`, as Share always made it.
const sharePage = async (): Promise<void> => {
    const at = source.value;
    pressed.value = true;
    if (at?.kind !== `conversation` || draft.value.title.trim() === `` || draft.value.turns?.length === 0) {
        return;
    }
    const title = draft.value.title.trim();
    const { detail, turns } = draft.value;
    const ended = await paging.run({
        what: t(`shareLinks.shareLinkDialog.sharing`, { title }),
        failed: t(`shareLinks.shareLinkDialog.couldNotShare`),
        keep: true,
        task: () => scope.rpc.share.create({ conversationId: at.conversationId, title, detail, ...(turns === undefined ? {} : { turns: [...turns] }) }),
    });
    if (ended?.state === `done`) {
        await copyMade(ended.value?.url);
    }
};

// …and a file or folder is put there, where it is served for as long as this sandbox is on.
const placeInPublic = async (): Promise<void> => {
    const at = source.value;
    if (at === undefined || at.kind === `conversation`) {
        return;
    }
    await placing.run({
        what: t(`shareLinks.shareLinkDialog.placing`, { path: at.path }),
        failed: t(`shareLinks.shareLinkDialog.couldNotPlace`),
        keep: true,
        task: () => scope.rpc.public.publish({ path: at.path }),
    });
};

const submit = (): void => {
    if (phase.value === `page`) {
        void sharePage();
    } else if (editId !== undefined) {
        save();
    } else {
        void create();
    }
};

const close = (): void => {
    const link = made.value;
    making.dismiss();
    retrying.dismiss();
    paging.dismiss();
    placing.dismiss();
    emit(`close`, link);
};

// A failure read here goes with the dialog; only a link is worth keeping past it.
onBeforeUnmount(() => {
    for (const run of [making, changing, paging, placing, retrying]) {
        if (run.operation.value?.state === `failed`) {
            run.dismiss();
        }
    }
});

const madeUrl = computed(() => made.value?.url ?? paging.value.value?.url ?? placing.value.value?.url);
</script>

<template>
    <ShareLinkFrame ref="frame" :anchor="anchor" :header="heading" @close="close">
        <div class="flex flex-col gap-4">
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

            <!-- Before a new one, first: what it is shared as already, each to copy again or stop sharing. -->
            <ShareAlready v-if="editId === undefined && (phase === `form` || phase === `page` || phase === `unavailable`)" :source="source" />

            <!-- After: the link, and the two facts that decide how it is used. -->
            <div v-if="phase === `made` && made" class="flex flex-col gap-3">
                <AddressField
                    :value="made.url"
                    openable
                    :copy-label="t(`shareLinks.shareLinkDialog.copyLink`)"
                    :open-label="t(`shareLinks.shareLinkDialog.openLink`)"
                />
                <Notice v-if="made.state === `failed`" tone="danger" size="sm">
                    {{ made.error ?? t(`shareLinks.shareLinkDialog.couldNotShare`) }}
                    <template #actions>
                        <Button size="small" tier="accent" :label="t(`shareLinks.shareLinkDialog.tryAgain`)" :loading="retrying.busy.value" @click="tryAgain" />
                    </template>
                </Notice>
                <Notice v-else-if="failure" :of="failure" size="sm" />
                <ul v-else class="flex flex-col gap-1.5 text-xs text-muted">
                    <li v-if="copied" class="flex items-start gap-2">
                        <Icon name="check" class="shrink-0 text-success" />
                        <span>{{ t(`shareLinks.shareLinkDialog.copied`) }}</span>
                    </li>
                    <li class="flex items-start gap-2">
                        <Icon name="cloud" class="shrink-0 text-subtle" />
                        <span>{{ t(`shareLinks.shareLinkDialog.opensWhileOff`) }}</span>
                    </li>
                    <li class="flex items-start gap-2">
                        <Icon name="refresh" class="shrink-0 text-subtle" />
                        <span>{{ t(`shareLinks.shareLinkDialog.editsNeedUpdate`) }}</span>
                    </li>
                </ul>
            </div>

            <!-- The fallbacks' result: an address in `public/`, which is only there while the sandbox is. -->
            <div v-else-if="(phase === `paged` || phase === `placed`) && madeUrl" class="flex flex-col gap-3">
                <AddressField :value="madeUrl" openable :copy-label="t(`shareLinks.shareLinkDialog.copyLink`)" :open-label="t(`shareLinks.shareLinkDialog.openLink`)" />
                <p v-if="copied" class="flex items-start gap-2 text-xs text-muted">
                    <Icon name="check" class="shrink-0 text-success" />
                    <span>{{ t(`shareLinks.shareLinkDialog.copied`) }}</span>
                </p>
                <p class="flex items-start gap-2 text-xs text-muted">
                    <Icon name="globe" class="shrink-0 text-subtle" />
                    <span>{{ phase === `paged` ? t(`shareLinks.shareLinkDialog.pageMade`) : t(`shareLinks.shareLinkDialog.placedMade`) }}</span>
                </p>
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

            <div v-else-if="phase === `unavailable`" class="flex flex-col gap-3">
                <Notice :tone="list?.unavailable === `unreachable` ? `warning` : `info`" size="sm">
                    <span class="block font-medium">{{ why.title }}</span>
                    {{ why.body }}
                </Notice>
                <Notice v-if="failure" :of="failure" size="sm" />
            </div>

            <!-- Before: the answers. A conversation with nowhere to keep a copy keeps only its depth, and says where it goes instead. -->
            <form v-else class="flex flex-col gap-4" @submit.prevent="submit">
                <Notice v-if="phase === `page`" tone="info" size="sm">
                    <span class="block font-medium">{{ why.title }}</span>
                    {{ t(`shareLinks.shareLinkDialog.asPageInstead`) }}
                </Notice>
                <Notice v-if="failure" :of="failure" size="sm" />
                <ShareLinkForm
                    v-model="draft"
                    :conversation="source?.kind === `conversation`"
                    :conversation-id="editId === undefined && source?.kind === `conversation` ? source.conversationId : undefined"
                    :editing="editing"
                    :problem="pressed ? problem : undefined"
                    :access-only="phase === `page`"
                />
                <!-- Enter in a field submits; the buttons are the frame's, outside this form. -->
                <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
            </form>
        </div>

        <template #actions="{ small }">
            <template v-if="phase === `made` || phase === `paged` || phase === `placed`">
                <Button
                    v-if="phase !== `placed`"
                    :as="RouterLink"
                    :to="here(page.sandboxSettings(`public`))"
                    tier="quiet"
                    :size="small ? `small` : undefined"
                    class="mr-auto"
                    :label="t(`shareLinks.shareLinkDialog.allSharedLinks`)"
                    @click="close"
                />
                <Button tier="accent" :size="small ? `small` : undefined" :label="t(`ui.action.done`)" @click="close" />
            </template>
            <template v-else-if="phase === `unavailable` || phase === `failed`">
                <Button tier="quiet" :size="small ? `small` : undefined" :label="t(`ui.action.cancel`)" @click="close" />
                <Button
                    v-if="phase === `unavailable` && placeable"
                    tier="accent"
                    :size="small ? `small` : undefined"
                    :label="t(`shareLinks.shareLinkDialog.putInPublic`)"
                    :loading="placing.busy.value"
                    @click="placeInPublic"
                />
                <Button
                    v-else-if="phase === `failed` || list?.unavailable === `unreachable`"
                    tier="accent"
                    :size="small ? `small` : undefined"
                    :label="t(`shareLinks.shareLinkDialog.tryAgain`)"
                    @click="retry"
                />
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
                        phase === `page`
                            ? t(`shareLinks.shareLinkDialog.shareAsPage`)
                            : editId !== undefined
                              ? t(`ui.action.save`)
                              : t(`shareLinks.shareLinkDialog.createLink`)
                    "
                    :loading="busy"
                    :disabled="phase === `asking`"
                    @click="submit"
                />
            </template>
        </template>
    </ShareLinkFrame>
</template>
