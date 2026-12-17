import { AGENT_RUNS_POWER } from "@intentic/extension-manifest";
import { accessLinesOf } from "./accessDiff";

const daemon = (route: string): string => `its backend calls the daemon route ${route}`;
const sandbox = (route: string): string => `its UI calls the sandbox route ${route}`;

describe(`accessLinesOf`, () => {
    test(`routes with one method under one parent fold into one line, in the order they first appear`, () => {
        const lines = accessLinesOf([
            daemon(`GET /system/devices/*/stacks/*/stats`),
            daemon(`GET /system/devices/*/stacks/*/config`),
            sandbox(`GET /ci/runs`),
            daemon(`GET /system/devices/*/stacks/*/files`),
        ]);
        expect(lines).toEqual([
            {
                kind: `routes`,
                key: `GET /system/devices/*/stacks/*/`,
                method: `GET`,
                glyph: `eye`,
                parent: `/system/devices/*/stacks/*/`,
                leaves: [`stats`, `config`, `files`],
            },
            { kind: `routes`, key: `GET /ci/`, method: `GET`, glyph: `eye`, parent: `/ci/`, leaves: [`runs`] },
        ]);
    });

    test(`a change stands apart from the reads under the same parent, and one route asked by both halves is one leaf`, () => {
        const lines = accessLinesOf([sandbox(`GET /ci/runs/*/logs`), daemon(`GET /ci/runs/*/logs`), daemon(`POST /ci/runs/*/rerun`)]);
        expect(lines.map((line) => (line.kind === `routes` ? [line.method, line.glyph, line.leaves] : line.kind))).toEqual([
            [`GET`, `eye`, [`logs`]],
            [`POST`, `pencil`, [`rerun`]],
        ]);
    });

    test(`starting agent runs leads, and any other power keeps its sentence`, () => {
        const lines = accessLinesOf([`runs a UI bundle in your browser`, daemon(`GET /workspace/tree`), AGENT_RUNS_POWER.sentence]);
        expect(lines.map((line) => line.kind)).toEqual([`agent-runs`, `other`, `routes`]);
        expect(lines[1]).toMatchObject({ sentence: `runs a UI bundle in your browser` });
    });
});
