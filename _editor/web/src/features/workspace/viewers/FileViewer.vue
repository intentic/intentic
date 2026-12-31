<script setup lang="ts">
import { deliverableKindOf } from "@intentic/sandbox-contract/text/documents";
import type { WorkspaceFileWindow, WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { useLoaded } from "@intentic/extension-api";
import { Await, Button, CopyButton, EmptyState, Meter, Notice, ui, useDevice } from "@intentic/ui";
import { messageOr, useLatest } from "@intentic/ui/async";
import { basename } from "@intentic/ui/path";
import { computed, onScopeDispose, ref, shallowRef, watch, type Component } from "vue";
import { inBrowserTab, localFace } from "../../../app/environments/local";
import { embedded } from "../../../app/environments/nativeApp";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { type AccessReason, accessReasonOf } from "../../../client/sandbox/access/accessReason";
import AccessGate from "../../../components/access/AccessGate.vue";
import { readOnlyTip, sharedCopyTip } from "./readOnlyTip";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { areaReachable } from "../../../client/sandbox/wake/sandboxAway";
import { isArchiveContent } from "../../../models/workspace/files/archiveEntries";
import { sha256Hex } from "../../../lib/files/contentHash";
import { downloadEntries } from "../files/downloadEntries";
import { setExternalDirty } from "../files/externalDirty";
import { readFileWindow } from "../../../models/workspace/files/fileWindow";
import { useEditBuffers } from "../../../models/workspace/files/useEditBuffers";
import { useLayout } from "../../../workbench/window/useLayout";
import { formatChord, isApplePlatform, matchesChord } from "../../../workbench/commands/keybindings";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { useMonaco } from "../files/useMonaco";
import { changeEpochOf } from "../../../models/workspace/changes/useWorkspaceLive";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { isShared, scopeKey, useViewScope } from "../../../app/workspaceScope";
import { useScopeTitle } from "../health/scopeTitle";
import { useFollowCheckout } from "../../../models/workspace/files/useFollowCheckout";
import { followEdits, useDraftSeed, useLiveFile, viewerRefresh } from "./liveFile";
import LiveFileChip from "./LiveFileChip.vue";
import FileReadingChips from "./FileReadingChips.vue";
import BigTextView from "./BigTextView.vue";
import CodeView from "./CodeView.vue";
import DerivedTextView from "./DerivedTextView.vue";
import DiffSkeleton from "./DiffSkeleton.vue";
import { derivedIsOnlyView, mayHaveDerivedText } from "../files/derivedText";
import FileBreadcrumb from "../explorer/FileBreadcrumb.vue";
import FileLocked from "./FileLocked.vue";
import FileUnsupported from "./FileUnsupported.vue";
import { beingWritten } from "../../../models/workspace/files/provisionalEntries";
import { useViewerBytes } from "../../../models/workspace/files/viewerBytes";
import { highlightLangFor } from "@intentic/code-read";
import { TEXT_EDIT_MAX_BYTES } from "../../../models/workspace/tree/fileType";
import type { LineJump } from "../../../models/workspace/tabs/workspaceTabs";
import MarkdownViewer from "./MarkdownViewer.vue";
import { owedJump } from "./landing";
import { claimOf, openAnyway, resolveOpenFile, type OpenFile } from "./openFile";
import HtmlPreview from "../../../parts/workspace/HtmlPreview.vue";
import SheetGrid from "@intentic/ext-viewers/sheet-grid";
import { extensionOf } from "@intentic/ui/file-format";
import { sheetOfDelimited } from "../../../models/workspace/viewers/delimitedSheet";
import { printRendered, printText } from "../../../parts/workspace/printRendered";
import { MAX_FILE_BYTES } from "../../../models/workspace/viewers/htmlDocument";
import { htmlPreviewed, setHtmlPreviewed } from "../../../models/workspace/viewers/htmlPreviewed";
import { openWorkspaceRef } from "../../../models/workspace/files/openFileRef";
import { workspaceInstall } from "../../../models/install/installAsk";
import { workspaceSend } from "../../../models/send-to/workspaceFiles";
import type { RegisteredViewer } from "../../../workbench/views/viewerRegistry";
import { useT } from "@intentic/ui/i18n";

// Dispatches an open file to its surface (editor, an extension's viewer, or a can't-show state) and owns the
// fetch, since daemon routes are Bearer-authenticated and a browser can't do that itself. The read's true size,
// not the tree entry's, decides editable vs. windowed text; useLatest and an AbortController drop stale reads.

// `line` = jump the viewer to this line (a content-search match); undefined for a plain open.
// `readOnly` = a look, never an editor: the side panel's peek, where a second editor on a path the Workspace may hold open
// would fight it over the path's one edit buffer. The file is read from disk and shown with no caret, no baseline
// written and no dirty dot; editing is the Workspace's.
const t = useT();

// `actionsElsewhere` = the page around the file offers what can be done with it (the phone's sheet, which reads it off this
// component's `expose`), so the bar keeps only the ways to read the file and no copy button floats over its words.
const {
    path,
    meta,
    line,
    readOnly = false,
    actionsElsewhere = false,
} = defineProps<{ path: string; meta?: WorkspaceTreeEntry; line?: LineJump; readOnly?: boolean; actionsElsewhere?: boolean }>();
// Fires when the file is gone on disk, so the parent closes the tab; skipped for a dirty file (staleOnDisk).
const emit = defineEmits<{ gone: [path: string] }>();

// Which surface: from resolveOpenFile(), switched to `binary` on NUL bytes or `big-text` past the cap.
const open = ref<OpenFile>({ kind: `empty` });
const lang = ref<string | undefined>(undefined);
const text = ref<string | null>(null);
// What a `path` viewer is handed beside the path: the scope it is viewed in, `readOnly` where this window may not write
// the file, and `unsaved`, where it says whether an editor of the file holds edits the file doesn't have. That one is
// bound to the file rather than to this surface, since an editor it keeps alive may still hold them after the tab has
// gone (externalDirty.ts, which the window's close guard reads).
interface PathViewerProps {
    agent?: string;
    readOnly?: true;
    unsaved?: (dirty: boolean) => void;
}
// Held in the shape produced, not split into optional props: an unset prop still falls through as an attr.
const viewerContent = shallowRef<{ text: string } | { blob: Blob } | { src: string } | PathViewerProps | undefined>(undefined);
// The extension viewer component itself, lazily imported alongside its content.
const viewerComponent = shallowRef<Component | undefined>(undefined);
const loading = ref(false);
const error = ref<string | null>(null);
// A refusal of the person's access (a folder outside their areas, reached by a link) draws as the gate, not in red.
const refused = shallowRef<AccessReason | undefined>(undefined);
const failWith = (err: Error | undefined, fallback: string): void => {
    [error.value, refused.value] = [messageOr(err, fallback), accessReasonOf(err)];
};
const clearFailure = (): void => void ([error.value, refused.value] = [null, undefined]);
// What the surface below has of its file, while no failure (of its read, a reload or a download) covers it.
const fileLoaded = useLoaded(() => ({ data: loading.value ? undefined : open.value, error: undefined, fetching: loading.value, wanted: true }));
// Set when the file changed on disk with unsaved edits: buffer kept, Reload offered instead of overwriting.
const staleOnDisk = ref(false);
// The reader asked for this file's derived text instead of its own surface; reset on every open.
const textWanted = ref(false);
// The last read said the bytes aren't UTF-8 (the contract's `lossy`): the text on screen holds replacement characters,
// and saving it back would change the file, so it is shown read-only.
const lossy = ref(false);
// Bumped by Reload to remount the editable surface (uncontrolled, seeded via :key) from disk text.
const reloadNonce = ref(0);
// Edit buffers: the read trigger's dirty-guard below reads this, so it must exist before the watch.
const viewScope = useViewScope();
const edit = useEditBuffers(viewScope);
const { saveText, run, canWriteAt, entry: entryAt } = useWorkspaceTree();
// Whether the member may change this file (their tier and edit fence): outside it the file opens read-only.
const memberWrites = computed(() => canWriteAt(path, viewScope.value));
// Whose copy this surface reads: the Workspace's scope, unless the surface around it names another (the side panel); keyed, undefined on the shared tree.
const viewAgent = computed(() => (isShared(viewScope.value) ? undefined : scopeKey(viewScope.value)));
// Whether the file is being written while it is open, and the read once those writes go quiet (liveFile.ts).
const liveFile = useLiveFile(
    () => viewScope.value,
    () => changeEpochOf(path, viewScope.value),
);
const live = liveFile.live;
// A conversation's copy is watched by the daemon only while someone is reading in it (checkoutChanged).
useFollowCheckout(() => [path], () => viewScope.value);
const { mobile } = useDevice();
// Warms Monaco + grammar alongside the fetch, so CodeView paints coloured immediately, no flash.
const { ensureMonaco, ensureLanguage } = useMonaco();

// The bytes and streams the viewers draw from, measured on a first open and let go with the file (viewerBytes.ts).
const { read: readBlob, readMeasured, measured, stream: mediaSource, stop: stopReading, forget: forgetBytes } = useViewerBytes(
    () => viewScope.value,
    () => meta?.size,
);

// A document window (the desktop app opened one file on its own, `LocalFace.file`) may change that document and nothing
// else: the folder's other files open read-only there, and its file server refuses their writes anyway.
const soleDocument = localFace()?.file;
// In a tab of a browser nothing is anybody's to edit, which goes without saying, and what is on this computer already is
// not saved onto it again; a file out of an archive is.
const browserTab = inBrowserTab();
const downloadOffered = !browserTab || localFace()?.unpacked === true;
const writableHere = (target: string): boolean => soleDocument === undefined || target === soleDocument;

// A `path` viewer's props for `target`, each only where it applies: an unset prop would still fall through as an attr.
const pathViewerProps = (target: string, agent: string | undefined): PathViewerProps => {
    const props: PathViewerProps = { unsaved: (dirty) => setExternalDirty(target, dirty) };
    if (agent !== undefined) {
        props.agent = agent;
    }
    if (readOnly || !writableHere(target) || !canWriteAt(target, viewScope.value)) {
        props.readOnly = true;
    }
    return props;
};

// The one content prop a viewer's manifest `fetch` kind asks for; a `path` viewer reads through its own backend, so
// it gets the scope it is viewed in and whether this window may write the file instead. `bytes` reads a `blob` viewer's
// file: the measured read on a first open, the plain one for a redraw over what is already drawn.
const viewerContentFor = (
    fetch: RegisteredViewer[`fetch`],
    target: string,
    agent: string | undefined,
    bytes: (target: string) => Promise<Blob> = readBlob,
): Promise<NonNullable<typeof viewerContent.value>> => {
    switch (fetch) {
        case `text`:
            return readText(target).then(({ content: body }) => ({ text: body }));
        case `blob`:
            return bytes(target).then((blob) => ({ blob }));
        case `url`:
            return mediaSource(target).then((src) => ({ src }));
        case `path`:
            return Promise.resolve(pathViewerProps(target, agent));
    }
};

const latest = useLatest();
// Current text read, aborted whenever superseded, so an appending file can't queue unbounded reads.
let reading: AbortController | undefined;
// Window a big-text file opened with, handed to BigTextView so it needn't re-read what's already had.
const firstWindow = ref<WorkspaceFileWindow | undefined>(undefined);
// True when this file came from the shared tree despite a scoped view; text reads only carry this fact.
const fromShared = ref(false);
const sharedFallback = computed(() => !isShared(viewScope.value) && fromShared.value);

// A missing open tab is exceptional, handled once here instead of at every read call site.
class FileGone extends Error {}
const gone = (err: unknown): boolean => err instanceof FileGone;

const readText = async (target: string): Promise<WorkspaceFileWindow> => {
    reading?.abort();
    reading = new AbortController();
    const window = await readFileWindow(target, { signal: reading.signal, scope: viewScope.value });
    if (!window.present) {
        throw new FileGone();
    }
    return window;
};
// An aborted read is this component replacing its own request: never an error to show the user.
const superseded = (err: unknown): boolean => err instanceof DOMException && err.name === `AbortError`;
// The contract's `lossy` (WorkspaceFilePresentSchema), set by a file server that checks the decode and absent where the
// bytes decoded cleanly.
const decodedLossily = (window: WorkspaceFileWindow): boolean => window.lossy === true;
// Reads a file already on screen again. An answer whose tab has moved on, or that a later read replaced, says nothing.
const reread = (target: string, landed: (window: WorkspaceFileWindow) => void, missing: () => void, failed = t(`workspace.fileViewer.loadFailed`)): void => {
    const isLatest = latest();
    readText(target).then(
        (window) => {
            if (isLatest()) {
                // A read that came back clears what an earlier failed one said, or that failure would cover the editor for good.
                clearFailure();
                landed(window);
            }
        },
        (err) => {
            if (!isLatest() || superseded(err)) {
                return;
            }
            if (gone(err)) {
                missing();
            } else {
                failWith(err, failed);
            }
        },
    );
};
// Shows the text just read, in place where the surface follows its seed, else by remounting it.
const adopt = (window: WorkspaceFileWindow): void => {
    lossy.value = decodedLossily(window);
    text.value = window.content;
    if (!followsSeed()) {
        reloadNonce.value++;
    }
};
// A same-path refire is either an external change or the user's own save echo; reconciled by content, not a
// reset (no flicker), against the last known disk baseline. A save sets baseline = disk, so the echo no-ops.
const reconcileOpenFile = (currentPath: string): void =>
    reread(
        currentPath,
        (window) => {
            const { content } = window;
            // Equal to the last known disk baseline: a save echo or no-op touch, leave the view alone.
            if (content === edit.baselineOf(currentPath)) {
                return;
            }
            // Equal to the live buffer: disk caught up to the user's text; mark saved, no warning needed.
            if (content === edit.bufferOf(currentPath)) {
                edit.markSaved(currentPath, content);
                return;
            }
            // A genuine external edit landed while the user has unsaved work: keep the buffer, offer Reload.
            if (edit.isDirty(currentPath)) {
                staleOnDisk.value = true;
                return;
            }
            // External edit, no local changes: adopt it. Reseed the uncontrolled editor from the new disk text.
            if (content.includes("\u0000")) {
                open.value = { kind: `binary` };
                return;
            }
            edit.markSaved(currentPath, content);
            adopt(window);
        },
        () => {
            // Deleted on disk: close the tab when clean; keep a dirty buffer behind the stale-on-disk banner.
            if (edit.isDirty(currentPath)) {
                staleOnDisk.value = true;
            } else {
                emit(`gone`, currentPath);
            }
        },
    );

// Whether the surface showing the text takes a new text in place: one nobody types into follows its seed (CodeView,
// MarkdownViewer), keeping the reader's place and marking what changed, where remounting it would put them back at the
// top on every write an agent makes. A surface with a caret in it is remounted, since its text is its own after mount.
const followsSeed = (): boolean =>
    (open.value.kind === `code` && !editingThis.value) || (open.value.kind === `markdown` && !markdownEditable.value);

// A look's answer to the file changing on disk: the new text, in place or remounted, and nothing written to any buffer.
const refreshLook = (currentPath: string): void =>
    reread(
        currentPath,
        (window) => {
            if (window.content !== text.value) {
                adopt(window);
            }
        },
        () => emit(`gone`, currentPath),
    );

// A drawn viewer redrawing over its last rendering as the file changes, then once more when the writes settle.
const refreshViewer = viewerRefresh({
    read: (target) =>
        (open.value.kind === `viewer` ? viewerContentFor(open.value.viewer.fetch, target, viewScope.value.agent) : Promise.reject(new Error(`no viewer`))).then(
            (content) => ({ kind: `read` as const, content }),
            (err) => ({ kind: !superseded(err) && (gone(err) || (err instanceof SandboxHttpError && err.status === 404)) ? (`missing` as const) : (`failed` as const) }),
        ),
    held: () => viewerContent.value,
    body: (content) => (`blob` in content ? content.blob : `text` in content ? content.text : undefined),
    adopt: (loaded) => {
        viewerContent.value = loaded;
        text.value = `text` in loaded ? loaded.text : null;
    },
    latest,
    gone: (target) => emit(`gone`, target),
    stillOn: (target) => path === target && open.value.kind === `viewer`,
    settle: liveFile.settle,
});
// The viewers that redraw in place: read as bytes or text, and already drawn. A streamed file (audio, video) starts
// over as before, since its new address restarts playback anyway; a `path` viewer reads the file itself.
const redrawsInPlace = (current: OpenFile): boolean =>
    current.kind === `viewer` && (current.viewer.fetch === `blob` || current.viewer.fetch === `text`) && viewerComponent.value !== undefined && viewerContent.value !== undefined;

// A line of a file a viewer draws from its text (an .svg) is in the text: opened as code while a search hit points into it,
// and for as long as an edit made there is unsaved, which the drawing would leave out of sight.
const asText = computed(() => line !== undefined || edit.isDirty(path));
// Which viewer claims this file, read where the watch below tracks it (claimOf, openFile.ts): a viewer registering after
// the tab opened (an extension activating late, a restored tab, a local window's one document) re-resolves it.
const claimed = computed(() => claimOf(path, meta?.size, asText.value));

type Trigger = readonly [string, unknown, string | undefined, string | undefined, boolean, number];
// Whether a refire is the same file in the same scope, claimed by the same viewer, changing on disk, rather than another
// file or another surface taking the tab.
const sameFileRefire = (previous: Trigger | undefined, currentPath: string): boolean =>
    previous !== undefined && currentPath === previous[0] && viewAgent.value === previous[2] && claimed.value === previous[3];
// A `path` viewer's backend either made the change (its own save) or reads it on the next open; remounting it would
// reload an editor mid-session.
const keepsOwnSurface = (current: OpenFile): boolean => current.kind === `viewer` && current.viewer.fetch === `path`;
// Whether the tab already shows the file's text, which is all a same-file refire may reconcile against. A refire that
// lands while the first read is still out (a new file's own creation, heard while its tab first reads it) starts that
// read over instead: reconciling would cancel the read that ends the spinner and leave it turning over the text.
const showsText = (): boolean => (open.value.kind === `code` || open.value.kind === `markdown`) && text.value !== null;

// A same-file refire (the file changed on disk, or the sandbox answers again) dealt with in place where the tab has
// something to work from; true when it was, false when the tab is to be reset and read anew.
const refiredInPlace = (previous: Trigger | undefined, currentPath: string): boolean => {
    if (!sameFileRefire(previous, currentPath)) {
        return false;
    }
    if (showsText()) {
        // An editable view reconciles by content; a look has no buffer to reconcile against, so it shows what disk holds now.
        if (readOnly) {
            refreshLook(currentPath);
        } else {
            reconcileOpenFile(currentPath);
        }
        return true;
    }
    if (redrawsInPlace(open.value)) {
        refreshViewer(currentPath);
        return true;
    }
    return keepsOwnSurface(open.value);
};

// Clears everything the last file left and answers how the next one opens.
const resetFor = (currentPath: string): OpenFile => {
    const resolution = resolveOpenFile(currentPath, meta?.size, asText.value);
    staleOnDisk.value = false;
    textWanted.value = false;
    lossy.value = false;
    text.value = null;
    viewerContent.value = undefined;
    viewerComponent.value = undefined;
    forgetBytes();
    firstWindow.value = undefined;
    fromShared.value = false;
    clearFailure();
    loading.value = false;
    open.value = resolution;
    lang.value = resolution.kind === `code` || resolution.kind === `markdown` ? resolution.lang : undefined;
    return resolution;
};

/* A SANDBOX THAT IS NOT ANSWERING IS NOT READ FROM, as useSandboxQuery holds every query until it answers. A read made
   then comes back as the edge's "Request failed (502)" over a file that is fine: what a tab restored at startup said for
   as long as an asleep sandbox took to wake, and went on saying after it woke, since nothing read it again. Now a tab
   with nothing drawn yet waits, drawn as loading, and is read the moment the sandbox answers; a tab already showing its
   file keeps it. A file whose own move is still on its way waits the same: a tab follows a rename at the press, and a read
   that overtook it found nothing under the new name, which closed the file being renamed. */
const { reachable } = useSandbox();
const answers = computed(() => (reachable.value || areaReachable(`files`)) && !beingWritten(path));
// The surfaces that need a read; the rest (binary, too large, empty, locked) open from the tree's entry alone.
const reads = (file: OpenFile): boolean => file.kind === `code` || file.kind === `markdown` || file.kind === `viewer` || file.kind === `pending`;
// Whether the tab draws something of its file: its text, a viewer, or a surface that needed no read.
const drawn = (): boolean => text.value !== null || viewerComponent.value !== undefined || (!loading.value && error.value === null && !reads(open.value));
// Set while a tab waits for the sandbox having read nothing, so the answer reads it from scratch.
const held = ref(false);
// The reader asks for a failed file again: nothing else reads one that failed while its sandbox went on answering.
const attempts = ref(0);
const tryAgain = (): void => {
    held.value = true;
    attempts.value += 1;
};
const holdForAnswer = (currentPath: string): void => {
    // Whatever read is still out lands nowhere: it was made to a sandbox that has stopped answering.
    latest();
    reading?.abort();
    held.value = reads(resetFor(currentPath));
    loading.value = held.value;
};

watch(
    // changeEpochOf is the complete change signal; the tree's size isn't a trigger, or a post-save refetch would
    // race markSaved. Scope is a trigger too: the same path in another copy is a different file. So is the claiming
    // viewer: one registering (or going) re-resolves the tab. And so is whether there is anything to ask (above).
    (): Trigger => [path, changeEpochOf(path, viewScope.value), viewAgent.value, claimed.value, answers.value, attempts.value] as const,
    ([currentPath, , , , answering], previous, onCleanup) => {
        if (!answering) {
            if (!sameFileRefire(previous, currentPath) || !drawn()) {
                holdForAnswer(currentPath);
            }
            return;
        }
        const resumed = held.value;
        held.value = false;
        if (!resumed && refiredInPlace(previous, currentPath)) {
            return;
        }
        const resolution = resetFor(currentPath);
        const isLatest = latest();

        onCleanup(() => {
            // Nobody is waiting for this file's text or bytes any more: stop paying for them mid-flight.
            reading?.abort();
            stopReading();
        });

        const fail = (err: unknown): void => {
            if (!isLatest() || superseded(err)) {
                return;
            }
            loading.value = false;
            // Text reports missing via FileGone; a binary/media fetch just 404s instead. Both mean the file is gone.
            if (gone(err) || (err instanceof SandboxHttpError && err.status === 404)) {
                emit(`gone`, currentPath);
                return;
            }
            // A server from before any size was served refuses a large file; it can still be downloaded.
            if (err instanceof SandboxHttpError && err.status === 413) {
                open.value = { kind: `too-large` };
                return;
            }
            failWith(err instanceof Error ? err : undefined, t(`workspace.fileViewer.loadFailed`));
        };

        if (resolution.kind === `code` || resolution.kind === `markdown`) {
            loading.value = true;
            const textKind = resolution.kind;
            // Warms Monaco/grammar alongside the fetch; markdown's Source toggle is the same editor, grammar and all. Not on
            // a phone, where either holds the page for half a second at a time, just as the file is drawn: its text comes
            // first there (FirstLines.vue), and a document read as a document needs no editor.
            if (!mobile.value) {
                void ensureMonaco().then((monaco) => ensureLanguage(monaco, resolution.lang));
            }
            readText(currentPath).then((window) => {
                const content = window.content;
                if (!isLatest()) {
                    return;
                }
                loading.value = false;
                fromShared.value = window.shared;
                lossy.value = decodedLossily(window);
                // An unknown-extension file that is actually binary: NUL bytes => download fallback, not mojibake.
                if (textKind === `code` && content.includes("\u0000")) {
                    open.value = { kind: `binary` };
                    return;
                }
                // Too big for an editable buffer; opens windowed instead, seeded with the window already read.
                if (window.size > TEXT_EDIT_MAX_BYTES) {
                    firstWindow.value = window;
                    open.value = { kind: `big-text`, lang: lang.value };
                    return;
                }
                // Settles the tokenizer with the real size now known; set before `text` so CodeView mounts coloured.
                lang.value = highlightLangFor(currentPath, window.size, content);
                text.value = content;
                // Read-only surfaces and shared fallback files cannot change this checkout's edit baseline.
                if (!readOnly && !sharedFallback.value) {
                    edit.setBaseline(currentPath, content);
                }
            }, fail);
            return;
        }

        // Component and content resolve together, painting once; fetch kind is the manifest's, not the extension's.
        if (resolution.kind === `viewer`) {
            const { viewer } = resolution;
            loading.value = true;
            const content = viewerContentFor(viewer.fetch, currentPath, viewScope.value.agent, readMeasured);
            Promise.all([viewer.component(), content]).then(([component, loaded]) => {
                if (!isLatest()) {
                    return;
                }
                loading.value = false;
                viewerComponent.value = component;
                viewerContent.value = loaded;
                // `text` doubles as the Copy-content source, right for a text-backed viewer (.svg) copying its markup.
                text.value = `text` in loaded ? loaded.text : null;
            }, fail);
            return;
        }
        // Pending draws as loading until the host's pass ends and `claimed` moves; binary/too-large/empty/locked fetch
        // nothing, and locked is a refusal, not an inability, so no request is made.
        loading.value = resolution.kind === `pending`;
    },
    { immediate: true },
);

// Adopts the on-disk version after a stale-on-disk warning: re-reads, sets buffer + baseline to disk, bumps the
// nonce so the editor remounts. Discards unsaved edits, an explicit choice via Reload.
const reloadFromDisk = (): void => {
    staleOnDisk.value = false;
    const target = path;
    const failed = t(`workspace.fileViewer.reloadFailed`);
    reread(
        target,
        (window) => {
            lossy.value = decodedLossily(window);
            text.value = window.content;
            edit.markSaved(target, window.content);
            reloadNonce.value++;
        },
        () => failWith(undefined, failed),
        failed,
    );
};

// Via /workspace/media, not /workspace/raw or a Blob: the daemon streams it as an attachment straight to disk, so
// nothing is held in the tab, whatever the size. A window on this computer's folder hands the bytes over instead
// (downloadEntries.ts).
const download = async (): Promise<void> => {
    try {
        await downloadEntries([{ path, type: `file` }], viewScope.value);
    } catch (err) {
        error.value = messageOr(err, t(`workspace.fileViewer.downloadFailed`));
    }
};

// Inside an archive: what is open is a member of a copy the daemon keeps out of sight, and nothing repacks a zip.
const inArchive = computed(() => isArchiveContent(path, entryAt));
// The app this file is the installer of, installed: what its press is for, where there is nothing to read.
const install = computed(() => (inArchive.value ? undefined : workspaceInstall(path, viewScope.value)));

// Derived text (fileq's shadow of a document, picture, recording or archive). Offered only in the shared tree: a
// conversation's checkout is never shadowed, and the shared file's text under a scoped tab would describe another file.
// For a format with no surface at all (an archive, a font) it IS the view, since the alternative is a download button
// and nothing else; everywhere else it's a second reading the chip switches to. An app's installer is there to be
// installed, so what a reader of formats makes of it is that second reading too.
const derivedOnly = computed(() => viewAgent.value === undefined && install.value === undefined && derivedIsOnlyView(path, open.value.kind));
const derivedOffered = computed(() => viewAgent.value === undefined && !derivedOnly.value && mayHaveDerivedText(path, open.value.kind));
const showDerived = computed(() => derivedOnly.value || (textWanted.value && derivedOffered.value));

// Print is offered over a surface that reads as pages: a rendered web page, markdown, or a viewer's document or picture.
// Source in the code editor is left out but in a browser's tab, where a file is there to be read and prints as its words;
// and so is a played file (audio, video: a viewer handed a stream's address rather than the bytes), which has no page to
// print. Never in the Android app, whose WebView prints nothing.
const printHost = ref<HTMLElement>();
const pagedViewer = computed(() => viewerComponent.value !== undefined && !(viewerContent.value !== undefined && `src` in viewerContent.value));
const wordsPrinted = computed(() => browserTab && open.value.kind === `code` && text.value !== null && !previewing.value);
const printOffered = computed(
    () => !embedded() && !loading.value && error.value === null && !showDerived.value && (previewing.value || open.value.kind === `markdown` || pagedViewer.value || wordsPrinted.value),
);
// Download and Print are glyphs alone in the pane's tab bar, which tabs and a document's own toolbar already crowd;
// their names stay in the tooltip and for a screen reader. A phone's viewer bar keeps the words while it has room.
const fileWords = `in-[.view-header]:sr-only @max-sm/viewerbar:sr-only`;
// Printed from a document of its own (printRendered.ts), so the app around the file never reaches the paper; a
// failure is said where the app says its passing failures, leaving the file on screen as it was.
const printFile = async (): Promise<void> => {
    if (printHost.value === undefined) {
        return;
    }
    try {
        await (wordsPrinted.value ? printText(shownSeed.value, basename(path)) : printRendered(printHost.value, basename(path)));
    } catch {
        useNotifications().warn(t(`workspace.results.printFailed`));
    }
};
// In a browser's tab the keys for it print the file too, and not the page it is drawn in; in the editor they go to anything.
if (browserTab) {
    const onKeys = (event: KeyboardEvent): void => {
        if (printOffered.value && !event.defaultPrevented && matchesChord(`Mod+P`, event, isApplePlatform())) {
            event.preventDefault();
            void printFile();
        }
    };
    window.addEventListener(`keydown`, onKeys);
    onScopeDispose(() => window.removeEventListener(`keydown`, onKeys));
}
// Nothing here makes a link of an archive's insides, or of a copy that is not the workspace's own.
const send = computed(() => workspaceSend([{ path, type: `file`, size: entryAt(path)?.size }], viewScope.value, viewAgent.value === undefined && !inArchive.value));
// The file's own bytes are worth offering beside its text wherever they aren't already on screen as text.
const derivedDownloadable = computed(() => downloadOffered && open.value.kind !== `code` && open.value.kind !== `markdown` && open.value.kind !== `big-text`);

// Inline editing (text only): direct editing in Monaco or Markdown, seeded from the live
// buffer or disk text. Ctrl+S/Save persists via upload; the tree refetch then refreshes size and the read view.
const { hideFileComments } = useLayout();
// Editable CodeView instance; toolbar Save calls its exposed save(), so toolbar and Ctrl+S share one path.
const editorView = ref<InstanceType<typeof CodeView>>();
// Markdown surface, same reason: its Save must fold the open paragraph back in first, so only it can do that.
const markdownView = ref<InstanceType<typeof MarkdownViewer>>();
// Mobile is read-only: touch editing is error-prone, and chat is the edit path there.

// Whether this surface can put a caret in the file, scope aside; split from `canEdit` since one decides the
// editable state, the other whether its absence needs explaining.
const editableKind = computed(() => (open.value.kind === `code` || open.value.kind === `markdown`) && text.value !== null);
// A shared fallback, an archive member or a lossy read cannot be saved into this checkout.
const canEdit = computed(
    () =>
        !readOnly &&
        memberWrites.value &&
        !sharedFallback.value &&
        !inArchive.value &&
        editableKind.value &&
        !lossy.value &&
        writableHere(path),
);
// Reason lives here, where a reader would look for edit capability (readOnlyTip.ts names the four causes); any one
// disables Edit. A lossy read says why in a line of its own over the text instead.
const scopedReadOnly = computed(
    () => !browserTab && !mobile.value && editableKind.value && (!memberWrites.value || sharedFallback.value || inArchive.value || !writableHere(path)),
);
// A look at a file this reader could edit in the Workspace: says where the caret is, rather than leaving it missing.
const lookReadOnly = computed(() => readOnly && !mobile.value && !scopedReadOnly.value && editableKind.value && !lossy.value);
const scopeTitle = useScopeTitle(viewScope);
const words = useVocabulary();
const readOnlyReason = computed(() =>
    readOnlyTip({
        memberWrites: memberWrites.value,
        inArchive: inArchive.value,
        otherThan: soleDocument !== undefined && !writableHere(path) ? soleDocument : undefined,
        agentWord: viewScope.value.branch === undefined ? words.value.Agent : undefined,
        scopeTitle: scopeTitle.value,
    }),
);
const sharedTip = computed(() => sharedCopyTip(words.value.Agent, scopeTitle.value));
// Monaco's own save chord, drawn the platform's way.
const saveKeys = formatChord(`Mod+S`, isApplePlatform());
// The lossy line's place: over text this viewer shows, which a big file's window is too.
const lossyShown = computed(() => lossy.value && (open.value.kind === `code` || open.value.kind === `markdown` || open.value.kind === `big-text`));
// A local window's file server derives text too, which a viewer that cannot draw its file yet (ONLYOFFICE downloading
// its editor) may show meanwhile, through its `text` slot; a viewer with no use for it never renders the slot.
const quickLookOffered = computed(() => localFace() !== undefined && viewAgent.value === undefined);
const markdownHere = computed(() => open.value.kind === `markdown`);
// Text files are continuously editable on desktop whenever permissions allow.
const editingThis = computed(() => !mobile.value && canEdit.value && !markdownHere.value);
const markdownEditable = computed(() => !mobile.value && canEdit.value && markdownHere.value);
// Saves through whichever surface is showing, since each settles its own buffer first (markdown folds in,
// code normalizes).
const saveNow = (): void => (markdownHere.value ? markdownView.value?.save() : editorView.value?.save());
// A web page is source first, rendered on the reader's word (the Preview chip) or where it was opened for reading
// (htmlPreviewed.ts); the choice sticks to the path for the session. Its text is the editor's, unsaved edits included.
// On a phone a csv is a table the same way: its rows wrapped at forty characters are no table and no text either.
const tableOffered = computed(() => mobile.value && open.value.kind === `code` && text.value !== null && [`csv`, `tsv`].includes(extensionOf(path)));
const previewOffered = computed(
    () => tableOffered.value || (open.value.kind === `code` && text.value !== null && deliverableKindOf(path) === `html`),
);
const tableRows = computed(() => (tableOffered.value && previewing.value ? sheetOfDelimited(shownSeed.value, basename(path)).rows : []));
// A text file with nothing in it, where nobody can type into it: said, rather than an editor with an empty first line.
const emptyText = computed(() => mobile.value && open.value.kind === `code` && text.value === `` && draft.text.value === undefined);
const previewing = computed(() => previewOffered.value && htmlPreviewed(path));
// A line is of the source, so asking for one turns a rendered page back to it; the Preview chip brings the page back.
watch(
    () => [path, line] as const,
    ([target, asked]) => {
        if (owedJump(asked) !== undefined) {
            setHtmlPreviewed(target, false);
        }
    },
    { immediate: true },
);
// What the rendered page left out or put back, drawn in this bar beside the Preview chip rather than as a band over
// the page; empty whenever no preview is mounted.
const htmlView = ref<InstanceType<typeof HtmlPreview>>();
const previewNotes = computed(() => (previewing.value ? (htmlView.value?.notes ?? []) : []));
const pageHovered = computed(() => previewing.value && htmlView.value?.pointerIn === true);
// A file beside the page, for the preview to carry in: read like the file itself, in the same scope, and not fetched
// at all where the tree already says it is too large to carry. A read that fails is the preview's to report as a file
// it could not load (htmlDocument.ts).
const readAsset = async (target: string): Promise<Blob | undefined> => {
    const size = entryAt(target)?.size;
    return size !== undefined && size > MAX_FILE_BYTES ? undefined : readBlob(target);
};
// A link in the page to another file opens it where this one is open; a page it links to opens rendered too.
const openLinked = (target: string): void => {
    if (deliverableKindOf(target) === `html`) {
        setHtmlPreviewed(target, true);
    }
    void openWorkspaceRef(target, undefined, viewScope.value);
};
// Offered only while reading code with comments present.
const canHideComments = computed(() => open.value.kind === `code` && text.value !== null && !previewing.value);
// What the page around the file offers of it in its own words (`actionsElsewhere`): its text to copy, its comments to hide,
// and the page to print, each only where there is one.
defineExpose({
    contents: computed(() => (text.value === null ? undefined : editorSeed.value)),
    commented: canHideComments,
    // The file's derived text, once there is a view of the file it stands beside; the way back is the bar's.
    asText: computed(() => (derivedOffered.value && !textWanted.value ? () => void (textWanted.value = true) : undefined)),
    print: computed(() => (printOffered.value ? () => void printFile() : undefined)),
});
// Dirty state belongs to the file in this checkout.
const dirtyThis = computed(() => !readOnly && !sharedFallback.value && edit.isDirty(path));
const editorSeed = computed(() => (!readOnly && !sharedFallback.value ? (edit.bufferOf(path) ?? text.value ?? ``) : (text.value ?? ``)));
// What a surface nobody types into shows: the agent's draft of the file while a call is writing it, else the file.
const draft = useDraftSeed(() => path, () => viewScope.value, () => text.value, followsSeed);
const shownSeed = computed(() => draft.text.value ?? editorSeed.value);

const onEditorChange = (value: string): void => edit.setBuffer(path, value);
// markSaved runs only after a successful write. Guarded by the baseline's hash: the daemon 409s on a
// since-changed file instead of clobbering it, raising the same stale-on-disk banner.
// `path` moves with the tab, so what the save was of is held: a write that ends after the reader turned to another file
// settles its own file, never the one now on screen.
const onEditorSave = (value: string): void =>
    void run(async () => {
        const target = path;
        const view = viewScope.value;
        const savedEdit = useEditBuffers(view);
        const base = savedEdit.baselineOf(target);
        const typed = savedEdit.bufferOf(target);
        const stillShown = (): boolean => path === target && scopeKey(viewScope.value) === scopeKey(view);
        try {
            await saveText(target, value, base === undefined ? undefined : await sha256Hex(base), view);
        } catch (err) {
            if (err instanceof SandboxHttpError && err.status === 409 && stillShown()) {
                staleOnDisk.value = true;
                return;
            }
            throw err;
        }
        // What was typed while the write was out is not on disk: only the baseline moves, and the file stays unsaved.
        if (savedEdit.bufferOf(target) === typed) {
            savedEdit.markSaved(target, value);
        } else {
            savedEdit.setBaseline(target, value);
        }
        // Read view shows `text`, not the buffer: adopt it too.
        if (stillShown()) {
            text.value = value;
        }
    }, t(`workspace.fileViewer.saveFailed`));
</script>

<template>
    <div class="group/viewer relative flex h-full min-h-0 flex-col">
        <!-- Top bar actions teleported into tab row header -->
        <FileBreadcrumb :path="path">
            <LiveFileChip v-if="live || draft.writing.value" :writing="draft.writing.value" />
            <FileReadingChips
                v-model:text-wanted="textWanted"
                :path
                :comments="canHideComments && !actionsElsewhere"
                :derived="derivedOffered && (textWanted || !actionsElsewhere)"
                :compact="actionsElsewhere"
                :preview="previewOffered"
                :previewing
                :notes="previewNotes"
            />
            <!-- Tab row's chip says the view shows an agent's copy; this says this file specifically came from the shared workspace. -->
            <span
                v-if="viewAgent !== undefined && fromShared"
                :class="ui.token({ words: true }, `inline-flex shrink-0 items-center gap-1`)"
                v-tooltip.bottom="sharedTip"
            >
                <Icon name="folder" class="text-[0.65rem]" /> {{ t(`workspace.words.sharedFolder`) }}
            </span>
            <!-- Edit status while the scope keeps it read-only. -->
            <span
                v-if="scopedReadOnly"
                class="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-2xs text-muted"
                v-tooltip.bottom="readOnlyReason"
            >
                <Icon name="lock" class="text-xs" />
                <span class="max-md:hidden">{{ t(`workspace.words.readOnly`) }}</span>
            </span>
            <!-- A look beside the reader's section: the caret is in the Workspace, and this says so. -->
            <span
                v-if="lookReadOnly"
                class="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-2xs text-muted"
                v-tooltip.bottom="{
                    title: t(`workspace.fileViewer.readOnlyHere`),
                    note: t(`workspace.fileViewer.editIn`, { section: words.workspace }),
                }"
            >
                <Icon name="lock" class="text-xs" />
                <span class="max-md:hidden">{{ t(`workspace.words.readOnly`) }}</span>
            </span>
            <template v-if="!actionsElsewhere">
                <!-- The file as a file: saved to this computer, or on paper as it reads here. Words beside the glyphs while the bar
                     has room, since these are the presses a reader who does not write code comes for. -->
                <Button
                    v-if="downloadOffered"
                    size="small"
                    tier="quiet"
                    class="shrink-0"
                    :aria-label="t(`workspace.results.downloadNamed`, { name: basename(path) })"
                    v-tooltip.bottom="t(`workspace.results.download`)"
                    @click="download"
                >
                    <Icon name="download" class="text-2xs" />
                    <span :class="fileWords">{{ t(`workspace.results.download`) }}</span>
                </Button>
                <Button
                    v-if="send"
                    size="small"
                    tier="quiet"
                    class="shrink-0"
                    :aria-label="`${send.label} ${basename(path)}`"
                    v-tooltip.bottom="send.label"
                    @click="send.run($event.currentTarget as HTMLElement)"
                >
                    <Icon name="send" class="text-2xs" />
                    <span :class="fileWords">{{ send.label }}</span>
                </Button>
                <Button
                    v-if="printOffered"
                    size="small"
                    tier="quiet"
                    class="shrink-0"
                    :aria-label="t(`workspace.results.printNamed`, { name: basename(path) })"
                    v-tooltip.bottom="t(`workspace.results.print`)"
                    @click="printFile"
                >
                    <Icon name="print" class="text-2xs" />
                    <span :class="fileWords">{{ t(`workspace.results.print`) }}</span>
                </Button>
            </template>
            <!-- Save icon with top-right dirty dot badge -->
            <button
                v-if="!mobile && canEdit"
                type="button"
                :class="ui.iconButton('relative')"
                :disabled="!dirtyThis"
                @click="saveNow()"
                v-tooltip.bottom="{ title: dirtyThis ? t(`workspace.fileViewer.saveChanges`) : t(`workspace.fileViewer.saved`), keys: saveKeys }"
                :aria-label="t(`workspace.fileViewer.saveFile`)"
            >
                <Icon name="save" class="text-xs" />
                <span
                    v-if="dirtyThis"
                    :class="ui.dot({ size: `md`, tone: `warning` }, `pointer-events-none absolute -top-0.5 -right-0.5 border border-card`)"
                    aria-hidden="true"
                ></span>
            </button>
        </FileBreadcrumb>

        <!-- The open file changed on disk under unsaved edits: the buffer is kept; Reload adopts disk (discards edits). -->
        <Notice v-if="staleOnDisk" tone="warning" size="sm" strip>
            {{ t(`workspace.fileViewer.fileChangedOnDisk`) }}
            <template #actions>
                <Button size="small" tier="quiet" tone="warning" @click="reloadFromDisk">
                    <Icon name="refresh" class="text-[0.7rem]" /> {{ t(`workspace.fileViewer.reloadDisk`) }}
                </Button>
            </template>
        </Notice>

        <!-- The bytes aren't UTF-8: what shows is their best decoding, and a save would write that back over them. -->
        <div v-if="lossyShown" class="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5 text-2xs text-muted">
            <Icon name="info-circle" class="text-[0.7rem]" />
            <span class="flex-1">{{ t(`workspace.fileViewer.notUtf8ReadOnly`) }}</span>
        </div>

        <!-- `data-follow-edits` is the one word every surface below reads to bring each landed edit into view (liveFile.ts). -->
        <div ref="printHost" class="relative min-h-0 flex-1" :data-follow-edits="followEdits ? `true` : `false`">
            <!-- Floating copy button on the content's top-right corner on hover; inside the content, so it never covers a banner's action above.
                 Over a rendered page the window's hover stops at the frame, so the frame's own word stands in for it (pageHovered). -->
            <div
                v-if="text !== null && !actionsElsewhere"
                :data-page-hovered="pageHovered"
                class="pointer-events-none absolute right-4 top-2 z-20 opacity-0 transition-opacity duration-150 group-hover/viewer:pointer-events-auto group-hover/viewer:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 data-[page-hovered=true]:pointer-events-auto data-[page-hovered=true]:opacity-100"
            >
                <CopyButton
                    :text="editorSeed"
                    :label="t(`ui.action.copy`)"
                    class="ui-glass"
                    v-tooltip.bottom="t(`workspace.words.wholeFile`)"
                    :aria-label="t(`workspace.fileViewer.copyFileContent`)"
                />
            </div>
            <!-- Ahead of every other surface, including the editor's: this is the reader's own choice for formats that have another view. -->
            <DerivedTextView v-if="showDerived" :path="path" :only="derivedOnly" :downloadable="derivedDownloadable" @download="download" />
            <AccessGate v-else-if="refused" :reason="refused" :place="basename(path)" size="panel" />
            <EmptyState v-else-if="error" tone="danger" :title="error" class="h-full">
                <template #actions>
                    <Button size="small" tier="accent" :label="t(`ui.action.tryAgain`)" @click="tryAgain()" />
                </template>
            </EmptyState>
            <!-- Text waits as the lines it will be, anything else as a spinner, since its shape is not known. From the second
                 wait on, this file as it last looked here stands in. -->
            <Await v-else :of="fileLoaded" :imprint="`file:${path}`">
                <template #fallback>
                    <DiffSkeleton v-if="open.kind === 'code' || open.kind === 'markdown'" single />
                    <div v-else class="flex h-full flex-col items-center justify-center gap-3 text-muted" role="status">
                        <Icon name="spinner" class="text-xl" spin :aria-label="t(`ui.status.loading`)" />
                        <template v-if="measured">
                            <Meter v-if="measured.share !== undefined" :value="measured.share" class="w-48" />
                            <span class="text-2xs tabular-nums">{{ measured.words }}</span>
                        </template>
                    </div>
                </template>
                <!-- The page running in a sandboxed frame, from the same text the editor below holds (HtmlPreview). -->
                <FileUnsupported v-if="emptyText" mode="empty" />
                <SheetGrid v-else-if="tableOffered && previewing" :rows="tableRows" textual />
                <HtmlPreview
                    v-else-if="previewing"
                    ref="htmlView"
                    :path
                    :source="editorSeed"
                    :unsaved="dirtyThis"
                    :load="readAsset"
                    @open="openLinked"
                />
                <CodeView
                    v-else-if="open.kind === 'code' && text !== null"
                    ref="editorView"
                    :key="`${path}:${reloadNonce}`"
                    :editable="editingThis"
                    :path="path"
                    :code="shownSeed"
                    :lang="lang"
                    :scroll-to-line="line"
                    :hide-comments="hideFileComments"
                    @change="onEditorChange"
                    @save="onEditorSave"
                />
                <!-- Seeded and re-keyed like CodeView above: the surface owns its text after mount, replaced only by a reload, a clean external write. -->
                <MarkdownViewer
                    v-else-if="open.kind === 'markdown' && text !== null"
                    ref="markdownView"
                    :key="`${path}:${reloadNonce}`"
                    :source="shownSeed"
                    :path="path"
                    :line="line"
                    :editable="markdownEditable"
                    @change="onEditorChange"
                    @save="onEditorSave"
                />
                <!-- Over the editable cap: windowed, read-only, seeded with the window the read above already got. -->
                <BigTextView v-else-if="open.kind === 'big-text' && firstWindow" :path="path" :first="firstWindow" :line="line" @download="download" />
                <!-- Extension-contributed viewer: gets the path plus exactly one content prop (the manifest's `fetch` kind, never the others as undefined); a `path` viewer gets the scope, `readOnly` and `unsaved` instead (pathViewerProps). -->
                <!-- It may show the file's derived text through the `text` slot while it can't draw the file. -->
                <component :is="viewerComponent" v-else-if="viewerComponent" :path="path" v-bind="viewerContent" @download="download">
                    <template v-if="quickLookOffered" #text>
                        <DerivedTextView :path="path" />
                    </template>
                </component>
                <!-- A file the viewer would hold whole, past the size a click should commit a tab to: opened on the reader's word. -->
                <FileUnsupported v-else-if="open.kind === 'large'" mode="large" :size="meta?.size" :downloadable="downloadOffered" @open="openAnyway(path)" @download="download" />
                <FileUnsupported
                    v-else-if="open.kind === 'too-large'"
                    mode="too-large"
                    :size="meta?.size"
                    :installable="install !== undefined"
                    :downloadable="downloadOffered"
                    @install="install?.()"
                    @download="download"
                />
                <FileUnsupported v-else-if="open.kind === 'empty'" mode="empty" />
                <!-- Sandbox keeps this one to itself; resolveOpenFile knows from the path alone, no fetch needed. -->
                <FileLocked v-else-if="open.kind === 'locked'" :path="path" />
                <!-- Everything left: a known binary, or the unreachable case of a viewer that resolved with no component; both just hand over bytes. -->
                <FileUnsupported v-else mode="binary" :installable="install !== undefined" :downloadable="downloadOffered" @install="install?.()" @download="download" />
            </Await>
        </div>
    </div>
</template>
