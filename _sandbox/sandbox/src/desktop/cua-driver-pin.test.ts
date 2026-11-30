import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { CUA_DRIVER_VERSION, cuaDriverAsset } from "@intentic/desktop-automation";

/* One cua-driver for the sandbox image and for devices: the browser pack installs the Linux archives by the version and
   sums desktop-automation's cua-pin.ts pins for intentic-machine, so a bump that changes one and not the other fails
   here. */

const dockerfile = readFileSync(join(packageRoot(import.meta.url), "image-packs", "browser.Dockerfile"), "utf8");

test("the sandbox image installs the version and the sums devices get", () => {
    expect(/^ARG CUA_DRIVER_VERSION=(\S+)$/m.exec(dockerfile)?.[1]).toBe(CUA_DRIVER_VERSION);
    expect(/amd64\) label=linux-x86_64; cua_sha=([0-9a-f]{64})/.exec(dockerfile)?.[1]).toBe(cuaDriverAsset("linux", "x64")?.sha256);
    expect(/arm64\) label=linux-arm64; cua_sha=([0-9a-f]{64})/.exec(dockerfile)?.[1]).toBe(cuaDriverAsset("linux", "arm64")?.sha256);
});
