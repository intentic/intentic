// What scripts/screens.mjs is asked to draw, read off its command line into the request src/screens reads. A scene is a
// preview activity (src/preview) by its short name with the extras `adb shell am start` would carry; a look is a size,
// a scheme and a text size to draw it in.

// 384×832 dp with three buttons is the owner's phone. 320×640 is the smallest a phone in use has, with Android's second
// larger text; its gestures bar and the others' buttons are the two a screen must leave room for.
const phone = { width: 384, height: 832, dark: false, font: 1, status: 32, navigation: 48, buttons: true };
export const LOOKS = {
    light: { ...phone, title: `Light · 384×832 dp` },
    dark: { ...phone, title: `Dark · 384×832 dp`, dark: true },
    small: { ...phone, title: `Small, text 1.3× · 320×640 dp`, width: 320, height: 640, font: 1.3, status: 24, navigation: 24, buttons: false },
    sideways: { ...phone, title: `Sideways, dark · 832×384 dp`, width: 832, height: 384, dark: true, status: 24 },
    large: { ...phone, title: `Text 2× · 384×832 dp`, font: 2 },
    tall: { ...phone, title: `Tall, for a long stretch at once · 384×2400 dp`, height: 2400 },
    tablet: { ...phone, title: `Tablet · 800×1280 dp`, width: 800, height: 1280, status: 24, navigation: 24, buttons: false },
};
export const USUAL = [`light`, `dark`, `small`, `sideways`];

// Previews with nothing to draw here, and why.
export const ELSEWHERE = {
    notify: `the phone draws notifications, not the app`,
    web: `a WebView draws nothing off a phone`,
    look: `it only sets the look a phone's app wears`,
};

const STEPS = [`tap`, `hold`, `type`, `scroll`, `back`];
const EXTRAS = { "--es": /^/u, "--ez": /^(?:true|false)$/u, "--ei": /^-?\d+$/u, "--ef": /^-?\d+(?:\.\d+)?$/u };

// A shell-like line's words: spaces part them, but not inside quotes.
const wordsOf = (line) => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)].map(([, double, single, bare]) => double ?? single ?? bare);

const slug = (words) =>
    words
        .join(`-`)
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, `-`)
        .slice(0, 60)
        .replaceAll(/^-|-$/gu, ``);

/** One scene: `board --es cards odd`, `PreviewBoard --es cards odd` or the whole `am start -n …` line. `previews` are the short names there are. */
export const sceneOf = (line, previews) => {
    const words = wordsOf(line).filter((word) => ![`adb`, `shell`, `am`, `start`, `-n`, `-S`, `-W`].includes(word));
    const [asked = ``, ...rest] = words;
    const short = asked
        .replace(/^.*[./]/u, ``)
        .replace(/^Preview/u, ``)
        .toLowerCase();
    if (ELSEWHERE[short] !== undefined) {
        throw new Error(`${short} is not drawn here: ${ELSEWHERE[short]}`);
    }
    if (!previews.includes(short)) {
        throw new Error(`no preview is called "${asked}". There are: ${previews.join(`, `)}`);
    }
    const extras = [];
    while (rest.length > 0) {
        const [kind, key, value] = rest.splice(0, 3);
        if (EXTRAS[kind] === undefined || value === undefined || !EXTRAS[kind].test(value)) {
            throw new Error(
                `"${[kind, key, value].filter((word) => word !== undefined).join(` `)}" is not an extra: --es name word, --ez name true, --ei name 3 or --ef name 1.5`,
            );
        }
        extras.push([kind.slice(2), key, value]);
    }
    return { short, title: line, activity: `Preview${short[0].toUpperCase()}${short.slice(1)}`, extras, steps: [] };
};

/** One step taken on the open screen: `tap New agent`, `type hello`, `scroll down`, `back`. */
export const stepOf = (line) => {
    const [, what = ``, rest = ``] = /^(\S+)\s*(.*)$/su.exec(line.trim()) ?? [];
    if (!STEPS.includes(what) || (rest === `` && [`tap`, `hold`, `type`].includes(what))) {
        throw new Error(`"${line}" is not a step: tap <words>, hold <words>, type <text>, scroll down, scroll up or back`);
    }
    return [what, rest];
};

/** The command line as scenes and looks. */
export const readArguments = (args, previews) => {
    const scenes = [];
    let looks = USUAL;
    const rest = [...args];
    const next = (flag) => {
        if (rest.length === 0) {
            throw new Error(`${flag} takes a value`);
        }
        return rest.shift();
    };
    while (rest.length > 0) {
        const word = rest.shift();
        if (word === `--looks`) {
            looks = next(word).split(`,`);
        } else if (word === `--then`) {
            const step = next(word);
            if (scenes.length === 0) {
                throw new Error(`--then comes after the scene it is taken on`);
            }
            scenes.at(-1).steps.push(stepOf(step));
        } else if (word.startsWith(`--`)) {
            throw new Error(`there is no ${word}. A scene with extras is one quoted argument: "board --es cards odd"`);
        } else {
            scenes.push(sceneOf(word, previews));
        }
    }
    const unknown = looks.find((look) => LOOKS[look] === undefined);
    if (unknown !== undefined) {
        throw new Error(`no look is called "${unknown}". There are: ${Object.keys(LOOKS).join(`, `)}`);
    }
    const names = new Set();
    return {
        looks: looks.map((name) => ({ name, ...LOOKS[name] })),
        scenes: scenes.map(({ short, title, ...scene }, at) => {
            // A flag that is on is named alone: `board-away`, not `board-away-true`.
            const said = scene.extras.flatMap(([kind, key, value]) => (kind === `ez` && value === `true` ? [key] : [key, value]));
            const plain = slug([short, ...said, ...scene.steps.flat()]);
            const name = names.has(plain) ? `${plain}-${at + 1}` : plain;
            names.add(name);
            return { name, title: [title, ...scene.steps.map((step) => step.join(` `).trim())].join(` › `), ...scene };
        }),
    };
};
