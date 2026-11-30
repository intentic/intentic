import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { explain } from "@intentic/local-agent";
import { CUA_DRIVER_MAC_APP, CUA_DRIVER_SIGNER, CUA_DRIVER_VERSION, type CuaDriverAsset, cuaDriverAsset } from "@intentic/desktop-automation";
import { binDir } from "../config.js";
import { download } from "../release.js";
import type { ExecResult } from "../sync/exec.js";

/* THE cua-driver INTENTIC PINS, ON THIS COMPUTER (2026-11-30). What reads a window's controls on Linux and does
   everything on macOS (desktop-automation's cua.ts). Installed only by `intentic-machine cua-driver install`, which a
   person runs here or an agent runs under their "Run commands": never fetched on the agent's own initiative, as
   Mutagen is for a sync the owner set up, since nothing the owner switched on said "download a third-party program".
   The archive is the release desktop-automation's cua-pin.ts names, checked against the sha256 pinned there, and
   against its Sigstore bundle where cosign is installed (the upstream installer's own rule).

   Linux: the binary alone, in this agent's bin/ (`~/.intentic/machine/bin/cua-driver`), where desktop-automation looks
   before PATH. macOS: CuaDriver.app in /Applications, the one place the driver launches its own daemon from and the
   app Accessibility and Screen Recording are granted to, after `codesign --verify` and a bundle id check, with bin/'s
   `cua-driver` a link to the binary inside it. The Mac half is untested: no Mac was at hand. */

const CUA_DRIVER_BUNDLE_ID = "com.trycua.driver";

// Where it is installed; the path desktop-automation's `intenticCuaDriverPath` names for the same home.
export const cuaDriverPath = (bin: string = binDir): string => join(bin, "cua-driver");

export interface CuaDriverIo {
    readonly fetch: (url: string, dest: string) => Promise<void>;
    readonly run: (command: string, args: readonly string[]) => Promise<ExecResult>;
    // cosign's path where it is installed, undefined where it is not.
    readonly cosign: () => string | undefined;
    // Where macOS's app goes; a test points it elsewhere.
    readonly macApp: string;
    readonly note: (message: string) => void;
}

export interface CuaDriverInstall {
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    readonly bin: string;
    // The archive to install; the pinned one for this platform unless a test names another.
    readonly asset?: CuaDriverAsset | undefined;
}

export interface CuaDriverInstalled {
    readonly path: string;
    readonly version: string;
    readonly signature: "verified with cosign" | "not checked: cosign is not installed";
    readonly app?: string | undefined;
}

const NOTHING = "Nothing was installed.";

export const sha256Of = async (path: string): Promise<string> => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk);
    }
    return hash.digest("hex");
};

// The version a cua-driver answers with ("cua-driver 0.69.0"), or undefined for one that does not answer.
export const versionOf = async (io: Pick<CuaDriverIo, "run">, path: string): Promise<string | undefined> => {
    if (!existsSync(path)) {
        return undefined;
    }
    const answer = await io.run(path, ["--version"]);
    return answer.status === 0 ? /\d+\.\d+\.\d+\S*/.exec(answer.stdout)?.[0] : undefined;
};

const checked = async (io: CuaDriverIo, archive: string, asset: CuaDriverAsset, staging: string): Promise<CuaDriverInstalled["signature"]> => {
    const sum = await sha256Of(archive);
    if (sum !== asset.sha256) {
        throw new Error(explain(NOTHING, `${asset.name} came down with sha256 ${sum}, not the ${asset.sha256} Intentic pins.`, "try again; if it repeats, the download is being altered on its way here."));
    }
    const cosign = io.cosign();
    if (cosign === undefined) {
        return "not checked: cosign is not installed";
    }
    const bundle = join(staging, `${asset.name}.sigstore.json`);
    await io.fetch(asset.bundleUrl, bundle);
    const verdict = await io.run(cosign, ["verify-blob", "--bundle", bundle, "--certificate-identity", CUA_DRIVER_SIGNER.identity, "--certificate-oidc-issuer", CUA_DRIVER_SIGNER.issuer, archive]);
    if (verdict.status !== 0) {
        throw new Error(explain(NOTHING, `cosign did not verify ${asset.name} as signed by cua-driver's release workflow: ${verdict.stderr.trim().split("\n").at(-1) ?? "no reason given"}`));
    }
    return "verified with cosign";
};

// The binary out of the unpacked Linux archive, into bin/ by a rename, which replaces a running copy safely.
const placeBinary = async (unpacked: string, target: string): Promise<void> => {
    const binary = join(unpacked, "cua-driver");
    if (!existsSync(binary)) {
        throw new Error(explain(NOTHING, "the archive holds no cua-driver at its top level, which the pinned release does."));
    }
    await chmod(binary, 0o755);
    await rename(binary, target);
};

