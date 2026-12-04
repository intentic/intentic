import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { waitFor } from "@intentic/testing/bun";
import { DBusConnection } from "./dbus.js";
import { isList, isText } from "./dbus-wire.js";

/* The client against a real dbus-daemon of its own: authentication, Hello, calls, error replies, signals, and what a
   connection does when the bus goes away, which is how a portal session ends at logout. */

const DAEMON = "/usr/bin/dbus-daemon";
const daemon = requires(existsSync(DAEMON), "dbus-daemon", { absentOnCi: "the CI image carries no D-Bus daemon" });

let dir = "";
let bus: ChildProcess | undefined;
let socket = "";

beforeEach(async () => {
    if (!daemon.runs) {
        return;
    }
    dir = await mkdtemp(join(tmpdir(), "dbus-test-"));
    socket = join(dir, "bus");
    bus = spawn(DAEMON, ["--session", `--address=unix:path=${socket}`, "--nofork", "--nopidfile"], { stdio: "ignore" });
    await waitFor(
        () => {
            if (!existsSync(socket)) {
                throw new Error(`dbus-daemon has not opened ${socket} yet`);
            }
        },
        { timeout: 5_000 },
    );
});

afterEach(async () => {
    bus?.kill();
    bus = undefined;
    if (dir !== "") {
        await rm(dir, { recursive: true, force: true });
    }
});

const DBUS = { destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", interface: "org.freedesktop.DBus" } as const;

test.skipIf(!daemon.runs)(daemon.title("connects, says Hello, and calls the bus"), async () => {
    const connection = await DBusConnection.open(socket);
    expect(connection.uniqueName).toMatch(/^:1\.\d+$/);
    const [names] = await connection.call({ ...DBUS, member: "ListNames" });
    expect(isList(names) && names.includes(connection.uniqueName)).toBe(true);
    connection.close();
});

test.skipIf(!daemon.runs)(daemon.title("an error reply rejects with the bus's own name for it"), async () => {
    const connection = await DBusConnection.open(socket);
    await expect(connection.call({ ...DBUS, member: "GetNameOwner", signature: "s", body: ["org.example.Nobody"] })).rejects.toMatchObject({
        errorName: "org.freedesktop.DBus.Error.NameHasNoOwner",
    });
    connection.close();
});

test.skipIf(!daemon.runs)(daemon.title("a subscribed signal arrives, and stops arriving once unsubscribed"), async () => {
    const watcher = await DBusConnection.open(socket);
    const seen: string[] = [];
    const stop = await watcher.subscribe({ interface: "org.freedesktop.DBus", member: "NameOwnerChanged" }, (body) => {
        const [name] = body;
        if (isText(name) && name.startsWith(":")) {
            seen.push(name);
        }
    });
    const other = await DBusConnection.open(socket);
    await waitFor(() => expect(seen).toContain(other.uniqueName), { timeout: 2_000 });
    stop();
    const count = seen.length;
    const third = await DBusConnection.open(socket);
    await watcher.call({ ...DBUS, member: "GetId" });
    expect(seen.length).toBe(count);
    for (const connection of [watcher, other, third]) {
        connection.close();
    }
});

test.skipIf(!daemon.runs)(daemon.title("the bus going away closes the connection and fails what was waiting"), async () => {
    const connection = await DBusConnection.open(socket);
    const closed: string[] = [];
    connection.onClose((why) => closed.push(why.message));
    bus?.kill("SIGKILL");
    await waitFor(() => expect(closed.length).toBeGreaterThan(0), { timeout: 2_000 });
    expect(connection.closed).toBe(true);
    await expect(connection.call({ ...DBUS, member: "GetId" })).rejects.toThrow();
});
