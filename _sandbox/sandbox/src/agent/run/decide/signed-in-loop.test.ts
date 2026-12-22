import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { withSignedInLoop } from "./signed-in-loop.js";

// A provider with a sign-in per loop runs on the loop its owner signed in for (agent-catalog.ts signedInHarness).

const OPENCODE: OauthAccount = { id: "xai", label: "Grok", connectedAt: 0 };
const GROK_BUILD: OauthAccount = { id: "cli-1", label: "Grok Build", connectedAt: 0, variant: "grok-build" };
const KIMI_CLI: OauthAccount = { id: "cli-2", label: "Kimi CLI", connectedAt: 0, variant: "kimi-cli" };

const depsOf = (held: { readonly accounts?: readonly OauthAccount[]; readonly subscriptions?: number; readonly fails?: boolean }) => {
    const asked: string[] = [];
    const warned: string[] = [];
    const routed = Array.from({ length: held.subscriptions ?? 0 }, (_, index) => ({ name: `sub-${index}.json`, label: `sub-${index}` }));
    const deps = {
        providerAccounts: async (provider: string) => {
            asked.push(provider);
            if (held.fails === true) {
                throw new Error("the account store cannot be read");
            }
            return held.accounts ?? [];
        },
        // SAFETY: the rule counts the subscriptions and reads nothing else of them.
        cliProxy: { accounts: async () => ({ codex: [], gemini: [], grok: routed, kimi: routed }) as never },
        logger: unstubbed<Services["logger"]>("logger", { warn: ((_fields: unknown, message: string) => void warned.push(message)) as never }),
    };
    return { deps, asked, warned };
};

const turnOf = (agent: string, harness: RoutedTurn["harness"]): RoutedTurn => ({ prompt: "hi", conversationId: "c-loop", agent, harness });
const loopOn = async (held: Parameters<typeof depsOf>[0], agent: string, harness: RoutedTurn["harness"] = "native") =>
    (await withSignedInLoop(depsOf(held).deps, turnOf(agent, harness))).harness;

test("a Grok turn that names no loop runs on the loop signed in", async () => {
    expect(await loopOn({ accounts: [GROK_BUILD] }, "grok")).toBe("vendor");
    expect(await loopOn({ subscriptions: 1 }, "grok")).toBe("claude-code");
    // Its default loop's own sign-in is the one used while it is there.
    expect(await loopOn({ accounts: [OPENCODE, GROK_BUILD], subscriptions: 1 }, "grok")).toBe("native");
    // xAI's own program before a loop xAI lists no terms for.
    expect(await loopOn({ accounts: [GROK_BUILD], subscriptions: 1 }, "grok")).toBe("vendor");
});

test("a Kimi turn with only its CLI signed in runs on the CLI", async () => {
    expect(await loopOn({ accounts: [KIMI_CLI] }, "kimi")).toBe("vendor");
    expect(await loopOn({ accounts: [KIMI_CLI], subscriptions: 1 }, "kimi")).toBe("native");
});

test("a chat goes on where its loop was signed out and another signed in, and keeps a loop that can run", async () => {
    expect(await loopOn({ subscriptions: 1 }, "grok", "vendor")).toBe("claude-code");
    expect(await loopOn({ accounts: [OPENCODE], subscriptions: 1 }, "grok", "codex")).toBe("codex");
});

test("nothing signed in leaves the turn as it was, for its own loop to say what to connect", async () => {
    expect(await loopOn({}, "grok")).toBe("native");
    expect(await loopOn({}, "grok", "vendor")).toBe("vendor");
});

test("a provider whose one sign-in serves every loop is asked nothing", async () => {
    for (const agent of ["claude", "codex", "cursor", "endpoint/ollama"]) {
        const { deps, asked } = depsOf({ fails: true });
        const turn = turnOf(agent, "native");
        expect(await withSignedInLoop(deps, turn)).toBe(turn);
        expect(asked).toEqual([]);
    }
});

test("sign-ins that cannot be read leave the turn on its loop, and say so in the log", async () => {
    const { deps, warned } = depsOf({ fails: true });
    expect((await withSignedInLoop(deps, turnOf("grok", "native"))).harness).toBe("native");
    expect(warned).toHaveLength(1);
});
