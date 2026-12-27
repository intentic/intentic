import { newOpenLog, readOpenLog } from "./open.js";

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
