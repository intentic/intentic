// `preview demo <page>...`: the pages of this conversation's demo as pictures, and what is wrong with them in words.
//
// Every page is taken in each look at each size once it says it has settled (the editor's own word for it,
// `window.intenticPage`, _editor/web/src/shell/agentPage.ts), never after a fixed wait. One loaded page serves every
// page that asks for the same states: a load is ~3,400 modules and 3 to 7 s on an idle machine, a move inside the running
// app, a change of look and a change of size are each well under a second. A page with states of its own
// (`?backup=hook`), and every size of a run with steps, gets a fresh load, since both are what the page starts from.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { detectEngines, decode, save } from "../../../_sandbox/sandbox/bin/glance-engine.mjs";
import { canvas, drawRgba, drawText, fitRows, fitText, GLYPH_W } from "../../../_sandbox/sandbox/bin/glance-raster.mjs";
import { DEMO_STATES } from "../src/states.ts";

export const PICTURES_USAGE = `preview demo <page>... [--look L,L] [--size S,S] [--do STEP]... [--of REGION] [--full] [--set K=V]...

  Pictures of pages of this conversation's demo (started if it is not running), on one labelled sheet, with console
  errors, what the layout cut off or pushed out of the window, controls with no name, and what a page still waited for.
  A page is an address inside the demo's sandbox (agents, 'settings/agent?section=jobs'), or one from the app's root with
  a leading slash (/home, /kit). A state goes in its query ('workspace?panel=changes&backup=hook'): preview demo --states

  --look   light, dark, silver or sunset                (light,dark)
  --size   desktop (1440x900), phone (390x844, touch) or WxH     (desktop,phone)
  --do     a step before the picture, repeatable, in order: 'click NAME', 'hover NAME', 'type FIELD=TEXT', 'press KEY',
           'scroll NAME', 'wait TEXT'. NAME is what the control says or is labelled; 'NAME #2' the second of several; a CSS
           selector works too
  --of     only this part: a dialog, section or panel by its title or label, or a CSS selector
  --full   the window made as tall as the page's own scrolled content
  --set    a stored preference before the page loads, like ui-audience=maker`;

const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, touch: true } };
const OPTIONS = {
    look: { type: "string", default: "light,dark" },
    size: { type: "string", default: "desktop,phone" },
    do: { type: "string", multiple: true, default: [] },
    of: { type: "string" },
    full: { type: "boolean", default: false },
    set: { type: "string", multiple: true, default: [] },
};

// Loads at once: past this they only share the one server's thread.
const WORKERS = 3;
const LOAD_MS = 90_000;
// How long a page just loaded may take to settle; its code is still arriving, slowly on a loaded machine.
const ARRIVE_MS = 60_000;
const LOADS = 3;
const STEP_MS = 4_000;
const WAIT_TEXT_MS = 15_000;
const TALLEST = 4_000;
// What one image Read shows whole and legible; more pictures than that go on a second sheet.
const SHEET = { maxSide: 2_000, maxPixels: 2_400_000, maxBytes: 1_500_000 };
const LEGIBLE = 0.5;
const LISTED = 8;

/** A request that cannot be carried out as written. */
export class PicturesError extends Error {}

const listOf = (text) =>
    text
        .split(",")
        .map((each) => each.trim())
        .filter((each) => each !== "");

const sizeOf = (name) => {
    const known = SIZES[name];
    const [, width, height] = /^(\d{2,4})x(\d{2,4})$/u.exec(name) ?? [];
    if (known === undefined && width === undefined) {
        throw new PicturesError(`--size is desktop, phone or WxH, not "${name}"`);
    }
    return { name, ...(known ?? { width: Number(width), height: Number(height), ...(Number(width) < 768 && { touch: true }) }) };
};

const STEP = /^(click|hover|type|press|scroll|wait)\s+(.+)$/su;
const stepOf = (text) => {
    const [, verb, rest] = STEP.exec(text.trim()) ?? [];
    if (verb === undefined) {
        throw new PicturesError(`a step is click, hover, type, press, scroll or wait and what: not "${text}"`);
    }
    const [field, ...typed] = rest.split("=");
    if (verb === "type" && typed.length === 0) {
        throw new PicturesError(`type takes FIELD=TEXT, not "${rest}"`);
    }
    return { text, verb, name: verb === "type" ? field.trim() : rest.trim(), typed: typed.join("=") };
};

