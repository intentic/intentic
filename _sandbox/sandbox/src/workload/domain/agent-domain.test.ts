import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { type AgentDomainDependencies, type AgentDomainView, startAgentDomain, type DomainProcess } from "./agent-domain.js";
import { agentEntrant, forgetNamespaceEntry, nsenterArgv, registerAgentDomainEntry } from "../namespace-entry.js";

const cleanups: string[] = [];
const view: AgentDomainView = {
    cwd: WORKSPACE_ROOT, home: "/home/agent", scratch: `${HISTORY_ROOT}/domain-anchors`,
    script: (user) => `mount --bind -o X-mount.idmap=${user} /source /work`,
    cleanup: async () => { cleanups.push("view"); },
};
beforeEach(() => { cleanups.length = 0; });

let nextPid = 51_000;
// Two holders that say they are ready as they start (or the second exits instead), and what was done to them.
const fixture = (options: { readonly failedMount?: boolean; readonly children?: readonly number[] } = {}) => {
    const holder = () => Object.assign(new EventEmitter(), {
        pid: nextPid++, stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null as number | null, signalCode: null as NodeJS.Signals | null, unref: () => {},
    });
    const holders: ReturnType<typeof holder>[] = [];
    const calls: string[] = [];
    const anchorPid = nextPid++;
    const exit = (index: number, code = 0): void => {
        holders[index]!.exitCode = code;
        holders[index]!.emit("exit", code, null);
    };
    const deps: AgentDomainDependencies = {
        lease: async () => ({ directory: `${view.scratch}/anchor-1`, release: async () => { calls.push("release"); }, remove: async () => { calls.push("remove"); } }),
        start: () => {
            const child = holder();
            const index = holders.push(child) - 1;
            queueMicrotask(() => {
                if (index === 1 && options.failedMount === true) {
                    child.stderr.write("idmap not supported");
                    exit(1, 1);
                } else { child.stdout.write(index === 0 ? "agent-user-ready\n" : "agent-domain-ready\n"); }
            });
            return child;
        },
        children: async () => options.children ?? [anchorPid],
        stop: (child) => {
            const index = (holders as DomainProcess[]).indexOf(child);
            if (child.exitCode !== null || child.signalCode !== null) { return; }
            calls.push(`stop:${String(index)}`);
            holders[index]!.signalCode = "SIGKILL";
            holders[index]!.emit("exit", null, "SIGKILL");
        },
        warn: (error) => { throw error; },
    };
    return { deps, holders, anchorPid, calls, exit };
};
const enter = (pid: number) => agentEntrant(pid, WORKSPACE_ROOT, "true", []);

test("a released turn's domain lives on for its background children, and goes when the namespace does", async () => {
    const f = fixture();
    const anchor = await startAgentDomain(view, f.deps);
    expect([anchor.pid, anchor.userPid, anchor.cwd]).toEqual([f.anchorPid, f.holders[0]!.pid, "/work"]);
    anchor.dispose();
    anchor.dispose();
    expect(f.calls).toEqual(["release"]);
    expect(agentEntrant(anchor.namespace, "/work", "true", []).args.slice(0, 2)).toEqual([
        `--target=${String(anchor.pid)}`, `--user=/proc/${String(anchor.userPid)}/ns/user`,
    ]);
    f.exit(1);
    anchor.dispose();
    expect(f.calls).toEqual(["release", "stop:0", "remove"]);
    expect(cleanups).toEqual(["view"]);
    expect(() => nsenterArgv(anchor.namespace, "/work", "true", [])).toThrow("reference is not registered");
});

test("a lease that could not be let go is let go by the next release, once", async () => {
    const f = fixture();
    const lease = await f.deps.lease(view.scratch);
    const warnings: unknown[] = [];
    const first = Promise.withResolvers<void>();
    let attempts = 0;
    const release = (): Promise<void> => {
        attempts += 1;
        return attempts === 1 ? first.promise : lease.release();
    };
    const anchor = await startAgentDomain(view, { ...f.deps, lease: async () => ({ ...lease, release }), warn: (error) => { warnings.push(error); } });
    anchor.dispose();
    anchor.dispose();
    first.reject(new Error("temporary unlink failure"));
    await first.promise.catch(() => {});
    expect([attempts, warnings.length, f.calls]).toEqual([1, 1, []]);
    anchor.dispose();
    await Promise.resolve();
    anchor.dispose();
    expect([attempts, f.calls]).toEqual([2, ["release"]]);
    f.exit(1);
});

test.each<[string, Parameters<typeof fixture>[0], (f: ReturnType<typeof fixture>) => Partial<AgentDomainDependencies>, string, string[]]>([
    ["mounts fail", { failedMount: true }, () => ({}), "idmap not supported", ["stop:0", "remove"]],
    ["user holder is lost", {}, (f) => ({ children: async () => { f.exit(0); return [f.anchorPid]; } }), "lost a namespace holder", ["stop:1", "remove"]],
    ["anchor is ambiguous", { children: [10, 11] }, () => ({}), "exactly one PID namespace anchor", ["stop:1", "stop:0", "remove"]],
    ["anchor is no pid", { children: [Number.NaN] }, () => ({}), "exactly one PID namespace anchor", ["stop:1", "stop:0", "remove"]],
    ["lease cannot be made", {}, () => ({ lease: async () => { throw new Error("lease failed"); } }), "lease failed", []],
])("setup whose %s ends its own holders, reclaims its staging and admits nobody", async (_what, options, over, message, calls) => {
    const f = fixture(options);
    await expect(startAgentDomain(view, { ...f.deps, ...over(f) })).rejects.toThrow(message);
    expect(f.calls).toEqual(calls);
    expect(cleanups).toEqual(["view"]);
    expect(() => enter(f.anchorPid)).toThrow("not registered");
});

test("a registration collision never deletes somebody else's entry", async () => {
    const f = fixture();
    const old = registerAgentDomainEntry(f.anchorPid, { userNamespace: "/proc/old/ns/user", home: "/home/old" });
    try {
        await expect(startAgentDomain(view, f.deps)).rejects.toThrow("already registered");
        expect(enter(f.anchorPid).args[1]).toBe("--user=/proc/old/ns/user");
    } finally { forgetNamespaceEntry(old); }
});
