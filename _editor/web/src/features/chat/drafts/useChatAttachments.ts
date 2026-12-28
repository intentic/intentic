import { sandboxScopeGuard } from "@intentic/extension-api";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { isAttachmentPath } from "@intentic/sandbox-contract/state/workspace-state";
import { computed, reactive, type Ref, ref } from "vue";
import { collectDroppedFiles } from "../../../models/workspace/tree/dropEntries";
import { forgetMedia, mediaLanded, type MediaKind, rememberMedia } from "./attachmentPreviews";
import { sandboxRawUpload } from "../../../client/sandbox/sandboxRawUpload";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import type { PickedComputerFile } from "../../../models/computer-files/computerFiles";
import { canSendTo } from "../../../models/send-to/sendFiles";
import { carrySend, sentPercent } from "../../../models/send-to/sendJobs";
import { aimedFromHere, awayAt, whenAnswering } from "../../../client/sandbox/wake/sandboxAway";
import type { ChatAttachment } from "../../../models/conversations/transcript/transcript";
import { uuid } from "../../../lib/uuid";

// Files staged for the next turn: the composer chips, arriving via paperclip dialog, paste, or drop. Per-tab like the
// draft, since the upload closure keeps pointing at its own entry rather than the list. Abandoned uploads orphan files
// under .intentic/records/artifacts/attachments, visible and deletable in the workspace tree. One on a connected computer
// (2026-12-28) is fetched by the sandbox itself into its Downloads, where it stays whatever becomes of its chip.

// A file staged in the composer, uploaded to the workspace immediately so send is instant; each gets its own uuid dir.
// `previewUrl` and `controller` are session-only, absent on a restored entry.
export interface PendingAttachment {
    readonly id: string;
    readonly name: string;
    // Workspace-relative destination: .intentic/records/artifacts/attachments/<uuid>/<name>, or a computer's file's place
    // in Downloads once it is there.
    readonly path: string;
    // Object URL for staged bytes an element shows or plays (a thumbnail, a waveform), read only until the upload lands:
    // from then on it is the picture cache's, by path.
    readonly previewUrl?: string;
    readonly controller?: AbortController;
    status: `uploading` | `done` | `failed`;
    progress: number;
    error?: string;
}

// An object URL for bytes an element can draw or play, and which element that is. Typed by the browser rather than by
// the name's ending: these bytes are in this window already, so what they ARE is knowable without asking the path.
// Undefined for everything else, which the chip names instead of showing.
interface StagedMedia {
    readonly kind: MediaKind;
    readonly url: string;
}
const stagedMedia = (file: File): StagedMedia | undefined => {
    const kind: MediaKind | undefined = file.type.startsWith(`image/`) ? `image` : file.type.startsWith(`audio/`) ? `audio` : undefined;
    return kind === undefined ? undefined : { kind, url: URL.createObjectURL(file) };
};

// Files staged bytes under the path they are uploaded to (attachmentPreviews), since a mid-turn message carries only a
// path, not the bytes. Answers what to do with their URL once the upload lands; called as it starts, since the sandbox
// may be switched before it ends.
const fileUnderPath = (
    media: StagedMedia,
    path: string,
    bytes: number,
    upload: { readonly signal: AbortSignal; readonly at: string | undefined },
): (() => void) => {
    const here = sandboxScopeGuard();
    rememberMedia(path, media.kind, media.url);
    return () => {
        // A chip removed meanwhile let its URL go, and a file on another sandbox is not one the cache can read back.
        if (upload.signal.aborted || upload.at !== undefined) {
            return;
        }
        if (here()) {
            mediaLanded(path, media.url, bytes);
        } else {
            URL.revokeObjectURL(media.url);
        }
    };
};

// Drops a surface inside the pane took for itself (a question card's own-words field): the pane, whose handler fires
// after on the way up, only lowers its drop ring for them instead of staging the files into the composer too. Marked
// rather than stopped, since a stopped drop never reaches the pane and its ring would stay up.
const claimed = new WeakSet<Event>();
export const claimDrop = (event: DragEvent): void => {
    claimed.add(event);
};

/** Staged files as a message carries them: upload metadata only, no thumbnail. A message is re-drawn from the daemon or the
 * run's frame log, neither carrying an object URL; the thumbnail is filed under the path instead. */
export const stagedFiles = (attachments: readonly PendingAttachment[]): ChatAttachment[] =>
    attachments.map(({ name, path }): ChatAttachment => ({ name, path }));

/** Whether any staged file's bytes are still going up. */
export const uploading = (attachments: readonly PendingAttachment[]): boolean => attachments.some(({ status }) => status === `uploading`);

