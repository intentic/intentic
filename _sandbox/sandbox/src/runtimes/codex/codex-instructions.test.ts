import { codexInstructions, IMAGEGEN_NOTE } from "./codex-instructions.js";

// What Codex is sent when this sandbox has a system prompt: the two first-class thread fields, no file on disk.

test("nothing to say sends neither field", () => {
    // An empty object, not undefined-valued keys, which would reach thread/start as real overrides.
    expect(codexInstructions({}, false)).toEqual({});
});

test("a replacement rides as the base prompt, an addition as the developer message", () => {
    expect(codexInstructions({ systemPrompt: "You write release notes.", systemAppend: "Be brief." }, false)).toEqual({
        base: "You write release notes.",
        developer: "Be brief.",
    });
});

// Empty string is a legal prompt (the owner emptied the box), different from never asking for a replacement at all.
test("an emptied prompt still replaces, with nothing", () => {
    expect(codexInstructions({ systemPrompt: "" }, false)).toEqual({ base: "" });
});

// Codex names the copy under CODEX_HOME (the credentials folder); the daemon's copy in the workspace is the one to hand on.
test("a turn that can draw is told where its pictures are filed, after the daemon's additions", () => {
    expect(IMAGEGEN_NOTE).toContain("`.intentic/records/artifacts/imagegen/<same file name>`");
    expect(codexInstructions({ systemAppend: "Be brief." }, true)).toEqual({ developer: `Be brief.\n\n${IMAGEGEN_NOTE}` });
    expect(codexInstructions({ systemPrompt: "You draw." }, true)).toEqual({ base: "You draw.", developer: IMAGEGEN_NOTE });
    expect(codexInstructions({ systemAppend: "" }, true)).toEqual({ developer: IMAGEGEN_NOTE });
});
