import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { stubMediaQueries } from "../mediaQueries.testing";

stubMediaQueries();
const { createApp } = await import("vue");
const { installI18n } = await import("@intentic/ui/i18n");
const { registerDesktopCatalog } = await import("../i18n");
const { IconStub } = await import("@intentic/ui/testing");
const { ssh, sshRefused } = await import("../device/intenticOs/ssh");
const { default: SshAccess } = await import("./SshAccess.vue");

const KEY = { key: "ssh-ed25519 AAAA somebody@github", fingerprint: "SHA256:one", name: "somebody@github" };
const OTHER = { key: "ssh-ed25519 BBBB somebody@github", fingerprint: "SHA256:two", name: "somebody@github" };
const shown = ({ fingerprint, name }: typeof KEY) => ({ fingerprint, name });
const off = {
    on: false,
    listening: false,
    home: true,
    fingerprint: "",
    keys: [] as unknown[],
    addresses: ["192.168.1.7"],
    sessions: [] as unknown[],
    refused: "",
};
const on = { ...off, on: true, listening: true, fingerprint: "SHA256:this-pc", keys: [shown(KEY)] };
const session = { id: "00aa", address: "192.168.1.9", name: "laptop", fingerprint: "SHA256:one", since: 1_798_806_605 };

let state: Record<string, unknown> = off;
let answer: (asked: { verb: string }) => unknown = () => state;
const asked: unknown[] = [];

beforeAll(registerDesktopCatalog);
beforeEach(() => {
    asked.length = 0;
    state = off;
    answer = () => state;
    ssh.value = undefined;
    sshRefused.value = undefined;
    mockIPC((command, data) => {
        if (command !== "os_ssh") {
            return;
        }
        const one = (data as { asked: { verb: string } }).asked;
        if (one.verb === "status") {
            return state;
        }
        asked.push(one);
        return answer(one);
    });
});

let app: ReturnType<typeof createApp>;
afterEach(() => {
    app.unmount();
    document.body.replaceChildren();
    clearMocks();
});
const mount = () => {
    const target = document.createElement("div");
    document.body.append(target);
    app = createApp(SshAccess);
    app.component("Icon", IconStub);
    app.directive("tooltip", {});
    installI18n(app);
    app.mount(target);
    return target;
};
const button = (label: string) =>
    [...document.querySelectorAll("button")].find((one) => (one.textContent?.trim() || one.getAttribute("aria-label")) === label && !one.disabled);
const click = async (label: string) => {
    await waitFor(() => expect(button(label)?.disabled).toBe(false));
    button(label)?.click();
};
const type = async (text: string) => {
    await waitFor(() => expect(document.querySelector("input[type=text]")).not.toBeNull());
    const field = document.querySelector<HTMLInputElement>("input[type=text]")!;
    field.value = text;
    field.dispatchEvent(new Event("input"));
};

it("shows an account's keys before any is taken, and turns on with the picked ones", async () => {
    const target = mount();
    await waitFor(() => expect(target.textContent).toContain("Off"));
    await click("Set up");
    await type("somebody");
    answer = ({ verb }) => (verb === "keys" ? { keys: [KEY, OTHER] } : on);
    await click("Find keys");
    await waitFor(() => expect(target.textContent).toContain("SHA256:two"));
    expect(asked).toEqual([{ verb: "keys", account: "somebody" }]);
    document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1]?.click();
    await click("Allow");
    await waitFor(() => expect(target.textContent).toContain("SHA256:this-pc"));
    expect(asked[1]).toEqual({ verb: "on", keys: [KEY.key] });
    expect(target.textContent).toContain("ssh intentic@192.168.1.7");
});

it("says why nothing changed, and sends a private key nowhere", async () => {
    const target = mount();
    await click("Set up");
    await type("-----BEGIN OPENSSH PRIVATE KEY----- abc");
    await click("Allow");
    await waitFor(() => expect(target.textContent).toContain("That is a private key"));
    expect(asked).toEqual([]);
    await type("ssh-ed25519 AAAA me");
    answer = () => ({ ...off, refused: "unanswered" });
    await click("Allow");
    await waitFor(() => expect(target.textContent).toContain("Nobody said yes"));
    expect(target.textContent).toContain("Off");
});

it("shows who is signed in and signs them out", async () => {
    state = on;
    const target = mount();
    await waitFor(() => expect(target.textContent).toContain("This PC's fingerprint"));
    expect(target.textContent).not.toContain("1 signed in");
    // They came while the window was behind another.
    state = { ...on, sessions: [session] };
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(target.textContent).toContain("1 signed in"));
    expect(target.textContent).toContain("laptop");
    expect(target.textContent).toContain("192.168.1.9");
    answer = () => on;
    await click("Sign out");
    await waitFor(() => expect(target.textContent).not.toContain("192.168.1.9"));
    await click("Anywhere");
    await click("Remove");
    await waitFor(() => expect(asked.length).toBe(3));
    expect(asked).toEqual([
        { verb: "end", id: "00aa" },
        { verb: "from", home: false },
        { verb: "remove", fingerprint: "SHA256:one" },
    ]);
});