export const useChatAttachments = (composer: {
    /** This pane's conversation's staged files. */
    readonly attachments: Ref<PendingAttachment[]>;
    /** No account, no turn to attach them to. */
    readonly connected: Ref<boolean>;
    /** Which sandbox's disk these bytes live on; undefined means the active one. */
    readonly at: Ref<string | undefined>;
}) => {
    // Depth counter (enter/leave fire per descendant) drives the drop ring on this pane, not the whole panel.
    const dragDepth = ref(0);
    const takesFiles = (): boolean => composer.connected.value;

    // Staged at once whether or not the sandbox answers; the bytes go up as soon as it does.
    const attach = (file: File): void => {
        const at = aimedFromHere(composer.at.value);
        const controller = new AbortController();
        const media = stagedMedia(file);
        // reactive() explicitly: entries mutate through this reference (progress ticks), not the array ref's proxy.
        const entry = reactive<PendingAttachment>({
            id: uuid(),
            name: file.name,
            path: `.intentic/records/artifacts/attachments/${uuid()}/${file.name}`,
            controller,
            status: `uploading`,
            progress: 0,
            ...(media === undefined ? {} : { previewUrl: media.url }),
        });
        const landed =
            media === undefined ? undefined : fileUnderPath(media, entry.path, file.size, { signal: controller.signal, at: composer.at.value });
        composer.attachments.value = [...composer.attachments.value, entry];
        const upload = async (): Promise<unknown> => {
            controller.signal.throwIfAborted();
            const box = at();
            return sandboxRawUpload(`POST /workspace/upload`, file, {
                query: { path: entry.path },
                signal: controller.signal,
                ...(box === undefined ? {} : { at: box }),
                onProgress: (loaded) => {
                    entry.progress = file.size > 0 ? loaded / file.size : 1;
                },
            });
        };
        (awayAt(at()) ? whenAnswering(at).then(upload) : upload()).then(
            () => {
                entry.status = `done`;
                landed?.();
            },
            (err: unknown) => {
                entry.status = `failed`;
                entry.error = messageOr(err, t(`chat.chatAttachments.uploadFailed`));
            },
        );
    };

    // Staged at once, and fetched by the sandbox that has the computer; its place is known once it is there.
    const attachComputerFile = async ({ computer, path, name }: PickedComputerFile): Promise<void> => {
        const at = activeSandboxId.value;
        if (at === undefined) {
            return;
        }
        const id = uuid();
        const controller = new AbortController();
        const change = (to: Partial<PendingAttachment>): void => {
            composer.attachments.value = composer.attachments.value.map((entry) => (entry.id === id ? { ...entry, ...to } : entry));
        };
        composer.attachments.value = [
            ...composer.attachments.value,
            { id, name, path: `${id}/${name}`, controller, status: `uploading`, progress: 0 },
        ];
        try {
            const ended = await carrySend(
                at,
                { sources: [{ kind: `computer`, computer, path }], to: { kind: `here` } },
                { signal: controller.signal, moved: (now) => change({ progress: (sentPercent(now) ?? 0) / 100 }) },
            );
            const landed = ended?.paths?.[0];
            if (landed === undefined) {
                change({ status: `failed`, error: ended === undefined ? t(`sendTo.restarted`) : (ended.error ?? t(`sendTo.failedPlain`)) });
            } else {
                change({ status: `done`, path: landed });
            }
        } catch (error) {
            change({ status: `failed`, error: messageOr(error, t(`sendTo.failedPlain`)) });
        }
    };

    return {
        dragDepth,
        attach,
        attachAll: (files: readonly File[]): void => files.forEach(attach),
        /** Whether a connected computer's files can be staged here: they are fetched by the sandbox on screen, for its own conversations. */
        takesComputerFiles: computed(() => canSendTo.value && (composer.at.value === undefined || composer.at.value === activeSandboxId.value)),
        attachComputerFiles: (files: readonly PickedComputerFile[]): void => files.forEach((file) => void attachComputerFile(file)),
        remove: (attachment: PendingAttachment): void => {
            attachment.controller?.abort();
            if (attachment.previewUrl !== undefined) {
                // Both halves; otherwise the cache keeps handing out a URL pointing at nothing.
                forgetMedia(attachment.path);
                URL.revokeObjectURL(attachment.previewUrl);
            }
            if (attachment.status === `done` && isAttachmentPath(attachment.path)) {
                // Fire-and-forget: drop the uploaded dir; a failure leaves the orphan visible and deletable in the
                // tree.
                const dir = attachment.path.slice(0, attachment.path.lastIndexOf(`/`));
                sandboxRpc.workspace.delete({ path: dir }, { context: { at: composer.at.value } }).catch(() => undefined);
            }
            composer.attachments.value = composer.attachments.value.filter((entry) => entry.id !== attachment.id);
        },
        // A card's own picker. Cleared after, so picking the same file twice fires `change` twice.
        onPick: (event: Event): void => {
            const picker = event.target as HTMLInputElement;
            for (const file of picker.files ?? []) {
                attach(file);
            }
            picker.value = ``;
        },
        // Read like a drop, synchronously while the paste's items are alive: a copied folder's bare File is an empty
        // stand-in, so the folder is walked and attached flat instead.
        onPaste: (event: ClipboardEvent): void => {
            const pasted = event.clipboardData;
            if (pasted === null || pasted.files.length === 0) {
                return;
            }
            event.preventDefault();
            void collectDroppedFiles(pasted).then(({ files }) => {
                for (const dropped of files) {
                    attach(dropped.file);
                }
            });
        },
        onDragEnter: (event: DragEvent): void => {
            if (!takesFiles() || event.dataTransfer?.types.includes(`Files`) !== true) {
                return;
            }
            dragDepth.value += 1;
        },
        onDragLeave: (): void => {
            dragDepth.value = Math.max(0, dragDepth.value - 1);
        },
        onDrop: (event: DragEvent): void => {
            dragDepth.value = 0;
            if (!takesFiles() || event.dataTransfer === null || claimed.has(event)) {
                return;
            }
            // Must run synchronously in the drop handler; a dropped folder is walked but attached flat.
            void collectDroppedFiles(event.dataTransfer).then(({ files }) => {
                for (const dropped of files) {
                    attach(dropped.file);
                }
            });
        },
        snapshot: (): ChatAttachment[] => stagedFiles(composer.attachments.value),
    };
};
