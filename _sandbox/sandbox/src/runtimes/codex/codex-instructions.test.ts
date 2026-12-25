import { codexInstructions, IMAGEGEN_NOTE } from "./codex-instructions.js";

// What Codex is sent when this sandbox has a system prompt: the two first-class thread fields, no file on disk.
test.each([
    // An empty object, not undefined-valued keys, which would reach thread/start as real overrides.
    [{}, false, {}],
    [{ systemPrompt: "You write release notes.", systemAppend: "Be brief." }, false, { base: "You write release notes.", developer: "Be brief." }],
    // Empty string is a legal prompt (the owner emptied the box), different from never asking for a replacement at all.
    [{ systemPrompt: "" }, false, { base: "" }],
    // A turn that can draw is told where its pictures are filed, after the daemon's additions.
    [{ systemAppend: "Be brief." }, true, { developer: `Be brief.\n\n${IMAGEGEN_NOTE}` }],
    [{ systemPrompt: "You draw.", systemAppend: "" }, true, { base: "You draw.", developer: IMAGEGEN_NOTE }],
])("%j, able to draw: %s", (spec, draws, sent) => {
    expect(codexInstructions(spec, draws)).toEqual(sent);
});
