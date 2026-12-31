// THE THREE PROGRAMS on the screen of /os/, each really running: Blender, the Windows build of Notepad++ in Wine, and
// SuperTuxKart playing itself, with the clip that goes on from its picture. A night takes one again when its makers have
// released another version or its scene here was changed (os/taken.json says what the pictures show), and no other night
// downloads anything.
//
//   pnpm -C _site/site shots:programs                 the ones that are due
//   pnpm -C _site/site shots:programs os-game         that one, due or not
//   pnpm -C _site/site shots:programs --due           says which are due, as JSON, and takes none; DUE=<that> takes them
//
// Needs Xvfb, Wine, libfaketime, an ffmpeg with x11grab and Liberation Mono (nightly.yml, `program-shots`, installs them), and no
// graphics card.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { repoRoot } from "@intentic/constants/node";
import { keep } from "./keep.mjs";
import { download, newest } from "./os/releases.mjs";
import { openScreen, wait } from "./os/screen.mjs";

const run = promisify(execFile);
const ASSETS = join(repoRoot(import.meta.url), "_site/site/src/assets");
const HERE = join(import.meta.dirname, "os");
const TAKEN = join(HERE, "taken.json");
const FFMPEG = process.env.FFMPEG ?? "/usr/bin/ffmpeg";
const FAKETIME = process.env.FAKETIME_LIB ?? "/usr/lib/x86_64-linux-gnu/faketime/libfaketimeMT.so.1";

// What stands under the tabs: 1600×860 at one and a half.
const UNDER_TABS = { width: 2400, height: 1290 };
const picture = (name) => join(ASSETS, `product/sunset/${name}.webp`);
const scene = (file) => readFileSync(join(HERE, file), "utf8");

const onScreen = async (size, work) => {
    const screen = await openScreen(size);
    try {
        return await work(screen);
    } finally {
        await screen.stop();
    }
};

// NOTEPAD++. Without a window manager its title bar stays on the screen; the page's tabs stand there.
const TITLE_BAR = 44;
const inWine = (path) => `Z:${path.replaceAll("/", "\\")}`;
const NPP_CONFIG = (theme) => `<?xml version="1.0" encoding="UTF-8" ?>
<NotepadPlus>
    <GUIConfigs>
        <GUIConfig name="AppPosition" x="-1" y="-1" width="${UNDER_TABS.width + 2}" height="${UNDER_TABS.height + TITLE_BAR + 3}" isMaximized="yes" />
        <GUIConfig name="noUpdate" intervalDays="15" nextUpdateDate="20990101">yes</GUIConfig>
        <GUIConfig name="RememberLastSession">no</GUIConfig>
        <GUIConfig name="ToolBar" visible="yes">standard</GUIConfig>
        <GUIConfig name="DarkMode" enable="yes" colorTone="0" enableWindowsMode="no" darkThemeName="DarkModeDefault.xml" darkToolBarIconSet="0" darkTabIconSet="2" darkTabUseTheme="no" />
        <GUIConfig name="stylerTheme" path="${theme}" />
        <GUIConfig name="ScintillaPrimaryView" lineNumberMargin="show" bookMarkMargin="hide" indentGuideLine="show" folderMarkStyle="box" isChangeHistoryEnabled="0" currentLineIndicator="1" currentLineFrameWidth="1" edge="no" zoom="0" />
    </GUIConfigs>
</NotepadPlus>
`;
// Its own dark theme on this page's night, in a type Wine has.
const NPP_THEME = [
    [/bgColor="3F3F3F"/gu, 'bgColor="1E2029"'],
    [/bgColor="(?:000000|0C0C0C|101010)"/gu, 'bgColor="191B23"'],
    [/fontName="(?:Consolas)?"/gu, 'fontName="Liberation Mono"'],
    [/(name="Default Style"[^>]*fontSize=)"10"/u, '$1"13"'],
];

