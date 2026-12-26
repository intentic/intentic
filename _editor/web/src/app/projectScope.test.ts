import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { RESERVED_PROJECT_DIR_NAMES } from "@intentic/sandbox-contract/ids/project-dir";
import { freshImport } from "@intentic/testing/bun";
import { activeSandboxId } from "./storage/activeSandbox";

// The scope's two halves: the predicate every narrowed source applies, and the selection surviving a reload for
// the sandbox it was made in. jsdom: the selection lives in localStorage.

// The selection is module state read from storage at load, so each case gets its own evaluation of it.
const load = () => freshImport<typeof import("./projectScope")>("./projectScope", import.meta.url);

beforeEach(() => {
    localStorage.clear();
    activeSandboxId.value = `sb-a`;
});

// What the store holds for the scope, by sandbox.
const stored = (): Record<string, string | null> =>
    Object.fromEntries(
        Object.keys(localStorage)
            .filter((key) => key.startsWith(`intentic.project.`))
            .map((key) => [key.slice(`intentic.project.`.length), localStorage.getItem(key)]),
    );

// A project id can be a path (repo discovery walks until it finds one), so the folders above the project are descended
// though they are not in scope themselves.
it.each([
    // project, path, in scope, worth descending
    [undefined, `api`, true, true],
    [`shop`, `shop`, true, true],
    [`shop`, `shop/src/index.ts`, true, true],
    [`shop`, `shop2`, false, false],
    [`apps/web`, `apps`, false, true],
    [`apps/web`, `apps/web/src`, true, true],
    [`apps/web`, `apps/admin`, false, false],
])(`with %s open, %s is in scope: %s, reached: %s`, async (project, path, within, reached) => {
    const { reachesScope, setProjectScope, withinScope } = await load();
    setProjectScope(project);
    expect([withinScope(path), reachesScope(path)]).toEqual([within, reached]);
});

// A project id is a folder in one sandbox's workspace: a switch opens on whatever the incoming sandbox had open.
it(`is remembered per sandbox, a return to everything included`, async () => {
    const { projectScope, setProjectScope } = await load();
    setProjectScope(`shop`);
    activeSandboxId.value = `sb-b`;
    resetSandboxScope();
    expect(projectScope.value).toBeUndefined();
    setProjectScope(undefined);
    activeSandboxId.value = `sb-a`;
    resetSandboxScope();
    expect(projectScope.value).toBe(`shop`);
    expect(stored()).toEqual({ "sb-a": `shop`, "sb-b": `` });
});

// Two ways a sandbox's own folder is named: its daemon's hello, on every connect, which only fills a silence; and the
// desktop app opening it from the folder's window, which is the reader asking to see it.
it(`takes the folder a hello names only while nothing was chosen, everything counting as a choice`, async () => {
    const { projectScope, setProjectScope, adoptProjectScope } = await load();
    adoptProjectScope(`sb-a`, `my-app`);
    expect([projectScope.value, stored()]).toEqual([`my-app`, { "sb-a": `my-app` }]);
    setProjectScope(undefined);
    adoptProjectScope(`sb-a`, `my-app`);
    expect(projectScope.value).toBeUndefined();
});

it(`opens on the folder a window names over a choice made before`, async () => {
    const { projectScope, setProjectScope, openOnProject } = await load();
    setProjectScope(undefined);
    openOnProject(`sb-a`, `my-app`);
    expect([projectScope.value, stored()]).toEqual([`my-app`, { "sb-a": `my-app` }]);
});

it.each([`adoptProjectScope`, `openOnProject`] as const)(`%s keeps it for the sandbox named, and refuses what no project could be`, async (named) => {
    const scope = await load();
    scope[named](`sb-a`, `../elsewhere`);
    scope[named](`sb-a`, RESERVED_PROJECT_DIR_NAMES[0]!);
    expect(stored()).toEqual({});
    scope[named](`sb-b`, `my-app`);
    expect([scope.projectScope.value, stored()]).toEqual([undefined, { "sb-b": `my-app` }]);
});
