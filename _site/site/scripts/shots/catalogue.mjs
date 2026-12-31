// EVERY PICTURE OF THE APP that the site, the README and the press kit show: which page, in what state, in what window.
// shots.mjs takes them. To add one to the site: an entry in SITE_SHOTS, `pnpm -C _site/site shots <name>`, and a ProductShot
// on the page. To the README: an entry in README_SHOTS and a scene in compose.mjs. From then on the nightly keeps it current.
//
// Intentic OS's screen, on /os/, is not here: it needs the desktop app's window too, and programs of others (os.mjs).
//
// All are of the demo (`_site/demo`), the real app over a recording served quiet, so no busy moment's marks reach a page:
// a cooling cache, a teammate's reactions, a failing pipeline.

/** What the app wears for each look the site can wear (src/styles/looks). */
export const LOOKS = {
    sunset: { scheme: "dark", skin: "sanctum-sunset", wallpaper: "sunset" },
    sanctum: { scheme: "dark", skin: "sanctum", wallpaper: "mist" },
    paper: { scheme: "light", skin: "none", wallpaper: "mist" },
};

/** The look the app opens in, and so the README's and the press kit's. */
export const APP_LOOK = "sunset";

/**
 * The moment every picture is of: the first Tuesday of this quarter, 14:20. A fixed clock is what makes two runs of
 * unchanged code the same picture; one that moves four times a year keeps a date in a chat from growing old.
 */
export const pictureTime = (today = new Date()) => {
    const first = new Date(Date.UTC(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) * 3, 1, 14, 20));
    first.setUTCDate(1 + ((9 - first.getUTCDay()) % 7));
    return first;
};

const BOARD = "/s/demo/agents";
// The agent whose plan waits for a yes, and the run that waits to land.
const PLANNING = "/s/demo/agents/cnv_checkout_stripe";
const FINISHED = "/s/demo/agents/cnv_soft_deletes";
const PLAN_WAITING = 'button:has-text("Keep planning")';

const TUCKED = { "ui-chat-tucked": "1" };
const chatOf = (width) => ({ "ui-chat-tucked": "0", "ui-chat-width": String(width) });

/**
 * The site's, written to src/assets/product/<look>/ and placed by ProductShot. `region` keeps one element of the page;
 * `above` ends the window over one. A page that shows a new one adds it here; one no page shows any more goes, with its files.
 */
export const SITE_SHOTS = [
    // The hero's still, which the live frame replaces in place: its own window and chat width (live-demo.ts LOGICAL_WIDTH,
    // embed.ts HERO_CHAT_WIDTH), and none of the hiding the other pictures get, or the swap would show.
    {
        name: "hero-home",
        path: BOARD,
        mode: "hero",
        waitFor: ["text=Keep planning"],
        viewport: { width: 1792, height: 1008 },
        scale: 1.5,
        storage: { "ui-chat-width": "644" },
        asLive: true,
    },
    {
        name: "stage-run",
        path: BOARD,
        openFirst: PLANNING,
        waitFor: ["text=ATTENTION", PLAN_WAITING],
        viewport: { width: 1440, height: 810 },
        storage: chatOf(400),
    },
    { name: "stage-host", path: "/s/demo/devices", waitFor: ["text=build-box"], viewport: { width: 1440, height: 810 }, storage: TUCKED },
    // Narrow enough that the machine folds its sandboxes into two rows: the page draws it in half a column.
    {
        name: "server-machine",
        path: "/s/demo/devices?device=build-box",
        waitFor: ["text=614 GiB of"],
        viewport: { width: 1088, height: 900 },
        storage: TUCKED,
        region: 'div:has(> .ui-card:has-text("614 GiB of"))',
    },
    {
        name: "menu-automate",
        path: "/s/demo/ext/automations",
        waitFor: ["text=CODE CHORES"],
        viewport: { width: 840, height: 760 },
        storage: TUCKED,
        extensions: ["intentic.automations"],
    },
];

const PHONE = { phone: true, viewport: { width: 430, height: 932 } };
// The README shows a picture about 830px wide, so its windows are narrower than the site's or set in Large text.
const LARGE = { "ui-text-size": "large" };

