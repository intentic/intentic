import type { PanelStartSource, PanelSummary } from "@intentic/sandbox-contract/schemas/panels";
import type { DeviceRun, RepoRunTargets } from "@intentic/sandbox-contract/schemas/run-targets";
import { appTargetId, type PreviewTarget, repoTargetId } from "../../models/preview/previewModel";

/* WHAT ONE REPOSITORY'S APPS ARE, and where each can run: the rows the Apps view (RunView.vue) sorts onto its lanes. Pure:
   the repository's .intentic/run.json, its panel row and the live targets in, rows out.
   - Every app the file declares (an entry of its `targets`), in its order: one with a `command` runs in the sandbox (as
     `<repo>--<name>`, with its own preview), one with an `artifact` on a computer, one with both in either place. One with
     a `command` and a `device` but no `artifact` runs in the sandbox and does its work on that computer (it installs a
     system there), so it is that computer's row, pressed whether or not the computer's own agent answers.
   - When the file declares nothing for the sandbox, what Start finds in the repository's own files (a Procfile, a `dev`
     or `start` script, a Cargo binary) is the sandbox's row, first, so every repository Start can run is runnable here. */

// The sandbox's lane. Not a device id: those are capability card ids, which never hold an `@`.
export const SANDBOX = `@sandbox`;

export interface RunRow {
    // Unique within the repository: the target's name, or FOUND for what Start found.
    readonly key: string;
    // What the row is called: the target's name, or the command Start found (`pnpm dev`).
    readonly name: string;
    readonly description: string | undefined;
    // Where the file says the command came from, for a found row; undefined for a declared target.
    readonly found: PanelStartSource | undefined;
    // The live target it runs as in the sandbox, once listed; `sandboxId` names it before then. Both undefined for a
    // target that runs only on a computer.
    readonly sandboxId: string | undefined;
    readonly sandbox: PreviewTarget | undefined;
    // Whether it carries a build to a computer, and which computer it names first.
    readonly computers: boolean;
    readonly device: string | undefined;
    // The computer a command run here does its work on; undefined for every other row.
    readonly worksOn: string | undefined;
    readonly isolated: boolean;
    // What it runs, said when its row is opened: the command in the sandbox, the build made here for a computer.
    readonly command: string | undefined;
    readonly build: string | undefined;
    // An app the sandbox serves that no repository's file or Start names (a port forwarded or left running for the person,
    // a monorepo's `_apps/` instance): listed by its own name, said to be undeclared.
    readonly undeclared?: boolean;
}

export const FOUND = `@found`;

// One live sandbox app no row claims, as a row of its own (runLanes.ts lists them on the sandbox's lane).
export const undeclaredRow = (target: PreviewTarget): RunRow => ({
    key: target.id,
    name: target.label,
    description: target.detail,
    found: undefined,
    sandboxId: target.id,
    sandbox: target,
    computers: false,
    device: undefined,
    worksOn: undefined,
    isolated: false,
    command: target.runs,
    build: undefined,
    undeclared: true,
});

export const runRowsOf = (
    repo: string,
    declared: RepoRunTargets | undefined,
    panel: PanelSummary | undefined,
    live: readonly PreviewTarget[],
): RunRow[] => {
    const liveById = new Map(live.map((target) => [target.id, target]));
    const rows: RunRow[] = (declared?.targets ?? []).map((target) => {
        const sandboxId = target.command === undefined ? undefined : appTargetId(repo, target.name);
        return {
            key: target.name,
            name: target.name,
            description: target.description,
            found: undefined,
            sandboxId,
            sandbox: sandboxId === undefined ? undefined : liveById.get(sandboxId),
            computers: target.artifact !== undefined,
            device: target.device,
            worksOn: target.command === undefined || target.artifact !== undefined ? undefined : target.device,
            isolated: target.isolated,
            command: target.command,
            build: target.build,
        };
    });
    if (rows.some((row) => row.sandboxId !== undefined) || panel?.start === undefined) {
        return rows;
    }
    const sandboxId = repoTargetId(repo);
    return [
        {
            key: FOUND,
            name: panel.start.command,
            description: undefined,
            found: panel.start.from,
            sandboxId,
            sandbox: liveById.get(sandboxId),
            computers: false,
            device: undefined,
            worksOn: undefined,
            isolated: false,
            command: undefined,
            build: undefined,
        },
        ...rows,
    ];
};

// Whether a row can run in the chosen place.
export const runsAt = (row: RunRow, place: string): boolean => (place === SANDBOX ? row.sandboxId !== undefined : row.computers);

// What a run on a computer was built from, as its row says it: the commit (short), the uncommitted changes then, the work
// that landed since, and whether the tree moved while it compiled. Stale when a Restart would build something newer.
export interface RunProvenance {
    readonly commit: string;
    readonly changed: number;
    readonly at: number;
    readonly lands: number;
    readonly moved: boolean;
    readonly stale: boolean;
}

export const provenanceOf = (run: DeviceRun | undefined): RunProvenance | undefined => {
    const built = run?.builtFrom;
    if (run === undefined || built === undefined) {
        return undefined;
    }
    const lands = run.landsSince ?? 0;
    const moved = built.movedDuringBuild === true;
    return { commit: built.commit.slice(0, 7), changed: built.changed, at: Date.parse(built.at), lands, moved, stale: lands > 0 || moved };
};
