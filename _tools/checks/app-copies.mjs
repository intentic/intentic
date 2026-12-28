#!/usr/bin/env node
// What the Android app carries of the web is its generators' latest answer: the words in five languages, the colours and
// faces, the glyphs, how a board card says what holds it, the words of a conversation's name, the launcher's lotus. A
// change to any of those on the web is half done until the app's copy is written, and the mobile workflow alone said so,
// after the change had landed. The generators run beside each other: about two seconds for all of them.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { finish } from "./lib/report.mjs";
import { root } from "./lib/repo.mjs";

const SCRIPTS = "_editor/android-app/scripts";
const GENERATORS = ["standings", "strings", "theme", "glyphs", "conversation-ids", "icons"];

const answer = (name) =>
    new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [join(root, SCRIPTS, `${name}.mjs`), "--check"], { cwd: root, stdio: ["ignore", "ignore", "pipe"] });
        let said = "";
        child.stderr.on("data", (piece) => (said += piece));
        child.on("error", reject);
        child.on("close", (code) => resolve({ name, code, said }));
    });

const stale = (await Promise.all(GENERATORS.map(answer))).filter(({ code }) => code !== 0);
finish(
    [
        [
            "The Android app's copy of something the web changed is behind it (run the generator, which writes it)",
            stale.map(({ name, said }) => `node ${SCRIPTS}/${name}.mjs${said.trim() === "" ? "" : `: ${said.trim().split("\n")[0]}`}`),
        ],
    ],
    [`app-copies: ${GENERATORS.length} generators, every copy the app carries is the web's own`],
);
