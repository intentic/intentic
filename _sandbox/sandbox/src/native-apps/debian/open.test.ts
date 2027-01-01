import { newOpenLog, readOpenLog, refusedRoot } from "./open.js";

describe("newOpenLog", () => {
    test("gives each start an empty log only its owner reads, and answers what the last one wrote", async () => {
        const first = await newOpenLog("Some/App");
        await first.writeFile("first");
        expect((await first.stat()).mode & 0o777).toBe(0o600);
        await first.close();
        expect(await readOpenLog("Some/App")).toBe("first");

        const second = await newOpenLog("Some/App");
        await second.writeFile("second");
        await second.close();
        expect(await readOpenLog("Some/App")).toBe("second");
        expect(await readOpenLog("Never started")).toBe("");
    });
});

test("an explicit refusal to run as root warrants a user mapping, a general startup error does not", () => {
    expect(refusedRoot("[123:123:ERROR:zygote] Running as root without --no-sandbox is not supported.")).toBe(true);
    expect(refusedRoot("VLC is not supposed to be run as root. Sorry.")).toBe(true);
    expect(refusedRoot("Cannot open /root/.config")).toBe(false);
    expect(refusedRoot("Try --no-sandbox")).toBe(false);
});