// A page as asked, its states split from its address; a state it does not have is refused, not drawn as the ordinary page.
export const pageOf = (asked) => {
    const inside = asked.replace(/^https?:\/\/[^/]+/u, "").replace(/^\/demo(?=\/|$)/u, "");
    const url = new URL(inside.startsWith("/") ? inside : `/s/demo/${inside}`, "http://demo");
    const states = new URLSearchParams();
    for (const [name, value] of Array.from(url.searchParams)) {
        const state = DEMO_STATES[name];
        if (state === undefined) {
            continue;
        }
        if (Array.isArray(state.values) && !state.values.includes(value)) {
            throw new PicturesError(`${name} has no "${value}"; it has ${state.values.join(", ")}`);
        }
        states.set(name, value);
        url.searchParams.delete(name);
    }
    if (!states.has("run")) {
        states.set("run", "at-once");
    }
    states.sort();
    return { label: asked.replace(/^\/(demo\/)?s\/demo\//u, ""), path: `${url.pathname}${url.search}${url.hash}`, states: states.toString() };
};

/** Every state the demo can be asked for, one line each. */
export const statesText = () =>
    Object.entries(DEMO_STATES)
        .map(
            ([name, state]) =>
                `${name}=${Array.isArray(state.values) ? state.values.join("|") : `<${state.values.any}>`}\n    ${state.what} (src/${state.at})`,
        )
        .join("\n");

// What a picture is called: only what tells it from the others, since its label has the width of the picture and a row of
// states of one page otherwise reads the same in every cell. What they all share is said once.
const namesFor = (pages, sizes, looks) => {
    let same = 0;
    while (pages.length > 1 && pages.every((page) => page[same] !== undefined && page[same] === pages[0][same])) {
        same += 1;
    }
    // Back to where a part of the address begins, so no word is cut in two.
    const shared = /^.*[/?&]/su.exec(pages[0]?.slice(0, same) ?? "")?.[0] ?? "";
    const several = [pages.length > 1, sizes.length > 1, looks.length > 1];
    const varying = (parts) => parts.filter((part, index) => several[index] && part !== "").join("  ");
    return {
        shared: [pages.length > 1 ? shared.replace(/[/?&]$/u, "") : pages[0], several[1] ? "" : sizes[0], several[2] ? "" : looks[0]]
            .filter((part) => part !== "")
            .join(", "),
        labelOf: (page, size, look) => varying([page.slice(shared.length), size, look]),
    };
};

const plan = (args) => {
    const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
    const steps = values.do.map(stepOf);
    const sizes = listOf(values.size).map(sizeOf);
    const pages = positionals.map(pageOf);
    const sets = values.set.map((each) => {
        const [key, ...rest] = each.split("=");
        if (rest.length === 0) {
            throw new PicturesError(`--set takes KEY=VALUE, not "${each}"`);
        }
        return [key, rest.join("=")];
    });
    // Desktop sizes before touch ones: a page told it is a touch screen does not go back to a mouse.
    const shots = pages.flatMap((page, at) => sizes.map((size) => ({ page, size, at })));
    const jobs = new Map();
    for (const shot of shots) {
        const key = steps.length > 0 ? JSON.stringify([shot.at, shot.size.name]) : shot.page.states;
        jobs.set(key, [...(jobs.get(key) ?? []), shot]);
    }
    const looks = listOf(values.look);
    const naming = namesFor(
        pages.map((page) => page.label),
        sizes.map((size) => size.name),
        looks,
    );
    const mouseFirst = (shot) => (shot.size.touch === true ? 1 : 0);
    return {
        looks,
        sizes,
        ...naming,
        steps,
        of: values.of,
        full: values.full,
        sets,
        shots,
        jobs: [...jobs.values()].map((mine) => mine.toSorted((a, b) => mouseFirst(a) - mouseFirst(b))),
    };
};

// ---- one page ------------------------------------------------------------------------------------------------------

const firstLine = (error) =>
    String(error?.message ?? error)
        .replace(/^(page|locator|elementHandle|jsHandle)\.\w+: (Error: )?/u, "")
        .split("\n")[0]
        .slice(0, 300);

// A request the connection dropped, not the page: a container starting on the machine changes its network, and the
// browser then ends every request in flight; a preview started again does the same.
const DROPPED = /ERR_(NETWORK_CHANGED|CONNECTION_(RESET|CLOSED|REFUSED|ABORTED)|EMPTY_RESPONSE)/u;

// What the console says that a person changing the page would want to know: errors, Vue's warnings, the demo's own notes.
const heard = (page, sink) => {
    page.on("pageerror", (error) => sink(`uncaught: ${firstLine(error)}`));
    page.on("console", (message) => {
        const text = message.text();
        if (DROPPED.test(text)) {
            return;
        }
        if (message.type() === "error" || (message.type() === "warning" && /^\[(Vue warn|demo|vue)/u.test(text))) {
            sink(`${message.type()}: ${text.replace(/\s+/gu, " ").slice(0, 300)}`);
        }
    });
};

const overlayOf = (page) =>
    page.evaluate(() => document.querySelector("vite-error-overlay")?.shadowRoot?.querySelector(".message")?.textContent ?? undefined);

// The page asked for, until the editor in it answers or the server says it does not compile. One module missing and the
// editor never starts, so a load with a dropped request is made again instead of waited out.
const arrival = async (page, href) => {
    try {
        await page.goto(href, { waitUntil: "commit", timeout: LOAD_MS });
        const up = await page.waitForFunction(
            () => (window.intenticPage === undefined ? document.querySelector("vite-error-overlay") && "broken" : "up"),
            undefined,
            { timeout: LOAD_MS, polling: 100 },
        );
        return await up.jsonValue();
    } catch (error) {
        if (DROPPED.test(error.message)) {
            return "dropped";
        }
        throw error;
    }
};

const dropped = (page) =>
    new Promise((resolve) => {
        page.on("requestfailed", (request) => DROPPED.test(request.failure()?.errorText ?? "") && resolve("dropped"));
    });

// Loads the demo at a page with its states, from nothing stored, and waits for the editor to say it is there. A page that
// does not compile says so at once instead of never.
const load = async (context, base, shot, sets, sink) => {
    const page = await context.newPage();
    heard(page, sink);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Storage.clearDataForOrigin", { origin: new URL(base).origin, storageTypes: "local_storage,indexeddb" });
    if (sets.length > 0) {
        await page.addInitScript((pairs) => {
            for (const [key, value] of pairs) {
                localStorage.setItem(key, value);
            }
        }, sets);
    }
    await page.setViewportSize({ width: shot.size.width, height: shot.size.height });
    const { path, states } = shot.page;
    const joined =
        states === "" ? path : path.replace(/^([^?#]*)(\?[^#]*)?/u, (_all, at, query) => `${at}${query === undefined ? "?" : `${query}&`}${states}`);
    const href = new URL(joined.slice(1), base).href;
    for (let left = LOADS; ; left -= 1) {
        const outcome = await Promise.race([arrival(page, href), dropped(page)]);
        if (outcome === "up") {
            return { page, cdp };
        }
        if (outcome === "broken") {
            throw new PicturesError(`the page does not compile: ${((await overlayOf(page)) ?? "").trim().slice(0, 600)}`);
        }
        if (left === 1) {
            throw new PicturesError(`the page's requests were dropped ${String(LOADS)} loads in a row`);
        }
    }
};

const settle = (page, within) => page.evaluate((giveUp) => window.intenticPage.settled(giveUp), within);

const elementFor = async (page, name, sought) =>
    (await page.evaluateHandle(([asked, kind]) => window.intenticPage.named(asked, kind), [name, sought])).asElement();

const VERBS = {
    click: async (page, { name }) => (await elementFor(page, name, "press")).click({ timeout: STEP_MS }),
    hover: async (page, { name }) => (await elementFor(page, name, "press")).hover({ timeout: STEP_MS }),
    type: async (page, { name, typed }) => (await elementFor(page, name, "field")).fill(typed, { timeout: STEP_MS }),
    press: (page, { name }) => page.keyboard.press(name),
    scroll: async (page, { name }) => (await elementFor(page, name, "region")).evaluate((element) => element.scrollIntoView({ block: "start" })),
    wait: (page, { name }) => page.getByText(name).first().waitFor({ timeout: WAIT_TEXT_MS }),
};

// The steps in order, each on a settled page; the first that cannot be done ends them, and the picture is of where it stopped.
const walk = async (page, steps) => {
    for (const [index, step] of steps.entries()) {
        try {
            await VERBS[step.verb](page, step);
        } catch (error) {
            return `step ${String(index + 1)}, "${step.text}": ${firstLine(error)}`;
        }
        await settle(page);
    }
    return undefined;
};

// The window made tall enough for the largest thing in it that scrolls down, twice, since a taller window can draw more.
const grow = async (page, size) => {
    let { height } = size;
    for (let round = 0; round < 2; round += 1) {
        const more = await page.evaluate(() => {
            const scrollers = [...document.querySelectorAll("*")].filter(
                (each) => /auto|scroll/u.test(getComputedStyle(each).overflowY) && each.scrollHeight > each.clientHeight + 1,
            );
            const largest = scrollers.toSorted((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
            return largest === undefined ? 0 : largest.scrollHeight - largest.clientHeight;
        });
        if (more === 0 || height >= TALLEST) {
            return;
        }
        height = Math.min(TALLEST, height + more);
        await page.setViewportSize({ width: size.width, height });
        await settle(page);
    }
};

const shoot = async (page, file, of) => {
    if (of !== undefined) {
        try {
            const element = await elementFor(page, of, "region");
            await element.screenshot({ path: file, timeout: STEP_MS });
            const box = await element.boundingBox();
            return { width: Math.round(box.width), height: Math.round(box.height) };
        } catch (error) {
            await page.screenshot({ path: file });
            return { ...page.viewportSize(), trouble: `--of "${of}": ${firstLine(error)}; the whole window is shown` };
        }
    }
    await page.screenshot({ path: file });
    return page.viewportSize();
};

// ---- a run ---------------------------------------------------------------------------------------------------------

const fileOf = (number) => `${String(number).padStart(2, "0")}.png`;

// One page load's pictures: each of its pages at each of its sizes, in every look.
const work = async (context, job, run, record) => {
    let open;
    let current = [];
    const sink = (line) => record.said(line, current);
    try {
        for (const [index, shot] of job.entries()) {
            const names = run.looks.map((look) => record.numberOf(shot, look));
            current = names;
            const { page: asked, size } = shot;
            if (open === undefined) {
                open = await load(context, run.base, shot, run.sets, sink);
            }
            const { page, cdp } = open;
            if (size.touch === true) {
                await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            }
            await page.setViewportSize({ width: size.width, height: size.height });
            if (index > 0) {
                const landed = await page.evaluate((path) => window.intenticPage.visit(path), asked.path);
                if (landed.split("?")[0] !== asked.path.split("?")[0]) {
                    record.fact("went elsewhere", `${asked.label} opened ${landed}`, names);
                }
            }
            const { waitingOn: before } = await settle(page, ARRIVE_MS);
            const stopped = await walk(page, run.steps);
            if (stopped !== undefined) {
                record.fact("not done", before.length === 0 ? stopped : `${stopped} (the page was still waiting for ${before.join("; ")})`, names);
            }
            if (run.full) {
                await grow(page, size);
            }
            for (const [at, look] of run.looks.entries()) {
                const { waitingOn } = await page.evaluate((worn) => window.intenticPage.look(worn), look);
                const number = names[at];
                const file = join(run.dir, fileOf(number));
                const { trouble, ...drawn } = await shoot(page, file, run.of);
                record.picture(number, { file, label: run.labelOf(asked.label, size.name, look), size: run.sizes.indexOf(size), ...drawn });
                if (trouble !== undefined) {
                    record.fact("not found", trouble, [number]);
                }
                if (waitingOn.length > 0) {
                    record.fact("still waiting for", waitingOn.join("; "), [number]);
                }
                const { outside, cut, unnamed } = await page.evaluate(() => window.intenticPage.facts());
                outside.forEach((line) => record.fact("sticks out of the window", line, [number]));
                cut.forEach((line) => record.fact("words cut off", line, [number]));
                unnamed.forEach((line) => record.fact("control with no name", line, [number]));
                const broken = await overlayOf(page);
                if (broken !== undefined) {
                    record.fact("compile error", broken.trim().slice(0, 600), [number]);
                }
            }
        }
    } catch (error) {
        record.fact("failed", firstLine(error), current);
        if (error instanceof PicturesError) {
            record.fact("failed", error.message, current);
        }
    } finally {
        await open?.page.close();
    }
};

const createRecord = (run) => {
    const numbers = new Map(
        run.shots
            .flatMap((shot) => run.looks.map((look) => [shot, look]))
            .map(([shot, look], index) => [`${String(shot.at)} ${shot.size.name} ${look}`, index + 1]),
    );
    const pictures = new Map();
    const facts = new Map();
    const fact = (kind, line, at) => {
        const key = `${kind}: ${line}`;
        facts.set(key, new Set([...(facts.get(key) ?? []), ...at]));
    };
    return {
        numberOf: (shot, look) => numbers.get(`${String(shot.at)} ${shot.size.name} ${look}`),
        picture: (number, picture) => pictures.set(number, picture),
        fact,
        said: (line, at) => fact("console", line, at),
        pictures,
        facts,
    };
};

// Pictures of one size side by side: a row is as tall as its tallest.
const bySize = (numbered) => numbered.toSorted((a, b) => a[1].size - b[1].size || a[0] - b[0]);

// The pictures on as few sheets as keep them legible, at one scale a sheet, numbered as the lines printed are.
const sheets = (dir, pictures) => {
    const engines = detectEngines();
    const numbered = [...pictures].toSorted((a, b) => a[0] - b[0]);
    const pages = [];
    let count = numbered.length;
    while (
        count > 1 &&
        fitRows(
            bySize(numbered.slice(0, count)).map(([, each]) => each),
            { budget: SHEET },
        ).scale < LEGIBLE
    ) {
        count = Math.ceil(count / 2);
    }
    for (let from = 0; from < numbered.length; from += count) {
        const mine = bySize(numbered.slice(from, from + count));
        const layout = fitRows(
            mine.map(([, each]) => each),
            { budget: SHEET },
        );
        const c = canvas(layout.width, layout.height);
        mine.forEach(([number, { file, label, width, height }], index) => {
            const cell = layout.cells[index];
            const pixels = decode(
                engines,
                file,
                { width, height },
                { width: cell.width, height: cell.height, sampling: layout.scale < 1 ? "area" : "nearest" },
            );
            drawRgba(c, pixels, cell.width, cell.height, cell.x, cell.y);
            drawText(c, fitText(`${String(number)} ${label}`, Math.floor(cell.width / GLYPH_W)), cell.x, cell.y + cell.height + 2);
        });
        pages.push(save(engines, c, { dir, stem: "sheet", maxBytes: SHEET.maxBytes }));
    }
    return pages;
};

export const picturesDir = (owner) => {
    const at = new Date().toISOString().replaceAll(/[-:]/gu, "").replace("T", "-").slice(0, 15);
    return join(process.env["WORKSPACE_ROOT"] || "/work", ".intentic", "records", "artifacts", "demo", `${owner}-${at}`);
};

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Takes the pictures `args` ask for of the demo served at `base()` (started by it when it is not running), prints the
 * sheet, each picture and what was found, and answers the exit code: 1 when a picture or a step could not be had.
 */
export const pictures = async (args, { owner, base, say }) => {
    const asked = plan(args);
    const began = Date.now();
    const run = { ...asked, dir: picturesDir(owner), base: await base() };
    mkdirSync(run.dir, { recursive: true });
    const ready = Date.now();
    const record = createRecord(run);
    const browser = await chromium.launch();
    try {
        const queue = [...run.jobs];
        const workers = Array.from({ length: Math.min(WORKERS, queue.length) }, async () => {
            const context = await browser.newContext({ reducedMotion: "no-preference" });
            for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
                await work(context, job, run, record);
            }
        });
        await Promise.all(workers);
    } finally {
        await browser.close();
    }
    const written = record.pictures.size === 0 ? [] : sheets(run.dir, record.pictures);
    written.forEach((sheet) => say(`${sheet.path}  (${String(sheet.width)}x${String(sheet.height)})`));
    if (written.length > 0) {
        say(`${run.shared === "" ? "" : `${run.shared}. `}Each picture at its own size is beside it, by number: ${fileOf(1)}`);
    }
    for (const [number, { label }] of [...record.pictures].toSorted((a, b) => a[0] - b[0])) {
        if (label !== "") {
            say(`  ${String(number)}  ${label}`);
        }
    }
    const total = run.shots.length * run.looks.length;
    const facts = [...record.facts];
    const kinds = [
        "failed",
        "compile error",
        "not done",
        "not found",
        "went elsewhere",
        "still waiting for",
        "console",
        "sticks out of the window",
        "words cut off",
        "control with no name",
    ];
    for (const kind of kinds) {
        const mine = facts.filter(([key]) => key.startsWith(`${kind}: `));
        mine.slice(0, LISTED).forEach(([key, at]) => say(`${key}  [${at.size === total ? "all" : [...at].toSorted((a, b) => a - b).join(",")}]`));
        if (mine.length > LISTED) {
            say(`${kind}: and ${String(mine.length - LISTED)} more`);
        }
    }
    if (facts.length === 0) {
        say("Nothing in the console, nothing cut off or outside the window, every control named, every page settled.");
    }
    say(
        `${String(record.pictures.size)} of ${String(total)} pictures in ${seconds(Date.now() - ready)}${ready - began > 1_000 ? `, after ${seconds(ready - began)} starting the preview` : ""}. Demo: ${run.base}`,
    );
    return record.pictures.size === total && !facts.some(([key]) => /^(failed|compile error|not done|not found): /u.test(key)) ? 0 : 1;
};
