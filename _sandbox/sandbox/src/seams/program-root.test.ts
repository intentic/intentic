import { lastingProgramPath, programPath, programRootOf } from "./program-root.js";

describe("the running program's root", () => {
    it("is the folder netd switched to, and nothing for the image's own program or a checkout", () => {
        expect(programRootOf("/opt/intentic/programs/1.498.0-0123456789ab/opt/sandbox/dist/seams/program-root.js")).toBe(
            "/opt/intentic/programs/1.498.0-0123456789ab",
        );
        expect(programRootOf("/opt/sandbox/dist/seams/program-root.js")).toBe("");
        expect(programRootOf("/work/intentic/_sandbox/sandbox/src/seams/program-root.ts")).toBe("");
    });

    it("leaves the image's places as they are when the image's program runs", () => {
        expect(programPath("/opt/castd/bin/castd")).toBe("/opt/castd/bin/castd");
        expect(lastingProgramPath("/opt/sandbox/heavy-shims")).toBe("/opt/sandbox/heavy-shims");
    });
});
