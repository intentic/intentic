// Pins which calls i18n-keys reads as asking for a message, since one it misses is reported as a message to delete.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asksIn, osAsksIn } from "./i18n-keys.mjs";

test("a literal key, a keypath and every branch of a choice are asks; a value handed to the message is not", () => {
    for (const [code, keys] of [
        ["t(`a.one`)", ["a.one"]],
        ["t('a.one', { count }, count)", ["a.one"]],
        ['<i18n-t keypath="a.one" />', ["a.one"]],
        // AlertMedia.vue, whose two messages the check asked to delete.
        ["t(item.kind === `video` ? `a.video` : `a.picture`)", ["a.video", "a.picture"]],
        ["t(open ? 'a.one' : 'a.two', { count })", ["a.one", "a.two"]],
        // PushReachHint.vue, whose first message of three the check asked to delete.
        ["t(\n    reach === `all`\n        ? `a.all`\n        : reach === `smart`\n          ? `a.smart`\n          : `a.asks`,\n)", ["a.all", "a.smart", "a.asks"]],
        ["t(a ? 'k.one' : b ? 'k.two' : c ? 'k.three' : 'k.four', { count })", ["k.one", "k.two", "k.three", "k.four"]],
        ["t(a ? b ? `k.one` : `k.two` : `k.three`)", ["k.one", "k.two", "k.three"]],
        ["t(`a.one`, { name: which === `h` ? `Hermes` : `OpenClaw` })", ["a.one"]],
        // accessWords.ts: a choice of a key's last word is no ask for that word.
        ["t(`a.line.${kind === `org` ? `one` : `two`}`)", []],
        ["t(`a.line.${kind === `org` ? `one` : two ? `three` : `four`}`, { count })", []],
        ["t(KEYS[kind])", []],
        ["format(`a.one`)", []],
    ]) {
        assert.deepEqual(asksIn(code).map(({ key }) => key), keys, code);
    }
});

test("Intentic OS's programs ask by a whole name in quotes, and its scripts behind `os say`", () => {
    const roots = ["bar", "lock"];
    const asks = (path, code) => {
        const { asked, prefixes } = osAsksIn(path, code, roots);
        return [asked.map(({ key }) => key), prefixes];
    };
    assert.deepEqual(asks("a.blood", 'words.text(if muted { "bar.muted" } else { "bar.sound" })'), [["bar.muted", "bar.sound"], []]);
    assert.deepEqual(asks("a.blood", 'words.text("bar.days.${DAYS[at]}")'), [[], ["bar.days."]]);
    // A field, a file, and words of another sort.
    assert.deepEqual(asks("a.blood", 'bar.now.sound == "/run/lock.pid" || name == "barge.in"'), [[], []]);
    assert.deepEqual(asks("screen-lock", "words=$(os say lock.enter lock.wrong) || exit"), [["lock.enter", "lock.wrong"], []]);
});
