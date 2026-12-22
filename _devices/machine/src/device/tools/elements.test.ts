import { ScopeError } from "../policy.js";
import { createIndicator } from "../indicator.js";
import { type FakeDesktop, fakeDesktop, fakeElement, fakeIndicatorDeps, grantWith, saidBy } from "../device-testing.js";
import { deviceScreen } from "./device.js";

/* A window's controls as the agent reads and operates them: which earn a line, what a ref is good for and for how
   long, and that acting without the pointer is held to the same switches as acting with it. */

// The two element tools over one record of refs, each answering with what it said. An action's confirming screenshot is
// left out by a grant that may act and not see.
const elementsOf = (fake: FakeDesktop) => {
    const indicator = createIndicator(fakeIndicatorDeps().deps);
    const tools = deviceScreen(() => fake.desktop, () => indicator);
    return {
        list: async (query: Parameters<typeof tools.ui_elements.run>[0], scopes = grantWith("agent")) => saidBy(await tools.ui_elements.run(query, scopes)),
        act: async (call: Parameters<typeof tools.ui_act.run>[0], scopes = grantWith("agent", { screen: "off" })) => saidBy(await tools.ui_act.run(call, scopes)),
    };
};

const refOf = (listing: string, name: string): string => {
    const ref = new RegExp(`^([a-z]{2}\\d+) .*"${name}"`, "m").exec(listing)?.[1];
    if (ref === undefined) {
        throw new Error(`no ref for ${name} in:\n${listing}`);
    }
    return ref;
};

test("a listing shows what a person could operate, by name, and leaves layout out", async () => {
    const fake = fakeDesktop();
    fake.elements = [
        fakeElement({ id: "1", role: "pane", name: "", actions: [] }),
        fakeElement({ id: "2", role: "button", name: "Save", bounds: { x: 1920, y: 0, width: 80, height: 30 } }),
        fakeElement({ id: "3", role: "edit", name: "", value: "draft", actions: ["set_value", "focus"] }),
        fakeElement({ id: "4", role: "text", name: "Total: 42", actions: [] }),
        fakeElement({ id: "5", role: "check box", name: "Wrap", value: "Off", actions: ["toggle"], enabled: false }),
    ];
    const { list } = elementsOf(fake);
    const listing = await list({});
    expect(listing).toMatch(/^Window \[1\] "Untitled" \(app\): 3 controls\./);
    expect(listing).toContain('button "Save"');
    expect(listing).toContain('edit "" = "draft"');
    expect(listing).toContain('check box "Wrap" = "Off"');
    expect(listing).toContain("(disabled)");
    expect(listing).not.toContain("Total: 42");
    // Placed in the pixels of a whole-desktop screenshot, which the fake's 3840-wide desktop is shown at 1456.
    expect(listing).toMatch(/"Save" at 728,0 /);
    // A query reaches labels too, which is how a value on screen is found by what it says.
    expect(await list({ query: "total" })).toContain('text "Total: 42"');
    await expect(list({}, grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
});

test("acting on an element goes through its own action, and only one it offers", async () => {
    const fake = fakeDesktop();
    fake.elements = [fakeElement({ id: "2", role: "button", name: "Save" }), fakeElement({ id: "3", role: "edit", name: "Name", actions: ["set_value"] })];
    const { list, act } = elementsOf(fake);
    const listing = await list({ window: "77" });
    const [save, name] = [refOf(listing, "Save"), refOf(listing, "Name")];
    expect(await act({ element: save, action: "invoke" })).toMatch(/^Pressed the button "Save"/);
    expect(await act({ element: name, action: "set_value", value: "hunter2" })).toMatch(new RegExp(`^Set the edit "Name" to 7 characters \\(${name}\\)\\.`));
    expect(fake.calls).toEqual(["invoke 77/2", "set_value 77/3 hunter2"]);
    await expect(act({ element: save, action: "toggle" })).rejects.toThrow(/does not offer toggle; it offers invoke, focus/);
    await expect(act({ element: name, action: "set_value" })).rejects.toThrow(/"value"/);
});

test("refs hold until the next listing, and acting needs the control switch and, for a command, the destructive one", async () => {
    const fake = fakeDesktop();
    fake.elements = [fakeElement({ id: "3", role: "edit", name: "Terminal input", actions: ["set_value"] })];
    const { list, act } = elementsOf(fake);
    const old = refOf(await list({}), "Terminal input");
    await expect(act({ element: old, action: "set_value", value: "x" }, grantWith("agent", { control: "off" }))).rejects.toThrow(ScopeError);
    await expect(act({ element: old, action: "set_value", value: "rm -rf ~\n" }, grantWith("agent", { destructive: "off", programs: "off" }))).rejects.toThrow(
        /Run destructive commands/,
    );
    await list({});
    await expect(act({ element: old, action: "set_value", value: "x" })).rejects.toThrow(/older list of elements/);
    expect(fake.calls).toEqual([]);
});
