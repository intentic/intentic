import type { SandboxMenuVerb } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, type Ref, ref, shallowRef } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { machineRows, type MachineRow, slugOfDaemonUrl, withSandboxNames } from "../../../models/sandbox/devices/deviceRows";
import { type MoveTarget, type Placement, placementOf, takes } from "../../../models/sandbox/devices/placement/devicePlacement";
import { type MoveOffer, moveOffer } from "../../../models/sandbox/devices/placement/moveOffer";
import { useDevices } from "../../../models/sandbox/devices/useDevices";
import { useSandboxVersion } from "../../../models/sandbox/useSandboxVersion";
import { type SandboxMove, useSandboxMove } from "./useSandboxMove";

// "MOVE TO…" FOR ONE SANDBOX AT A TIME (2026-12-10), the board's picker and strip reached from somewhere else: a machine's
// page opens it from a sandbox's ⋯, the Overview from its "Runs on" value. The same placement the board draws
// (devicePlacement.ts), the same verdicts in the same picker (MovePicker.vue), the same plan and "Move it" on the same
// strip (MoveStrip.vue), and the same run in the operations ledger (useSandboxMove.ts): a surface only says where the
// picker opens and where the strip stands. Whether it is offered at all is moveOffer.ts.

export interface MoveTo {
    readonly move: SandboxMove;
    readonly placement: ComputedRef<Placement>;
    /** Whether the sandbox offers "Move to…" here, and with what. */
    readonly offerOf: (slug: string | undefined) => MoveOffer;
    /** The picker, open for one sandbox at a time. */
    readonly picker: {
        readonly open: Ref<boolean>;
        readonly anchor: ComputedRef<HTMLElement | undefined>;
        readonly name: ComputedRef<string>;
        readonly targets: ComputedRef<readonly MoveTarget[]>;
    };
    readonly openPicker: (slug: string, anchor: HTMLElement | undefined) => void;
    /** A computer picked: the move is staged, for the strip to say and run. */
    readonly pick: (target: MoveTarget) => void;
    /** Whether the staged move is this sandbox's: where a surface draws the strip. */
    readonly stagedFor: (slug: string | undefined) => boolean;
    /** "Move to…" as a row of the sandbox's ⋯: none where absent, held with why, else opening the picker at the ⋯. */
    readonly menuVerb: (slug: string | undefined) => SandboxMenuVerb[];
}

export function useMoveTo(rows: () => readonly MachineRow[], ownSlug: () => string | undefined, readAt: () => number): MoveTo {
    const placement = computed(() => placementOf(rows(), ownSlug(), readAt()));
    const move = useSandboxMove();

    const offerOf = (slug: string | undefined): MoveOffer => {
        const run = slug === undefined ? undefined : move.runOf(slug);
        return moveOffer(placement.value, slug, run?.state === `running` ? run.progress?.to : undefined);
    };

    const picking = shallowRef<{ readonly slug: string; readonly anchor: HTMLElement | undefined } | undefined>(undefined);
    const open = ref(false);
    const offered = computed(() => {
        const offer = picking.value === undefined ? undefined : offerOf(picking.value.slug);
        return offer?.kind === `offered` ? offer : undefined;
    });

    const openPicker = (slug: string, anchor: HTMLElement | undefined): void => {
        move.cancel();
        picking.value = { slug, anchor };
        open.value = true;
    };

    const pick = (target: MoveTarget): void => {
        const offer = offered.value;
        if (offer === undefined || target.column === undefined || !takes(target.verdict)) {
            return;
        }
        move.stage({
            slug: offer.sandbox.slug,
            name: offer.sandbox.name,
            running: offer.sandbox.running,
            from: { key: offer.from.key, hostId: offer.from.hostId, name: offer.from.label },
            to: { key: target.column.key, hostId: target.column.hostId, name: target.column.label },
        });
    };

    return {
        move,
        placement,
        offerOf,
        picker: {
            open,
            anchor: computed(() => picking.value?.anchor),
            name: computed(() => offered.value?.sandbox.name ?? ``),
            targets: computed(() => offered.value?.targets ?? []),
        },
        openPicker,
        pick,
        stagedFor: (slug) => slug !== undefined && move.staged.value?.slug === slug && move.plan.value !== undefined,
        menuVerb: (slug) => {
            const offer = offerOf(slug);
            if (slug === undefined || offer.kind === `absent`) {
                return [];
            }
            const label = t(`sandbox.placement.moveTo`);
            return offer.kind === `held`
                ? [{ label, icon: `arrow-right`, hint: offer.why, disabled: true, run: () => undefined }]
                : [{ label, icon: `arrow-right`, run: (anchor) => openPicker(slug, anchor) }];
        },
    };
}

/** The machines as the Devices view draws them, with the sandbox serving the page and when they were read. */
export interface MachineReading {
    readonly rows: ComputedRef<MachineRow[]>;
    readonly ownSlug: ComputedRef<string | undefined>;
    readonly readAt: ComputedRef<number>;
}

/** The same reading for a surface outside the Devices view (the Overview, the move's own state). */
export function useMachineRows(): MachineReading {
    const { devices, readAt } = useDevices({ poll: false });
    const { daemonUrl, sandboxes } = useSandbox();
    const { latest } = useSandboxVersion();
    return {
        rows: computed(() => machineRows(withSandboxNames(devices.value, sandboxes.value), latest.value, readAt.value)),
        ownSlug: computed(() => slugOfDaemonUrl(daemonUrl.value)),
        readAt,
    };
}
