import type { AgentOrigin } from "@intentic/sandbox-contract/schemas/agent";
import { needChannelOf, needChannelText } from "./need-channel.js";

// What a channel conversation hears when its agent asks a person for something, and which conversations hear it.

test("a channel a person started the conversation from hears it; a stranger's source and a conversation with no channel do not", () => {
    const slack: AgentOrigin = { automationId: "slack-listener", provider: "slack", channelId: "C0123" };
    expect(needChannelOf(slack, undefined)).toEqual(slack);
    // A visitor is a stranger, by what its source declares: nothing a need asks for is theirs to give.
    expect(needChannelOf({ automationId: "site-chat", provider: "webchat", channelId: "visitor-1" }, "visitor")).toBeUndefined();
    expect(needChannelOf({ automationId: "intake", provider: "issues", channelId: "https://shop.example" }, "report")).toBeUndefined();
    expect(needChannelOf({ automationId: "slack-listener", provider: "slack" }, undefined)).toBeUndefined();
    expect(needChannelOf(undefined, undefined)).toBeUndefined();
});

test("a secret's ask warns against pasting it into the channel", () => {
    expect(needChannelText({ title: "The STRIPE_SECRET_KEY secret", subject: { kind: "secret", name: "STRIPE_SECRET_KEY" } })).toContain("Please do not paste it here");
});
