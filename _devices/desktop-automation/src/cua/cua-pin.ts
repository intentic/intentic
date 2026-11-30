import { join } from "node:path";

/* THE cua-driver INTENTIC PROVIDES (2026-11-30): one release of cua-driver-rs, the version `cua.ts` was measured
   against, with the sha256 of each archive it installs from. The sandbox image (`_sandbox/sandbox/image-packs/
   browser.Dockerfile`) pins the same two Linux archives, and the sandbox's desktop/cua-driver-pin.test.ts holds the two
   to one version.

   Every sum below is the release's own SHA256SUMS line, and each archive's Sigstore bundle was verified with cosign
   3.1.6 against the release workflow's identity at this exact tag before it was pinned. A newer release is taken by
   changing all of it at once: the version, the sums, the Dockerfile, and the "measured against" note in cua.ts after
   measuring it. */

export const CUA_DRIVER_VERSION = "0.69.0";
export const CUA_DRIVER_TAG = `cua-driver-rs-v${CUA_DRIVER_VERSION}`;

const RELEASE = `https://github.com/trycua/cua/releases/download/${CUA_DRIVER_TAG}`;

// Who signs a release's archives: the release workflow, at the release's own tag, through GitHub's OIDC issuer. What
// `cosign verify-blob` is told to expect, where cosign is installed.
export const CUA_DRIVER_SIGNER = {
    identity: `https://github.com/trycua/cua/.github/workflows/cd-rust-cua-driver.yml@refs/tags/${CUA_DRIVER_TAG}`,
    issuer: "https://token.actions.githubusercontent.com",
} as const;

export interface CuaDriverAsset {
    readonly name: string;
    readonly url: string;
    readonly sha256: string;
    // The archive's Sigstore bundle, beside it in the release.
    readonly bundleUrl: string;
    // "binary": the archive's top level holds `cua-driver` (Linux). "app": a folder holding CuaDriver.app, which macOS
    // needs whole, since its Accessibility and Screen Recording grants belong to the app's bundle id.
    readonly layout: "binary" | "app";
}

const asset = (name: string, sha256: string, layout: CuaDriverAsset["layout"]): CuaDriverAsset => ({
    name,
    url: `${RELEASE}/${name}`,
    sha256,
    bundleUrl: `${RELEASE}/${name}.sigstore.json`,
    layout,
});

// One universal archive serves both Mac CPUs.
const DARWIN = asset(`cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal.tar.gz`, "2f3fe61b4c7d5e8efa8723271aff82c9575c2c3e0ae9384e895d5607dbc19692", "app");

const ASSETS = new Map<string, CuaDriverAsset>([
    ["linux-x64", asset(`cua-driver-rs-${CUA_DRIVER_VERSION}-linux-x86_64-binary.tar.gz`, "83103437af93b2b88ed191e4b06babb730ec5183f54da53430e61c5e7257dfee", "binary")],
    ["linux-arm64", asset(`cua-driver-rs-${CUA_DRIVER_VERSION}-linux-arm64-binary.tar.gz`, "5c12fcbc68c249e831fac6f1073afee173ea83990fb7f01a89d72bf848a34dc4", "binary")],
    ["darwin-x64", DARWIN],
    ["darwin-arm64", DARWIN],
]);

// The archive for a platform and CPU in Node's own names, or undefined where Intentic installs none (Windows reads a
// window's controls through UI Automation of its own).
export const cuaDriverAsset = (platform: NodeJS.Platform = process.platform, arch: string = process.arch): CuaDriverAsset | undefined =>
    ASSETS.get(`${platform}-${arch}`);

// Where intentic-machine installs it on a device: its own bin folder (`~/.intentic/machine/bin`, the machine's
// config.ts `binDir`). On macOS this is a link into /Applications/CuaDriver.app, the one place the driver launches its
// own daemon from.
// A person's home folder, `~/.intentic/machine` (local-agent's agentHome("machine")), not a workspace's state dir.
export const intenticCuaDriverPath = (homedir: string): string => join(homedir, ".intentic", "machine", "bin", "cua-driver");

// The macOS app, where the driver's own daemon launch and permission guide look for it (its bundle.rs, fixed path).
export const CUA_DRIVER_MAC_APP = "/Applications/CuaDriver.app";
