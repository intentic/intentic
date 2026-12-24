import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { board as boardOf, box, computer, facts } from "../../../../testing/machines";
import type { Placement } from "./devicePlacement";
import { moveOffer } from "./moveOffer";

// When a machine's page and the Overview offer "Move to…": only where a move can happen, and held with why where it
// could and cannot now.

const board = (devices: readonly Device[]): Placement => boardOf(devices, `docs`);

test(`is absent where there is nowhere to go, and for what this board never moves`, () => {
    expect(moveOffer(board([computer(`rog`, { sandboxes: [box(`docs`)] })]), `docs`)).toEqual({ kind: `absent` });
    // A runner is the machine's own, and a sandbox no computer lists has no seat to move from.
    const runner = board([computer(`rog`, { sandboxes: [box(`ci`, { runnerOf: { url: `https://docs`, name: null } })] }), computer(`omen`)]);
    expect(moveOffer(runner, `ci`)).toEqual({ kind: `absent` });
    expect(moveOffer(runner, `elsewhere`)).toEqual({ kind: `absent` });
    expect(moveOffer(runner, undefined)).toEqual({ kind: `absent` });
});

test(`holds it with why while its own computer moves nothing, a move of it runs, or nothing takes it`, () => {
    const studio = board([computer(`studio`, { manages: false, sandboxes: [box(`docs`)] }), computer(`omen`)]);
    expect(moveOffer(studio, `docs`)).toEqual({ kind: `held`, why: `Can't move from studio: Manage sandboxes is off` });

    const both = board([computer(`rog`, { sandboxes: [box(`docs`)] }), computer(`omen`)]);
    expect(moveOffer(both, `docs`, `omen`)).toEqual({ kind: `held`, why: `Moving to omen` });

    const gpu = board([computer(`rog`, { facts: facts({ gpus: [{ name: `RTX 4090` }] }), sandboxes: [box(`docs`, { resources: { privileged: false, gpu: true, hostRuntime: [], overlayRuntime: [] } })] }), computer(`omen`)]);
    expect(moveOffer(gpu, `docs`)).toEqual({ kind: `held`, why: `No other computer can take it now` });
});
