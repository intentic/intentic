import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { readLinuxApps } from "./linux-apps.js";

test("reading 100 Linux desktop apps indexes icon directories once and memoizes repeated TryExec lookups", async () => {
    const root = fs.mkdtempSync(join(tmpdir(), "machine-linux-apps-"));
    const home = join(root, "home");
    const share1 = join(root, "share1");
    const share2 = join(root, "share2");
    const binDir = join(root, "bin");
    const missDirs = Array.from({ length: 8 }, (_, i) => join(root, `miss-${i}`));

    fs.mkdirSync(join(share1, "applications"), { recursive: true });
    fs.mkdirSync(join(share2, "applications"), { recursive: true });
    fs.mkdirSync(join(share1, "icons", "hicolor", "48x48", "apps"), { recursive: true });
    fs.mkdirSync(join(share2, "icons", "hicolor", "scalable", "apps"), { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(join(binDir, "shared-runtime"), "#!/bin/sh\n", { mode: 0o755 });

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (let i = 0; i < 100; i += 1) {
        const iconName = `app-icon-${i}`;
        const hasIcon = i < 40;
        if (hasIcon) {
            const target =
                i < 20
                    ? join(share1, "icons", "hicolor", "48x48", "apps", `${iconName}.png`)
                    : join(share2, "icons", "hicolor", "scalable", "apps", `${iconName}.svg`);
            fs.writeFileSync(target, i < 20 ? pngBytes : "<svg/>");
        }
        const desktop = [
            "[Desktop Entry]",
            "Type=Application",
            `Name=Test App ${String(i).padStart(3, "0")}`,
            `Exec=shared-runtime --app ${i}`,
            "TryExec=shared-runtime",
            `Icon=${iconName}`,
        ].join("\n");
        fs.writeFileSync(join(i < 50 ? share1 : share2, "applications", `app-${String(i).padStart(3, "0")}.desktop`), desktop);
    }

    const env: NodeJS.ProcessEnv = {
        XDG_DATA_DIRS: `${share1}:${share2}`,
        XDG_CURRENT_DESKTOP: "GNOME",
        PATH: [...missDirs, binDir].join(delimiter),
    };

    const statSpy = jest.spyOn(fsp, "stat");
    const accessSpy = jest.spyOn(fsp, "access");
    try {
        const apps = await readLinuxApps({ home, env, system: false });
        const calls = statSpy.mock.calls.length + accessSpy.mock.calls.length;

        const withIcons = apps.filter((app) => app.icon !== undefined).length;
        expect(apps).toHaveLength(100);
        expect(withIcons).toBe(40);

        const result = `${apps.length}/${withIcons}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-linux-apps ${calls} ${result}\n`);
        } else {
            expect(calls).toBeLessThanOrEqual(49);
        }
    } finally {
        statSpy.mockRestore();
        accessSpy.mockRestore();
        fs.rmSync(root, { force: true, recursive: true });
    }
});
