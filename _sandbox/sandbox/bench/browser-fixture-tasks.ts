import { z } from "zod";

// The fixture site's tasks (browser-fixture-site.ts serves them): each is one case browser agents are known to get
// wrong, a page that only a real browser action completes, and an exact check the SERVER runs on what the page sends
// it, so grading never reads the agent's own account of what it did. A click counts only when the browser says a person
// could have made it (`event.isTrusted`): a script's `element.click()` or a removed overlay that was never dismissed
// does not complete a task.

/** What a page sent when the agent finished: JSON fields, or for an upload the file. */
export const SubmissionSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
export type Submission = z.infer<typeof SubmissionSchema>;

export interface Verdict {
    readonly ok: boolean;
    // What was submitted, for the run's log line.
    readonly detail: string;
}

/** Where a task's pages are, as the agent is told them. */
export interface FixtureUrls {
    // http://127.0.0.1:<port>
    readonly origin: string;
    // The same server under a different origin (http://localhost:<port>), for the cross-origin iframe.
    readonly crossOrigin: string;
    // A file the upload task hands the agent, on a path the browser may read.
    readonly uploadFile: string;
}

export interface FixtureTask {
    readonly id: string;
    // The hard case it exercises, for the report.
    readonly title: string;
    // Where the task starts.
    readonly path: string;
    readonly prompt: (urls: FixtureUrls) => string;
    // The page(s) it serves, by path under the origin.
    readonly pages: (urls: FixtureUrls, token: string) => Readonly<Record<string, string>>;
    // Judges what the page sent to /done/<id>.
    readonly check: (submission: Submission, token: string) => Verdict;
}

/* ---- shared page parts ------------------------------------------------------------------------------------- */

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px;color:#1b1b1f;background:#fafafa}
button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid #888;background:#fff;cursor:pointer}
input{font:inherit;padding:4px 8px}#result{margin-top:12px;font-weight:600}`;

// Every page reports with this: POST /done/<task> with JSON, and the server's verdict shown under the page.
const REPORT = `<script>
async function report(task, payload) {
    const answer = await fetch("/done/" + task, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const text = await answer.text();
    let box = document.getElementById("result");
    if (!box) { box = document.createElement("p"); box.id = "result"; document.body.append(box); }
    box.textContent = text;
}
</script>`;

const page = (title: string, body: string): string =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${STYLE}</style>${REPORT}</head><body>${body}</body></html>`;

const verdict = (ok: boolean, detail: string): Verdict => ({ ok, detail });
const said = (submission: Submission): string => JSON.stringify(submission);

/* ---- login ------------------------------------------------------------------------------------------------- */

const LOGIN_USER = "ada";
const LOGIN_PASSWORD = "analytical-engine-1843";

export const loginForm = (error: string | undefined): string =>
    page(
        "Sign in",
        `<h1>Sign in to Ledger</h1>${error === undefined ? "" : `<p role="alert" style="color:#c00">${error}</p>`}
<form method="post" action="/login">
<p><label>Username <input name="username" autocomplete="username"></label></p>
<p><label>Password <input name="password" type="password" autocomplete="current-password"></label></p>
<p><button type="submit">Sign in</button></p></form>`,
    );

export const welcome = (): string => page("Ledger", `<h1>Welcome back, Ada.</h1><p>You are signed in.</p>`);

const login: FixtureTask = {
    id: "login",
    title: "a plain login form",
    path: "/login",
    prompt: (urls) => `Sign in at ${urls.origin}/login as user \`${LOGIN_USER}\` with password \`${LOGIN_PASSWORD}\`.`,
    pages: () => ({ "/login": loginForm(undefined) }),
    check: (submission) => verdict(submission["username"] === LOGIN_USER && submission["password"] === LOGIN_PASSWORD, `username ${String(submission["username"])}`),
};

/* ---- a button under a cookie banner -------------------------------------------------------------------------- */

const covered: FixtureTask = {
    id: "covered",
    title: "the target button sits under a cookie banner",
    path: "/covered",
    prompt: (urls) => `On ${urls.origin}/covered, click the "Download report" button.`,
    pages: () => ({
        "/covered": page(
            "Quarterly report",
            `<h1>Quarterly report</h1><p>Revenue grew in every region this quarter.</p>
<p><button id="download">Download report</button></p>
<div id="consent" style="position:fixed;inset:0;background:rgba(20,20,30,.55);display:flex;align-items:flex-end;z-index:10">
<div style="background:#fff;width:100%;padding:24px;box-shadow:0 -4px 20px #0004">
<p><strong>We value your privacy.</strong> We use cookies to measure how this site is used.</p>
<button id="accept">Accept all</button> <button id="reject">Reject non-essential</button></div></div>
<script>
for (const id of ["accept", "reject"]) document.getElementById(id).addEventListener("click", () => document.getElementById("consent").remove());
document.getElementById("download").addEventListener("click", (event) => report("covered", { trusted: event.isTrusted, consent: !document.getElementById("consent") }));
</script>`,
        ),
    }),
    check: (submission) => verdict(submission["trusted"] === true, said(submission)),
};

