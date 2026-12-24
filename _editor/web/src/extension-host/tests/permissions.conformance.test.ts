import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { IntenticApi } from "@intentic/extension-api";
import { type ExtensionManifest, ExtensionManifestSchema, extensionIdOf, sandboxRouteAllowed } from "@intentic/extension-manifest";
import { type ContractRoute, requestPathFor } from "@intentic/sandbox-contract/protocol/routes";
import * as sandboxContractModule from "@intentic/sandbox-contract";
import { SANDBOX_ROUTES } from "@intentic/sandbox-contract";

// Conformance: every daemon route a first-party extension calls must be declared in its manifest's permissions.sandbox,
// or apiImpl.ts refuses the call at runtime. Typed calls (api.sandbox.rpc.git.stashApply) resolve through the contract's
// route table; a string call (api.sandbox.request(`/workspace/raw?…`)) by the literal it starts with.

const extensionsRoot = join(repoRoot(import.meta.url), "_extensions");
const manifestOf = (name: string): ExtensionManifest =>
    ExtensionManifestSchema.parse(JSON.parse(readFileSync(join(extensionsRoot, name, "intentic-extension.json"), "utf8")));
const sandboxPermissionsOf = (name: string): readonly string[] => manifestOf(name).permissions?.sandbox ?? [];

// Derived rather than hand-kept: a fixed list silently drops extensions added later.
const everyExtension = readdirSync(extensionsRoot).filter((name) => existsSync(join(extensionsRoot, name, "intentic-extension.json")));

// Every sandbox call an extension's source makes, as `file:METHOD /path`; a data-only pack (manifest, no src/) makes none.
// A procedure the contract doesn't declare is reported as an unmatchable route, since the host would refuse it too.
const callsOf = (name: string): { readonly file: string; readonly method: string; readonly path: string }[] => {
    const dir = join(extensionsRoot, name, "src");
    if (!existsSync(dir)) {
        return [];
    }
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((file) => /\.(ts|vue)$/.test(file) && !file.endsWith(".test.ts"))
        .flatMap((file) => {
            const text = readFileSync(join(dir, file), "utf8");
            const typed = [...text.matchAll(/sandbox\.rpc\.(\w+)\.(\w+)\s*\(/g)].map(([, group, procedure]) => {
                const route = SANDBOX_ROUTES.find((candidate) => candidate.name === `${group}.${procedure}`);
                return { file, method: route?.method ?? "UNKNOWN", path: route?.path ?? `<no contract route named ${group}.${procedure}>` };
            });
            const strings = [...text.matchAll(/sandbox\.(?:json|request)(?:<[^>]*>)?\(\s*[`'"]([^`'"?]*)/g)].map(([, path = ""]) => ({
                file,
                method: "GET",
                path: path.replace(/\$\{[^}]*\}/g, "*"),
            }));
            return [...typed, ...strings];
        });
};
const callers = everyExtension.filter((name) => callsOf(name).length > 0);

// The app uses these calls only with the older Pipelines manifest that granted them.
const legacyPipelines = new Set(["ciRunsQuery.ts:GET /ci/runs", "useFailureHistory.ts:POST /ci/runs/jobs", "useRunJobs.ts:POST /ci/runs/jobs"]);

// The scanner is regex over source; a silent failure to match would make the check below vacuously pass.
test("the scanner finds calls in every extension that declares sandbox routes", () => {
    expect(everyExtension.filter((name) => sandboxPermissionsOf(name).length > 0 && !callers.includes(name))).toEqual([]);
});

test.each(callers)("%s declares every sandbox route it calls", (name) => {
    const permissions = sandboxPermissionsOf(name);
    // Calls into an extension's own /x/publisher.name/ namespace are its own backend, not a grant (apiImpl.ts).
    const own = `/x/${extensionIdOf(manifestOf(name))}/`;
    const undeclared = callsOf(name).filter(
        ({ file, method, path }) =>
            !path.startsWith(own) &&
            !(name === "pipelines" && legacyPipelines.has(`${file}:${method} ${path}`)) &&
            !sandboxRouteAllowed(permissions, method, path),
    );
    expect(undeclared).toEqual([]);
});

/* The typed door's gate, by behaviour: under a manifest that declares routes and one that declares none, each procedure the contract declares is let
   through or refused exactly as the same method and path through `json` are, and judged on that same method and path. */

// What a gate that let a call through judged, in the evidence it records: the only trace a permission leaves.
const judged = { calls: [] as string[] };

// The extensions' typed client, reduced to its gate: a call runs the host's gate against the contract, as the real client
// does once the contract has loaded, and one let through is sent nowhere.
const gatedClient = (gate: (procedure: readonly string[], input: unknown, contract: typeof sandboxContractModule) => void): unknown =>
    new Proxy(
        {},
        {
            get: (_client, group: string) =>
                new Proxy(
                    {},
                    {
                        get: (_group, name: string) => async (input: unknown) => {
                            gate([group, name], input, sandboxContractModule);
                        },
                    },
                ),
        },
    );

const sandboxRpcModule = await import("../../client/sandbox/sandboxRpc");
const sandboxClientModule = await import("../../client/sandbox/sandboxClient");
const sandboxUsageModule = await import("../sandboxUsage");
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ ...sandboxRpcModule, gatedSandboxRpc: gatedClient }));
jest.doMock(`../../client/sandbox/sandboxClient`, () => ({
    ...sandboxClientModule,
    sandboxJson: async () => undefined,
    sandboxRequest: async () => new Response(),
}));
jest.doMock(`../sandboxUsage`, () => ({
    ...sandboxUsageModule,
    recordSandboxCall: (_id: string, _permissions: readonly string[], method: string, path: string) => void judged.calls.push(`${method} ${path}`),
}));
const { createExtensionApi, deactivateAllExtensions } = await import("../apiImpl");
const { extensionSettingsStore } = await import("../../features/extensions/useExtensionSettings");
const { queryClient } = await import("../../lib/queryPersistence");
const { rpcKey } = await import("../../lib/queryKeys");

