import { type FocusedField, pinFocusedField, typeSecretInto } from "@intentic/browser/in-page";
import { askConfirm } from "../../page/overlay.js";
import { store } from "../store.js";
import { callTool, installAgentPage, SANDBOX } from "../tool-calls.testing.js";

// The sandbox's `type_secret` aimed at this browser, as the extension's half of it runs: the field in focus is read,
// the ticket is presented at the sandbox's own door with the page's address, and the value that comes back on that
// answer goes into the field and nowhere else: not the tool's answer, not the activity list. The page is stood in for
// by which injected function ran with what; the page side itself is page/driver.test.ts.

const PAGE = "https://app.example/login";
// A second paired sandbox; its agent window is the same one here, so only which sandbox is asked differs.
const OTHER = "https://sandbox-2.example.dev";
const VALUE = "s3cret-value-never-shown";
const SCOPES = { read: "on", act: "on", screenshot: "off", cookies: "off", scripts: "off", confirm: "sensitive" } as const;

const NAMES = new Map<unknown, string>([
    [pinFocusedField, "focus"],
    [typeSecretInto, "type"],
    [askConfirm, "ask"],
]);
let injected: { name: string; args: readonly unknown[] }[];
let focused: FocusedField;
let confirmAnswer: boolean;
let url: string;
// Where the tab has gone by the time the sandbox hands the value over.
let movesTo: string | undefined;
// What the sandbox's door answers the ticket with.
let door: { readonly status: number; readonly body: unknown };
let posted: { url: string; headers: Record<string, string>; body: unknown }[];
const realFetch = globalThis.fetch;

