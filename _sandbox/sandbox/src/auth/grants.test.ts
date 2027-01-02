import { type ControlTokens, ControlTokensUnreadableError } from "./tokens/control-tokens.js";
import { type Actor, OWNER_REACH, type Reach, toolActor } from "./actor.js";
import { admitByGrant, type GrantSources, grantsOf } from "./grants.js";

// How each grant answers what it is presented. Which routes each one reaches is held for the whole contract by
// route-reach.test.ts, so a route appears here only to stand for "in reach" or "out of reach".

const admit = (headers: Readonly<Record<string, string>>, method: string, path: string, sources: Partial<GrantSources> = {}) =>
    admitByGrant(
        grantsOf({
            panelToken: "panel",
            agentToken: "agent",
            // SAFETY: a grant only resolves and touches a control token.
            controlTokens: { resolve: async () => undefined, touch: async () => undefined } as unknown as ControlTokens,
            reachOfKey: async () => ({ ok: true, reach: OWNER_REACH }),
            verifySync: async (presented) => (presented === "sync" ? { kind: "enrolled", id: "laptop", card: "laptop" } : { kind: "unknown" }),
            verifyExtension: () => undefined,
            ...sources,
        }),
        (name) => headers[name],
        method,
        path,
    );

const UNAUTHORIZED = { admitted: false, status: 401, error: "unauthorized" } as const;

test.each<[string, string, string, string, string, Actor]>([
    ["x-intentic-panel", "panel", "GET /capabilities", "POST /secrets/reveal", "panel token", toolActor("panel")],
    ["x-intentic-agent", "agent", "GET /vpn", "GET /secrets", "agent token", toolActor("agent")],
    ["x-intentic-sync", "sync", "GET /ports", "GET /secrets", "sync token", toolActor("computer")],
])("%s admits its secret in scope as the owner's tool it is, says so out of scope, and never falls through on a wrong secret", async (header, secret, open, shut, name, actor) => {
    const [openMethod = "", openPath = ""] = open.split(" ");
    const [shutMethod = "", shutPath = ""] = shut.split(" ");
    expect(await admit({ [header]: secret }, openMethod, openPath)).toEqual({ admitted: true, actor });
    expect(await admit({ [header]: secret }, shutMethod, shutPath)).toEqual({ admitted: false, status: 403, error: `${name} not valid for this route` });
    expect(await admit({ [header]: "intruder" }, openMethod, openPath)).toEqual(UNAUTHORIZED);
    // An empty header is no credential at all, or an empty secret would authorize every request.
    expect(await admit({ [header]: "" }, openMethod, openPath)).toBeUndefined();
});

test("a sync token says what its computer was paired for, so what it is told can turn on it", async () => {
    for (const files of ["sync", "mirror"] as const) {
        const verifySync: GrantSources["verifySync"] = async () => ({ kind: "enrolled", id: "laptop", card: "", files });
        expect(await admit({ "x-intentic-sync": "ist_laptop" }, "GET", "/ports", { verifySync })).toEqual({ admitted: true, actor: { kind: "tool", tool: "computer", reach: OWNER_REACH, files } });
    }
});

// A store the daemon cannot read says nothing about the token: a 401 would send its holder off to re-pair or replace a
// credential that was never withdrawn, so the answer is the retryable 503 the peer doors give.
test("an unreadable sync or control store answers as unavailable, never as unauthorized", async () => {
    const detail = "the file is not valid JSON";
    expect(await admit({ "x-intentic-sync": "ist_laptop" }, "GET", "/ports", { verifySync: async () => ({ kind: "unreadable", detail }) })).toEqual({
        admitted: false,
        status: 503,
        error: `this sandbox cannot read its sync tokens right now (${detail})`,
    });
    const controlTokens = {
        resolve: async () => {
            throw new ControlTokensUnreadableError(detail);
        },
    } as unknown as ControlTokens;
    expect(await admit({ "x-intentic-control": "ict_ci" }, "GET", "/agents", { controlTokens })).toEqual({
        admitted: false,
        status: 503,
        error: `this sandbox cannot read its control tokens right now (${detail})`,
    });
});

describe("the extension grant", () => {
    const EXTENSIONS: Readonly<Record<string, ReturnType<GrantSources["verifyExtension"]>>> = {
        tool: { id: "acme.tool", permissions: ["GET /workspace/file", "PUT /guardrails/posture", "GET /listeners/*/state", "POST /listeners/*/dispatch"] },
        discord: { id: "intentic.discord", permissions: ["GET /listeners/*/state", "GET /ports"], listener: "discord" },
    };
    const reach = async (token: string, method: string, path: string) => {
        const answer = await admit({ "x-intentic-extension": token }, method, path, { verifyExtension: (presented) => EXTENSIONS[presented] });
        return answer?.admitted === false ? answer.status : answer?.admitted;
    };

    // `/listeners/*/state` hands back a provider's stored credentials, so a glob over every provider buys none of them.
    test.each([
        ["tool", "GET", "/workspace/file?path=notes.md", true],
        ["tool", "DELETE", "/workspace/file", 403],
        ["tool", "GET", "/secrets", 403],
        ["tool", "GET", "/listeners/discord/state", 403],
        ["tool", "POST", "/listeners/discord/dispatch", 403],
        ["intruder", "GET", "/workspace/file", 401],
        ["discord", "GET", "/ports", true],
        ["discord", "GET", "/listeners/discord/state", true],
        ["discord", "POST", "/listeners/discord/dispatch?stream=1", true],
        ["discord", "DELETE", "/listeners/discord/state", 403],
        ["discord", "GET", "/listeners/cloudflare/state", 403],
        ["discord", "GET", "/listeners/%E0%A4%A/state", 403],
    ] as const)("%s: %s %s is %s", async (token, method, path, answer) => {
        expect(await reach(token, method, path)).toBe(answer);
    });

    test("an old listener gateway's panel-named header still carries only its own extension token", async () => {
        const legacy = async (token: string, method: string, path: string) => {
            const answer = await admit({ "x-intentic-panel": token }, method, path, { verifyExtension: (presented) => EXTENSIONS[presented] });
            return answer?.admitted === false ? answer.status : answer?.admitted;
        };
        expect(await legacy("discord", "GET", "/listeners/discord/state")).toBe(true);
        expect(await legacy("discord", "POST", "/listeners/discord/dispatch")).toBe(true);
        expect(await legacy("discord", "GET", "/listeners/cloudflare/state")).toBe(403);
        expect(await legacy("discord", "GET", "/ports")).toBe(401);
        expect(await legacy("tool", "GET", "/listeners/discord/state")).toBe(403);
        // The real panel credential does not become a listener credential through the compatibility path.
        expect(await legacy("panel", "GET", "/listeners/discord/state")).toBe(403);
    });

    // 2026-12-02, the guardrails audit: an agent can write a workspace extension, and Comfort runs it unasked, so no
    // manifest reaches a route that decides what stops for a person.
    test("is refused the owner's guardrails whatever it declares, and told why", async () => {
        expect(await admit({ "x-intentic-extension": "tool" }, "PUT", "/guardrails/posture", { verifyExtension: (presented) => EXTENSIONS[presented] })).toEqual({
            admitted: false,
            status: 403,
            error: "an extension token never reaches this route, whatever its manifest declares: it decides what stops for a person, which is the owner's or Full access's to change",
        });
    });
});

