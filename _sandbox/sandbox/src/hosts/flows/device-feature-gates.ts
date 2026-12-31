import { DEVICE_BACKUP_GENERATION_OPS, DEVICE_BACKUP_OPS } from "@intentic/sandbox-contract/schemas/device-backups";
import type { DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { type DeviceFeature, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { ORPCError } from "@orpc/server";

// The ops an agent can't do, refused here before anything reaches the machine, each with the feature it needs and the
// sentence it is refused with. An agent that predates `later` drops it and reshapes at once, restarting the sandbox under
// everyone working in it: the opposite of what Save promised. One that predates `set-shape`, `prepare-background` or
// `sleep` refuses the op by name anyway, so these only say why, and what to do, in words.
const FEATURE_GATES: readonly {
    readonly asks: (input: DeviceSandboxFlow) => boolean;
    readonly feature: DeviceFeature;
    readonly refusal: (id: string) => string;
}[] = [
    {
        asks: (input) => input.op === "reshape" && input.later === true,
        feature: "reshape-later",
        refusal: (id) =>
            `The agent on "${id}" is too old to save a change for the next restart: it would restart the sandbox now instead. Nothing was changed. Update that device's agent, then save again.`,
    },
    {
        asks: (input) => input.op === "set-shape" || input.op === "forget-shape",
        feature: "set-shape",
        refusal: (id) => `The agent on "${id}" is too old to set a sandbox's shape through ic. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        asks: (input) => input.op === "prepare-background",
        feature: "background-prepare",
        refusal: (id) =>
            `The agent on "${id}" is too old to download an update in the background. Nothing was changed; its own timer still downloads updates every few hours.`,
    },
    {
        asks: (input) => input.op === "set-egress",
        feature: "egress",
        refusal: (id) =>
            `The agent on "${id}" is too old to fence a sandbox's network, or the ic it drives cannot. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        asks: (input) => input.op === "sleep",
        feature: "sleep",
        refusal: (id) => `The agent on "${id}" is too old to put a sandbox to sleep. Nothing was changed. Update that device's agent, or stop the sandbox instead.`,
    },
    {
        // (2026-12-09) Putting the approved environment into the running sandbox (`ic sandbox apply`); the Environment
        // card offers "Rebuild now" alone for a device that cannot.
        asks: (input) => input.op === "apply",
        feature: "live-apply",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to apply an environment without a restart. Nothing was changed. Rebuild instead, or update that device's agent and apply again.`,
    },
    {
        asks: (input) => isMoveOp(input.op),
        feature: "sandbox-move",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to move a sandbox to another computer. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        // (2026-12-01) An ic that moves only over the classical channel (ICMOVE1), which a current ic no longer speaks.
        asks: (input) => isMoveOp(input.op),
        feature: "sandbox-move-pq",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to move a sandbox over the post-quantum channel, the only one a current ic speaks. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        // (2026-12-15) Backups onto a drive, the recovery kit and the daily round's switch (ic's backup_drive.blood).
        asks: (input) => DEVICE_BACKUP_OPS.has(input.op),
        feature: "backup-drive",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to back sandboxes up onto a drive. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        asks: (input) => input.op === "backup-delete",
        feature: "backup-delete",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to delete a sandbox's backup from its disk. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        asks: (input) => input.op === "second",
        feature: "second-computer",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to take a sandbox over from another computer. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        asks: (input) => input.op === "restore-create",
        feature: "restore-create",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to bring a sandbox back from its backup as itself. Nothing was changed. Update that device's agent, then try again.`,
    },
    {
        // (2026-12-31) Several backups of each, checked, copied outside the computer, and any of them restored.
        asks: (input) => DEVICE_BACKUP_GENERATION_OPS.has(input.op),
        feature: "backup-generations",
        refusal: (id) =>
            `The agent on "${id}", or the ic it drives, is too old to keep several backups of a sandbox. Nothing was changed. Update that device's agent, then try again.`,
    },
];

export const refuseUnsupported = (id: string, facts: Parameters<typeof deviceSupports>[0], input: DeviceSandboxFlow): void => {
    const gate = FEATURE_GATES.find((each) => each.asks(input) && !deviceSupports(facts, each.feature));
    if (gate !== undefined) {
        throw new ORPCError("CONFLICT", { message: gate.refusal(id) });
    }
};

/* (2026-11-11) A MOVE IS WATCHED FOR HOURS. It carries a whole sandbox's volumes between two computers, which on a home
connection can take hours: the hour every other flow gets would cut the watching mid-copy, and with it the daemon's half
of a relayed move. Each side's ic bounds its own stalls (ten minutes with no byte moved) and rolls itself back, so this
is only a hang bound. */
const MOVE_FLOW_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const isMoveOp = (op: DeviceSandboxFlow["op"]): boolean => op === "move-prepare" || op === "move-out" || op === "move-in";
// (2026-12-15) A first backup of a large sandbox onto a USB disk, or its restore back, takes hours the same way; ic
// bounds its own restic run (twelve hours).
const LONG_BACKUP_OPS: ReadonlySet<DeviceSandboxFlow["op"]> = new Set(["backup-to", "restore-create", "backup-outside", "restore-files", "restore-into", "backup-check"]);
const isLongBackupOp = (op: DeviceSandboxFlow["op"]): boolean => LONG_BACKUP_OPS.has(op);
export const flowTimeoutMs = (op: DeviceSandboxFlow["op"], otherwise: number): number =>
    isMoveOp(op) || isLongBackupOp(op) ? MOVE_FLOW_TIMEOUT_MS : otherwise;