/** The README's photographs, which compose.mjs frames. `mode: "default"` is the smallest recording: one agent a lane. */
export const README_SHOTS = [
    {
        name: "hero-app",
        path: BOARD,
        openFirst: PLANNING,
        mode: "default",
        waitFor: ["text=ATTENTION", PLAN_WAITING],
        viewport: { width: 1280, height: 800 },
        storage: chatOf(400),
    },
    { name: "phone-board", path: BOARD, openFirst: PLANNING, mode: "default", waitFor: ["text=ATTENTION"], ...PHONE },
    {
        name: "board",
        path: BOARD,
        openFirst: PLANNING,
        waitFor: ["text=ATTENTION"],
        viewport: { width: 1440, height: 810 },
        storage: { ...LARGE, ...TUCKED },
    },
    // The chat drawn over the page: the plan the agent wrote, and the bar that asks for a yes.
    {
        name: "plan",
        path: BOARD,
        openFirst: PLANNING,
        waitFor: [PLAN_WAITING],
        viewport: { width: 1280, height: 760 },
        storage: { ...LARGE, "ui-chat-tucked": "0", "ui-chat-filled": "1" },
    },
    // Wide enough that the review keeps its file list beside the diff, open on three small edits in a whole file.
    {
        name: "review",
        path: FINISHED,
        openFirst: FINISHED,
        waitFor: ["text=held on"],
        click: ['div[class~="group/file"] button:has-text("users.ts")'],
        viewport: { width: 1440, height: 800 },
        storage: chatOf(420),
    },
    { name: "phone-review", path: FINISHED, openFirst: BOARD, waitFor: ["text=held on"], ...PHONE },
    { name: "phone-changes", path: "/s/demo/workspace?panel=changes", waitFor: ["text=CheckoutPanel.tsx"], ...PHONE },
    {
        name: "usage",
        path: "/s/demo/settings/usage",
        waitFor: ["text=API-equivalent cost"],
        viewport: { width: 1400, height: 1180 },
        storage: TUCKED,
        region: '.ui-card:has-text("API-equivalent cost")',
    },
    {
        name: "capabilities",
        path: "/s/demo/connections?category=all",
        waitFor: ['text="GitLab"'],
        viewport: { width: 1280, height: 860 },
        storage: TUCKED,
        extensions: ["intentic.connectors", "intentic.discord", "intentic.slack"],
        // The catalogue down to its fourth shelf, every one above it whole.
        above: '.ui-section-label:text-is("Data")',
    },
    {
        name: "automations",
        path: "/s/demo/ext/automations",
        waitFor: ["text=CODE CHORES"],
        viewport: { width: 1120, height: 700 },
        storage: { ...LARGE, ...TUCKED },
        extensions: ["intentic.automations"],
    },
];

// The windows are drawn larger than the picture and at twice its pixels, in the shape of the picture.
const KIT_WINDOW = { width: 1380, height: 865 };
const KIT_SIZE = { width: 1500, height: 940 };

/** The press kit's (docs/marketing/press-kit), each in the exact `size` upload forms take. Its cover is a scene of compose.mjs. */
export const KIT_SHOTS = [
    {
        name: "screenshot-1-fleet-board",
        size: KIT_SIZE,
        path: BOARD,
        openFirst: PLANNING,
        waitFor: ["text=ATTENTION", PLAN_WAITING],
        viewport: KIT_WINDOW,
        storage: chatOf(400),
    },
    {
        name: "screenshot-2-review-a-diff",
        size: KIT_SIZE,
        path: "/s/demo/workspace?panel=changes",
        openFirst: PLANNING,
        waitFor: ["text=CheckoutPanel.tsx"],
        click: ['button:has-text("CheckoutPanel.tsx")'],
        viewport: KIT_WINDOW,
        storage: TUCKED,
    },
    {
        name: "screenshot-3-capabilities",
        size: KIT_SIZE,
        path: "/s/demo/connections?category=all",
        waitFor: ['text="GitLab"'],
        // Ends between two shelves of the catalogue.
        viewport: { width: 1316, height: 825 },
        storage: TUCKED,
        extensions: ["intentic.connectors", "intentic.discord", "intentic.slack"],
    },
    { name: "screenshot-4-phone", size: PHONE.viewport, path: BOARD, openFirst: PLANNING, mode: "default", waitFor: ["text=ATTENTION"], ...PHONE },
];
