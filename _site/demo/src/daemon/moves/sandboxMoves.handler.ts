import { Frames } from "@intentic/contract-serve";
import type { SandboxMoveLine, SandboxMovePlanAnswer, SandboxMoveStart } from "@intentic/sandbox-contract/schemas/device-move";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { demoDevices, moveDemoSandbox } from "../../fixture/devices";
import { selfMoveFails } from "../../mode";
import { quietForMove } from "../../outage";
import type { Doors } from "../doors";

// CARRYING A SANDBOX BETWEEN TWO OF THE DEMO'S COMPUTERS (contracts/sandbox-moves.contract.ts), for the Devices view's
// placement board: the gate's plan, read from the same fleet the board draws (fixture/devices.ts), then the move streamed
// in the steps both ics print, paced so it can be watched, and made in the fleet at its end so the next reading shows the
// sandbox on its new computer and its stopped copy on the old one. Three answers a visitor meets: a warm move between
// two current agents, a cold one off the small server (its agent moves no warm copy), and the gate's refusal of any move
// onto that server until its agent is updated. Moving the sandbox serving the page ends the stream at the handover and
// takes the page's daemon away for the plan's offline window (outage.ts `quietForMove`); it comes back on the new
// computer, or with `?move=fails` on the one it left (mode.ts).

type Listed = NonNullable<Device[`sandboxes`]>[number];
type PlanOk = Extract<SandboxMovePlanAnswer, { ok: true }>;

// The slug the demo daemon's own origin gives: moving it moves the sandbox serving the page.
const SELF = `sandbox`;
const WARM = `sandbox-move-warm`;
// What the demo's home network carries between two computers, and how long a sandbox takes to start once it lands.
const BYTES_PER_SECOND = 110 * 1024 ** 2;
const START_MS = 15_000;
const STEP_MS = 700;
const WARM_TICKS = 5;

interface Seat {
    readonly device: Device;
    readonly box: Listed;
}

const cardOf = (device: Device): string => device.card ?? device.key;

const seatOf = (devices: readonly Device[], slug: string): Seat | undefined => {
    for (const device of devices) {
        const box = device.sandboxes?.find((held) => held.slug === slug);
        if (box !== undefined) {
            return { device, box };
        }
    }
    return undefined;
};

// A computer by the name its card gives it, not its environment's: a PC's distro moves as the PC.
const nameOf = (devices: readonly Device[], device: Device): string => devices.find((held) => held.key === cardOf(device))?.label ?? device.label;

// Release strings compared part by part; an unsaid release is never older.
const older = (a: string | undefined, b: string | undefined): boolean => {
    if (a === undefined || b === undefined) {
        return false;
    }
    const left = a.split(`.`).map(Number);
    const right = b.split(`.`).map(Number);
    const at = left.findIndex((part, index) => part !== right[index]);
    return at !== -1 && (left[at] ?? 0) < (right[at] ?? 0);
};

const warmOn = (device: Device): boolean => device.facts?.features?.includes(WARM) === true;

// The gate's refusals, in the order ic's own checks them, in its words.
const refusalOf = (devices: readonly Device[], seat: Seat, target: Device): SandboxMovePlanAnswer | undefined => {
    const to = target.hostId ?? target.key;
    const name = nameOf(devices, target);
    if (target.online !== true) {
        return { ok: false, message: `${name} isn't connected right now, so it can't take ${seat.box.name ?? seat.box.slug}.`, fix: { hostId: to, kind: `link-device` } };
    }
    if (target.manages === false) {
        return {
            ok: false,
            message: `${name} doesn't let intentic create sandboxes on it: its card's "Manage sandboxes on this device" is off.`,
            fix: { hostId: to, kind: `manage-sandboxes` },
        };
    }
    if (older(target.agentVersion, seat.device.agentVersion)) {
        const from = nameOf(devices, seat.device);
        return {
            ok: false,
            message: `${name}'s agent (${target.agentVersion ?? `?`}) is older than ${from}'s (${seat.device.agentVersion ?? `?`}) and can't receive a sandbox from it. Update ${name}'s agent, then move it.`,
            fix: { hostId: to, kind: `update-agent` },
        };
    }
    return undefined;
};

