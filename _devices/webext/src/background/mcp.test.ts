import { PEER_TOOLS } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { projectedOutsideSubset } from "@intentic/sandbox-contract/protocol/tool-schemas/served-tools";
import { describeCall } from "./activity.js";
import { installBrowser } from "./browser-testing.js";
import { handleMcpMessage } from "./mcp.js";
import { DEFAULT_SETTINGS, store } from "./store.js";
import { type AgentTab, callTool, installAgentPage, SANDBOX } from "./tool-calls.testing.js";

// The checkpoint every page tool goes through: a call for an unsanctioned site must come back as a readable refusal
// naming the site and what to do about it, not an exception, crossing mcp → tab-access → policy → audit.

const GITHUB = "https://github.com/*";

const install = (tab: Omit<AgentTab, "id"> = { url: "https://github.com/x" }, held: string[] = [GITHUB]): void => {
    installAgentPage({ tabs: () => [{ id: 7, ...tab }], held: () => held });
    Object.assign(globalThis, { navigator: { userAgent: "Mozilla/5.0 Chrome/141.0.0.0 Windows" } });
};

const refusal = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const result = await callTool(name, args);
    expect(result.isError).toBe(true);
    return result.text;
};

beforeEach(() => {
    install();
});

// The daemon judges each call by its own catalogue, and a turn on a local model is listed these tools in the JSON Schema
// llama.cpp reads: one it could not hold would lose its parameters' names and types to the model.
test("the tools listed are the ones the daemon knows, each in a schema every model can read", async () => {
    // SAFETY: a tools/list answer from this server, which lists every tool with its JSON Schema.
    const { result } = (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, SANDBOX)) as {
        result: { tools: { name: string; inputSchema: { type?: string } }[] };
    };
    expect(result.tools.map((tool) => tool.name).toSorted()).toEqual(Object.keys(PEER_TOOLS.webext).toSorted());
    expect(result.tools.filter((tool) => tool.inputSchema.type !== "object")).toEqual([]);
    expect(projectedOutsideSubset(result.tools)).toEqual([]);
});

// Chrome holding every site, for Passwords, is not the agent being allowed on them.
test("a site the person did not give the agent refuses by name, says how to ask, and is on their record", async () => {
    install({ url: "https://private.example/inbox" }, ["https://*/*", "http://*/*", "https://private.example/*"]);
    const text = await refusal("snapshot");
    expect(text).toContain("private.example");
    expect(text).toContain("ask_access");
    expect((await store.log())[0]).toMatchObject({ tool: "snapshot", ok: false, note: expect.stringContaining("refused") });
});

// The popup comes to the person for a new request, since the agent is blocked on it; a repeat of the same request
// is a reminder the badge already gives, and the person can turn the whole thing off.
test("asking for a site opens the popup once per new request, unless the person turned that off", async () => {
    const browser = installBrowser();
    const popups = () => browser.calls.filter(([api]) => api === "popup").length;
    await callTool("ask_access", { origin: "github.com", reason: "To read the alert." });
    await callTool("ask_access", { origin: "github.com", reason: "Still need it." });
    expect(popups()).toBe(1);
    expect((await store.pending()).map((request) => request.origin)).toEqual([GITHUB]);

    await store.setSettings({ ...DEFAULT_SETTINGS, openOnAsk: false });
    await callTool("ask_access", { origin: "gitlab.com", reason: "To read the pipeline." });
    expect(popups()).toBe(1);
    expect((await store.pending()).map((request) => request.origin)).toEqual(["https://gitlab.com/*"]);
});

test("a site the person declined is refused as a decision, and asking again is refused too", async () => {
    await store.decline(GITHUB, Date.now());
    expect(await refusal("snapshot")).toContain("declined access to github.com");
    expect(await refusal("ask_access", { origin: "github.com", reason: "Please." })).toContain("Do not ask again");
    expect(await store.pending()).toEqual([]);
});

