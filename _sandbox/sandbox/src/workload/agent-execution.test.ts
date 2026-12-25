import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { FencedPlacement, IsolationPlan } from "../conversations/worktrees/isolation.js";
import { AGENT_DOMAIN_NOT_READY } from "./domain/agent-domain-rollout.js";
import {
    AgentDomainRefusedError, admittedPlacement, agentExecutionScope, agentInvocation, assertAgentExecution, assertAgentExecutionContext,
    createAgentExecutionService, requireRootAgentExecution, withAdmittedAgentExecution, withAgentExecution,
    type AgentExecutionAdmission, type AgentExecutionContext, type AgentExecutionPlacement, type AgentExecutionService,
} from "./agent-execution.js";
import { rootExecutionService } from "./agent-execution.testing.js";
import {
    forgetNamespaceEntry, nsenterArgv, registerAgentDomainEntry, registerMountEntry, registerSandboxEntry, type NamespaceEntryReference,
} from "./namespace-entry.js";

// Who may run agent work, and where. Pure coordination: the PIDs name real registry entries, never processes or kernel
// namespaces, and how an entry is entered is namespace-entry.test.ts's.

const VIEW = `${WORKSPACE_ROOT}/project`;
const LOCAL = `${HISTORY_ROOT}/worktrees/project`;
const COMMAND = "node";
const ARGS = ["--", "an argument"];
const FENCE: FencedPlacement = { folders: ["apps/web"], hidden: [], sessions: `${HISTORY_ROOT}/sessions/project`, gitPointers: [""] };

const CONTEXT = "Agent execution context is not registered or has been released.";
const ADMISSION = "Agent execution admission is not registered or has been closed.";
const SCOPE = "Agent execution preparation scope is closed or already acquired.";
const PLACEMENT = "Agent request placement does not match its admitted execution context.";
const CLEAN_CWD = "Agent execution requires an absolute, clean working directory.";
const OUTSIDE = "Agent execution cwd does not belong to the admitted view.";
const NEEDS_DOMAIN = "Unprivileged execution requires an issued domain namespace reference.";

let live: NamespaceEntryReference[] = [];
const tracked = (reference: NamespaceEntryReference): NamespaceEntryReference => {
    live.push(reference);
    return reference;
};
afterEach(() => {
    live.forEach(forgetNamespaceEntry);
    live = [];
});
const domain = (pid: number, home = "/home/agent"): NamespaceEntryReference => tracked(registerAgentDomainEntry(pid, { userNamespace: "/proc/62300/ns/user", home }));

const admitted = async (service: AgentExecutionService) => ({ service, admission: await service.admit() });
const root = () => admitted(rootExecutionService());
// The rollout override permits building an entrant here, not a live launch or a policy the product accepts.
const unprivileged = () => admitted(createAgentExecutionService(async () => ({ agentDomain: "unprivileged" }), () => {}));

const anchored = (pid: number, namespace?: NamespaceEntryReference, fence?: FencedPlacement) => {
    const plan: IsolationPlan = { root: VIEW, worktree: LOCAL, mirrors: [], overlays: `${HISTORY_ROOT}/overlays/project`, fence };
    const dispose = jest.fn(() => { if (namespace !== undefined) { forgetNamespaceEntry(namespace); } });
    const anchor = { pid, cwd: VIEW, plan, ...(namespace === undefined ? {} : { namespace }), dispose };
    return { anchor, plan, dispose, placement: { localCwd: LOCAL, isolation: { plan, anchor } } };
};
const inDomain = (pid: number) => {
    const namespace = domain(pid);
    return { namespace, ...anchored(pid, namespace) };
};

const expectRefused = (action: () => unknown, message: string, check?: string): void => {
    expect(action).toThrow(expect.objectContaining({ name: "AgentDomainRefusedError", code: "agent-domain-refused", message, ...(check === undefined ? {} : { check }) }));
};
// Every door a context opens.
const doorsOf = (service: AgentExecutionService, context: AgentExecutionContext, isolation?: AgentExecutionPlacement["isolation"]) => [
    () => agentInvocation(context, COMMAND, ARGS),
    () => assertAgentExecution(context, { cwd: context.cwd, ...(isolation === undefined ? {} : { isolation }) }),
    () => assertAgentExecutionContext(context),
    () => requireRootAgentExecution(context, "shared helper"),
    () => service.borrow(context),
];

