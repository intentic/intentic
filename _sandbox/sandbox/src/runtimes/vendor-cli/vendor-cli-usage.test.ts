import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { JsonValue } from "@intentic/base/json";
import { unstubbed } from "@intentic/testing";
import { createLogger } from "../../logger.js";
import { testConfig } from "../../env.config.testing.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import { fakeAcpAgentApp } from "../acp/__fixtures__/fake-acp-agent.js";
import { fakeAcpConnection } from "../acp/__fixtures__/fake-acp-connection.js";
import type { AcpConnections } from "../acp/acp-connection.js";
import { GROK_BUILD } from "../grok-build/grok-build-cli.js";
import { KIMI_CLI } from "../kimi-cli/kimi-cli.js";
import { cliPartsFake } from "./vendor-cli.testing.js";
import { cliHeadroom, readCliUsage } from "./vendor-cli-usage.js";
import type { CliUsage } from "./vendor-cli.js";

/* What a CLI's account has left, asked of the CLI over ACP: the daemon holds no token to ask with. */

const usage: CliUsage = GROK_BUILD.usage!;
const cli = { name: GROK_BUILD.name, usage };
const answering = (answer: () => JsonValue) =>
    fakeAcpConnection(fakeAcpAgentApp().onRequest("_x.ai/billing", (params: unknown) => params, () => answer() as never));
const watching = () => {
    const observed: string[] = [];
    return { observed, watch: { observe: (endpoint) => void observed.push(endpoint), disagree: () => {}, omits: () => {} } satisfies AnswerWatch };
};

test("Grok Build's own billing answer is the account's reading, heard by the answer watch", async () => {
    const { observed, watch } = watching();
    const connection = answering(() => ({
        config: { creditUsagePercent: 63.2, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-12-27T00:00:00Z" }, prepaidBalance: { val: 500 } },
        subscription_tier: "SuperGrok",
    }));
    expect(await readCliUsage(cli, connection, watch)).toMatchObject({ groups: [{ id: "plan", windows: [{ id: "plan:7d", utilization: 63.2 }] }], paidCredits: true });
    expect(observed).toEqual(["grok:x.ai/billing"]);
});

test("an answer with no figure says why, rather than reading as room", async () => {
    const free = answering(() => ({ config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-12-27T00:00:00Z" } }, subscription_tier: "Free" }));
    expect(await readCliUsage(cli, free)).toEqual({ groups: [], failure: "xAI publishes no usage figure for a free Grok plan" });
});

test("a refusal is a failed read in the CLI's own words, never a throw", async () => {
    const refusing = (error: RequestError) =>
        readCliUsage(
            cli,
            answering(() => {
                throw error;
            }),
        );
    // As Grok Build 1.0.116 refuses a signed-out home, and a billing service that is down.
    expect(await refusing(new RequestError(-32000, "Authentication required to fetch billing data"))).toEqual({
        groups: [],
        failure: "Authentication required to fetch billing data",
    });
    expect(await refusing(new RequestError(-32603, "Internal error", "Billing service error: HTTP 503"))).toEqual({
        groups: [],
        failure: "Billing service error: HTTP 503",
    });
    expect(await refusing(new RequestError(-32603, "x".repeat(500)))).toEqual({ groups: [], failure: "Grok Build could not read its plan's usage" });
});

test("each signed-in account is a target of its own, one the vendor refused is none, and a CLI with nothing to ask has none", async () => {
    const parts = cliPartsFake("default");
    const store = {
        ...parts.store,
        accounts: async () => [
            { id: "a", connectedAt: 1 },
            { id: "gone", connectedAt: 2, refusedAt: 3 },
        ],
        logger: createLogger(testConfig),
    };
    const deps = { store, connections: () => unstubbed<AcpConnections>("connections", {}), probeDir: "/nonexistent" };
    const { watch } = watching();
    expect((await cliHeadroom({ ...deps, cli: GROK_BUILD }, watch).targets()).map(({ key, provider, whole }) => [key, provider, whole])).toEqual([["a", "grok", true]]);
    expect(await cliHeadroom({ ...deps, cli: KIMI_CLI }, watch).targets()).toEqual([]);
});
