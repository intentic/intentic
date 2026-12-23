import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, hasInjectionContext, inject, type InjectionKey, type Ref, ref } from "vue";
import { useWorkspaceTree } from "../../../../models/workspace/tree/useWorkspaceTree";
import { operationKey, useOperation } from "../../../../workbench/operations/operations";

// A tab remounted during a save must see the same draft and the same disk revision. A late read of the previous
// revision cannot put it back over a successful save. The text stays in this window, outside the shared ledger.
const held = sandboxRef(() => new Map<string, string>());
const disk = sandboxRef(() => new Map<string, string>());
const versions = sandboxRef(() => new Map<string, number>());
const MEMORY_SAVE = operationKey<void>()((path: string) => `agent-settings/memory/${path}`);

/** How the file is read and written: the workspace's own way, unless an ancestor hands another. */
export type DocumentFiles = Pick<ReturnType<typeof useWorkspaceTree>, `readFile` | `saveText`>;
export const DOCUMENT_FILES: InjectionKey<DocumentFiles> = Symbol(`documentFiles`);

export interface MemoryDocument {
    readonly draft: Ref<string>;
    /** What the disk holds; undefined until the first read answers. A missing file reads as empty. */
    readonly onDisk: Ref<string | undefined>;
    readonly saving: Ref<boolean>;
    readonly error: Ref<NoticeModel | undefined>;
    /** Something is typed that is not saved yet. */
    readonly edited: ComputedRef<boolean>;
    readonly load: () => Promise<void>;
    readonly commit: (text: string) => Promise<void>;
}

export function useMemoryDocument(path: string): MemoryDocument {
    const { readFile, saveText } = (hasInjectionContext() ? inject(DOCUMENT_FILES, undefined) : undefined) ?? useWorkspaceTree();
    const save = useOperation(MEMORY_SAVE(path));
    const readError = ref<NoticeModel>();
    const error = computed(() => save.failure.value ?? readError.value);
    const onDisk = computed(() => disk.value.get(path));
    const draft = computed({
        get: () => held.value.get(path) ?? onDisk.value ?? ``,
        set: (text: string) => {
            if (text === onDisk.value && !save.busy.value) {
                held.value.delete(path);
            } else {
                held.value.set(path, text);
            }
        },
    });
    const advance = (): number => {
        const version = (versions.value.get(path) ?? 0) + 1;
        versions.value.set(path, version);
        return version;
    };
    const load = async (): Promise<void> => {
        readError.value = undefined;
        const current = sandboxScopeGuard();
        const version = advance();
        try {
            const text = (await readFile(path)) ?? ``;
            if (current() && versions.value.get(path) === version) {
                disk.value.set(path, text);
            }
        } catch (caught) {
            if (current() && versions.value.get(path) === version) {
                readError.value = noticeFrom(caught, t(`sandbox.useAgentMemory.couldntRead`, { file: path }));
            }
        }
    };

    const commit = async (text: string): Promise<void> => {
        const current = sandboxScopeGuard();
        await save.run({
            what: t(`capabilities.capabilitySubmit.saving`, { name: path }),
            failed: t(`sandbox.useAgentMemory.couldntSave`, { file: path }),
            task: async () => {
                await saveText(path, text);
                if (current()) {
                    advance();
                    disk.value.set(path, text);
                    if (held.value.get(path) === text) {
                        held.value.delete(path);
                    }
                }
            },
        });
    };
    const edited = computed(() => draft.value !== onDisk.value && held.value.has(path));
    return { draft, onDisk, saving: save.busy, error, edited, load, commit };
}
