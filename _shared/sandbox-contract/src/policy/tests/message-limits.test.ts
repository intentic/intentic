import { extensionGatewayUrlFile } from "../../state/workspace-state.js";
import { MESSAGE_LIMITS, messageLimitOf } from "../message-limits.js";

test("a platform's limit is found whatever case the post spelled it in, and never on the object prototype", () => {
    expect(messageLimitOf("Discord")).toBe(MESSAGE_LIMITS.discord);
    for (const name of ["myspace", "constructor", "toString"]) {
        expect(messageLimitOf(name)).toBeUndefined();
    }
});

test("a gateway's control address stays in its own folder whatever its provider is called", () => {
    expect(extensionGatewayUrlFile("../x")).toBe(".intentic/local/runtime/gateways/.._x.url");
});
