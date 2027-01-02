import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { sealAnswer } from "../peers/seal-answer.js";
import { ownPhoneReach, phoneTypingRefusal, typedOnPhone } from "./phone-peer.js";

/* What the sandbox decides about a phone's calls before and after they cross: the seal, and the typing check. */

const seal = sealAnswer("phone", "phone");

const answer = (text: string) => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });

test("the app's own voice passes unsealed, and every tool not on that list is sealed, a new one included", () => {
    expect(seal("pixel", "describe", answer("Google Pixel 8"))).toEqual(answer("Google Pixel 8"));
    expect(seal("pixel", "ask_access", answer("Asked on the phone"))).toEqual(answer("Asked on the phone"));
    for (const tool of ["ui_elements", "ui_act", "apps", "read_file", "screenshot", "a_tool_from_a_newer_app"]) {
        expect(seal("pixel", tool, answer("from the screen"))).not.toEqual(answer("from the screen"));
    }
});

const call = (name: string, args: Record<string, unknown>) => ({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });

test("the text a call would type is read off ui_act's type and set_text, and off the clipboard", () => {
    expect(typedOnPhone(call("ui_act", { ref: "e3", action: "type", text: "rm -rf ~" }))).toBe("rm -rf ~");
    expect(typedOnPhone(call("ui_act", { ref: "e3", action: "set_text", text: "hello" }))).toBe("hello");
    // A call may fill several fields, each a line of its own.
    expect(typedOnPhone(call("ui_act", { ref: "e4", action: "tap", next: [{ ref: "e3", action: "set_text", text: "hello" }, { action: "set_text", text: "rm -rf ~" }] }))).toBe("hello\nrm -rf ~");
    expect(typedOnPhone(call("clipboard", { text: "copied" }))).toBe("copied");
    expect(typedOnPhone(call("ui_act", { ref: "e3", action: "tap" }))).toBeUndefined();
    expect(typedOnPhone(call("ui_act", { ref: "e3", action: "type", text: "   " }))).toBeUndefined();
    expect(typedOnPhone({ jsonrpc: "2.0", id: 4, method: "tools/list" })).toBeUndefined();
    // A call that asks for no answer types all the same.
    expect(typedOnPhone({ jsonrpc: "2.0", method: "tools/call", params: { name: "ui_act", arguments: { action: "type", text: "rm -rf ~" } } })).toBe("rm -rf ~");
});

test("a destructive command typed into the phone is refused while its switch is off, naming the switch and how to ask", () => {
    const refusal = phoneTypingRefusal("pixel", "rm -rf ~/", { destructive: "off" });
    expect(refusal).toContain(`"Destructive actions" switch is off`);
    expect(refusal).toContain("capabilities request pixel --set destructive=on");
    expect(phoneTypingRefusal("pixel", "rm -rf ~/", { destructive: "on" })).toBeUndefined();
});

test("ordinary text passes at no cost, and a phone with no card readable still gets the strict reading", () => {
    expect(phoneTypingRefusal("pixel", "On my way, see you at 7", { destructive: "off" })).toBeUndefined();
    expect(phoneTypingRefusal("pixel", "rm -rf ~/", undefined)).toContain(`"Destructive actions" switch is off`);
});

const phoneCard = (id: string): Capability => ({ id, kind: "phone", config: { platform: "android" } }) as unknown as Capability;

test("a turn is told which phones publish tools, by what they are, and which were added but never paired", async () => {
    const hub = {
        online: (id: string) => id === "pixel",
        knownTools: (id: string) => (id === "work" ? { tools: [{ name: "screenshot" }] } : undefined),
        state: (id: string) => (id === "pixel" ? { online: true, facts: { device: "Google Pixel 8" } } : { online: false }),
    };
    const reach = await ownPhoneReach({ phoneHub: hub as never }, [
        phoneCard("pixel"),
        phoneCard("work"),
        phoneCard("new"),
        { id: "laptop", kind: "device", config: {} } as never,
    ]);
    expect(reach).toEqual({ phones: [{ id: "pixel", what: "Google Pixel 8" }, { id: "work" }], unlisted: ["new"] });
    expect(await ownPhoneReach({ phoneHub: hub as never }, [])).toBeUndefined();
});
