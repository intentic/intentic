import { crossEnv, crossInterpreter, targetOf } from "./crossing.js";

// crossing to the other environment of the same PC
// `in` builds argv for the other side rather than a quoted string for this side's shell, so the script the agent
// wrote is the script that runs; these check the argv, the refusals and where a crossed command starts.

test("reads `in` as this device, a distro by name, the default distro, or Windows", () => {
    expect(targetOf(undefined)).toEqual({ kind: "native" });
    expect(targetOf("")).toEqual({ kind: "native" });
    expect(targetOf("wsl")).toEqual({ kind: "wsl", distro: undefined });
    expect(targetOf("wsl:Ubuntu-22.04")).toEqual({ kind: "wsl", distro: "Ubuntu-22.04" });
    expect(targetOf("windows")).toEqual({ kind: "windows" });
    expect(() => targetOf("mac")).toThrow(/"wsl", "wsl:<distro>" or "windows"/);
    expect(() => targetOf("wsl:")).toThrow();
});

test("hands a distro the script as one argument of sh, starting in the distro's home", () => {
    const script = `echo "it's \\"quoted\\"" && pwd`;
    const wsl = crossInterpreter({ kind: "wsl", distro: "Arch" }, script, undefined, "windows", () => false);
    expect(wsl.command).toBe("wsl.exe");
    expect(wsl.args).toEqual(["-d", "Arch", "--cd", "~", "--exec", "sh", "-lc", script]);
    expect(wsl.cwd).toBeUndefined();
    expect(wsl.env["WSL_UTF8"]).toBe("1");
    // The default distro is wsl.exe's to pick; a folder given starts the command there.
    expect(crossInterpreter({ kind: "wsl", distro: undefined }, "ls", "/home/radarsu/proj", "windows", () => false).args).toEqual([
        "--cd",
        "/home/radarsu/proj",
        "--exec",
        "sh",
        "-lc",
        "ls",
    ]);
});

test("runs PowerShell through interop from a distro, and maps a drive path to its mount", () => {
    const seen = new Set(["/mnt/c/Program Files/PowerShell/7/pwsh.exe"]);
    const exists = (path: string): boolean => seen.has(path);
    const home = crossInterpreter({ kind: "windows" }, "Get-Date", undefined, "wsl", exists);
    expect(home.command).toBe("/mnt/c/Program Files/PowerShell/7/pwsh.exe");
    expect(home.args.slice(0, -1)).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]);
    // No folder named: the script starts in the Windows profile, which this process's own folder cannot name.
    expect(home.args.at(-1)).toBe("Set-Location -LiteralPath $env:USERPROFILE\nGet-Date");
    expect(home.cwd).toBeUndefined();
    const there = crossInterpreter({ kind: "windows" }, "Get-Date", "C:\\Users\\radar\\proj", "wsl", exists);
    expect(there.args.at(-1)).toBe("Get-Date");
    expect(there.cwd).toBe("/mnt/c/Users/radar/proj");
    expect(crossInterpreter({ kind: "windows" }, "Get-Date", "/mnt/d/data", "wsl", exists).cwd).toBe("/mnt/d/data");
    expect(() => crossInterpreter({ kind: "windows" }, "Get-Date", "/home/radarsu", "wsl", exists)).toThrow(/drive path/);
});

test("falls back to Windows PowerShell 5.1, and says when no PowerShell is reachable", () => {
    const legacy = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
    expect(crossInterpreter({ kind: "windows" }, "Get-Date", undefined, "wsl", (path) => path === legacy).command).toBe(legacy);
    expect(() => crossInterpreter({ kind: "windows" }, "Get-Date", undefined, "wsl", () => false)).toThrow(/interop/);
});

// The two env vars the machine's own environments pass each other must arrive, and the caller's own WSLENV with them.
test("passes named variables across WSL in the direction asked, keeping what WSLENV already carried", () => {
    const env = crossEnv({ INTENTIC_MACHINE_UPGRADE: "1.305.0" }, "u", { WSLENV: "USERPROFILE/p", PATH: "C:\\bin" });
    expect(env["INTENTIC_MACHINE_UPGRADE"]).toBe("1.305.0");
    expect(env["WSLENV"]).toBe("USERPROFILE/p:INTENTIC_MACHINE_UPGRADE/u");
    expect(env["PATH"]).toBe("C:\\bin");
    // A name already listed is replaced rather than repeated with a second direction.
    expect(crossEnv({ A: "1" }, "w", { WSLENV: "A/u" })["WSLENV"]).toBe("A/w");
});
