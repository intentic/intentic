/// <reference types="bun" />
/// <reference types="@intentic/testing/globals" />
import { createReleaseResolver, DOWNLOAD_TTL_MS } from "./release";

const redirect = (version: string): Response => new Response(null, { status: 302, headers: { location: `https://github.com/intentic/intentic/releases/tag/v${version}` } });

type Fetch = Parameters<typeof createReleaseResolver>[0];

const RELEASES = "https://github.com/intentic/intentic/releases";

/** GitHub with `version` as its latest release, `carried` its assets, and `listed` what its API answers with. */
const github =
    (version: string, { carried = () => true, listed }: { carried?: (file: string) => boolean; listed?: () => Response } = {}): Fetch =>
    (input, init) => {
        if (init?.method === "HEAD" && !input.endsWith("/latest")) {
            return Promise.resolve(new Response(null, { status: carried(input.split("/").at(-1) ?? "") ? 302 : 404 }));
        }
        if (input.startsWith("https://api.github.com/")) {
            return Promise.resolve(listed?.() ?? Response.json({ tag_name: `v${version}`, published_at: "2026-10-18T09:30:00Z" }));
        }
        return Promise.resolve(redirect(version));
    };

describe("createReleaseResolver", () => {
    it("labels the same version the download route serves", async () => {
        const resolver = createReleaseResolver(github("1.344.0"));
        expect(await resolver.latestRelease()).toEqual({ version: "1.344.0", date: "2026-10-18", notes: `${RELEASES}/tag/v1.344.0` });
        const url = await resolver.resolveDownload((v) => `Intentic-${v}-x64-setup.exe`, "Intentic-setup.exe");
        expect(url).toBe(`${RELEASES}/download/v1.344.0/Intentic-1.344.0-x64-setup.exe`);
    });

    it("answers from the cache for an hour, then reads again and follows a new release", async () => {
        let clock = 0;
        let version = "1.343.0";
        const resolver = createReleaseResolver((input, init) => github(version)(input, init), () => clock);
        const read = async () => (await resolver.latestRelease())?.version;
        expect(await read()).toBe("1.343.0");
        version = "1.344.0";
        expect(await read()).toBe("1.343.0");
        clock = DOWNLOAD_TTL_MS + 1;
        expect(await read()).toBe("1.344.0");
    });

    it("keeps the version but drops a date that belongs to another release", async () => {
        const other = () => Response.json({ tag_name: "v9.9.9", published_at: "2026-10-19T00:00:00Z" });
        expect(await createReleaseResolver(github("1.344.0", { listed: other })).latestRelease()).toMatchObject({ version: "1.344.0", date: null });
    });

    it.each<[string, Fetch]>([
        ["GitHub cannot be read", () => Promise.reject(new Error("offline"))],
        ["no release carries the asset", github("1.344.0", { carried: () => false, listed: () => Response.json([]) })],
        ["the release list cannot be read", github("1.449.0", { carried: () => false, listed: () => new Response("rate limited", { status: 403 }) })],
    ])("hands over the releases page, not a guess, when %s", async (_, fetchImpl) => {
        expect(await createReleaseResolver(fetchImpl).resolveDownload((v) => `a-${v}`, "k")).toBe(`${RELEASES}/latest`);
    });

    // v1.437.0 to v1.449.0 shipped without the APK: /phone/apk must hand over the newest one that exists, not a page of
    // releases that names no APK.
    it("hands over the newest recent release that carries the asset when the newest does not", async () => {
        const release = (version: string, assets: string[], prerelease = false) => ({
            tag_name: `v${version}`,
            prerelease,
            assets: assets.map((name) => ({ name, browser_download_url: `${RELEASES}/download/v${version}/${name}` })),
        });
        const listed = () =>
            Response.json([
                release("1.449.0", ["Intentic-1.449.0-x64-setup.exe"]),
                release("1.448.0-rc.1", ["intentic-device-1.448.0-rc.1.apk"], true),
                // Last release's asset under this one's tag is not this release's asset.
                release("1.437.0", ["intentic-device-1.436.0.apk"]),
                release("1.436.0", ["intentic-device-1.436.0.apk", "intentic-device.json"]),
                release("1.435.0", ["intentic-device-1.435.0.apk"]),
            ]);
        const resolver = createReleaseResolver(github("1.449.0", { carried: () => false, listed }));
        expect(await resolver.resolveDownload((v) => `intentic-device-${v}.apk`, "intentic-device.apk")).toBe(`${RELEASES}/download/v1.436.0/intentic-device-1.436.0.apk`);
    });

    it("hands over the other asset while no release carries the one the path is for", async () => {
        const carried = ["intentic-device-1.450.0.apk"];
        const fetchImpl = github("1.450.0", { carried: (file) => carried.includes(file), listed: () => Response.json([]) });
        const phone = () => createReleaseResolver(fetchImpl).resolveDownload((v) => `intentic-${v}.apk`, "intentic.apk", (v) => `intentic-device-${v}.apk`);
        expect(await phone()).toBe(`${RELEASES}/download/v1.450.0/intentic-device-1.450.0.apk`);
        carried.push("intentic-1.450.0.apk");
        expect(await phone()).toBe(`${RELEASES}/download/v1.450.0/intentic-1.450.0.apk`);
    });
});
