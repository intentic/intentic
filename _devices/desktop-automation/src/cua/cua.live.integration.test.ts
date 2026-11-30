import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CuaClient } from "./cua-client.js";
import { CUA_DRIVER_VERSION } from "./cua-pin.js";
import { cuaDesktop } from "./cua.js";

/* The adapter against the real, pinned cua-driver on a private X display with an accessibility bus: a zenity form is
   read, a field set and OK pressed, and zenity's own output says both happened. It runs where INTENTIC_CUA_DRIVER names
   the pinned binary and the display's programs are installed (the sandbox image has them once it carries the browser
   pack, plus zenity); anywhere else it is skipped, saying so. */

const binary = process.env["INTENTIC_CUA_DRIVER"] ?? "";
const needed = ["/usr/bin/Xvfb", "/usr/bin/openbox", "/usr/bin/dbus-daemon", "/usr/libexec/at-spi-bus-launcher", "/usr/bin/zenity"];
const pinned = binary !== "" && existsSync(binary) && spawnSync(binary, ["--version"], { encoding: "utf8" }).stdout.includes(CUA_DRIVER_VERSION);
const runnable = process.platform === "linux" && pinned && needed.every((path) => existsSync(path));

const DISPLAY = ":907";
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!runnable)(`cua-driver ${CUA_DRIVER_VERSION} on a real display`, () => {
    const children: ChildProcess[] = [];
    const dir = mkdtempSync(join(tmpdir(), "cua-live-"));
    const env = { ...process.env, DISPLAY, DBUS_SESSION_BUS_ADDRESS: `unix:path=${dir}/bus` };
    const start = (command: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}): ChildProcess => {
        const child = spawn(command, [...args], { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "ignore"] });
        children.push(child);
        return child;
    };

    afterAll(() => {
        for (const child of children.toReversed()) {
            child.kill();
        }
        rmSync(dir, { recursive: true, force: true });
    });

    test("reads a GTK form, sets its field and presses OK", async () => {
        start("/usr/bin/Xvfb", [DISPLAY, "-screen", "0", "1280x800x24", "-nolisten", "tcp"]);
        await sleep(800);
        start("/usr/bin/openbox", []);
        start("/usr/bin/dbus-daemon", ["--session", `--address=unix:path=${dir}/bus`, "--nofork", "--nopidfile"]);
        await sleep(400);
        start("/usr/libexec/at-spi-bus-launcher", ["--launch-immediately"], { XDG_RUNTIME_DIR: dir });
        await sleep(800);
        const zenity = start("/usr/bin/zenity", ["--forms", "--title=Signup", "--text=Details", "--add-entry=Name", "--add-entry=Email"]);
        let said = "";
        zenity.stdout?.on("data", (chunk: Buffer) => (said += chunk.toString()));
        await sleep(2_000);

        const client = new CuaClient(binary, env);
        try {
            const screen = cuaDesktop(client);
            const form = (await screen.windows()).find((window) => window.title === "Signup");
            expect(form).toMatchObject({ title: "Signup", app: "zenity" });
            const tree = await screen.elements(form?.id);
            const name = tree.elements.find((element) => element.role === "edit" && element.name === "Name");
            const ok = tree.elements.find((element) => element.role === "button" && element.name === "OK");
            expect(name?.actions).toContain("set_value");
            expect(ok?.actions).toContain("invoke");
            await screen.elementAct(tree.window.id, name?.id ?? "", "set_value", "Ada Lovelace");
            await screen.elementAct(tree.window.id, ok?.id ?? "", "invoke");
            await sleep(500);
            expect(said.trim()).toBe("Ada Lovelace|");
        } finally {
            client.stop();
        }
        // An X server, two buses, a GTK program and the driver, each given a fixed moment to come up: about 5 s here.
    }, 30_000);
});
