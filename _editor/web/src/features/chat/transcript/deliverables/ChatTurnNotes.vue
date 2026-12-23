<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { useChanges } from "../../../../models/changes/useChanges";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { revealNote } from "../../../../models/notes/noteSide";
import { isNotePath, noteNameOf, useNotes } from "../../../../models/notes/useNotes";
import { NOTE_CHANGES } from "./noteChanges";

// The notes a finished turn recorded or changed, under its answer (2026-12-23): an agent that writes something down for
// later turns to read used to say so only in a tool call, so a wrong note was found by whoever was misled by it. Which of
// the turn's markdown files are notes is asked of the folders the sandbox lists, since nothing about a file says so.
// Undo is a discard in the shared workspace, so it is offered while the change waits there uncommitted: before it lands
// there is nothing to take back, and once committed the note's own page deletes it.

const t = useT();

const { paths } = defineProps<{ /** The markdown files the turn wrote, notes or not. */ paths: readonly string[] }>();

const surface = useChatSurface();
const { folders, byPath } = useNotes();
const { repos, discarding, discardGroups, failures } = inject(NOTE_CHANGES, () => useChanges(), true);

// Pressed here: the transcript goes on naming a note that is no longer there.
const undone = ref<ReadonlySet<string>>(new Set());
const undoing = ref<{ readonly path: string; readonly repo: string }>();

// Where a workspace path waits uncommitted: its repository, and its path in there.
const pendingAt = (path: string): { readonly repo: string; readonly file: string } | undefined => {
    for (const { repo, staged, unstaged } of repos.value) {
        const file = repo === `root` ? path : path.startsWith(`${repo}/`) ? path.slice(repo.length + 1) : undefined;
        if (file !== undefined && [...staged, ...unstaged].some((change) => change.path === file)) {
            return { repo, file };
        }
    }
    return undefined;
};

const chips = computed(() =>
    paths
        .filter((path) => isNotePath(folders.value, path))
        .map((path) => ({
            path,
            title: byPath.value.get(path)?.title ?? noteNameOf(path),
            pending: pendingAt(path),
            undone: undone.value.has(path),
        })),
);

// Its page beside the chat where there is one; before it lands, the conversation's own copy, as a file.
const open = (path: string): void => {
    if (!byPath.value.has(path) || !revealNote(path)) {
        surface.openFile?.(path);
    }
};

const undo = async (path: string, at: { readonly repo: string; readonly file: string }): Promise<void> => {
    undoing.value = { path, repo: at.repo };
    await discardGroups([{ repo: at.repo, paths: [at.file] }]);
    if (!failures.value.has(at.repo)) {
        undone.value = new Set([...undone.value, path]);
        undoing.value = undefined;
    }
};
// Said where it was pressed; the review panel, which may not be open, says it too.
const refused = computed(() => (undoing.value === undefined ? undefined : failures.value.get(undoing.value.repo)?.detail));
</script>

<template>
    <!-- Inset like the answer's own prose, as the turn's documents are (ChatTurnDeliverables). -->
    <section v-if="chips.length > 0" class="flex flex-wrap gap-1.5 px-3.5" :aria-label="t(`chat.chatTurnNotes.region`)">
        <div
            v-for="chip in chips"
            :key="chip.path"
            class="chat-inset flex min-w-0 max-w-full items-stretch overflow-hidden border border-line transition-colors hover:border-line-strong"
        >
            <button
                type="button"
                class="flex min-w-0 max-w-80 items-center gap-2 py-1.5 pr-3 pl-2 text-left enabled:cursor-pointer"
                :disabled="chip.undone || surface.openFile === undefined"
                :aria-label="t(`chat.chatTurnNotes.open`, { title: chip.title })"
                v-tooltip.top="chip.path"
                @click="open(chip.path)"
            >
                <Icon name="book" class="shrink-0 text-sm" :class="chip.undone ? `text-subtle` : `text-file-doc`" />
                <span class="flex min-w-0 flex-col">
                    <span class="truncate text-xs font-medium" :class="chip.undone ? `text-subtle line-through` : `text-content`">{{ chip.title }}</span>
                    <span class="truncate text-2xs text-subtle">{{ chip.undone ? t(`chat.chatTurnNotes.undone`) : t(`chat.chatTurnNotes.note`) }}</span>
                </span>
            </button>
            <Button
                v-if="chip.pending !== undefined && !chip.undone"
                size="small"
                tier="quiet"
                class="mr-1 shrink-0 self-center"
                :disabled="discarding.includes(chip.pending.repo)"
                :aria-label="t(`chat.chatTurnNotes.undo`, { title: chip.title })"
                @click="undo(chip.path, chip.pending)"
                >{{ t(`ui.action.undo`) }}</Button
            >
        </div>
        <p v-if="refused !== undefined" role="alert" class="w-full text-xs text-danger">{{ refused }}</p>
    </section>
</template>