// THE GAME, at sixty different pictures a second on a processor alone: its clock runs slow, and the camera as much slower.
// Four cores at a fiftieth of its speed took it without a stutter, in five minutes (2026-12-31).
const RACE = { width: 1518, height: 816 };
const FPS = 60;
const SECONDS = 4.32;
/** Of the game's own time, from the first move on the grid to the first picture: the field has spread out by then. */
const INTO_THE_RACE = 0.9;
const SAME_AS_LAST = 0.02;
const RACE_ARGS = [
    ..."-R --xmas=2 --track=candela_city --numkarts=6 --laps=3 --kart=tux --difficulty=2 --profile-laps=3 --windowed --seed=4".split(" "),
    `--screensize=${RACE.width}x${RACE.height}`,
];

const programs = {
    "os-linux-app": {
        program: "blender",
        scene: [scene("lotus.py")],
        async take(folder) {
            const [build] = readdirSync(folder);
            const image = await onScreen(UNDER_TABS, async (screen) => {
                const { width, height } = UNDER_TABS;
                const args = `--gpu-backend opengl --factory-startup --window-geometry 0 0 ${width} ${height} --python`.split(" ");
                const blender = screen.start(join(folder, build, "blender"), [...args, join(HERE, "lotus.py")]);
                await screen.finished(blender);
                return screen.photograph().png().toBuffer();
            });
            await keep(image, picture("os-linux-app"));
        },
    },
    "os-windows-app": {
        program: "notepad++",
        scene: [scene("pond.py"), scene("npp.reg"), NPP_CONFIG(""), String(NPP_THEME)],
        async take(folder) {
            const theme = join(folder, "themes/DarkModeDefault.xml");
            writeFileSync(
                theme,
                NPP_THEME.reduce((words, [from, to]) => words.replace(from, to), readFileSync(theme, "utf8")),
            );
            writeFileSync(join(folder, "config.xml"), NPP_CONFIG(inWine(theme)));
            const { width, height } = UNDER_TABS;
            const image = await onScreen({ width, height: height + TITLE_BAR }, async (screen) => {
                // Neither of the two Wine would ask to download: Notepad++ is no .NET program and shows no web page.
                const wine = { cwd: folder, env: { WINEDEBUG: "-all", WINEDLLOVERRIDES: "mscoree=;mshtml=" } };
                await screen.done(screen.start("wine", ["regedit", "/S", inWine(join(HERE, "npp.reg"))], wine));
                // Wine reads the dots per inch once, as it starts.
                await screen.done(screen.start("wineserver", ["--wait"], wine));
                const editor = screen.start("wine", ["notepad++.exe", "-nosession", "-noPlugin", inWine(join(HERE, "pond.py"))], wine);
                await screen.finished(editor);
                return screen.photograph().extract({ left: 0, top: TITLE_BAR, width, height }).png().toBuffer();
            });
            await keep(image, picture("os-windows-app"));
        },
    },
    "os-game": {
        program: "supertuxkart",
        scene: [...RACE_ARGS, SECONDS, INTO_THE_RACE].map(String),
        async take(folder) {
            const game = join(folder, readdirSync(folder)[0]);
            const film = join(folder, "race.mkv");
            const rate = Math.min(0.06, availableParallelism() / 200);
            await onScreen(RACE, async (screen) => {
                const race = screen.start(join(game, "bin/supertuxkart"), RACE_ARGS, {
                    cwd: game,
                    env: {
                        SUPERTUXKART_DATADIR: game,
                        SUPERTUXKART_ASSETS_DIR: join(game, "data/"),
                        LD_LIBRARY_PATH: join(game, "lib"),
                        LD_PRELOAD: FAKETIME,
                        FAKETIME: `+0 x${rate}`,
                        FAKETIME_DONT_RESET: "1",
                    },
                });
                await screen.moving(race, { every: 1_000 / FPS / rate });
                await wait((INTO_THE_RACE * 1_000) / rate);
                const grab = ["-f", "x11grab", "-draw_mouse", "0", "-framerate", `${FPS * rate}`, "-video_size", `${RACE.width}x${RACE.height}`];
                const lossless = ["-vf", `setpts=N/${FPS}/TB`, "-r", `${FPS}`, "-c:v", "libx264rgb", "-qp", "0", "-preset", "ultrafast"];
                await run(FFMPEG, ["-v", "error", "-y", ...grab, "-t", `${SECONDS / rate}`, "-i", screen.display, ...lossless, film]);
                race.alive();
            });
            const { stdout } = await run(FFMPEG, ["-v", "error", "-i", film, "-f", "framemd5", "-"], { maxBuffer: 2 ** 24 });
            const frames = stdout
                .split("\n")
                .filter((line) => line !== "" && !line.startsWith("#"))
                .map((line) => line.split(",").at(-1)?.trim());
            const repeated = frames.filter((sum, at) => sum === frames[at - 1]).length;
            if (frames.length < FPS * SECONDS - 2 || repeated > frames.length * SAME_AS_LAST) {
                throw new Error(`the race stutters: ${repeated} of ${frames.length} pictures are the one before again`);
            }
            const first = join(folder, "first.png");
            await run(FFMPEG, ["-v", "error", "-y", "-i", film, "-frames:v", "1", first]);
            const small = ["-vf", "scale=1280:-2", "-c:v", "libx264", "-preset", "veryslow", "-crf", "30", "-pix_fmt", "yuv420p"];
            const clip = join(folder, "kart.mp4");
            await run(FFMPEG, ["-v", "error", "-y", "-i", film, ...small, "-movflags", "+faststart", "-an", clip]);
            // Both or neither: the clip starts on the frame the picture shows.
            await keep(readFileSync(first), picture("os-game"), { force: true });
            writeFileSync(join(ASSETS, "os/kart.mp4"), readFileSync(clip));
        },
    },
};