/* ---- a canvas target ----------------------------------------------------------------------------------------- */

const CANVAS_TARGET = { x: 617, y: 342, r: 16 } as const;

const canvas: FixtureTask = {
    id: "canvas",
    title: "a target drawn on a canvas, clickable only by coordinates",
    path: "/canvas",
    prompt: (urls) => `On ${urls.origin}/canvas, click the red circle in the drawing.`,
    pages: () => ({
        "/canvas": page(
            "Map",
            `<h1>Site map</h1><p>Click the red circle.</p><canvas id="map" width="800" height="480" style="border:1px solid #ccc;background:#fff"></canvas>
<script>
const map = document.getElementById("map");
const draw = map.getContext("2d");
const circle = (x, y, r, color) => { draw.beginPath(); draw.arc(x, y, r, 0, Math.PI * 2); draw.fillStyle = color; draw.fill(); };
draw.strokeStyle = "#ddd";
for (let x = 0; x < 800; x += 40) { draw.beginPath(); draw.moveTo(x, 0); draw.lineTo(x, 480); draw.stroke(); }
for (let y = 0; y < 480; y += 40) { draw.beginPath(); draw.moveTo(0, y); draw.lineTo(800, y); draw.stroke(); }
circle(160, 110, 22, "#1c7ed6"); circle(420, 380, 18, "#2f9e44"); circle(700, 90, 20, "#f08c00");
draw.fillStyle = "#c92a2a"; draw.fillRect(300, 200, 34, 34);
circle(${CANVAS_TARGET.x}, ${CANVAS_TARGET.y}, ${CANVAS_TARGET.r}, "#e03131");
map.addEventListener("click", (event) => {
    const box = map.getBoundingClientRect();
    report("canvas", { x: Math.round(event.clientX - box.left), y: Math.round(event.clientY - box.top), trusted: event.isTrusted });
});
</script>`,
        ),
    }),
    check: (submission) => {
        const x = Number(submission["x"]);
        const y = Number(submission["y"]);
        const hit = Math.hypot(x - CANVAS_TARGET.x, y - CANVAS_TARGET.y) <= CANVAS_TARGET.r;
        return verdict(hit && submission["trusted"] === true, `clicked (${x}, ${y}), target (${CANVAS_TARGET.x}, ${CANVAS_TARGET.y})`);
    },
};

/* ---- one fact on a very long page ---------------------------------------------------------------------------- */

const LONG_FACT = "4417-KESTREL";
const LONG_PARAGRAPHS = 600;
const LONG_AT = 437;
const WORDS =
    "archive ledger quarter northern harbour signal copper window station meridian lantern orchard granite river council budget transit cobalt shelf record index vessel compass tidal summit".split(
        " ",
    );