const hostApiOf = (manifest: ExtensionManifest, fromInventory = true): IntenticApi =>
    createExtensionApi(
        { id: extensionIdOf(manifest), manifest, commit: `builtin`, source: `builtin`, enabled: true },
        { repos: () => [], capabilities: () => [] },
        fromInventory,
    ).api;

// A value for every `{param}`, so the gate judges a concrete path, as it does for a real call.
const inputOf = (route: ContractRoute): Record<string, string> =>
    Object.fromEntries([...route.path.matchAll(/\{([^}]+)\}/g)].map(([, param = ``]) => [param, `${param}-value`]));

// What one door did with one call: the method and path its gate let through, or `refused`.
const doorOutcome = async (call: () => Promise<unknown>): Promise<string> => {
    judged.calls.length = 0;
    try {
        await call();
    } catch (error) {
        if (!(error instanceof Error) || !error.message.includes(`undeclared sandbox route`)) {
            throw error;
        }
    }
    return judged.calls.join(`, `) || `refused`;
};

test(`only the older Pipelines manifest grants the legacy board routes`, async () => {
    const current = manifestOf(`pipelines`);
    const { server: _server, ...older } = current;
    const reads = [`GET /ci/runs`, `POST /ci/runs/jobs`] satisfies [string, string];
    const original = { ...older, permissions: { ...older.permissions, sandbox: reads } };
    const next = hostApiOf(current);
    expect(next.backend.available).toBe(true);
    expect(await doorOutcome(() => next.sandbox.rpc.ci.runs())).toBe(`refused`);
    expect(await doorOutcome(() => next.sandbox.rpc.ci.jobs({ repo: `demo`, runId: 1 }))).toBe(`refused`);

    const previous = hostApiOf(original);
    expect(previous.backend.available).toBe(false);
    expect(await doorOutcome(() => previous.sandbox.rpc.ci.runs())).toBe(reads[0]);
    expect(await doorOutcome(() => previous.sandbox.rpc.ci.jobs({ repo: `demo`, runId: 1 }))).toBe(reads[1]);
    expect(hostApiOf(current, false).backend.available).toBeUndefined();
});

