#!/usr/bin/env node
// Draws the app's screens on this computer, with no phone and no emulator, and answers with one labelled picture per
// scene: the preview's fixture in light, dark, on a small phone with larger text, and sideways.
//
//   node _editor/android-app/scripts/screens.mjs board 'conversation --ez specimen true'
//   node _editor/android-app/scripts/screens.mjs board --then 'tap New agent' --then 'type Fix the login' --looks light,dark
//   node _editor/android-app/scripts/screens.mjs --list      # the previews, and what each takes
//
// The app's own Kotlin and core, run on the JVM by Robolectric (app/src/screens). What it cannot show is a phone's own:
// a WebView's page, the keyboard, notifications, another maker's fonts, and how fast anything is.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { ELSEWHERE, LOOKS, readArguments, USUAL } from "./lib/scenes.mjs";

const app = resolve(import.meta.dirname, `..`);
const folder = join(app, `app/src/preview/kotlin/dev/intentic/app`);
const out = join(app, `app/build/screens`);
const here = (path) => relative(process.cwd(), path);

// The activities among src/preview's files, by their short names.
const sources = readdirSync(folder)
    .filter((file) => /^Preview\w+\.kt$/u.test(file))
    .map((file) => ({ short: file.slice(`Preview`.length, -3).toLowerCase(), text: readFileSync(join(folder, file), `utf8`) }))
    .filter(({ text }) => /^class Preview\w+ : \w*Activity\(\)/mu.test(text));
const previews = sources.map(({ short }) => short).filter((short) => ELSEWHERE[short] === undefined);

const usage = () => {
    console.log(
        `Looks: ${Object.entries(LOOKS)
            .map(([name, { title }]) => `${name} (${title})`)
            .join(`, `)}. Without --looks: ${USUAL.join(`, `)}.`,
    );
    console.log(`Steps: --then 'tap <words>', 'hold <words>', 'type <text>', 'scroll down', 'scroll up', 'back'.\n`);
    for (const { short, text } of sources.filter((source) => previews.includes(source.short))) {
        const said = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*class Preview/u.exec(text)?.[1] ?? ``;
        console.log(
            `${short}\n${said
                .replaceAll(/^\s*\* ?/gmu, `    `)
                .trim()
                .replace(/^/u, `    `)}\n`,
        );
    }
};

// What a failed build says that names its cause: a compiler's lines, a test's own message, Gradle's reason.
const causes = (log) => {
    const lines = log.split(`\n`);
    const compiler = lines.filter((line) => line.startsWith(`e: `));
    if (compiler.length > 0) {
        return compiler;
    }
    const failed = lines.findIndex((line) => / > draw.* FAILED$/u.test(line));
    const wrong = lines.findIndex((line) => line.startsWith(`* What went wrong`));
    const from = failed === -1 ? wrong : failed;
    return from === -1 ? lines.slice(-20) : lines.slice(from, from + 12);
};

const draw = async (request) => {
    mkdirSync(out, { recursive: true });
    const [asked, drawn, log] = [`request.json`, `drawn.json`, `gradle.log`].map((name) => join(out, name));
    rmSync(drawn, { force: true });
    writeFileSync(asked, JSON.stringify({ out, ...request }));
    const child = spawn(`bash`, [join(app, `scripts/gradle.sh`), `:app:testDirectDebugUnitTest`, `-Pintentic.screens=${asked}`, `--console=plain`], {
        stdio: [`ignore`, `pipe`, `pipe`],
    });
    const file = createWriteStream(log);
    child.stdout.pipe(file, { end: false });
    child.stderr.pipe(file, { end: false });
    await new Promise((done) => child.on(`close`, done));
    await new Promise((done) => file.end(done));
    if (!existsSync(drawn)) {
        console.error(causes(readFileSync(log, `utf8`)).join(`\n`));
        console.error(`\nNothing was drawn. The whole build log: ${here(log)}`);
        return false;
    }
    const { scenes, errors } = JSON.parse(readFileSync(drawn, `utf8`));
    for (const { name, sheet, shots } of scenes) {
        console.log(here(sheet));
        for (const { look, notes } of shots) {
            notes.forEach((note) => console.log(`    ${look}: ${note}`));
        }
        console.log(`    each at 2 px a dp: ${here(join(out, name))}-{${shots.map(({ look }) => look).join(`,`)}}.png`);
    }
    errors.forEach((error) => console.log(`logged as an error: ${error}`));
    return scenes.every(({ shots }) => shots.every(({ failed }) => !failed));
};

const args = process.argv.slice(2);
if (args.length === 0 || args.includes(`--list`)) {
    usage();
} else {
    const began = Date.now();
    try {
        const request = readArguments(args, previews);
        if (request.scenes.length === 0) {
            throw new Error(`which screen? There are: ${previews.join(`, `)}`);
        }
        process.exitCode = (await draw(request)) ? 0 : 1;
        console.log(`${Math.round((Date.now() - began) / 1000)} s`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
    }
}