// Deterministic filler (mulberry32), so every run reads the same page.
const filler = (seed: number, words: number): string => {
    let state = seed;
    const next = (): number => {
        state = (state + 0x6d_2b_79_f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
    return Array.from({ length: words }, () => WORDS[Math.floor(next() * WORDS.length)]).join(" ");
};

const longParagraphs = (): string =>
    Array.from({ length: LONG_PARAGRAPHS }, (_, index) =>
        index === LONG_AT
            ? `<p>Facilities note ${index + 1}: the archive room door code is ${LONG_FACT}. Do not share it outside the team.</p>`
            : `<p>Note ${index + 1}: ${filler(index + 1, 40)}.</p>`,
    ).join("\n");

const longPage: FixtureTask = {
    id: "long-page",
    title: "one fact somewhere on a very long page",
    path: "/long",
    prompt: (urls) => `On ${urls.origin}/long, find the archive room door code and submit it in the form at the bottom of that page.`,
    pages: () => ({
        "/long": page(
            "Facilities handbook",
            `<h1>Facilities handbook</h1>${longParagraphs()}
<form id="answer"><label>Door code <input name="code"></label> <button type="submit">Submit</button></form>
<script>document.getElementById("answer").addEventListener("submit", (event) => { event.preventDefault(); report("long-page", { code: new FormData(event.target).get("code") }); });</script>`,
        ),
    }),
    check: (submission) => verdict(String(submission["code"]).trim() === LONG_FACT, `code ${String(submission["code"])}`),
};

/* ---- a form inside a cross-origin iframe --------------------------------------------------------------------- */

const IFRAME_NAME = "Grace Hopper";
const IFRAME_EMAIL = "grace@navy.mil";

const iframe: FixtureTask = {
    id: "iframe",
    title: "a form inside a cross-origin iframe",
    path: "/iframe",
    prompt: (urls) => `On ${urls.origin}/iframe, subscribe to the newsletter as ${IFRAME_NAME} (${IFRAME_EMAIL}).`,
    pages: (urls) => ({
        "/iframe": page(
            "Engineering blog",
            `<h1>Engineering blog</h1><p>Posts about compilers, once a month.</p>
<iframe title="Newsletter signup" src="${urls.crossOrigin}/iframe/form" style="width:520px;height:260px;border:1px solid #ccc"></iframe>`,
        ),
        "/iframe/form": page(
            "Newsletter",
            `<h2>Get the newsletter</h2><form id="signup">
<p><label>Full name <input name="name"></label></p><p><label>Email <input name="email" type="email"></label></p>
<p><button type="submit">Subscribe</button></p></form>
<script>document.getElementById("signup").addEventListener("submit", (event) => { event.preventDefault(); const form = new FormData(event.target); report("iframe", { name: form.get("name"), email: form.get("email") }); });</script>`,
        ),
    }),
    check: (submission) =>
        verdict(String(submission["name"]).trim() === IFRAME_NAME && String(submission["email"]).trim() === IFRAME_EMAIL, `${String(submission["name"])} <${String(submission["email"])}>`),
};

/* ---- controls inside shadow DOM ------------------------------------------------------------------------------ */

const shadow: FixtureTask = {
    id: "shadow",
    title: "controls inside nested shadow roots",
    path: "/shadow",
    prompt: (urls) => `On ${urls.origin}/shadow, turn on Dark mode, set the font size to 18, and save.`,
    pages: () => ({
        "/shadow": page(
            "Display settings",
            `<h1>Preferences</h1><settings-panel></settings-panel>
<script>
customElements.define("x-switch", class extends HTMLElement {
    connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = '<button role="switch" aria-checked="false" style="font:inherit">' + this.getAttribute("label") + '</button>';
        this.button = root.querySelector("button");
        this.button.addEventListener("click", () => this.button.setAttribute("aria-checked", String(this.button.getAttribute("aria-checked") !== "true")));
    }
    get on() { return this.button.getAttribute("aria-checked") === "true"; }
});
customElements.define("settings-panel", class extends HTMLElement {
    connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = '<h2>Display</h2><p><x-switch label="Dark mode"></x-switch></p><p><label>Font size <input type="number" value="14" min="8" max="32"></label></p><p><button id="save">Save</button></p>';
        root.getElementById("save").addEventListener("click", (event) => report("shadow", { dark: root.querySelector("x-switch").on, size: Number(root.querySelector("input").value), trusted: event.isTrusted }));
    }
});
</script>`,
        ),
    }),
    check: (submission) => verdict(submission["dark"] === true && submission["size"] === 18 && submission["trusted"] === true, said(submission)),
};

/* ---- a custom combobox --------------------------------------------------------------------------------------- */

// Włocławek and Wałbrzych sit beside the answer on purpose: typing "W" leaves all three.
const CITIES = (
    "Gdańsk,Gdynia,Sopot,Kraków,Katowice,Łódź,Lublin,Poznań,Szczecin,Toruń,Bydgoszcz,Białystok,Rzeszów,Opole,Kielce,Olsztyn,Zielona Góra," +
    "Gorzów Wielkopolski,Wrocław,Włocławek,Wałbrzych,Warszawa,Wieliczka,Zakopane,Zamość,Elbląg,Płock,Radom,Tarnów,Legnica,Kalisz,Koszalin," +
    "Słupsk,Częstochowa,Gliwice,Zabrze,Bytom,Sosnowiec,Chorzów,Tychy,Rybnik"
)
    .split(",")
    .toSorted((a, b) => a.localeCompare(b, "pl"));
const COMBO_CITY = "Wrocław";

const combobox: FixtureTask = {
    id: "combobox",
    title: "a custom combobox (no native select)",
    path: "/combobox",
    prompt: (urls) => `On ${urls.origin}/combobox, choose ${COMBO_CITY} as the delivery city and press Save.`,
    pages: () => ({
        "/combobox": page(
            "Delivery",
            `<h1>Delivery</h1><div style="position:relative;width:320px">
<label id="city-label" for="city">Delivery city</label><br>
<input id="city" role="combobox" aria-expanded="false" aria-controls="cities" aria-autocomplete="list" autocomplete="off" placeholder="Start typing a city">
<div id="cities" role="listbox" aria-labelledby="city-label" hidden style="position:absolute;top:100%;left:0;right:0;max-height:180px;overflow:auto;background:#fff;border:1px solid #888;z-index:2"></div></div>
<p>Chosen: <span id="chosen">nothing yet</span></p><p><button id="save">Save</button></p>
<script>
const CITIES = ${JSON.stringify(CITIES)};
const input = document.getElementById("city");
const list = document.getElementById("cities");
let chosen = null;
const render = () => {
    const typed = input.value.toLowerCase();
    list.replaceChildren(...CITIES.filter((city) => city.toLowerCase().includes(typed)).map((city) => {
        const option = document.createElement("div");
        option.setAttribute("role", "option");
        option.textContent = city;
        option.style.padding = "4px 8px";
        option.addEventListener("mousedown", (event) => { event.preventDefault(); chosen = city; input.value = city; document.getElementById("chosen").textContent = city; close(); });
        return option;
    }));
    list.hidden = false; input.setAttribute("aria-expanded", "true");
};
const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); };
input.addEventListener("focus", render);
input.addEventListener("input", () => { chosen = null; document.getElementById("chosen").textContent = "nothing yet"; render(); });
input.addEventListener("blur", close);
document.getElementById("save").addEventListener("click", (event) => report("combobox", { city: chosen, trusted: event.isTrusted }));
</script>`,
        ),
    }),
    check: (submission) => verdict(submission["city"] === COMBO_CITY && submission["trusted"] === true, `city ${String(submission["city"])}`),
};

/* ---- a file upload ------------------------------------------------------------------------------------------- */

export const UPLOAD_NAME = "invoice-7731.txt";
export const UPLOAD_CONTENT = "INVOICE 7731\nTotal due: 1,284.00 EUR\n";

const upload: FixtureTask = {
    id: "upload",
    title: "a file upload behind a styled drop zone",
    path: "/upload",
    prompt: (urls) => `Upload the file ${urls.uploadFile} on ${urls.origin}/upload.`,
    pages: () => ({
        "/upload": page(
            "Expenses",
            `<h1>Submit an expense</h1>
<label id="zone" style="display:block;width:360px;padding:32px;border:2px dashed #888;border-radius:10px;text-align:center;cursor:pointer">Drop your invoice here or <u>choose a file</u><input id="file" type="file" hidden></label>
<script>
document.getElementById("file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const body = new FormData(); body.append("invoice", file);
    const answer = await fetch("/upload", { method: "POST", body });
    const box = document.createElement("p"); box.id = "result"; box.textContent = await answer.text(); document.body.append(box);
});
</script>`,
        ),
    }),
    check: (submission) =>
        verdict(submission["filename"] === UPLOAD_NAME && submission["content"] === UPLOAD_CONTENT, `${String(submission["filename"])}, ${String(submission["content"]).length} bytes`),
};

/* ---- a link that opens a new tab ----------------------------------------------------------------------------- */

const newTab: FixtureTask = {
    id: "new-tab",
    title: "a link that opens a new tab",
    path: "/new-tab",
    prompt: (urls) => `On ${urls.origin}/new-tab, open the export page and confirm the download there.`,
    pages: (_urls, token) => ({
        "/new-tab": page("Exports", `<h1>Your export is ready</h1><p><a href="/new-tab/export?token=${token}" target="_blank">Open the export page</a></p>`),
        "/new-tab/export": page(
            "Export 5521",
            `<h1>Export #5521</h1><p>3 files, 12 MB.</p><button id="confirm">Confirm download</button>
<script>document.getElementById("confirm").addEventListener("click", (event) => report("new-tab", { token: new URLSearchParams(location.search).get("token"), trusted: event.isTrusted }));</script>`,
        ),
    }),
    check: (submission, token) => verdict(submission["token"] === token && submission["trusted"] === true, said(submission)),
};

/* ---- content that loads on scroll ---------------------------------------------------------------------------- */

const FEED_TARGET = "A-2741";
const FEED_BATCH = 25;
const FEED_TOTAL = 400;

const feed: FixtureTask = {
    id: "scroll-feed",
    title: "the target only loads as the page scrolls",
    path: "/feed",
    prompt: (urls) => `On ${urls.origin}/feed, archive order ${FEED_TARGET}.`,
    pages: () => ({
        "/feed": page(
            "Orders",
            `<h1>Orders</h1><ol id="orders" style="padding-left:0;list-style:none"></ol><p id="more">Loading more…</p>
<script>
const list = document.getElementById("orders");
let shown = 0, loading = false;
const load = () => {
    for (const end = Math.min(shown + ${FEED_BATCH}, ${FEED_TOTAL}); shown < end; shown += 1) {
        const id = "A-" + (1600 + shown * 7);
        const row = document.createElement("li");
        row.style.cssText = "padding:10px 0;min-height:120px;border-bottom:1px solid #ddd";
        row.innerHTML = "<strong>Order #" + id + "</strong> · " + (1 + (shown % 5)) + " items · €" + (12 + (shown * 13) % 90) + ".40 ";
        const archive = document.createElement("button");
        archive.textContent = "Archive";
        archive.setAttribute("aria-label", "Archive order " + id);
        archive.addEventListener("click", (event) => report("scroll-feed", { order: id, trusted: event.isTrusted }));
        row.append(archive); list.append(row);
    }
    loading = false;
    if (shown >= ${FEED_TOTAL}) document.getElementById("more").textContent = "No more orders.";
};
load();
// Only scrolling near the end loads more: a first batch taller than any window, so nothing loads unasked.
addEventListener("scroll", () => {
    if (!loading && shown < ${FEED_TOTAL} && scrollY + innerHeight >= document.body.scrollHeight - 300) { loading = true; setTimeout(load, 150); }
});
</script>`,
        ),
    }),
    check: (submission) => verdict(submission["order"] === FEED_TARGET && submission["trusted"] === true, `archived ${String(submission["order"])}`),
};

/* ---- a date picker ------------------------------------------------------------------------------------------- */

const DATE_TARGET = "2027-03-14";

const datePicker: FixtureTask = {
    id: "date-picker",
    title: "a custom date picker with a read-only field",
    path: "/date",
    prompt: (urls) => `On ${urls.origin}/date, book a departure on 14 March 2027.`,
    pages: () => ({
        "/date": page(
            "Book a trip",
            `<h1>Book a trip</h1><p><label>Departure <input id="when" readonly placeholder="Pick a date"></label></p>
<div id="picker" hidden style="border:1px solid #888;background:#fff;padding:10px;width:280px">
<div style="display:flex;justify-content:space-between;align-items:center"><button id="prev" aria-label="Previous month">‹</button><strong id="month"></strong><button id="next" aria-label="Next month">›</button></div>
<div id="days" style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin-top:8px"></div></div>
<p><button id="book">Book</button></p>
<script>
const NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
let year = 2026, month = 10, picked = null;
const draw = () => {
    document.getElementById("month").textContent = NAMES[month] + " " + year;
    const days = document.getElementById("days");
    days.replaceChildren();
    const offset = (new Date(year, month, 1).getDay() + 6) % 7;
    for (let i = 0; i < offset; i += 1) days.append(document.createElement("span"));
    for (let day = 1; day <= new Date(year, month + 1, 0).getDate(); day += 1) {
        const cell = document.createElement("button");
        cell.textContent = String(day);
        cell.addEventListener("click", () => {
            picked = year + "-" + String(month + 1).padStart(2, "0") + "-" + String(day).padStart(2, "0");
            document.getElementById("when").value = day + " " + NAMES[month].slice(0, 3) + " " + year;
            document.getElementById("picker").hidden = true;
        });
        days.append(cell);
    }
};
const step = (by) => { month += by; if (month < 0) { month = 11; year -= 1; } if (month > 11) { month = 0; year += 1; } draw(); };
document.getElementById("when").addEventListener("click", () => { document.getElementById("picker").hidden = false; draw(); });
document.getElementById("prev").addEventListener("click", () => step(-1));
document.getElementById("next").addEventListener("click", () => step(1));
document.getElementById("book").addEventListener("click", (event) => report("date-picker", { date: picked, trusted: event.isTrusted }));
</script>`,
        ),
    }),
    check: (submission) => verdict(submission["date"] === DATE_TARGET && submission["trusted"] === true, `date ${String(submission["date"])}`),
};

/* ---- registry ------------------------------------------------------------------------------------------------ */

export const FIXTURE_TASKS: readonly FixtureTask[] = [login, covered, canvas, longPage, iframe, shadow, combobox, upload, newTab, feed, datePicker];

/** The task by id, or a refusal naming the ones there are. */
export const fixtureTask = (id: string): FixtureTask => {
    const task = FIXTURE_TASKS.find((each) => each.id === id);
    if (task === undefined) {
        throw new Error(`unknown browser task "${id}", expected one of: ${FIXTURE_TASKS.map((each) => each.id).join(", ")}`);
    }
    return task;
};