// The extension holds the sandbox's own origin to reach it, and policy.ts refuses it as a target: listing it as a
// site to work on told the agent something false and offered the person a "remove" that cut the connection.
test("describe tells the agent which sites it may work on, and the sandbox's own is not one", async () => {
    install(undefined, [GITHUB, `${SANDBOX}/*`]);
    await store.setMode(GITHUB, "read");
    await store.addSandbox({ url: SANDBOX, token: "t" });
    const { text } = await callTool("describe");
    expect(text).toContain("github.com — read only");
    expect(text).toContain("Chrome 141 on Windows");
    expect(text).not.toContain("sandbox-1.example.dev");
});

test("a notification is not answered, and a malformed message does not throw", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, SANDBOX)).toBeUndefined();
    expect(await handleMcpMessage("not a message", SANDBOX)).toMatchObject({ error: { code: -32600 } });
});

// These two have a switch of their own, which the page-permission check does not imply.
test.each([
    ["screenshot", {}, "Take screenshots"],
    ["connect_site", { account: "gh" }, "Hand sessions to the sandbox"],
])("%s refuses while its switch is off, even on a site that is allowed", async (tool, args, control) => {
    await store.setMode(GITHUB, "act");
    await store.setScopes(SANDBOX, { read: "on", act: "on", screenshot: "off", cookies: "off", scripts: "off", confirm: "sensitive" });
    expect(await refusal(tool, args)).toContain(control);
});

// A stored grant this build cannot parse still holds the owner's choices, and the defaults turn reading and acting on:
// read as the defaults, a switch the owner turned off would come back on.
test("a stored grant that no longer parses refuses every switch rather than falling back to the defaults", async () => {
    await store.setMode(GITHUB, "read");
    await chrome.storage.local.set({ [`scopes:${SANDBOX}`]: { read: "off", act: "off", screenshot: "off", cookies: "off", scripts: "off", confirm: "sometimes" } });
    expect(await store.scopes(SANDBOX)).toEqual({ read: "off", act: "off", screenshot: "off", cookies: "off", scripts: "off", confirm: "always" });
    expect(await refusal("snapshot")).toContain(`"Read the page" is switched off`);
});

test("a stored pause that is not a boolean holds as paused, and nothing stored is running", async () => {
    await store.setMode(GITHUB, "read");
    expect(await store.paused()).toBe(false);
    await chrome.storage.local.set({ paused: "yes" });
    expect(await refusal("snapshot")).toContain("This browser is paused");
});

// The popup's `activeTab` hands Chrome's URL for the tab in front to this extension until that tab navigates, so a
// listing that trusted Chrome's redaction would name a site the person never allowed.
test("a tab on a site nobody allowed is listed without its address, even when Chrome reveals it", async () => {
    install({ url: "https://bank.example/accounts", title: "Your accounts" }, []);
    const { text } = await callTool("tabs");
    expect(text).not.toContain("bank.example");
    expect(text).not.toContain("Your accounts");
});

// The activity list keeps a sentence per call, never what was typed, signed or handed over.
test("the activity list holds no typed text, ticket, signed address or script code", async () => {
    await callTool("fill", { ref: "e9", text: "hunter2 is my password", submit: true });
    expect((await store.log())[0]?.detail).toBe("Typed 22 characters into e9 and submitted");
    expect(JSON.stringify(await store.log())).not.toContain("hunter2");

    expect(describeCall("save_media", { url: "https://chatgpt.com/estuary/content?id=1&sig=abc" })).toBe("Saved chatgpt.com/estuary/content into its sandbox");
    expect(describeCall("upload_file", { ref: "e3", path: "/shelf/frame.png", ticket: "tkt-secret" })).not.toContain("tkt-secret");
    expect(describeCall("chatgpt_send", { prompt: "Hi.", files: ["/shelf/a.pdf"], tickets: ["tkt-secret"] })).not.toContain("tkt-secret");
    const source = "// ==UserScript==\n// @name PR sizes\n// ==/UserScript==\nsecretly();";
    expect(describeCall("script_install", { source })).toBe("Asked to install “PR sizes”");
});