test.each([
    ["not ready for", undefined, AGENT_DOMAIN_NOT_READY],
    ["unreadable by", new Error("protected policy is corrupt"), "protected policy is corrupt"],
])("a policy %s this build refuses admission, and never falls back to root", async (_kind, unreadable, message) => {
    const service = createAgentExecutionService(async () => {
        if (unreadable !== undefined) { throw unreadable; }
        return { agentDomain: "unprivileged" };
    });
    const use = jest.fn(async () => "not dispatched");
    await expect(service.admit()).rejects.toThrow(AgentDomainRefusedError);
    await expect(withAgentExecution(service, { localCwd: VIEW }, use)).rejects.toMatchObject({ code: "agent-domain-refused", message });
    expect(use).toHaveBeenCalledTimes(0);
    expectRefused(() => service.acquire({ mode: "root" }, { localCwd: VIEW }), ADMISSION);
});

test.each<[string, () => { placement: AgentExecutionPlacement; dispose?: ReturnType<typeof jest.fn> }, ReturnType<typeof nsenterArgv> & { cwd?: string }]>([
    ["with no namespace", () => ({ placement: { localCwd: VIEW } }), { command: COMMAND, args: ARGS, cwd: VIEW }],
    ["on a plan with no anchor", () => ({ placement: { localCwd: LOCAL, isolation: { plan: anchored(1).plan } } }), { command: COMMAND, args: ARGS, cwd: LOCAL }],
    ["in a mount namespace named by pid", () => anchored(62201), nsenterArgv(62201, VIEW, COMMAND, ARGS)],
    ["in a mount namespace by reference", () => anchored(62201, tracked(registerMountEntry(62201))), nsenterArgv(62201, VIEW, COMMAND, ARGS)],
])("a root execution runs its command %s, and lets its placement go once", async (_where, build, invocation) => {
    const { service, admission } = await root();
    const { placement, dispose } = build();
    const lease = service.acquire(admission, placement);
    expect(agentInvocation(lease.context, COMMAND, ARGS)).toEqual(invocation);
    lease.release();
    lease.release();
    expect(dispose?.mock.calls.length ?? 1).toBe(1);
});

test("a fenced execution enters its sandbox as the sandbox's own user", async () => {
    const { service, admission } = await root();
    const fenced = tracked(registerSandboxEntry(62202, { uid: 1000, gid: 1001 }));
    for (const namespace of [undefined, fenced]) {
        const lease = service.acquire(admission, anchored(62202, namespace, FENCE).placement);
        expect(agentInvocation(lease.context, COMMAND, ARGS)).toEqual(nsenterArgv(fenced, VIEW, COMMAND, ARGS));
    }
});

test("only the service that issued an open admission acquires on it, and closing one leaves what it acquired running", async () => {
    const { service, admission } = await root();
    const other = await root();
    const { placement, dispose } = anchored(62204);
    service.close({ ...admission });
    other.service.close(admission);
    const lease = service.acquire(admission, { localCwd: VIEW });
    service.close(admission);
    for (const refused of [admission, { ...admission }, other.admission]) {
        expectRefused(() => service.acquire(refused, placement), ADMISSION);
    }
    expect(dispose).toHaveBeenCalledTimes(0);
    expect(agentInvocation(service.borrow(lease.context).context, COMMAND, ARGS)).toEqual({ command: COMMAND, args: ARGS, cwd: VIEW });
    expectRefused(() => other.service.borrow(lease.context), "Agent execution context belongs to a different daemon coordinator.");
});

test("a forged or released context opens no door", async () => {
    const { service, admission } = await root();
    const lease = service.acquire(admission, { localCwd: VIEW });
    const forged: AgentExecutionContext = { ...lease.context };
    lease.release();
    for (const door of [...doorsOf(service, forged), ...doorsOf(service, lease.context), () => admittedPlacement(lease.context)]) {
        expectRefused(door, CONTEXT);
    }
});

