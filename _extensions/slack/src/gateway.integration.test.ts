import { type GatewayRun, runGateway } from "@intentic/connector-runtime/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { type FakeSlack, fakeSlack, refusal } from "./testing.js";

// The gateway's own process against a Slack served here: what the owner's card shows while Slack comes and goes.

const ENTRY = new URL("./gateway.ts", import.meta.url);
const REVOKED = "Slack rejected the appToken (token_revoked): paste a fresh xapp- token on the Slack capability";

let slack: FakeSlack;
let gateway: GatewayRun | undefined;
beforeEach(() => {
    slack = fakeSlack();
});
afterEach(async () => {
    await gateway?.stop();
    await slack.stop();
});

const card = (appToken: string) => ({ botToken: "xoxb-1", appToken });
const started = async (): Promise<GatewayRun> =>
    (gateway = await runGateway({ provider: "slack", entry: ENTRY, config: card("xapp-first"), redirects: slack.redirects }));

test("the card follows the socket: dropped, back, refused for good, and back with a token of the owner's", async () => {
    const { phases, failures, reconcile, save } = await started();
    await waitFor(() => expect(phases).toEqual(["ready"]), SETTLES);

    slack.sockets[0]?.close();
    await waitFor(() => expect(phases).toEqual(["ready", "connecting", "ready"]), SETTLES);
    expect(failures).toEqual([]);

    slack.answers = (token) => (token === "xapp-first" ? refusal("token_revoked") : undefined);
    slack.sockets[1]?.close();
    await waitFor(() => expect(phases.slice(-2)).toEqual(["connecting", "disconnected"]), SETTLES);
    expect(failures).toEqual([REVOKED]);
    // The start, the reconnect and the refusal; the backoff asks nothing more.
    expect(slack.asked()).toBe(3);
    await reconcile();
    expect(slack.asked()).toBe(3);

    await save(card("xapp-second"));
    await waitFor(() => expect(phases.at(-1)).toBe("ready"), SETTLES);
});

test("a token that is dead at the start is said on the card, and does not hold the gateway up", async () => {
    slack.answers = () => refusal("token_revoked");
    const { phases, failures } = await started();
    await waitFor(() => expect(phases).toEqual(["disconnected"]), SETTLES);
    expect(failures).toEqual([REVOKED]);
});