test(`an unlisted extension uses its manifest defaults instead of settings from another sandbox`, async () => {
    const manifest = manifestOf(`onlyoffice`);
    const store = extensionSettingsStore(extensionIdOf(manifest));
    const previous = store.values.value;
    try {
        store.values.value = { autoStart: true };
        expect(hostApiOf(manifest).settings.get(`autoStart`)).toBe(true);

        const fallback = hostApiOf(manifest, false).settings;
        expect(fallback.get(`autoStart`)).toBe(false);
        await expect(fallback.set(`autoStart`, true)).rejects.toThrow(`cannot be saved until the sandbox lists extension`);
    } finally {
        store.values.value = previous;
    }
});

// The list the daemon answers, as the page's own read of it holds it: `extensions.list`, read at `updatedAt`.
const listRead = (manifest: ExtensionManifest, updatedAt: number): void => {
    const extensions = [{ id: extensionIdOf(manifest), manifest, commit: `builtin`, source: `builtin` as const, enabled: true }];
    queryClient.setQueryData(rpcKey(`extensions.list`), { extensions, invalid: [], pending: [] }, { updatedAt });
};

test(`a daemon rebuilt under an open page answers backend.available from then on, not the one it was activated on`, () => {
    const current = manifestOf(`pipelines`);
    const { server: _server, ...older } = current;
    try {
        // Activated on the older daemon, whose Pipelines has no backend; the view keeps this api open.
        const opened = hostApiOf(older);
        expect(opened.backend.available).toBe(false);
        // A list hydrated from an earlier visit says nothing about the daemon now.
        listRead(current, Date.now() - 60_000);
        expect(opened.backend.available).toBe(false);
        // The rebuilt daemon's list, read after the activation: its backend is the door now.
        listRead(current, Date.now() + 1);
        expect(opened.backend.available).toBe(true);
        // And the other way, a daemon rolled back to one without it.
        const rolledBack = hostApiOf(current);
        listRead(older, Date.now() + 2);
        expect(rolledBack.backend.available).toBe(false);
        // A compiled-in extension the activation's list left out is known once a later list names it.
        const unlisted = hostApiOf(current, false);
        listRead(current, Date.now() + 3);
        expect(unlisted.backend.available).toBe(true);
    } finally {
        queryClient.removeQueries({ queryKey: rpcKey(`extensions.list`) });
    }
});

type Procedures = Readonly<Record<string, Readonly<Record<string, (input: unknown) => Promise<unknown>>>>>;

test.each(["automations", "viewers"])(
    "%s's typed calls are gated exactly as its string calls: the manifest's decision on the route's own method and path",
    async (name) => {
        const manifest = manifestOf(name);
        const api = hostApiOf(manifest);
        const permissions = manifest.permissions?.sandbox ?? [];
        const outcomes: { route: string; typed: string; json: string }[] = [];
        for (const route of SANDBOX_ROUTES) {
            const input = inputOf(route);
            const path = requestPathFor(route, input);
            const [group = ``, procedure = ``] = route.name.split(`.`);
            // one call at a time: both doors write the one evidence log
            const typed = await doorOutcome(() => (api.sandbox.rpc as unknown as Procedures)[group]![procedure]!(input));
            // as above
            const json = await doorOutcome(() => api.sandbox.json(path, { method: route.method }));
            outcomes.push({ route: route.name, typed, json });
        }
        deactivateAllExtensions();
        const granted = (route: ContractRoute): string => {
            const path = requestPathFor(route, inputOf(route));
            return sandboxRouteAllowed(permissions, route.method, path) ? `${route.method} ${path}` : `refused`;
        };
        expect(outcomes).toEqual(SANDBOX_ROUTES.map((route) => ({ route: route.name, typed: granted(route), json: granted(route) })));
    },
);

test(`a typed call to a procedure this build's contract does not declare is refused by name, never assumed harmless`, async () => {
    const api = hostApiOf(manifestOf(everyExtension[0] ?? ``));
    const call = (api.sandbox.rpc as unknown as Procedures)[`nosuch`]![`procedure`]!({});
    await expect(call).rejects.toThrow(`called sandbox procedure nosuch.procedure, which this build's contract does not declare`);
    deactivateAllExtensions();
});
