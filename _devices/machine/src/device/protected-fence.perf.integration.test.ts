import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { grantWith } from "./device-testing.js";
import { fenceOf } from "./policy.js";
import { protectedAt, protectedPlaces } from "./protected-places.js";

test("fence checks and protectedAt avoid per-entry path.relative scans across every protected place", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "machine-protected-fence-")));
    const home = path.join(base, "home");
    const projects = path.join(home, "projects");
    fs.mkdirSync(projects, { recursive: true });
    const oldHome = process.env["HOME"];
    const oldUserProfile = process.env["USERPROFILE"];
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;

    const posixRel = jest.spyOn(path.posix, "relative");
    const winRel = jest.spyOn(path.win32, "relative");
    try {
        const homeFence = await fenceOf(grantWith([], { roots: home }));
        const narrowFence = await fenceOf(grantWith([], { roots: projects }));

        posixRel.mockClear();
        winRel.mockClear();

        let homeAllowed = 0;
        let homeBlocked = 0;
        for (let i = 0; i < 1_000; i += 1) {
            if (homeFence.allows(path.join(projects, `pkg-${i % 20}`, "src", `file-${i}.ts`))) {
                homeAllowed += 1;
            }
            if (!homeFence.allows(path.join(home, i % 2 === 0 ? ".ssh" : ".aws", `key-${i}`))) {
                homeBlocked += 1;
            }
        }
        let narrowAllowed = 0;
        for (let i = 0; i < 500; i += 1) {
            if (narrowFence.allows(path.join(projects, `mod-${i}`, "index.ts"))) {
                narrowAllowed += 1;
            }
        }

        const winPlaces = protectedPlaces("C:\\Users\\Me", {}, "win32");
        const winRoots = ["C:\\Users\\Me", "C:\\Users\\Me\\.ssh\\public"];
        let winBlocked = 0;
        let winOpened = 0;
        for (let i = 0; i < 500; i += 1) {
            const p1 = protectedAt(`C:\\Users\\Me\\.SSH.\\key-${i}`, winPlaces, winRoots, "win32");
            const p2 = protectedAt(`C:\\Users\\Me\\.ssh\\public\\id-${i}.pub`, winPlaces, winRoots, "win32");
            const p3 = protectedAt(`C:\\Users\\Me\\Documents\\note-${i}.txt`, winPlaces, winRoots, "win32");
            if (p1?.path === "C:\\Users\\Me\\.ssh") {
                winBlocked += 1;
            }
            if (p2 === undefined && p3 === undefined) {
                winOpened += 1;
            }
        }

        const relativeCalls = posixRel.mock.calls.length + winRel.mock.calls.length;
        expect(homeAllowed).toBe(1_000);
        expect(homeBlocked).toBe(1_000);
        expect(narrowAllowed).toBe(500);
        expect(winBlocked).toBe(500);
        expect(winOpened).toBe(500);

        const result = `${homeAllowed}/${homeBlocked}/${narrowAllowed}/${winBlocked}/${winOpened}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-protected-fence ${relativeCalls} ${result}\n`);
        } else {
            expect(relativeCalls).toBe(0);
        }
    } finally {
        posixRel.mockRestore();
        winRel.mockRestore();
        if (oldHome === undefined) {
            delete process.env["HOME"];
        } else {
            process.env["HOME"] = oldHome;
        }
        if (oldUserProfile === undefined) {
            delete process.env["USERPROFILE"];
        } else {
            process.env["USERPROFILE"] = oldUserProfile;
        }
        fs.rmSync(base, { force: true, recursive: true });
    }
});
