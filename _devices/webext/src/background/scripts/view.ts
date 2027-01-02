import type { WebExtGrant } from "@intentic/sandbox-contract/webext";
import type { ScriptRequestView, ScriptRow, ScriptsState } from "../messages.js";
import { type PairedSandbox, type SandboxKey, sandboxKey, sandboxName, store } from "../store.js";
import { type InstalledScript, kept, type ScriptLogEntry, type ScriptRequest } from "./kept.js";
import { followAvailability, stopContext, toggleName, whyStopped } from "./runtime.js";

// The popup's picture of user scripts, in the one round trip it draws from (main.ts readState): what the browser can
// do, every installed script and why one is not running, and every script an agent is waiting on the person for.

const byName = (sandboxes: readonly PairedSandbox[], key: SandboxKey): string => {
    const sandbox = sandboxes.find((each) => sandboxKey(each.url) === sandboxKey(key));
    return sandbox === undefined ? "a sandbox no longer connected" : sandboxName(sandbox);
};

const rowOf = (script: InstalledScript, log: readonly ScriptLogEntry[], by: string, stopped: string | undefined): ScriptRow => {
    // This version's lines only: the log is newest first, and each install or update leaves a line saying so.
    const since = log.findIndex((entry) => entry.page === "" && /^(Installed|Updated to) /.test(entry.text));
    const errors = (since === -1 ? log : log.slice(0, since)).filter((entry) => entry.level === "error");
    return {
        id: script.id,
        name: script.name,
        version: script.version,
        description: script.description,
        sites: script.sites,
        connects: script.connects,
        by,
        on: script.on,
        autoUpdate: script.autoUpdate,
        hash: script.hash,
        errors: errors.length,
        updatedAt: script.updatedAt,
        from: script.from,
        stopped: script.on ? stopped : undefined,
        lastError: errors[0]?.text,
    };
};

const requestOf = (request: ScriptRequest, replaced: InstalledScript | undefined): ScriptRequestView => ({
    id: request.id,
    sandbox: request.sandbox,
    kind: request.kind,
    name: request.name,
    version: request.version,
    description: request.description,
    sites: request.sites,
    connects: request.connects,
    runAt: request.runAt,
    hash: request.hash,
    source: request.source,
    newConnects: replaced === undefined ? [] : request.connects.filter((source) => !replaced.connects.includes(source)),
    at: request.at,
    from: request.from,
    previous: replaced?.source,
});

export const scriptsState = async (cached?: {
    readonly sandboxes: readonly PairedSandbox[];
    readonly paused: boolean;
    readonly grants: readonly WebExtGrant[];
}): Promise<ScriptsState> => {
    const [state, stored, sandboxes] = await Promise.all([
        followAvailability(),
        kept.scriptsAndRequests(),
        cached !== undefined ? cached.sandboxes : store.sandboxes(),
    ]);
    const { scripts, requests } = stored;
    const [context, logs] = await Promise.all([
        stopContext({ ready: state === "ready", paused: cached?.paused, grants: cached?.grants }),
        kept.logs(scripts.map((script) => script.id)),
    ]);
    const byId = new Map(scripts.map((script) => [script.id, script]));
    const rows = scripts
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((script) => rowOf(script, logs.get(script.id) ?? [], byName(sandboxes, script.sandbox), whyStopped(script, context)));
    return {
        availability: state,
        toggle: toggleName(),
        rows,
        requests: requests.map((request) => requestOf(request, request.scriptId === undefined ? undefined : byId.get(request.scriptId))),
    };
};
