import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CopyKind } from "../kind.js";
import { appKind, packingRoom } from "./app-kind.js";
import { carry, endAt, LISTING, MARKS, removeEnds, type TestEnd } from "./app-kind.testing.js";
import { windowsApps, WindowsBeforeSchema } from "./apps/windows-apps.js";
import { keptAs } from "./kept.js";

afterEach(removeEnds);

const STATE = ".intentic/local/windows-apps";

interface End {
    readonly end: TestEnd;
    readonly kind: CopyKind;
}

const endWhere = async (runs: boolean): Promise<End> => {
    const end = await endAt();
    const family = windowsApps({
        workspaceRoot: end.workspace,
        runs: async () => runs,
        iconUrl: async () => "data:image/png;base64,AAAA",
        kept: keptAs(MARKS, WindowsBeforeSchema),
    });
    return { end, kind: appKind([family], packingRoom(join(end.history, "copies/packing"))) };
};

const put = async ({ end }: End, path: string, text: string): Promise<string> => {
    const file = join(end.workspace, STATE, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    return file;
};
const read = async ({ end }: End, path: string): Promise<string | undefined> =>
    await readFile(join(end.workspace, STATE, path), "utf8").catch(() => undefined);

const withChat = async (state: string): Promise<End> => {
    const there = await endWhere(true);
    await put(
        there,
        "prefixes/chat/winapp.json",
        JSON.stringify({ name: "chat", created: "x", entries: [{ id: "chat", name: "Chat", kind: "start", icon: "/x.png" }] }),
    );
    await put(there, "prefixes/chat/user.reg", state);
    await put(there, "prefixes/chat/drive_c/windows/system32/a.dll", "dll");
    await put(there, "prefixes/chat/drive_c/users/root/AppData/Roaming/chat/Cookies", state);
    await put(there, "prefixes/chat/drive_c/users/root/AppData/Local/Chat/chat.exe", "program");
    await put(there, "prefixes/chat/drive_c/users/root/Temp/setup.tmp", "scratch");
    await put(there, "prefixes/chat/drive_c/users/root/AppData/Roaming/chat/Cache/f", "cached");
    await mkdir(join(there.end.workspace, STATE, "prefixes/chat/dosdevices"));
    await symlink("../drive_c", join(there.end.workspace, STATE, "prefixes/chat/dosdevices/c:"));
    await put(there, "share/applications/winapp-chat.chat.desktop", `Name=Chat ${state}`);
    await put(there, "share/applications/winapp-chat.two.main.desktop", "another program's");
    await put(there, "share/icons/hicolor/48x48/apps/winapp-chat.chat.png", "picture");
    return there;
};

const arrived = async (to: End, state: string): Promise<void> => {
    expect(await read(to, "prefixes/chat/user.reg")).toBe(state);
    expect(await read(to, "prefixes/chat/drive_c/windows/system32/a.dll")).toBe("dll");
    expect(await read(to, "prefixes/chat/drive_c/users/root/AppData/Roaming/chat/Cookies")).toBe(state);
    expect(await read(to, "prefixes/chat/drive_c/users/root/AppData/Local/Chat/chat.exe")).toBe("program");
    expect(await readdir(join(to.end.workspace, STATE, "prefixes/chat/drive_c/users/root"))).toEqual(["AppData"]);
    expect(await readdir(join(to.end.workspace, STATE, "prefixes/chat/drive_c/users/root/AppData/Roaming/chat"))).toEqual(["Cookies"]);
    expect(await readlink(join(to.end.workspace, STATE, "prefixes/chat/dosdevices/c:"))).toBe("../drive_c");
};

test("a Windows program goes with its Wine folder, launcher entry and icon, and undoing takes them out", async () => {
    const [from, to] = [await withChat("theirs"), await endWhere(true)];
    expect(await from.kind.list(LISTING)).toMatchObject([{ id: "app:windows/chat", label: "Chat", detail: "Windows program", credentials: true }]);
    const { place } = await carry(from.kind, to, "app:windows/chat");
    const placed = await place();
    await place();
    expect(placed.app).toBe("intentic.windows-apps:app:chat");
    await arrived(to, "theirs");
    expect(await readdir(join(to.end.workspace, STATE, "share/applications"))).toEqual(["winapp-chat.chat.desktop"]);
    expect(await read(to, "share/icons/hicolor/48x48/apps/winapp-chat.chat.png")).toBe("picture");
    expect((await to.kind.measure?.("app:windows/chat", LISTING))?.fingerprint).toBe(
        (await from.kind.measure?.("app:windows/chat", LISTING))?.fingerprint ?? "",
    );
    await to.kind.undo?.("app:windows/chat", placed.undo);
    expect(existsSync(join(to.end.workspace, STATE, "prefixes/chat"))).toBe(false);
    expect(await readdir(join(to.end.workspace, STATE, "share/applications"))).toEqual([]);
});

test("one that runs is copied whole without closing it, and one that runs here is not replaced", async () => {
    const [from, to] = [await withChat("theirs"), await withChat("mine")];
    const holding = async (end: End) => {
        const file = join(end.end.workspace, STATE, "prefixes/chat/user.reg");
        const child = spawn("sh", ["-c", 'exec 3<"$1"; echo ready; exec sleep 30', "sh", file], { stdio: ["ignore", "pipe", "ignore"] });
        await new Promise((resolve) => child.stdout.once("data", resolve));
        return child;
    };
    const there = await holding(from);
    const here = await holding(to);
    try {
        const { packed, place } = await carry(from.kind, to, "app:windows/chat");
        expect(packed.trees.map(({ name }) => name)).toEqual(["prefix", "still", "icons"]);
        await expect(place()).rejects.toThrow(/Close it/u);
        expect(await read(to, "prefixes/chat/user.reg")).toBe("mine");
        const gone = new Promise((resolve) => here.once("exit", resolve));
        here.kill("SIGKILL");
        await gone;
        const placed = await place();
        await arrived(to, "theirs");
        await to.kind.undo?.("app:windows/chat", placed.undo);
        expect(await read(to, "prefixes/chat/user.reg")).toBe("mine");
        expect(await read(to, "share/applications/winapp-chat.chat.desktop")).toBe("Name=Chat mine");
        expect(there.exitCode).toBe(null);
    } finally {
        there.kill("SIGKILL");
        here.kill("SIGKILL");
    }
});

test("where Wine is not there yet it arrives and says what it waits for, and without sign-ins it stays", async () => {
    const [from, to] = [await withChat("theirs"), await endWhere(false)];
    const placed = await (await carry(from.kind, to, "app:windows/chat")).place();
    expect(placed.app).toBe(undefined);
    expect(placed.next).toMatchObject({ kind: "rebuild" });
    await expect(carry(from.kind, to, "app:windows/chat", false)).rejects.toThrow(/only when sign-ins may/u);
});