beforeEach(async () => {
    injected = [];
    focused = { ok: true, field: "password", message: "" };
    confirmAnswer = false;
    url = PAGE;
    movesTo = undefined;
    door = { status: 200, body: { ok: true, value: VALUE } };
    posted = [];
    installAgentPage({
        tabs: () => [{ id: 7, url }],
        run: (func, args) => {
            const name = NAMES.get(func) ?? "banner";
            injected.push({ name, args });
            return name === "focus" ? focused : name === "ask" ? confirmAnswer : { ok: true, message: "typed" };
        },
    });
    await store.setAgentWindowId(OTHER, 1);
    globalThis.fetch = Object.assign(
        async (to: string | URL | Request, init?: RequestInit) => {
            posted.push({ url: String(to), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) });
            url = movesTo ?? url;
            return Response.json(door.body, { status: door.status });
        },
        { preconnect: realFetch.preconnect },
    );
    await store.addSandbox({ url: SANDBOX, token: "iwx_token" });
    await store.setScopes(SANDBOX, SCOPES);
    await store.setScopes(OTHER, SCOPES);
    await store.setMode("https://app.example/*", "act");
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

const typeTicket = async (ticket = "tkt_one", from = SANDBOX) => await callTool("type_ticket", { ticket }, from);
const ran = (name: string) => injected.filter((call) => call.name === name);

test("the ticket is presented with the page, and the value goes into the field held, never into the answer", async () => {
    const typed = await typeTicket();
    expect(typed.isError).toBe(false);
    expect(typed.structured).toEqual({ host: "app.example", field: "password" });
    expect(typed.text).toBe("Typed the secret into the focused password field on app.example.");

    // The door, on this browser's own token, told the ticket and where the value would go, and nothing else.
    expect(posted).toEqual([
        {
            url: `${SANDBOX}/system/webext/secret`,
            headers: { authorization: "Bearer iwx_token", "content-type": "application/json" },
            body: { ticket: "tkt_one", url: PAGE, field: "password" },
        },
    ]);
    // Into the field that was held, on the site it was held on.
    const [pin] = ran("focus")[0]?.args ?? [];
    expect(ran("type").map((call) => call.args)).toEqual([[pin, VALUE, "https://app.example"]]);

    // The value is in no answer and no record the agent or the person reads.
    expect(JSON.stringify(typed)).not.toContain(VALUE);
    const log = await store.log();
    expect(log[0]?.detail).toBe("Typed a stored secret into the field in focus");
    expect(log[0]?.ok).toBe(true);
    expect(JSON.stringify(log)).not.toContain(VALUE);
});

// With two sandboxes paired, a ticket is presented only to the one whose socket the call came over, on that one's own
// token: another sandbox never learns of it, and could not redeem it anyway.
test("a ticket is collected from the sandbox that sent it, on its own token, never from another paired one", async () => {
    await store.addSandbox({ url: OTHER, token: "iwx_other" });
    expect((await typeTicket("tkt_two", OTHER)).isError).toBe(false);
    expect(posted.map((each) => [each.url, each.headers["authorization"]])).toEqual([[`${OTHER}/system/webext/secret`, "Bearer iwx_other"]]);
    expect((await store.log())[0]?.sandbox).toBe(OTHER);
});

// A sandbox no longer paired holds no token here, so its socket's late call collects nothing.
test("a call from a sandbox that is not paired types nothing and asks nobody", async () => {
    const typed = await typeTicket("tkt_two", OTHER);
    expect(typed.isError).toBe(true);
    expect(typed.text).toContain("not paired with a sandbox");
    expect(posted).toEqual([]);
});

test("nothing in focus is refused before the sandbox is asked for anything", async () => {
    focused = { ok: false, field: "text", message: "No text field is focused on this page: click the field first, then type the secret again." };
    const typed = await typeTicket();
    expect(typed.isError).toBe(true);
    expect(typed.text).toBe("No text field is focused on this page: click the field first, then type the secret again.");
    expect(posted).toEqual([]);
    expect(ran("type")).toEqual([]);
});

test("a site allowed for reading only is refused like any other action, before the sandbox is asked", async () => {
    await store.setMode("https://app.example/*", "read");
    const typed = await typeTicket();
    expect(typed.isError).toBe(true);
    expect(typed.text).toContain("app.example is allowed for reading only");
    expect(injected).toEqual([]);
    expect(posted).toEqual([]);
});

test("the sandbox's refusal is the tool's, word for word, and nothing is typed", async () => {
    door = { status: 403, body: { ok: false, message: "GRAFANA_ADMIN_PASSWORD may only be typed on grafana.example.com." } };
    const typed = await typeTicket();
    expect(typed.isError).toBe(true);
    expect(typed.text).toBe("GRAFANA_ADMIN_PASSWORD may only be typed on grafana.example.com.");
    expect(ran("type")).toEqual([]);
    expect((await store.log())[0]?.note).toBe("refused: GRAFANA_ADMIN_PASSWORD may only be typed on grafana.example.com.");
});

test("an answer from the sandbox this browser cannot read types nothing", async () => {
    door = { status: 502, body: "<html>bad gateway</html>" };
    const typed = await typeTicket();
    expect(typed.text).toBe("The sandbox did not hand the secret over (502), so nothing was typed.");
    expect(ran("type")).toEqual([]);
});

test("a person whose switches ask before every action is asked first, and a no reaches nobody", async () => {
    await store.setScopes(SANDBOX, { ...SCOPES, confirm: "always" });
    const typed = await typeTicket();
    expect(typed.isError).toBe(true);
    expect(typed.text).toContain("said no (or did not answer) to typing a secret into this password field");
    expect(ran("ask").map((call) => call.args.slice(0, 2))).toEqual([["Your agent wants to type a stored secret into this password field. Allow it?", 45_000]]);
    // The question carries its id, which the popup answers it by (asking.ts).
    expect(String(ran("ask")[0]?.args[2]).length).toBeGreaterThan(8);
    expect(posted).toEqual([]);

    // Their yes lets it through.
    confirmAnswer = true;
    expect((await typeTicket()).isError).toBe(false);
    expect(posted).toHaveLength(1);
});

test("a tab that moved to another site while the secret was released gets nothing", async () => {
    movesTo = "https://elsewhere.example/";
    await store.setMode("https://elsewhere.example/*", "act");
    const typed = await typeTicket();
    expect(typed.isError).toBe(true);
    expect(typed.text).toBe("The page moved to another site while the secret was being released, so nothing was typed.");
    expect(ran("type")).toEqual([]);
});
