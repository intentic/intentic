import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { DeclaredListener } from "../automations/fire/wake-source.js";
import { account, repository } from "./blocks-slice.testing.js";
import { messageInput, messageLine, messageParameters, otherInput, withoutInputs } from "./inputs.js";

const SLACK: DeclaredListener = { label: "Slack", strangers: undefined, vouchesSender: true };

const message = (over: Partial<ListenerMessage> = {}): ListenerMessage => ({
    provider: "slack",
    type: "message",
    id: "m1",
    channelId: "C1",
    author: { id: "U1", name: "ada" },
    content: "hello",
    timestamp: "2026-12-24T09:00:00.000Z",
    ...over,
});

describe("what a message came in as", () => {
    test("is what its source says, even when it says nothing", () => {
        expect(messageParameters(message({ parameters: [account(7)] }), SLACK)).toEqual([account(7)]);
        expect(messageParameters(message({ parameters: [] }), SLACK)).toEqual([]);
    });

    test("else its author where the listener's service vouches for one, in its channel", () => {
        expect(messageParameters(message(), SLACK)).toEqual([
            { name: "slack.sender", value: "U1", what: "Slack sender", shown: "ada", size: "one" },
            { name: "slack.channel", value: "C1", what: "Slack channel", size: "place" },
        ]);
    });

    test("and nothing where nobody vouches for the name on it", () => {
        expect(messageParameters(message(), { ...SLACK, vouchesSender: false })).toEqual([]);
        expect(messageParameters(message(), undefined)).toEqual([]);
        expect(messageParameters(message({ author: { id: "", name: "somebody" } }), SLACK)).toEqual([]);
    });
});

test("whoever wrote before in the channel is among its others, this sandbox's own words excepted", () => {
    const said = (id: string, self?: true) => ({ author: { id, name: id }, content: "x", timestamp: "2026-12-24T08:00:00.000Z", ...(self === undefined ? {} : { self }) });
    expect(messageInput(message({ history: [said("U2"), said("BOT", true), said("U2")] }), "ada: hello", SLACK, 1).others?.map(({ value }) => value)).toEqual(["U2"]);
});

test("an id its sender chose cannot stand for what somebody else sent under it", () => {
    const from = (id: number) => messageInput(message({ provider: "imap", id: "<chosen@mail>", parameters: [account(id)] }), "t", undefined, 1).id;
    expect(from(1)).not.toBe(from(2));
    expect(from(1)).toBe(from(1));
});

test("an agent reads the message without what the daemon compares", () => {
    const line = messageLine(message({ parameters: [account(7)], others: [account(8)], item: { id: "web:issue:1" }, channelAliases: ["general"] }));
    expect(JSON.parse(line)).toEqual({ provider: "slack", type: "message", id: "m1", channelId: "C1", author: { id: "U1", name: "ada" }, content: "hello", timestamp: "2026-12-24T09:00:00.000Z" });
});

test("a batch loses the stopped inputs' lines and keeps the rest as they were", () => {
    const [first, second] = [message(), message({ id: "m2", content: "two" })];
    const stopped = messageInput(first, "t", SLACK, 1).id;
    const { payload, taken } = withoutInputs([messageLine(first), messageLine(second), "not json"].join("\n"), new Set([stopped]));
    expect(payload).toBe([messageLine(second), "not json"].join("\n"));
    expect(taken.get(stopped)).toMatchObject({ id: "m1", content: "hello" });
});

test("a problem or a call is recorded once per value it says, under its own source", () => {
    const input = otherInput({ id: "web:issue:1", at: 1, source: "forge-fix", title: "T", parameters: [account(7), account(7), repository] });
    expect(input.parameters).toEqual([account(7), repository]);
    expect(input.id).toMatch(/^forge-fix:web:issue:1:[0-9a-f]{8}$/u);
});