test.each<[string, () => AgentExecutionPlacement, string]>([
    ["no placement", () => ({ localCwd: LOCAL }), NEEDS_DOMAIN],
    ["a plan with no anchor", () => ({ localCwd: LOCAL, isolation: { plan: anchored(62205).plan } }), NEEDS_DOMAIN],
    ["a live domain's bare pid", () => { domain(62205); return anchored(62205).placement; }, NEEDS_DOMAIN],
    ["a mount namespace", () => anchored(62205, tracked(registerMountEntry(62205))).placement, "agent domain anchor 62205 is not registered"],
    ["a fenced sandbox", () => anchored(62205, tracked(registerSandboxEntry(62205, { uid: 1000, gid: 1001 }))).placement, "agent domain anchor 62205 is not registered"],
    ["a copy of a domain's reference", () => anchored(62205, { ...domain(62205) }).placement, "namespace anchor 62205 reference is not registered"],
    ["a domain already gone", () => { const gone = domain(62205); forgetNamespaceEntry(gone); return anchored(62205, gone).placement; }, "namespace anchor 62205 reference is not registered"],
    ["another domain's pid", () => anchored(62206, domain(62205)).placement, "Agent placement and namespace reference do not identify the same anchor."],
    ["a fence inside the domain", () => anchored(62205, domain(62205), FENCE).placement, "Unprivileged execution does not yet support fenced-domain composition."],
])("an unprivileged execution refuses %s, never running as root instead", async (_kind, build, message) => {
    const { service, admission } = await unprivileged();
    const placement = build();
    expectRefused(() => service.acquire(admission, placement), message);
    expect(placement.isolation?.anchor?.dispose ?? jest.fn()).toHaveBeenCalledTimes(0);
});

test("a domain replaced on the same PID revives no context, and the old one's release leaves the new one be", async () => {
    const { service, admission } = await unprivileged();
    const old = inDomain(62211);
    const lease = service.acquire(admission, old.placement);
    forgetNamespaceEntry(old.namespace);
    const fresh = inDomain(62211);
    const next = service.acquire(admission, fresh.placement);
    for (const door of [...doorsOf(service, lease.context, old.placement.isolation), () => service.acquire(admission, old.placement)]) {
        expectRefused(door, "namespace anchor 62211 reference is not registered");
    }
    lease.release();
    expect(old.dispose).toHaveBeenCalledTimes(1);
    expect(agentInvocation(next.context, COMMAND, ARGS)).toEqual(nsenterArgv(fresh.namespace, VIEW, COMMAND, ARGS));
});

test("a shared helper that cannot join a domain refuses one", async () => {
    const { service, admission } = await unprivileged();
    const { context } = service.acquire(admission, inDomain(62212).placement);
    expect(() => assertAgentExecutionContext(context)).not.toThrow();
    expectRefused(() => requireRootAgentExecution(context, "shared helper"), "shared helper does not support unprivileged agent execution yet.");
});

test.each(["", "work/project", `${WORKSPACE_ROOT}/./project`, `${WORKSPACE_ROOT}/other/../project`, `${WORKSPACE_ROOT}//project`, `${VIEW}\u0000`, `${VIEW}\n`, `${VIEW}\u007f`])(
    "an unclean directory %j is refused wherever it is named",
    async (cwd) => {
        const { service, admission } = await root();
        const local = anchored(62213);
        local.placement.localCwd = cwd;
        const view = anchored(62213);
        view.anchor.cwd = cwd;
        for (const placement of [{ localCwd: cwd }, local.placement, view.placement]) {
            expectRefused(() => service.acquire(admission, placement), CLEAN_CWD);
        }
        const { context } = service.acquire(admission, { localCwd: VIEW });
        expectRefused(() => agentInvocation(context, COMMAND, ARGS, cwd), CLEAN_CWD);
        expectRefused(() => assertAgentExecutionContext(context, cwd), CLEAN_CWD);
    },
);

// Regression: a role's startIn resolves to a subfolder of the view, and every project-role turn was refused for it.
test("work runs in the admitted view or a folder of it, never beside it: in a namespace, never in the daemon's own worktree", async () => {
    const direct = await root();
    const placed = await unprivileged();
    const domained = inDomain(62214);
    const cases = [
        { context: direct.service.acquire(direct.admission, { localCwd: VIEW }).context, isolation: undefined },
        { context: placed.service.acquire(placed.admission, domained.placement).context, isolation: domained.placement.isolation },
    ];
    for (const { context, isolation } of cases) {
        const request = (cwd: string) => ({ cwd, ...(isolation === undefined ? {} : { isolation }) });
        expect(context.cwd).toBe(VIEW);
        for (const cwd of [VIEW, `${VIEW}/src`, `${VIEW}/src/nested`]) {
            const { args, cwd: spawnedIn } = agentInvocation(context, COMMAND, ARGS, cwd);
            expect(spawnedIn ?? args.find((arg) => arg.startsWith("--wdns="))?.slice("--wdns=".length)).toBe(cwd);
            expect(() => assertAgentExecution(context, request(cwd))).not.toThrow();
            expect(() => assertAgentExecutionContext(context, cwd)).not.toThrow();
        }
        for (const cwd of [WORKSPACE_ROOT, "/", `${WORKSPACE_ROOT}/project-other`, LOCAL]) {
            expectRefused(() => agentInvocation(context, COMMAND, ARGS, cwd), OUTSIDE);
            expectRefused(() => assertAgentExecution(context, request(cwd)), PLACEMENT, "cwd");
            expectRefused(() => assertAgentExecutionContext(context, cwd), OUTSIDE);
        }
    }
});

