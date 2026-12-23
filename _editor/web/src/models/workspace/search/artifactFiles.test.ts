import "@intentic/testing/dom";
import type { WorkspaceSearchResult } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { waitFor } from "@intentic/testing/bun";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { ref } from "vue";
import { inSetup, provided } from "../../../testing/inSetup";
import { FILE_SEARCH_SOURCE, type FileSearchSource, openScore, useArtifactFiles, withArtifacts } from "./artifactFiles";

// Where the files agents left in the artifacts folder stand among the files of the code for one quick-open query, and
// what the daemon is asked for them.

const left = (path: string): string => `${ARTIFACTS_DIR}${path}`;

it(`an artifact is matched on its path from its own folder, whichever place the query spells it from`, () => {
    const report = left(`audit/link-report.md`);
    const [plain, ...spelled] = [`audit/link-report.md`, `artifacts/audit/link-report.md`, report, `/work/${report}`].map((query) => openScore(query, report));
    expect(plain).toBeGreaterThan(0.7);
    expect(spelled).toEqual([plain, plain, plain]);
    // Every file there holds the folder's name, so it says nothing about any of them.
    expect(openScore(`records`, report)).toBeUndefined();
});

it(`takes its place by how well it matches: behind the same name in the code, ahead of a folder that holds the word`, () => {
    const files = [`docs/report.md`, `src/report/index.ts`];
    expect(withArtifacts(`report`, files, [left(`audit/report.md`)])).toEqual([`docs/report.md`, left(`audit/report.md`), `src/report/index.ts`]);
});

it(`what the sandbox filed there by itself comes after everything else, and an answer to a shorter query is held to this one`, () => {
    const artifacts = [left(`audit/page-report.md`), left(`browser/page-1.yml`), left(`audit/pager.md`)];
    expect(withArtifacts(`page`, [`src/page/a.ts`], artifacts)).toEqual([left(`audit/pager.md`), left(`audit/page-report.md`), `src/page/a.ts`, left(`browser/page-1.yml`)]);
    expect(withArtifacts(`page-rep`, [], artifacts)).toEqual([left(`audit/page-report.md`)]);
});

it(`a file both the tree's search and the artifacts' answered with is listed once`, () => {
    expect(withArtifacts(`report`, [left(`audit/report.md`), `src/reports.ts`], [left(`audit/report.md`)])).toEqual([`src/reports.ts`, left(`audit/report.md`)]);
});

describe(`asking the daemon`, () => {
    const answerOf = (...paths: string[]): WorkspaceSearchResult => ({
        mode: `files`,
        total: paths.length,
        files: paths.length,
        shown: paths.length,
        groups: paths.map((path) => ({ path, score: 1, hits: [] })),
        freshness: { state: `fresh` },
        truncated: false,
    });

    const asking = (typed: string) => {
        const query = ref(typed);
        const active = ref(true);
        const search = jest.fn<FileSearchSource["search"]>(async () => answerOf(left(`audit/report.md`)));
        const { result, stop } = inSetup(() => useArtifactFiles(query, active), {
            provides: [provided(FILE_SEARCH_SOURCE, { reachable: ref(true), search })],
            plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })],
        });
        return { query, active, search, result, stop };
    };

    it(`for names in that folder alone, by the path from it, saying so until the answer is here`, async () => {
        const { result, search, stop } = asking(`/work/${left(`audit/rep`)}`);
        expect([result.waiting.value, result.paths.value]).toEqual([true, []]);
        await waitFor(() => expect(result.paths.value).toEqual([left(`audit/report.md`)]));
        expect(search.mock.calls.map(([input]) => input)).toEqual([{ query: `audit/rep`, mode: `files`, dir: ARTIFACTS_DIR.slice(0, -1), limit: 100 }]);
        expect(result.waiting.value).toBe(false);
        stop();
    });

    it(`not for a letter, which the daemon takes no search for, nor while the palette is shut`, async () => {
        const { query, active, result, search, stop } = asking(`r`);
        expect(result.waiting.value).toBe(false);
        active.value = false;
        query.value = `report`;
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect([search.mock.calls.length, result.waiting.value, result.paths.value]).toEqual([0, false, []]);
        stop();
    });
});
