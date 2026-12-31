import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWsTickets } from "../auth/tokens/ws-tickets.js";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { heldTerminal, planTerminal, type TerminalAnswer, type TerminalPlanDeps } from "./terminal-plan.js";

// Node's whole say over a terminal netd serves: who may open it, and which session, directory or log it opens onto.

let root: string;
const warnings: string[] = [];

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "terminal-plan-"));
    mkdirSync(join(root, "app"));
    warnings.length = 0;
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const deps = (overrides: { readonly auth?: unknown; readonly logPathOf?: TerminalPlanDeps["logPathOf"] } = {}): TerminalPlanDeps => ({
    auth: "auth" in overrides ? overrides.auth : undefined,
    wsTickets: createWsTickets(),
    root,
    logPathOf: overrides.logPathOf ?? (() => undefined),
    warn: (_fields, message) => warnings.push(message),
});

test("a web tab creates or reattaches its session in the directory it asked for, inside the workspace only", async () => {
    const opened = await planTerminal(deps(), "session=web-1&cwd=app&cols=80");
    expect(opened).toEqual({ answer: "terminal", plan: { plan: "session", name: "web-1", createIn: join(root, "app") } });
    for (const cwd of ["../etc", "missing", ""]) {
        expect((await planTerminal(deps(), `session=web-1&cwd=${cwd}`)).plan).toEqual({ plan: "session", name: "web-1", createIn: root });
    }
});

test("panel, agent and job sessions attach only, so a missing one ends rather than opening a bare shell", async () => {
    for (const session of ["panel-web", "agent-abc", "job-checks"]) {
        expect((await planTerminal(deps(), `session=${session}`)).plan).toEqual({ plan: "session", name: session });
    }
});

test("a service's session is its log, and a service with no log ends at once", async () => {
    const log = join(root, "api.log");
    const logPathOf = (key: string): string | undefined => (key === "api" ? log : undefined);
    expect((await planTerminal(deps({ logPathOf }), "session=svc-api")).plan).toEqual({ plan: "tail", path: log });
    expect((await planTerminal(deps({ logPathOf }), "session=svc-gone")).plan).toEqual({ plan: "exit", code: 0, reason: "no such service" });
});

test("a session name tmux could read as a flag is refused", async () => {
    expect((await planTerminal(deps(), "session=-C")).plan).toEqual({ plan: "refused", code: 1008, reason: "invalid session" });
    expect((await planTerminal(deps(), "")).plan).toEqual({ plan: "refused", code: 1008, reason: "invalid session" });
});

test("with auth, a maintainer's ticket opens for that member, and anything less is refused and logged", async () => {
    const withAuth = deps({ auth: {} });
    const ticket = withAuth.wsTickets.mint({ email: "Maintainer@Example.com", tier: "maintainer" });
    expect(await planTerminal(withAuth, `ticket=${ticket}&session=web-1`)).toMatchObject({ member: "maintainer@example.com", plan: { plan: "session", name: "web-1" } });
    // Spent: the same ticket never opens a second socket.
    expect((await planTerminal(withAuth, `ticket=${ticket}&session=web-1`)).plan).toEqual({ plan: "refused", code: 1008, reason: "unauthorized" });
    const collaborator = withAuth.wsTickets.mint({ email: "c@example.com", tier: "collaborator" });
    expect(await planTerminal(withAuth, `ticket=${collaborator}&session=web-1`)).toEqual({
        answer: "terminal",
        plan: { plan: "refused", code: 1008, reason: "unauthorized" },
    });
    expect(warnings).toEqual(["terminal ticket rejected", "terminal ticket rejected"]);
});

test("an organisation that keeps terminals to its admins refuses everyone else a shell, and nobody a log", () => {
    const policy: OrgPolicy = { orgId: "org-1", orgName: "Urząd Gminy", version: 1, sections: {}, terminal: "admins", admins: ["it@gmina.test"] };
    const shell = (member: string): TerminalAnswer => ({ answer: "terminal", plan: { plan: "session", name: "web-1" }, member });
    expect(heldTerminal(shell("clerk@gmina.test"), policy).plan).toEqual({ plan: "refused", code: 1008, reason: expect.any(String) });
    expect(heldTerminal(shell("IT@gmina.test"), policy)).toEqual(shell("IT@gmina.test"));
    expect(heldTerminal(shell("clerk@gmina.test"), { ...policy, terminal: undefined })).toEqual(shell("clerk@gmina.test"));
    expect(heldTerminal(shell("clerk@gmina.test"), undefined)).toEqual(shell("clerk@gmina.test"));
    const log: TerminalAnswer = { answer: "terminal", plan: { plan: "tail", path: "/tmp/api.log" }, member: "clerk@gmina.test" };
    expect(heldTerminal(log, policy)).toEqual(log);
    // A close frame's reason holds 123 bytes; a longer one takes the socket down without a word.
    const refused = heldTerminal(shell("clerk@gmina.test"), policy).plan;
    expect(Buffer.byteLength(refused.plan === "refused" ? refused.reason : "")).toBeLessThanOrEqual(123);
});
