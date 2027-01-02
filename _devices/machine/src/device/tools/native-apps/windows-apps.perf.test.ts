import { createHash } from "node:crypto";
import { type WindowsListing, windowsAppsOf } from "./windows-apps.js";

test("matching 300 Windows shortcuts against 500 Uninstall entries and 400 winget rows indexes entries once", () => {
    let reads = 0;

    const entries = Array.from({ length: 500 }, (_, i) => {
        const raw = {
            name: i % 10 === 0 ? `Suite Application Long Product Name Number ${i} (x64 Edition)` : `App ${String(i).padStart(3, "0")}`,
            version: `1.${i}.0`,
            location: i % 3 === 0 ? `C:\\Program Files\\Vendor${i}\\App${i}\\` : "",
            icon: i % 3 === 1 ? `"C:\\Program Files\\Vendor${i}\\App${i}\\bin\\app${i}.exe",0` : "",
            uninstall:
                i % 3 === 2
                    ? `"C:\\Program Files\\Vendor${i}\\App${i}\\unins000.exe" /SILENT`
                    : i % 3 === 1
                      ? "MsiExec.exe /I{23170F69-40C1-2702-2408-000001000000}"
                      : "",
            quiet: "",
        };
        return {
            get name() {
                reads += 1;
                return raw.name;
            },
            get version() {
                return raw.version;
            },
            get location() {
                reads += 1;
                return raw.location;
            },
            get icon() {
                reads += 1;
                return raw.icon;
            },
            get uninstall() {
                reads += 1;
                return raw.uninstall;
            },
            get quiet() {
                return raw.quiet;
            },
        };
    });

    const shortcuts = Array.from({ length: 300 }, (_, i) => ({
        name: `App ${String(i).padStart(3, "0")}`,
        lnk: `C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\App${i}.lnk`,
        target: `C:\\Program Files\\Vendor${i}\\App${i}\\bin\\app${i}.exe`,
        args: "",
    }));

    const rows = Array.from({ length: 400 }, (_, i) => {
        const rawName = i % 10 === 0 ? `Suite Application Long Product Name Number ${i} …` : `App ${String(i).padStart(3, "0")}`;
        const rawId = `Vendor${i}.App${i}`;
        return {
            get name() {
                reads += 1;
                return rawName;
            },
            id: rawId,
            version: `1.${i}.0`,
        };
    });

    const listing: WindowsListing = { windows: "C:\\Windows", shortcuts, entries };
    const apps = windowsAppsOf(listing, rows, new Map());
    const measured = reads;

    const withVersion = apps.filter((app) => app.version !== undefined).length;
    const withWinget = apps.filter((app) => app.package?.manager === "winget").length;
    const digest = createHash("sha256")
        .update(JSON.stringify(apps.map(({ id, name, version, package: pkg }) => [id, name, version, pkg?.id])))
        .digest("hex")
        .slice(0, 16);

    expect(apps).toHaveLength(300);
    expect(withVersion).toBe(300);
    expect(withWinget).toBe(300);

    const result = `${apps.length}/${withVersion}/${withWinget}/${digest}`;
    if (process.env["INTENTIC_PERF_PROBE"]) {
        process.stdout.write(`PERF machine-windows-apps ${measured} ${result}\n`);
    } else {
        expect(measured).toBeLessThanOrEqual(3_000);
    }
});
