import { computed, type ComputedRef } from "vue";
import type { DesktopPresence } from "../../app/environments/presence/desktopPresence";
import { localFace } from "../../app/environments/local";
import { localHost } from "../../app/environments/localHost";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { presenceOf } from "../../client/sandbox/wake/sandboxPresence";
import { switchableSandboxes } from "../sandbox/live/roster";
import { type AttentionPace, useHomeAttention } from "./useHomeAttention";

// HOW EVERY SANDBOX STANDS, FROM WHEREVER THIS WINDOW CAN KNOW IT: awake, asleep or broken, how many of its agents work and
// how much waits for the reader. The workspace reads each sandbox itself (useHomeAttention.ts). A desktop window on a
// folder of this computer can reach none, and is told what the workspace read (app/environments/presence/desktopPresence.ts).
// A part drawn in both windows asks here and never which window it is in: until 2026-12-21 each of them read nothing in
// a local window, so This computer's rail said nothing about the sandboxes the workspace's had just marked awake.

const inLocalWindow = (): ComputedRef<ReadonlyMap<string, DesktopPresence>> => {
    const { sandboxes } = useSandbox();
    const told = localHost().presence;
    return computed(() => {
        // What the platform's list says by itself, which knows a sleeper and never one awake: all there is before the
        // workspace has been up, and in an app from before it told.
        const listed = sandboxes.value.map((box): [string, DesktopPresence] => [box.id, { id: box.id, presence: presenceOf(box, undefined) }]);
        const read = (told?.value ?? []).filter((row) => row.presence !== `unknown`).map((row): [string, DesktopPresence] => [row.id, row]);
        return new Map([...listed, ...read]);
    });
};

/** Every sandbox's standing by its id, read at `pace` where this window reads them itself. */
export const useSandboxPresence = (pace: AttentionPace = {}): ComputedRef<ReadonlyMap<string, DesktopPresence>> => {
    if (localFace() !== undefined) {
        return inLocalWindow();
    }
    const { sandboxes } = useSandbox();
    const readings = useHomeAttention(pace);
    return computed(
        () =>
            new Map(
                switchableSandboxes(sandboxes.value).map((box) => {
                    const reading = readings.value.get(box.id);
                    return [box.id, { id: box.id, presence: presenceOf(box, reading), needsYou: reading?.needsYou, working: reading?.working }];
                }),
            ),
    );
};