// Regression (deft-vale-wxkr, 2026-10-16, "hand-off: no summary was written"): a sealed helper borrowing an isolated
// turn's execution built its request with no isolation. That stays refused, since the runtimes spawn through
// `spec.isolation?.anchor` and would launch outside the namespace; the helper takes it from admittedPlacement.
test("a request passes only on the very plan and anchor its context was admitted with, which admittedPlacement hands a borrower", async () => {
    const { service, admission } = await root();
    const { plan, anchor, placement } = anchored(62215, tracked(registerMountEntry(62215)));
    const { context } = service.borrow(service.acquire(admission, placement).context);
    expect(() => assertAgentExecution(context, { cwd: VIEW, isolation: { ...placement.isolation } })).not.toThrow();
    const handed = admittedPlacement(context);
    expect(handed).toEqual({ plan, anchor });
    expect(() => assertAgentExecution(context, { cwd: VIEW, ...(handed === undefined ? {} : { isolation: handed }) })).not.toThrow();
    expectRefused(() => assertAgentExecution(context, { cwd: VIEW }), PLACEMENT, "plan");
    expectRefused(() => assertAgentExecution(context, { cwd: VIEW, isolation: { plan: { ...plan }, anchor } }), PLACEMENT, "plan");
    expectRefused(() => assertAgentExecution(context, { cwd: VIEW, isolation: { plan, anchor: { ...anchor } } }), PLACEMENT, "anchor");
    expect(admittedPlacement(service.acquire(admission, { localCwd: VIEW }).context)).toBeUndefined();
});

test.each<[string, (anchor: ReturnType<typeof anchored>["anchor"]) => void]>([
    ["cwd", (anchor) => { anchor.cwd = "/other/view"; }],
    ["pid", (anchor) => { anchor.pid = 62226; }],
    ["namespace", (anchor) => { anchor.namespace = domain(62226); }],
    ["namespace, by a copy", (anchor) => { anchor.namespace = { pid: 62225 }; }],
    ["namespace, by dropping it", (anchor) => { delete anchor.namespace; }],
])("changing an acquired anchor's %s redirects nothing, passes no request and disposes only what was acquired", async (_kind, change) => {
    const { service, admission } = await unprivileged();
    const { namespace, anchor, dispose, placement } = inDomain(62225);
    const lease = service.acquire(admission, placement);
    const replaced = jest.fn();
    change(anchor);
    anchor.dispose = replaced;
    const entered = nsenterArgv(namespace, VIEW, COMMAND, ARGS);
    expectRefused(() => assertAgentExecution(lease.context, { cwd: VIEW, isolation: placement.isolation }), PLACEMENT);
    expect(agentInvocation(service.borrow(lease.context).context, COMMAND, ARGS)).toEqual(entered);
    expect(agentInvocation(lease.context, COMMAND, ARGS)).toEqual(entered);
    lease.release();
    expect([dispose.mock.calls.length, replaced.mock.calls.length]).toEqual([0, 0]);
});

test("a borrower outlives the lease it came from, and the last of them lets the namespace go", async () => {
    const { service, admission } = await unprivileged();
    const { dispose, placement } = inDomain(62216);
    const leases = [service.acquire(admission, placement)];
    leases.push(service.borrow(leases[0]!.context), service.borrow(leases[0]!.context));
    for (const [index, lease] of leases.entries()) {
        expect(() => agentInvocation(lease.context, COMMAND, ARGS)).not.toThrow();
        lease.release();
        lease.release();
        expectRefused(() => agentInvocation(lease.context, COMMAND, ARGS), CONTEXT);
        expect(dispose).toHaveBeenCalledTimes(index === leases.length - 1 ? 1 : 0);
    }
});

