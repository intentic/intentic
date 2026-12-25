import { type ControlTokens, ControlTokensUnreadableError } from "./tokens/control-tokens.js";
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
            verifySync: async (presented) => (presented === "sync" ? { kind: "enrolled", id: "laptop", card: "laptop" } : { kind: "unknown" }),
            verifyExtension: () => undefined,
            ...sources,
        }),
        (name) => headers[name],
        method,
        path,
    );

const UNAUTHORIZED = { admitted: false, status: 401, error: "unauthorized" } as const;

test.each([
    ["x-intentic-panel", "panel", "GET /capabilities", "POST /secrets/reveal", "panel token"],
    ["x-intentic-agent", "agent", "GET /vpn", "GET /secrets", "agent token"],
    ["x-intentic-sync", "sync", "GET /ports", "GET /secrets", "sync token"],
])("%s admits its secret in scope, says so out of scope, and never falls through on a wrong secret", async (header, secret, open, shut, name) => {
    const [openMethod = "", openPath = ""] = open.split(" ");
    const [shutMethod = "", shutPath = ""] = shut.split(" ");
    expect(await admit({ [header]: secret }, openMethod, openPath)).toEqual({ admitted: true });
    expect(await admit({ [header]: secret }, shutMethod, shutPath)).toEqual({ admitted: false, status: 403, error: `${name} not valid for this route` });
    expect(await admit({ [header]: "intruder" }, openMethod, openPath)).toEqual(UNAUTHORIZED);
    // An empty header is no credential at all, or an empty secret would authorize every request.
    expect(await admit({ [header]: "" }, openMethod, openPath)).toBeUndefined();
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

// A control token was minted by a person with a label: the principal an admission hands back and the last-use mark are
// the audit trail's only road to "which token started this".
test("the control grant admits with its principal and marks the use, only when it lets the token in", async () => {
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
    expect(await asCi("GET", "/agents")).toEqual({ admitted: true, principal: { kind: "control", id: "ct-1", label: "nightly CI", scope: "read" } });
    expect(touched).toEqual(["ct-1"]);
});
