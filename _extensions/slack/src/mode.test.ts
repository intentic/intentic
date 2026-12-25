import { type SlackInboundConfig, type SlackMode, slackModeOf } from "./mode.js";

const app = { appToken: "xapp-1" };
const secret = { signingSecret: "a1b2" };

// What a hosted sandbox does with a card, and what any other does.
test.each<[SlackInboundConfig, SlackMode | undefined, SlackMode | undefined]>([
    [secret, "http", "http"],
    [{ ...app, ...secret }, "http", "socket"],
    [{ ...app, signingSecret: "" }, "socket", "socket"],
    [{ appToken: "", signingSecret: "" }, undefined, undefined],
])("%p is %p hosted, %p elsewhere", (config, hosted, elsewhere) => {
    expect([slackModeOf(config, true), slackModeOf(config, false)]).toEqual([hosted, elsewhere]);
});