const planOf = (slug: string, to: string): SandboxMovePlanAnswer => {
    const devices = demoDevices(Date.now());
    const seat = seatOf(devices, slug);
    const target = devices.find((device) => device.hostId === to);
    if (seat === undefined) {
        return { ok: false, message: `None of your computers lists a sandbox called ${slug}.` };
    }
    if (target === undefined) {
        return { ok: false, message: `No computer of yours is connected as ${to}.` };
    }
    if (cardOf(target) === cardOf(seat.device)) {
        return { ok: false, message: `${seat.box.name ?? slug} already runs on ${nameOf(devices, target)}.` };
    }
    const refusal = refusalOf(devices, seat, target);
    if (refusal !== undefined) {
        return refusal;
    }
    const bytes = seat.box.usage?.diskBytes ?? 0;
    const warm = warmOn(seat.device) && warmOn(target);
    const base = (target.movedAway ?? []).some((copy) => copy.slug === slug && copy.keepUntil > Date.now());
    return {
        ok: true,
        slug,
        label: seat.box.name ?? slug,
        from: { hostId: seat.device.hostId ?? seat.device.key, name: nameOf(devices, seat.device) },
        to: { hostId: to, name: nameOf(devices, target) },
        bytes,
        running: seat.box.running,
        warm,
        base,
        self: slug === SELF,
        offlineMs: base ? 6_000 : warm ? 18_000 : Math.round((bytes / BYTES_PER_SECOND) * 1000) + START_MS,
    };
};

const step = (side: `source` | `target` | `daemon`, name: string, done?: number, total?: number): SandboxMoveLine => {
    const line: SandboxMoveLine = { kind: `progress`, side, step: name };
    if (done !== undefined && total !== undefined) {
        line.done = done;
        line.total = total;
    }
    return line;
};

// A byte count crossing in `ticks` even parts.
const ticksOf = (side: `source` | `target`, name: string, total: number, ticks: number): SandboxMoveLine[] =>
    Array.from({ length: ticks }, (_, index) => step(side, name, Math.round((total * (index + 1)) / ticks), total));

// Every line the move prints before its last, in the order both ics print them.
const linesOf = (plan: PlanOk, start: SandboxMoveStart): SandboxMoveLine[] => {
    const lines: SandboxMoveLine[] = [step(`daemon`, `plan`), step(`source`, `connected`), step(`target`, `checking`)];
    // What crosses while it still runs: all of it, or only what changed since the copy the target keeps.
    const copied = plan.base ? Math.round(plan.bytes * 0.08) : plan.bytes;
    const warm = plan.warm && plan.running;
    if (warm) {
        lines.push(...ticksOf(`source`, `warm`, copied, WARM_TICKS));
        if (start.whenIdle === true) {
            lines.push(step(`source`, `waiting-idle`));
        }
    } else if (start.whenIdle === true && plan.running) {
        lines.push({ kind: `progress`, side: `daemon`, text: `${plan.to.name} moves no warm copy, so this move stops ${plan.label} now rather than when it is idle.` });
    }
    if (plan.self) {
        lines.push(step(`daemon`, `handover`));
        return lines;
    }
    // Once stopped, a warm move sends the last changes; a cold one sends everything.
    const last = warm ? Math.max(1, Math.round(copied * 0.03)) : copied;
    lines.push(step(`source`, `stopping`), ...ticksOf(`source`, `sending`, last, warm ? 2 : 6), step(`target`, `receiving`, last, last));
    lines.push(step(`target`, `verdict`), step(`target`, `starting`), step(`target`, `waiting-tunnel`), step(`target`, `moved`));
    return lines;
};

const moveOf = (start: SandboxMoveStart): Frames<SandboxMoveLine> =>
    new Frames((sink) => {
        const plan = planOf(start.slug, start.to);
        if (!plan.ok) {
            sink.emit({ kind: `error`, message: plan.message });
            sink.close();
            return () => undefined;
        }
        const lines = linesOf(plan, start);
        const devices = demoDevices(Date.now());
        const from = devices.find((device) => device.hostId === plan.from.hostId);
        const to = devices.find((device) => device.hostId === plan.to.hostId);
        let at = 0;
        const timer = setInterval(() => {
            const line = lines[at];
            if (line !== undefined) {
                sink.emit(line);
                at += 1;
                // The sandbox serving the page stops after its handover, and is gone for the copy's last stretch.
                if (line.kind === `progress` && line.step === `handover`) {
                    quietForMove(plan.offlineMs ?? START_MS);
                }
                return;
            }
            clearInterval(timer);
            if (from !== undefined && to !== undefined && !(plan.self && selfMoveFails)) {
                moveDemoSandbox(plan.slug, { from: cardOf(from), to: cardOf(to), at: Date.now() });
            }
            // The sandbox serving the page goes quiet at the handover: the stream ends with no verdict.
            if (!plan.self) {
                sink.emit({ kind: `result`, message: `Moved ${plan.label} to ${plan.to.name}. ${plan.from.name} keeps a stopped copy for 7 days.`, to: plan.to.hostId });
            }
            sink.close();
        }, STEP_MS);
        return () => clearInterval(timer);
    });

export const sandboxMovesDoors = {
    plan: ({ slug, to }) => planOf(slug, to),
    start: (input) => moveOf(input),
} satisfies Doors<`sandboxMoves`>;
