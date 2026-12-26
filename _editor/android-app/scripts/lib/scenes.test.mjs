import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOKS, readArguments, sceneOf, stepOf, USUAL } from "./scenes.mjs";

const previews = [`board`, `conversation`, `phone`];
const asked = (...args) => readArguments(args, previews);

test(`a scene is a preview with its extras, however its am start line is written`, () => {
    const extras = [
        [`es`, `cards`, `odd`],
        [`ei`, `rows`, `60`],
    ];
    for (const line of [
        `board --es cards odd --ei rows 60`,
        `PreviewBoard --es cards 'odd' --ei rows 60`,
        `adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewBoard --es cards odd --ei rows 60`,
    ]) {
        const { activity, extras: read } = sceneOf(line, previews);
        assert.deepEqual({ activity, read }, { activity: `PreviewBoard`, read: extras });
    }
    assert.deepEqual(sceneOf(`board --es picture "two words"`, previews).extras, [[`es`, `picture`, `two words`]]);
});

test(`what cannot be drawn is refused with what could be`, () => {
    assert.throws(() => sceneOf(`bord`, previews), /no preview is called "bord"\. There are: board, conversation, phone/);
    assert.throws(() => sceneOf(`web`, previews), /web is not drawn here: a WebView/);
    assert.throws(() => sceneOf(`board --ez away yes`, previews), /"--ez away yes" is not an extra/);
    assert.throws(() => sceneOf(`board --es cards`, previews), /"--es cards" is not an extra/);
    assert.throws(() => asked(`board`, `--es`, `cards`, `odd`), /one quoted argument/);
    assert.throws(() => asked(`board`, `--looks`, `light,night`), /no look is called "night"\. There are: light, dark/);
    assert.throws(() => asked(`board`, `--looks`), /--looks takes a value/);
    assert.throws(() => asked(`--then`, `back`, `board`), /comes after the scene/);
});

test(`steps are taken on the scene before them, in order`, () => {
    const { scenes, looks } = asked(
        `board`,
        `--then`,
        `tap New agent`,
        `--then`,
        `type Fix it`,
        `conversation`,
        `--then`,
        `scroll down`,
        `--then`,
        `back`,
    );
    assert.deepEqual(
        scenes.map(({ steps }) => steps),
        [
            [
                [`tap`, `New agent`],
                [`type`, `Fix it`],
            ],
            [
                [`scroll`, `down`],
                [`back`, ``],
            ],
        ],
    );
    assert.deepEqual(
        scenes.map(({ title }) => title),
        [`board › tap New agent › type Fix it`, `conversation › scroll down › back`],
    );
    assert.deepEqual(
        looks.map(({ name }) => name),
        USUAL,
    );
    for (const wrong of [`tap`, `press OK`, `type`]) {
        assert.throws(() => stepOf(wrong), /is not a step/);
    }
});

test(`each scene's pictures are files of their own`, () => {
    const names = asked(
        `board`,
        `board --es cards odd`,
        `board --ez away true`,
        `board --ez away false`,
        `board`,
        `--then`,
        `back`,
        `board`,
    ).scenes.map(({ name }) => name);
    assert.deepEqual(names, [`board`, `board-cards-odd`, `board-away`, `board-away-false`, `board-back`, `board-6`]);
    // Two that shorten to the same name are still two.
    const long = `board --es picture ${`a`.repeat(80)}`;
    const both = asked(`${long}1`, `${long}2`).scenes.map(({ name }) => name);
    assert.equal(new Set(both).size, 2);
    // Cut short between two words, a name does not end on the dash.
    assert.equal(asked(`board --es a ${`b`.repeat(51)} --es c d`).scenes[0].name.at(-1), `b`);
});

test(`every look is a whole phone, and the usual ones are both schemes, a small one and a sideways one`, () => {
    for (const [name, look] of Object.entries(LOOKS)) {
        assert.deepEqual(Object.keys(look).toSorted(), [`buttons`, `dark`, `font`, `height`, `navigation`, `status`, `title`, `width`], name);
    }
    const usual = USUAL.map((name) => LOOKS[name]);
    assert.ok(
        usual.some(({ dark }) => dark) &&
            usual.some(({ dark }) => !dark) &&
            usual.some(({ width }) => width <= 320) &&
            usual.some(({ width, height }) => width > height),
    );
});