test.each<[string, (setup: Awaited<ReturnType<typeof unprivileged>> & ReturnType<typeof inDomain>) => void, string]>([
    ["a closed admission", ({ service, admission }) => service.close(admission), ADMISSION],
    ["an unclean directory", ({ placement }) => { placement.localCwd = "relative/worktree"; }, CLEAN_CWD],
    ["a domain already gone", ({ namespace }) => forgetNamespaceEntry(namespace), "namespace anchor 62219 reference is not registered"],
])("a turn whose acquire fails on %s still cleans up the placement it built, and takes no second one", async (_kind, spoil, message) => {
    const setup = { ...(await unprivileged()), ...inDomain(62219) };
    const second = inDomain(62221);
    const scope = agentExecutionScope(setup.service, setup.admission);
    spoil(setup);
    expectRefused(() => scope.acquire(setup.placement), message);
    expectRefused(() => scope.acquire(second.placement), SCOPE);
    expect(setup.dispose).toHaveBeenCalledTimes(0);
    scope.dispose();
    scope.dispose();
    expect([setup.dispose.mock.calls.length, second.dispose.mock.calls.length]).toEqual([1, 0]);
});

test("a turn's scope acquires once, hands its namespace on to borrowers as it closes, and claims nothing once closed", async () => {
    const { service, admission } = await unprivileged();
    const { dispose, placement } = inDomain(62223);
    const other = inDomain(62224);
    const scope = agentExecutionScope(service, admission);
    const context = scope.acquire(placement);
    const borrower = service.borrow(context);
    expectRefused(() => scope.acquire(other.placement), SCOPE);
    scope.dispose();
    expectRefused(() => agentInvocation(context, COMMAND, ARGS), CONTEXT);
    expect(() => agentInvocation(borrower.context, COMMAND, ARGS)).not.toThrow();
    expect(dispose).toHaveBeenCalledTimes(0);
    borrower.release();
    expect(dispose).toHaveBeenCalledTimes(1);

    const unused = agentExecutionScope(service, admission);
    unused.dispose();
    expectRefused(() => unused.acquire(other.placement), SCOPE);
    expect(other.dispose).toHaveBeenCalledTimes(0);
});

// Helpers: what a detached one holds, and what one outside any turn admits for itself.

test.each(["answers", "fails"])("a detached helper holds its view before its first await, past the turn's close, until it %s", async (ending) => {
    const { service, admission } = await unprivileged();
    const { dispose, placement } = inDomain(62801);
    const failure = new Error("synthetic detached helper failure");
    const { promise: done, resolve } = Promise.withResolvers<void>();
    let context: AgentExecutionContext | undefined;
    const pending = withAdmittedAgentExecution(service, admission, placement, async (held) => {
        context = held;
        await done;
        assertAgentExecutionContext(held);
        if (ending === "fails") { throw failure; }
        return "named";
    });
    // Synchronous: the parent may close its admission the moment the call returns.
    expect(context).not.toBeUndefined();
    service.close(admission);
    expect(dispose).toHaveBeenCalledTimes(0);
    resolve();
    expect(await pending.catch((error: unknown) => error)).toBe(ending === "fails" ? failure : "named");
    expect(dispose).toHaveBeenCalledTimes(1);
});

test("a helper whose acquisition is refused never runs, and its anchor is cleaned up", async () => {
    const { service, admission } = await unprivileged();
    const { dispose, placement } = inDomain(62802);
    const use = jest.fn(async () => "not dispatched");
    await expect(withAdmittedAgentExecution(service, admission, { localCwd: VIEW }, use)).rejects.toThrow(NEEDS_DOMAIN);
    service.close(admission);
    await expect(withAdmittedAgentExecution(service, admission, placement, use)).rejects.toThrow(ADMISSION);
    expect(use).toHaveBeenCalledTimes(0);
    expect(dispose).toHaveBeenCalledTimes(1);
});

test.each(["answers", "rejects", "throws"])("a helper outside any turn lets go of its own admission and view when it %s", async (ending) => {
    const issuer = rootExecutionService();
    let admission: AgentExecutionAdmission | undefined;
    let context: AgentExecutionContext | undefined;
    const failure = new Error("standalone helper refused");
    const pending = withAgentExecution(
        { ...issuer, admit: async () => (admission = await issuer.admit()) },
        { localCwd: VIEW },
        (held) => {
            context = held;
            assertAgentExecutionContext(held);
            if (ending === "throws") { throw failure; }
            return ending === "rejects" ? Promise.reject(failure) : Promise.resolve("answer");
        },
    );
    expect(await pending.catch((error: unknown) => error)).toBe(ending === "answers" ? "answer" : failure);
    expectRefused(() => assertAgentExecutionContext(context!), CONTEXT);
    expectRefused(() => issuer.acquire(admission!, { localCwd: VIEW }), ADMISSION);
});
