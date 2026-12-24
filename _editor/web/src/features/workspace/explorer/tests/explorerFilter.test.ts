import { STATE_DIR } from "@intentic/constants";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type ExplorerFilters, explorerShows, technicalHidden } from "../explorerFilter";

const file = (name: string): WorkspaceTreeEntry => ({ name, path: name, type: `file` });
const dir = (name: string): WorkspaceTreeEntry => ({ name, path: name, type: `dir`, children: [] });
const OFF: ExplorerFilters = { showIgnored: false, hideTests: false, hideTechnical: false };
const shown = (entries: readonly WorkspaceTreeEntry[], over: Partial<ExplorerFilters> = {}): string[] =>
    entries.filter((entry) => explorerShows(entry, { ...OFF, ...over })).map((entry) => entry.path);

// The browser on Intentic OS's screen saves into Downloads, which ignores itself so git never sees a download.
it(`hides ignored entries until the switch is on, but never the browser's downloads`, () => {
    const entries = [`main.js`, `Downloads/invoice.pdf`, `Downloads/.gitignore`, `repo/Downloads/a.pdf`].map(
        (path): WorkspaceTreeEntry => ({ name: path.split(`/`).at(-1)!, path, type: `file`, ignored: true }),
    );
    expect(shown(entries)).toEqual([`Downloads/invoice.pdf`]);
    expect(shown(entries, { showIgnored: true })).toHaveLength(4);
});

// A filter that eats a source file is worse than one that leaves a test in, so the near-misses matter as much as the hits.
it(`hides tests by each language's naming, and keeps source whose name merely reads like one`, () => {
    const tests = [file(`useLayout.test.ts`), file(`Button.spec.tsx`), file(`land_test.go`), file(`test_scan.py`), dir(`__tests__`), dir(`e2e`)];
    const source = [`test-utils.ts`, `latest.ts`, `testing.ts`, `contest.ts`, `manifest.json`, `test.ts`].map(file);
    expect(shown(tests)).toHaveLength(tests.length);
    expect(shown([...tests, ...source, dir(`testing`)], { hideTests: true })).toEqual([...source.map((entry) => entry.path), `testing`]);
});

it(`hides tooling and keeps what a maker came for, counting only what this switch removed`, () => {
    const tooling = [
        ...[`.gitignore`, `pnpm-lock.yaml`, `tsconfig.app.json`, `vite.config.ts`, `index.d.ts`, `main.js.map`, `Dockerfile`].map(file),
        ...[STATE_DIR, `node_modules`, `dist`].map(dir),
    ];
    const kept = [...[`README.md`, `hero.png`, `index.html`, `main.ts`, `AGENTS.md`, `config.ts`].map(file), ...[`docs`, `configs`].map(dir)];
    expect(shown([...tooling, ...kept], { hideTechnical: true })).toEqual(kept.map((entry) => entry.path));

    const level = [file(`README.md`), file(`package.json`), { ...file(`pnpm-lock.yaml`), ignored: true }, dir(`.github`)];
    expect(technicalHidden(level, { ...OFF, hideTechnical: true })).toBe(2);
    expect(technicalHidden(level, { ...OFF, hideTechnical: true, showIgnored: true })).toBe(3);
});
