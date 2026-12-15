import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type DBusScalar, type DBusValue, isDict, type Message, MessageType, Variant } from "./dbus-wire.js";
import type { MethodCall, SignalMatch } from "./dbus.js";
import { portalScreenshot, type RequestBus } from "./screenshot-portal.js";

/* The Screenshot portal as a capture: what is asked, and each way the portal can answer, against a stand-in bus that
   answers the request's Response signal as the portal does. */

type Respond = (call: MethodCall) => { code: number; results?: Map<DBusScalar, DBusValue> } | Error | "silent";

// The value of one option of the Screenshot call, as the portal reads it.
const option = (call: MethodCall | undefined, name: string): Variant | undefined => {
    const options = call?.body?.[1];
    const held = isDict(options) ? options.get(name) : undefined;
    return held instanceof Variant ? held : undefined;
};

interface StandIn {
    readonly bus: RequestBus;
    readonly calls: MethodCall[];
    readonly closed: string[];
}

const standIn = (respond: Respond): StandIn => {
    const calls: MethodCall[] = [];
    const closed: string[] = [];
    const listeners = new Map<string, (body: readonly DBusValue[]) => void>();
    const bus: RequestBus = {
        uniqueName: ":1.42",
        ended: new Promise<Error>(() => undefined),
        subscribe: async (match: SignalMatch, handler) => {
            const signal: Message = { type: MessageType.signal, flags: 0, serial: 1, path: match.path, interface: match.interface, member: match.member, signature: "ua{sv}", body: [] };
            listeners.set(match.path ?? "", (body) => handler(body, signal));
            return () => listeners.delete(match.path ?? "");
        },
        call: async (call) => {
            calls.push(call);
            const answer = respond(call);
            if (answer instanceof Error) {
                throw answer;
            }
            const handle = `/org/freedesktop/portal/desktop/request/1_42/${String(option(call, "handle_token")?.value)}`;
            if (answer !== "silent") {
                setTimeout(() => listeners.get(handle)?.([answer.code, answer.results ?? new Map()]), 1);
            }
            return [handle];
        },
        notify: (call) => void closed.push(`${call.interface}.${call.member} ${call.path}`),
    };
    return { bus, calls, closed };
};

let dir = "";

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "screenshot-portal-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("asks without the dialog, reads the file the portal names, and deletes it", async () => {
    const file = join(dir, "Screenshot from 2026-12-15 10-00-00.png");
    await writeFile(file, Buffer.from("the picture"));
    const { bus, calls } = standIn(() => ({ code: 0, results: new Map([["uri", pathToFileURL(file).href]]) }));
    expect((await portalScreenshot(bus)).toString()).toBe("the picture");
    expect(existsSync(file)).toBe(false);
    const [call] = calls;
    expect(call).toMatchObject({ interface: "org.freedesktop.portal.Screenshot", member: "Screenshot", signature: "sa{sv}" });
    expect(option(call, "interactive")).toEqual(new Variant("b", false));
});

test("a refusal says what the person answered and how it is undone", async () => {
    const { bus } = standIn(() => ({ code: 2 }));
    await expect(portalScreenshot(bus)).rejects.toThrow(/Allow Applications to Take Screenshots\?.*PermissionStore\.Delete screenshot screenshot/);
});

test("a cancel is said as one", async () => {
    const { bus } = standIn(() => ({ code: 1 }));
    await expect(portalScreenshot(bus)).rejects.toThrow(/cancelled/);
});

test("an answer without a file is refused", async () => {
    const { bus } = standIn(() => ({ code: 0, results: new Map([["uri", "https://example.invalid/x.png"]]) }));
    await expect(portalScreenshot(bus)).rejects.toThrow(/without a file/);
});

test("a desktop with no Screenshot portal says so", async () => {
    const { bus } = standIn(() => new Error("No such interface “org.freedesktop.portal.Screenshot”"));
    await expect(portalScreenshot(bus)).rejects.toThrow(/has no Screenshot portal/);
});

// Last: the hold-back it starts lasts a minute, for every later call in this process.
test("a question nobody answers is taken down, and the portal is not asked again for a while", async () => {
    const { bus, calls, closed } = standIn(() => "silent");
    await expect(portalScreenshot(bus, 20)).rejects.toThrow(/nobody answered/);
    expect(closed).toEqual([expect.stringMatching(/^org\.freedesktop\.portal\.Request\.Close \/org\/freedesktop\/portal\/desktop\/request\//)]);
    await expect(portalScreenshot(bus, 20)).rejects.toThrow(/nobody answered/);
    expect(calls).toHaveLength(1);
});