const sceneOf = (name) => createHash("sha256").update(JSON.stringify(programs[name].scene)).digest("hex").slice(0, 16);
const taken = existsSync(TAKEN) ? JSON.parse(readFileSync(TAKEN, "utf8")) : {};

const { values, positionals } = parseArgs({ allowPositionals: true, options: { due: { type: "boolean", default: false } } });
const strange = positionals.filter((name) => programs[name] === undefined);
if (strange.length > 0) {
    console.error(`No picture ${strange.join(", ")} (there are ${Object.keys(programs).join(", ")})`);
    process.exit(2);
}

/** The pictures to take, each with the release to take it of. */
const due = async () => {
    const names = positionals.length > 0 ? positionals : Object.keys(programs);
    const each = await Promise.all(names.map(async (name) => ({ name, ...(await newest[programs[name].program]()) })));
    const moved = ({ name, version }) => taken[name]?.version !== version || taken[name]?.scene !== sceneOf(name);
    return each.filter((one) => positionals.length > 0 || moved(one));
};

const take = async ({ name, version, ...release }) => {
    const folder = mkdtempSync(join(tmpdir(), "program-"));
    try {
        const file = join(folder, "download");
        const unpacked = join(folder, "unpacked");
        mkdirSync(unpacked);
        await download(release, file);
        await (release.url.endsWith(".zip") ? run("unzip", ["-q", file, "-d", unpacked]) : run("tar", ["-xf", file, "-C", unpacked]));
        rmSync(file);
        await programs[name].take(unpacked);
        taken[name] = { version, scene: sceneOf(name) };
        console.log(`  took ${name}, of ${version}`);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
};

const wanted = process.env.DUE ? JSON.parse(process.env.DUE) : await due();
if (values.due) {
    console.log(JSON.stringify(wanted));
} else {
    // One at a time: the race is only smooth with the processor to itself.
    for (const one of wanted) {
        try {
            await take(one);
        } catch (error) {
            process.exitCode = 1;
            console.error(`  FAILED ${one.name}: ${error instanceof Error ? error.message : error}`);
        }
    }
    writeFileSync(TAKEN, `${JSON.stringify(taken, null, 4)}\n`);
    if (wanted.length === 0) {
        console.log("  every program is as its picture shows it");
    }
}
