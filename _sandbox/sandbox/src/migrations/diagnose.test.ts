import { diagnoseArchive } from "./diagnose.js";

const files = (...paths: string[]): Map<string, Buffer> => new Map(paths.map((path) => [path, Buffer.from("x")]));

/* Each of these is a real mistake with a different next move. */
test.each([
    ["nothing", files(), "empty"],
    ["the workspace folder alone", files("SOUL.md", "memory/2026-01-01.md", "skills/x/SKILL.md"), "SOUL.md"],
    ["a whole home directory", files(...Array.from({ length: 13 }, (_, index) => `folder${index}/file.txt`)), "whole home directory"],
    ["something else", files("myproject/readme.md", "myproject/src/index.ts"), "2 files and found no assistant settings file. The archive holds: myproject"],
])("an archive holding %s is told apart from the others", (_what, held, says) => {
    expect(diagnoseArchive(held)).toContain(says);
});