// The app out of the unpacked macOS archive, into /Applications after the checks the upstream installer makes, and the
// link in bin/ to the binary inside it.
const placeApp = async (io: CuaDriverIo, unpacked: string, target: string, version: string): Promise<string> => {
    const app = join(unpacked, `cua-driver-rs-${version}-darwin-universal`, "CuaDriver.app");
    if (!existsSync(app)) {
        throw new Error(explain(NOTHING, "the archive holds no CuaDriver.app, which the pinned release does."));
    }
    if ((await io.run("codesign", ["--verify", "--deep", "--strict", app])).status !== 0) {
        throw new Error(explain(NOTHING, "the downloaded CuaDriver.app failed macOS's signature check (codesign --verify)."));
    }
    const bundleId = (await io.run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", join(app, "Contents", "Info.plist")])).stdout.trim();
    if (bundleId !== CUA_DRIVER_BUNDLE_ID) {
        throw new Error(explain(NOTHING, `the downloaded app says it is ${bundleId || "nothing"}, not ${CUA_DRIVER_BUNDLE_ID}.`));
    }
    // A daemon of the copy being replaced is asked to stop first, as the upstream installer does.
    if (existsSync(join(io.macApp, "Contents", "MacOS", "cua-driver"))) {
        await io.run(join(io.macApp, "Contents", "MacOS", "cua-driver"), ["stop"]);
    }
    const aside = `${io.macApp}.old-${Date.now()}`;
    if (existsSync(io.macApp)) {
        try {
            await rename(io.macApp, aside);
        } catch (error) {
            throw new Error(explain(NOTHING, `${io.macApp} could not be replaced: ${errorMessage(error)}.`, "run it again from an account that may write to /Applications."), { cause: error });
        }
    }
    // ditto keeps the signature and extended attributes a plain copy across volumes can drop.
    const copied = await io.run("ditto", [app, io.macApp]);
    if (copied.status !== 0) {
        if (existsSync(aside)) {
            await rename(aside, io.macApp);
        }
        throw new Error(explain(NOTHING, `copying CuaDriver.app to ${io.macApp} failed: ${copied.stderr.trim()}`, "run it again from an account that may write to /Applications."));
    }
    await rm(aside, { recursive: true, force: true });
    const link = `${target}.link-${process.pid}`;
    await rm(link, { force: true });
    await symlink(join(io.macApp, "Contents", "MacOS", "cua-driver"), link);
    await rename(link, target);
    return io.macApp;
};

/** The pinned cua-driver into place, checked, or a thrown Error saying why nothing was installed. */
export const installCuaDriver = async (io: CuaDriverIo, request: CuaDriverInstall): Promise<CuaDriverInstalled> => {
    const asset = request.asset ?? cuaDriverAsset(request.platform, request.arch);
    if (asset === undefined) {
        throw new Error(
            explain(NOTHING, `Intentic installs cua-driver on Linux and macOS (x64 and arm64), and this is ${request.platform} ${request.arch}.`, request.platform === "win32" ? "nothing to do: Windows reads a window's controls through UI Automation." : undefined),
        );
    }
    const target = cuaDriverPath(request.bin);
    const staging = join(request.bin, `.cua-driver-staging-${process.pid}-${Date.now()}`);
    await mkdir(join(staging, "unpacked"), { recursive: true });
    try {
        const archive = join(staging, asset.name);
        io.note(`Downloading ${asset.url}`);
        await io.fetch(asset.url, archive);
        const signature = await checked(io, archive, asset, staging);
        const unpacked = join(staging, "unpacked");
        const extracted = await io.run("tar", ["-xzf", archive, "-C", unpacked]);
        if (extracted.status !== 0) {
            throw new Error(explain(NOTHING, `unpacking ${asset.name} failed: ${extracted.stderr.trim() || "no tar on PATH"}`));
        }
        const app = asset.layout === "app" ? await placeApp(io, unpacked, target, CUA_DRIVER_VERSION) : (await placeBinary(unpacked, target), undefined);
        const version = await versionOf(io, target);
        if (version === undefined) {
            throw new Error(explain("cua-driver was put in place but does not run.", `${target} --version did not answer.`));
        }
        return { path: target, version, signature, app };
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
};

export interface CuaDriverState {
    readonly path: string;
    // What the installed copy answers; undefined when there is none or it does not run.
    readonly version: string | undefined;
    readonly pinned: string;
}

export const cuaDriverState = async (io: Pick<CuaDriverIo, "run">, bin: string = binDir): Promise<CuaDriverState> => {
    const path = cuaDriverPath(bin);
    return { path, version: await versionOf(io, path), pinned: CUA_DRIVER_VERSION };
};

// bin/'s copy gone; on macOS the link, while the app stays in /Applications for the person to remove (Finder), since
// deleting an app there is theirs to decide and it may predate this agent.
export const removeCuaDriver = async (bin: string = binDir): Promise<boolean> => {
    const path = cuaDriverPath(bin);
    const there = await stat(path).then(
        () => true,
        // allow(silent-catch): a missing or dangling copy is the outcome a removal wants, said by the false answer
        () => existsSync(path),
    );
    await rm(path, { force: true });
    return there;
};

export const realCuaDriverIo = (note: (message: string) => void, run: CuaDriverIo["run"], cosign: () => string | undefined): CuaDriverIo => ({
    fetch: async (url, dest) => await download(url, dest),
    run,
    cosign,
    macApp: CUA_DRIVER_MAC_APP,
    note,
});
