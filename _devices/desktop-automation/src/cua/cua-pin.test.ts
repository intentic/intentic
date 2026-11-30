import { CUA_DRIVER_SIGNER, CUA_DRIVER_TAG, CUA_DRIVER_VERSION, cuaDriverAsset } from "./cua-pin.js";

/* The release Intentic pins, as each platform it installs on finds it. That the sandbox image installs the same one is
   the sandbox's own test (desktop/cua-driver-pin.test.ts), beside the Dockerfile it reads. */

test("each platform Intentic installs on has an archive of that release, and Windows has none", () => {
    for (const [platform, arch] of [
        ["linux", "x64"],
        ["linux", "arm64"],
        ["darwin", "x64"],
        ["darwin", "arm64"],
    ] as const) {
        const asset = cuaDriverAsset(platform, arch);
        expect(asset?.url).toContain(`/${CUA_DRIVER_TAG}/cua-driver-rs-${CUA_DRIVER_VERSION}-`);
        expect(asset?.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(asset?.bundleUrl).toBe(`${asset?.url}.sigstore.json`);
    }
    expect(cuaDriverAsset("darwin", "arm64")?.layout).toBe("app");
    expect(cuaDriverAsset("win32", "x64")).toBeUndefined();
    expect(CUA_DRIVER_SIGNER.identity.endsWith(`@refs/tags/${CUA_DRIVER_TAG}`)).toBe(true);
});