// A control token was minted by a person with a label: the actor an admission hands back and the last-use mark are
// the audit trail's only road to "which token started this".
test("the control grant admits with its actor and marks the use, only when it lets the token in", async () => {
    const touched: string[] = [];
    const controlTokens = {
        resolve: async (presented: string) => (presented === "ict_ci" ? { id: "ct-1", label: "nightly CI", scope: "read" as const } : undefined),
        touch: async (id: string) => {
            touched.push(id);
        },
    } as unknown as ControlTokens;
    const asCi = (method: string, path: string, token = "ict_ci") => admit({ "x-intentic-control": token }, method, path, { controlTokens });
    expect(await asCi("POST", "/agent")).toMatchObject({ admitted: false, status: 403 });
    expect(await asCi("GET", "/agents", "ict_stranger")).toEqual(UNAUTHORIZED);
    expect(touched).toEqual([]);
    expect(await asCi("GET", "/agents")).toEqual({ admitted: true, actor: { kind: "key", id: "ct-1", label: "nightly CI", scope: "read", reach: OWNER_REACH } });
    expect(touched).toEqual(["ct-1"]);
});

// (2026-12-30) Each request waited for that mark to be flushed to the disk, seconds of it while agents were writing.
test("a key is let in without waiting for its mark, whose write is one at a time and may fail", async () => {
    let gate = Promise.withResolvers<void>();
    const touch = jest.fn(async () => await gate.promise);
    const resolve = async () => ({ id: "ct-slow", label: "nightly CI", scope: "read" as const });
    // SAFETY: a grant only resolves and touches a control token.
    const controlTokens = { resolve, touch } as unknown as ControlTokens;
    const ask = async () => (await admit({ "x-intentic-control": "ict_ci" }, "GET", "/agents", { controlTokens }))?.admitted;
    expect([await ask(), await ask(), touch.mock.calls.length]).toEqual([true, true, 1]);
    gate.reject(new Error("ENOSPC: no space left on device"));
    await new Promise(setImmediate);
    gate = Promise.withResolvers<void>();
    expect([await ask(), touch.mock.calls.length]).toEqual([true, 2]);
    gate.resolve();
});

// (2026-12-28) A key minted to act as a bot reached every folder: nothing told the routes whose it was.
describe("a key that acts as a bot", () => {
    const reach: Reach = { tier: "viewer", edits: "none", areas: ["support/"] };
    const asBot = (path: string, reachOfKey: GrantSources["reachOfKey"] = async () => ({ ok: true, reach })) => {
        const touched: string[] = [];
        // SAFETY: a grant only resolves and touches a control token.
        const controlTokens = {
            resolve: async () => ({ id: "ct-2", label: "desk", scope: "read" as const, runAs: "helper" }),
            touch: async (id: string) => void touched.push(id),
        } as unknown as ControlTokens;
        return admit({ "x-intentic-control": "ict_desk" }, "GET", path, { controlTokens, reachOfKey }).then((answer) => ({ answer, touched }));
    };

    test("is admitted with what the bot may see and change, as it stands now", async () => {
        expect(await asBot("/workspace/tree")).toEqual({
            answer: { admitted: true, actor: { kind: "key", id: "ct-2", label: "desk", scope: "read", runAs: "helper", reach } },
            touched: ["ct-2"],
        });
    });

    test("is refused with the reason once its bot can no longer act, and asked to try again when that cannot be read", async () => {
        expect(await asBot("/workspace/tree", async () => ({ ok: false, reason: "The bot is gone." }))).toEqual({
            answer: { admitted: false, status: 403, error: "this API key is refused. The bot is gone." },
            touched: [],
        });
        const unread = async (): Promise<never> => {
            throw new Error("members.json does not parse");
        };
        expect((await asBot("/workspace/tree", unread)).answer).toMatchObject({ admitted: false, status: 503, error: expect.stringContaining("members.json does not parse") });
    });

    test("stays off an extension's own pages, which answer with the extension's reach", async () => {
        expect((await asBot("/x/acme.tool/board")).answer).toMatchObject({ admitted: false, status: 403, error: expect.stringContaining('"helper"') });
    });
});
