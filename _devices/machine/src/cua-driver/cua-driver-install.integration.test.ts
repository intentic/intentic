import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CUA_DRIVER_VERSION, type CuaDriverAsset, intenticCuaDriverPath } from "@intentic/desktop-automation";
import { homeDir } from "@intentic/local-agent";
import { runProcess } from "../sync/exec.js";
import { cuaDriverLines } from "./cua-driver-describe.js";
import { type CuaDriverIo, cuaDriverPath, cuaDriverState, installCuaDriver, removeCuaDriver } from "./cua-driver-install.js";

/* Installing the pinned cua-driver for this agent, on the Linux path, against a stand-in release: an archive laid out
   as the real Linux one (the binary at its top level), whose binary answers --version as the pinned release does. */

const run: CuaDriverIo["run"] = async (command, args) => await runProcess(command, args, { timeoutMs: 30_000 });

let dir: string;
let bin: string;
let archive: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "cua-install-"));
    bin = join(dir, "bin");
    await mkdir(bin);
    const release = join(dir, "release");
    await mkdir(release);
    await writeFile(join(release, "cua-driver"), `#!/bin/sh\necho "cua-driver ${CUA_DRIVER_VERSION}"\n`);
    await chmod(join(release, "cua-driver"), 0o755);
    await writeFile(join(release, "libcua_driver_sdk.so"), "not wanted");
    archive = join(dir, "cua-driver-rs-test-linux-x86_64-binary.tar.gz");
    const packed = await run("tar", ["-czf", archive, "-C", release, "cua-driver", "libcua_driver_sdk.so"]);
    if (packed.status !== 0) {
        throw new Error(`tar could not pack the stand-in release: ${packed.stderr}`);
    }
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const assetFor = async (sha256?: string): Promise<CuaDriverAsset> => ({
    name: "cua-driver-rs-test-linux-x86_64-binary.tar.gz",
    url: "https://example.invalid/cua-driver-rs-test-linux-x86_64-binary.tar.gz",
    sha256: sha256 ?? createHash("sha256").update(await readFile(archive)).digest("hex"),
    bundleUrl: "https://example.invalid/cua-driver-rs-test-linux-x86_64-binary.tar.gz.sigstore.json",
    layout: "binary",
});

const io = (cosign?: string): CuaDriverIo & { readonly fetched: string[] } => {
    const fetched: string[] = [];
    return {
        fetched,
        fetch: async (url) => {
            fetched.push(url);
            return new Response(url.endsWith(".sigstore.json") ? "{}" : await readFile(archive));
        },
        run,
        cosign: () => cosign,
        macApp: join(dir, "Applications", "CuaDriver.app"),
        note: () => undefined,
    };
};

test.skipIf(process.platform === "win32")("installs the binary alone into this agent's bin, checked, and leaves nothing else behind", async () => {
    const installed = await installCuaDriver(io(), { platform: "linux", arch: "x64", bin, asset: await assetFor() });
    expect(installed).toEqual({ path: join(bin, "cua-driver"), version: CUA_DRIVER_VERSION, signature: "not checked: cosign is not installed", app: undefined });
    expect(await readdir(bin)).toEqual(["cua-driver"]);
    expect(await cuaDriverState({ run }, bin)).toEqual({ path: join(bin, "cua-driver"), version: CUA_DRIVER_VERSION, pinned: CUA_DRIVER_VERSION });
    expect(await removeCuaDriver(bin)).toBe(true);
    expect(existsSync(join(bin, "cua-driver"))).toBe(false);
});

test.skipIf(process.platform === "win32")("refuses an archive whose sha256 is not the pinned one, installing nothing", async () => {
    await expect(installCuaDriver(io(), { platform: "linux", arch: "x64", bin, asset: await assetFor("0".repeat(64)) })).rejects.toThrow(/Nothing was installed[\s\S]*not the 0{64} Intentic pins/);
    expect(await readdir(bin)).toEqual([]);
});

test.skipIf(process.platform === "win32")("where cosign is installed, an archive it does not verify is refused, and one it does is installed", async () => {
    const refusing = join(dir, "cosign-no");
    await writeFile(refusing, "#!/bin/sh\necho 'Error: none of the expected identities matched' >&2\nexit 1\n");
    await chmod(refusing, 0o755);
    await expect(installCuaDriver(io(refusing), { platform: "linux", arch: "x64", bin, asset: await assetFor() })).rejects.toThrow(/cosign did not verify[\s\S]*none of the expected identities matched/);
    expect(await readdir(bin)).toEqual([]);

    const verifying = join(dir, "cosign-yes");
    await writeFile(verifying, `#!/bin/sh\n[ "$1" = verify-blob ] && [ "$4" = "--certificate-identity" ] && echo Verified OK\n`);
    await chmod(verifying, 0o755);
    const fake = io(verifying);
    const installed = await installCuaDriver(fake, { platform: "linux", arch: "x64", bin, asset: await assetFor() });
    expect(installed.signature).toBe("verified with cosign");
    expect(fake.fetched.at(-1)).toMatch(/\.sigstore\.json$/);
});

test("installs nothing on Windows, which reads controls through UI Automation of its own", async () => {
    await expect(installCuaDriver(io(), { platform: "win32", arch: "x64", bin })).rejects.toThrow(/Linux and macOS/);
});

test("installs where desktop-automation looks first after a path named outright", () => {
    expect(cuaDriverPath()).toBe(intenticCuaDriverPath(homeDir()));
});

test("describe says which cua-driver answers, or whose it is to install", () => {
    const [none] = cuaDriverLines(undefined, "linux");
    expect(none).toContain("ui_elements and ui_act are refused");
    expect(none).toContain("`intentic-machine cua-driver install`");
    expect(cuaDriverLines({ path: "/home/me/.intentic/machine/bin/cua-driver", version: CUA_DRIVER_VERSION }, "linux")).toEqual([
        `cua-driver: cua-driver ${CUA_DRIVER_VERSION} at /home/me/.intentic/machine/bin/cua-driver, which ui_elements and ui_act go through.`,
    ]);
    const [older, grants] = cuaDriverLines({ path: "/usr/local/bin/cua-driver", version: "0.33.4" }, "darwin");
    expect(older).toContain(`not the version Intentic pins and measured (${CUA_DRIVER_VERSION})`);
    expect(grants).toContain("Accessibility, and Screen Recording");
    expect(cuaDriverLines(undefined, "win32")).toEqual([]);
});
