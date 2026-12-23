import { t } from "@intentic/ui/i18n";
import type { NoticeModel } from "@intentic/ui";
import { computed, getCurrentScope, onScopeDispose, type Ref, ref } from "vue";
import { type Operations, useOperations } from "../../workbench/operations/operations";
import { revokeSyncDevice } from "../../models/sandbox/devices/useDevices";
import type { DeviceConnection } from "./model/deviceConnections";

// What a connection's row confirms before it acts: removing a connection, renaming one, and cutting off a machine that
// only syncs. Each question holds its subject for exactly as long as its dialog is open; the act it confirms is the
// connection's, in the operations ledger, so a reader who leaves mid-removal comes back to a row still going, and to the
// refusal if it was refused.
// 2026-12-23: a yes closes its question. The dialog used to stay up, spinning, for as long as the daemon took, over a
// page that had already changed behind it; now the row says it is being removed, and says so if it could not be.

/** What is being done to a row right now. */
export interface RowWork {
    readonly kind: `save` | `remove`;
    /** Present tense, beside the row's name. */
    readonly words: string;
}

export interface ActionsHost {
    readonly remove: { readonly mutateAsync: (id: string) => Promise<unknown> };
    readonly rename: { readonly mutateAsync: (input: { id: string; to: string }) => Promise<unknown> };
    // Re-reads the daemon's device list, which a disconnect changes whether or not it threw.
    readonly refetchFleet: () => void;
    // The rows on screen, each saying its own refused removal; one that is not on screen is said by the page.
    readonly rows?: Readonly<Ref<readonly { readonly id: string }[]>>;
    // A removal was confirmed, before it is asked for: its row closes, and the page takes note of what goes.
    readonly leaving?: (id: string) => void;
    // It was refused after all, and the connection is still there.
    readonly stayed?: (id: string) => void;
    // A rename landed while its dialog was still up, so the row it was pressed in opens under the new name.
    readonly renamed?: (to: string) => void;
}

const SCOPE = `capabilities/connections`;
const REMOVE = (id: string): string => `remove/${id}`;
const RENAME = (id: string): string => `rename/${id}`;
const DISCONNECT = (machine: string): string => `disconnect/${machine}`;

// Taking a connection away: asked about once, then the row's own story until it is gone or refused.
const useRemovals = (ops: Operations<void, NoticeModel>, { remove, rows, leaving, stayed }: ActionsHost) => {
    // The connection awaiting a confirmed removal; undefined while the dialog is closed.
    const confirmRemoveId = ref<string>();
    const going = (id: string): boolean => ops.at(REMOVE(id))?.state === `running`;
    const removeNow = async (id: string): Promise<void> => {
        if (going(id)) {
            return;
        }
        leaving?.(id);
        ops.dismiss(REMOVE(id));
        const ended = await ops.run(REMOVE(id), {
            what: t(`capabilities.connectionActions.removing`, { name: id }),
            failed: t(`capabilities.connectionActions.couldNotRemove`),
            task: async () => {
                await remove.mutateAsync(id);
            },
        });
        if (ended?.state === `failed`) {
            stayed?.(id);
        }
    };
    return {
        confirmRemoveId,
        // The yes closes the question; the row says the rest.
        confirmRemove: async (): Promise<void> => {
            const id = confirmRemoveId.value;
            confirmRemoveId.value = undefined;
            if (id !== undefined) {
                await removeNow(id);
            }
        },
        // A connection on its way out, said on its row.
        removalOf: (id: string): RowWork | undefined =>
            going(id) ? { kind: `remove`, words: t(`capabilities.connectionActions.removingNow`) } : undefined,
        // Why a row is still there after its removal was confirmed, with the press that tries again.
        troubleOf: (id: string): NoticeModel | undefined => {
            const refused = ops.at(REMOVE(id))?.failure;
            return refused === undefined ? undefined : { ...refused, action: { label: t(`ui.action.tryAgain`), run: () => void removeNow(id) } };
        },
        // A removal or a disconnect refused with no row on screen to say so is the page's notice: the newest one.
        failure: computed<NoticeModel | undefined>(() => {
            const saidOnRow = new Set((rows?.value ?? []).map(({ id }) => `${SCOPE}/${REMOVE(id)}`));
            const refused = ops.all.value.filter(
                (operation) => operation.state === `failed` && !operation.key.startsWith(`${SCOPE}/rename/`) && !saidOnRow.has(operation.key),
            );
            return refused.at(-1)?.failure;
        }),
    };
};

export const useConnectionActions = (host: ActionsHost) => {
    const { rename, refetchFleet, renamed } = host;
    const ops = useOperations(SCOPE);
    let showing = true;
    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            showing = false;
        });
    }
    // Renaming has no other path (every other field is saved over the same name); a refusal stays in the dialog's field.
    const renameId = ref<string>();
    // A synced machine holds no capability: disconnecting ends its enrollment, and every other door it holds goes too.
    const disconnecting = ref<DeviceConnection>();
    const renameRun = computed(() => (renameId.value === undefined ? undefined : ops.at(RENAME(renameId.value))));

    return {
        ...useRemovals(ops, host),
        renameId,
        // The rename dialog's own refusal, for the connection it is open on.
        renameError: computed(() => renameRun.value?.failure),
        renaming: computed(() => renameRun.value?.state === `running`),
        disconnecting,
        // A machine whose sync is being cut off, said on its row.
        disconnectingAt: (machine: string): boolean => ops.at(DISCONNECT(machine))?.state === `running`,
        askRename: (id: string): void => {
            ops.dismiss(RENAME(id));
            renameId.value = id;
        },
        confirmRename: async (to: string): Promise<void> => {
            const id = renameId.value;
            if (id === undefined) {
                return;
            }
            ops.dismiss(RENAME(id));
            const ended = await ops.run(RENAME(id), {
                what: t(`capabilities.connectionActions.renaming`, { name: id, to }),
                failed: t(`capabilities.connectionActions.couldNotRename`),
                task: async () => {
                    await rename.mutateAsync({ id, to });
                },
            });
            if (ended?.state !== `done`) {
                return;
            }
            if (showing && renameId.value === id) {
                renameId.value = undefined;
                renamed?.(to);
            }
        },
        confirmDisconnectDevice: async (): Promise<void> => {
            const device = disconnecting.value;
            disconnecting.value = undefined;
            if (device === undefined) {
                return;
            }
            ops.dismiss(DISCONNECT(device.machine));
            await ops.run(DISCONNECT(device.machine), {
                what: t(`capabilities.connectionActions.disconnecting`, { machine: device.title }),
                failed: t(`capabilities.connectionActions.couldNotDisconnect`),
                task: async () => {
                    try {
                        await revokeSyncDevice(device.machine);
                    } finally {
                        // Refetched whether or not the call threw: the row is losing its enrollment either way.
                        refetchFleet();
                    }
                },
            });
        },
    };
};
