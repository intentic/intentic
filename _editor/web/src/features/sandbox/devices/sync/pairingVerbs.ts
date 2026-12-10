import { type DeviceSandboxGroup, folderHold, mirroringOff, type SandboxMenuVerb } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { commandable, folderOwner, type MachineRow, pausable, removableHere, rowRemoval } from "../../../../models/sandbox/devices/deviceRows";
import type { DeviceOps, SyncCommand } from "../runners/deviceOps";

// What this machine does FOR a sandbox (syncing its files, mirroring its ports, the pairing that holds both), as a
// group of the card's one ⋯ rather than buttons along its lines: Pause, a red Unpair and Stop mirroring used to sit at
// the ends of the Files and Ports lines, beside the container's own menu. Drawn by a machine's page (DevicePage.vue).
export const pairingVerbs = (machine: MachineRow, ops: DeviceOps, group: DeviceSandboxGroup): SandboxMenuVerb[] => {
    // The environment whose agent holds the folder: the door its file-sync buttons go through.
    const owner = folderOwner(machine, group);
    if (owner === undefined || !commandable(owner.device, group)) {
        return [];
    }
    const sync = (command: SyncCommand): void => void ops.runSync(owner, ops.rowKey(group), group.sandboxId, command);
    const off = mirroringOff(group.folder);
    // While anything holds the folder's sync (deviceHolds.ts `folderHold`) the menu must not talk as if files moved:
    // "Pause syncing" over a sync this computer held for a swap, beside "Files keep syncing", read as sync running
    // (2026-10-25). Pause stays offered, since it adds the owner's own pause that outlives the hold, and says so.
    const hold = folderHold(group.folder);
    const held = hold !== undefined;
    // Resume is offered only for a pause that is the owner's to lift; one the machine holds by itself says why, and Pause
    // adds the owner's own on top.
    const resumes = hold?.resumable === true;
    return [
        ...(pausable(owner.device, group)
            ? [
                  resumes
                      ? { label: t(`sandbox.devicePage.resumeSyncing`), icon: `play` as const, run: () => sync(`sync-resume`) }
                      : {
                            label: t(`sandbox.devicePage.pauseSyncing`),
                            icon: `pause` as const,
                            hint: held ? t(`sandbox.devicePage.pauseWhileHeld`) : t(`sandbox.words.portsStayMirrored`),
                            run: () => sync(`sync-pause`),
                        },
              ]
            : []),
        off
            ? { label: t(`sandbox.devicePage.startMirroring`), icon: `eye` as const, hint: t(`sandbox.words.ontoLocalhost`), run: () => sync(`mirror-on`) }
            : {
                  label: t(`sandbox.devicePage.stopMirroring`),
                  icon: `eye-slash` as const,
                  hint: held ? t(`sandbox.words.fileSyncUnchanged`) : t(`sandbox.words.filesKeepSyncing`),
                  run: () => sync(`mirror-off`),
              },
        // Not where the menu's Remove already is the unpairing: a row with no container here has nothing else to remove.
        ...(rowRemoval(machine, group).container || !removableHere(machine, group)
            ? [
                  {
                      label: t(`sandbox.words.unpair`),
                      icon: `link-broken` as const,
                      danger: true,
                      hint: t(`sandbox.devicePage.localFolderKept`),
                      run: () => (ops.confirmingUnpair.value = { environment: owner, group }),
                  },
              ]
            : []),
    ];
};
