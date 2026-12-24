// Pins which calls i18n-keys reads as asking for a message, since one it misses is reported as a message to delete.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asksIn } from "./i18n-keys.mjs";

test("a literal key, a keypath and both sides of a choice are asks; a value handed to the message is not", () => {
    for (const [code, keys] of [
        ["t(`a.one`)", ["a.one"]],
        ["t('a.one', { count }, count)", ["a.one"]],
        ['<i18n-t keypath="a.one" />', ["a.one"]],
        // AlertMedia.vue, whose two messages the check asked to delete.
        ["t(item.kind === `video` ? `a.video` : `a.picture`)", ["a.video", "a.picture"]],
        ["t(open ? 'a.one' : 'a.two', { count })", ["a.one", "a.two"]],
        ["t(`a.one`, { name: which === `h` ? `Hermes` : `OpenClaw` })", ["a.one"]],
        ["t(KEYS[kind])", []],
        ["format(`a.one`)", []],
    ]) {
        assert.deepEqual(asksIn(code).map(({ key }) => key), keys, code);
    }
});
