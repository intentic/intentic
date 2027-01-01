import type { Glyph } from "./glyph.js";

/** Files, tools and people. Cut corners provide character without adding interior ornament. */
export const OBJECT_GLYPHS = {
    // A wide rim leaves the clapper separate at text size.
    bell: { outline: `M12 2v2 M4 17l2-4v-3a6 6 0 0 1 12 0v3l2 4Z M10 21h4` },
    box: { outline: `m12 3 9 5v9l-9 5-9-5V8Z M3 8l9 5 9-5 M12 13v9` },
    // Add a sandbox: the sandbox's own box with a plus beside it, so it never reads as the rail's other, bare +.
    "box-plus": { outline: `m9 2 7 4v7l-7 4-7-4V6Z M2 6l7 4 7-4 M9 10v7 M19 14v8 M15 18h8` },
    boxes: { outline: `m12 2 10 5-10 5L2 7Z M2 12l10 5 10-5 M2 17l10 5 10-5` },
    camera: { outline: `M3 7h4l2-3h6l2 3h4v13H3Z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z` },
    cloud: { outline: `M6 19a4 4 0 0 1-1-8 6 6 0 0 1 12-2 5 5 0 0 1 0 10Z` },
    // Backed up: what is here is on the remote too.
    "cloud-check": { outline: `M5 18a4 4 0 0 1 0-8 7 7 0 0 1 12-2 5 5 0 0 1 0 10 M8 17l3 3 5-6` },
    // Fetch: the remote's commits coming down, without touching the tree.
    "cloud-download": { outline: `M5 18a4 4 0 0 1 0-8 7 7 0 0 1 12-2 5 5 0 0 1 0 10 M12 12v10 M8 18l4 4 4-4` },
    "cloud-upload": { outline: `M5 18a4 4 0 0 1 0-8 7 7 0 0 1 12-2 5 5 0 0 1 0 10 M12 22V12 M8 16l4-4 4 4` },
    code: { outline: `m7 6-5 6 5 6 M17 6l5 6-5 6 M14 3l-4 18` },
    // A git branch: two commits on the trunk and one forked off it, for a session's branch name.
    "git-branch": {
        outline: `M6 8v8 M8 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M20 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M18 8a6 6 0 0 1-6 6H6`,
    },
    // An issue, as the forges draw one: a ring with its point, so a board of issues and pull requests tells them apart.
    issue: { outline: `M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z`, solid: `M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z` },
    // A pull request: the branch's two commits on the left, and the change arriving at the one on the right.
    "pull-request": {
        outline: `M6 8v8 M8 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M20 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M18 16V9a3 3 0 0 0-3-3h-4 M13 3l-3 3 3 3`,
    },
    // From one language into another: a sign of the one behind, a letter of the other before it.
    translate: { outline: `M2 5h12 M8 2v3 M11 5c-1 5-4 8-9 10 M5 9c1 3 3 5 6 6 M12 22l5-12 5 12 M14 18h6` },
    cog: {
        outline: `M10 2h4l.5 2.8 1.3 .6 2.4-1.6 2 2-1.6 2.4 .6 1.3L22 10v4l-2.8 .5-.6 1.3 1.6 2.4-2 2-2.4-1.6-1.3 .6L14 22h-4l-.5-2.8-1.3-.6-2.4 1.6-2-2 1.6-2.4-.6-1.3L2 14v-4l2.8-.5 .6-1.3-1.6-2.4 2-2 2.4 1.6 1.3-.6Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z`,
    },
    cpu: { outline: `M6 6h12v12H6Z M10 10h4v4h-4Z M9 2v4 M15 2v4 M9 18v4 M15 18v4 M2 9h4 M2 15h4 M18 9h4 M18 15h4` },
    // Memory as a RAM stick, its contacts along the foot, beside `cpu` and `database` (disk) in the board's resource meters.
    memory: { outline: `M2 6h18l2 2v8H2Z M5 16v3 M9 16v3 M15 16v3 M19 16v3`, solid: `M5 9h3v4H5Z M10.5 9h3v4h-3Z M16 9h3v4h-3Z` },
    "credit-card": { outline: `M4 5h16l2 2v10l-2 2H4l-2-2V7Z M6 15h4`, solid: `M2 8h20v3H2Z` },
    // Level bars rather than a speaker: what a sound file is drawn AS everywhere in the app, so the glyph and the
    // waveform under it are the same idea at two scales.
    waveform: { outline: `M4 10v4 M8 7v10 M12 4v16 M16 8v8 M20 11v2` },
    database: { outline: `M3 6c0-4 18-4 18 0s-18 4-18 0Z M3 6v12c0 4 18 4 18 0V6 M3 12c0 4 18 4 18 0` },
    desktop: { outline: `M2 4h15v12H2Z M9 16v4 M5 20h8 M17 9h5v12h-5Z` },
    // Docker, as a ship under its containers: the kit's own drawing of the idea, not the company's mark.
    docker: { outline: `M2 13h20c0 4-4 8-9 8H9c-4 0-7-4-7-8Z`, solid: `M4 8h3v3H4Z M8.5 8h3v3h-3Z M13 8h3v3h-3Z M8.5 3.5h3v3h-3Z M13 3.5h3v3h-3Z` },
    envelope: { outline: `M3 5h18v14H3Z M3 5l9 8 9-8` },
    file: { outline: `M4 3h10l6 6v12H4Z M14 3v6h6` },
    "file-edit": { outline: `M4 3h10l6 6v12H4Z M14 3v6h6 M8 13h8 M8 17h5` },
    "file-pdf": { outline: `M4 3h10l6 6v12H4Z M14 3v6h6 M9 18v-7h3a2 2 0 0 1 0 4H9` },
    "file-tree": { outline: `M5 5v13h8 M5 10h8 M13 7h8v6h-8Z M13 16h8v6h-8Z`, solid: `M3 2h4v4H3Z` },
    // A test, as every editor's test runner draws it: the flask, its liquid the solid that tells it from a bottle.
    flask: { outline: `M8 3h8 M10 3v6l-6 10v2h16v-2l-6-10V3`, solid: `M6.4 15h11.2l2.4 4H4Z` },
    "folder-open": { outline: `M3 18V5h6l3 3h8v3 M3 11h19l-3 9H5Z` },
    // Two folders, one behind the other: copies of the same tree, where `copy` is the act of copying.
    folders: { outline: `M2 9h5l2 2h9v8l-2 2H2Z M7 5V3h5l2 2h8v10h-1` },
    gift: { outline: `M3 8h18v5H3Z M5 13v8h14v-8 M12 8v13 M12 8H8a3 3 0 1 1 3-3l1 3 1-3a3 3 0 1 1 3 3Z` },
    globe: { outline: `M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z M3 12h18 M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z` },
    hammer: { outline: `m3 20 3 2 9-12-3-2Z M8 5l4-3 9 7-3 4Z` },
    image: { outline: `M3 3h18v18H3Z M3 17l6-6 4 4 3-3 5 5`, solid: `m16 5 2 2-2 2-2-2Z` },
    key: { outline: `M12 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z M10 11l10 10 2-2 M15 16l3-3`, solid: `M6 6h2v2H6Z` },
    // What a computer is joined to without a cable, as each says itself: its mark, headphones, a mouse, a game controller.
    bluetooth: { outline: `M6 7l12 10-6 5V2l6 5L6 17` },
    // What is listened to: two notes under one beam, their heads lozenges as every joint here is.
    music: { outline: `M8 18V6l12-3v12`, solid: `M5 15l3 3-3 3-3-3Z M17 12l3 3-3 3-3-3Z` },
    headphones: { outline: `M5 14v-2a7 7 0 0 1 14 0v2 M3 14h5v7H5l-2-2Z M16 14h5v5l-2 2h-3Z` },
    mouse: { outline: `M7 8a5 5 0 0 1 10 0v8a5 5 0 0 1-10 0Z M12 7v4` },
    gamepad: { outline: `M7 6h10l3 3 2 9-3 2-5-4h-4l-5 4-3-2 2-9Z M9 9v4 M7 11h4`, solid: `M15 9h2v2h-2Z` },
    // A laptop's trackpad: the pad and its two buttons.
    trackpad: { outline: `M3 4h18v16H3Z M3 15h18 M12 15v5` },
    keyboard: {
        outline: `M2 5h20v14H2Z M8 16h8`,
        solid: `M5 8h2v2H5Z M9 8h2v2H9Z M13 8h2v2h-2Z M17 8h2v2h-2Z M7 11.5h2v2H7Z M11 11.5h2v2h-2Z M15 11.5h2v2h-2Z`,
    },
    // Books on a shelf, one leaning: what is kept to be looked up, where `book` is the one being read.
    library: { outline: `M3 3h5v18H3Z M8 3h5v18H8Z M3 8h10 M15 5l4-1 3 16-4 1Z` },
    // A phone held upright: the body, and the bar a modern one draws at its bottom edge instead of a button.
    mobile: { outline: `M6 2h12v20H6Z M10 18h4` },
    microphone: { outline: `M8 6a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0Z M4 10v2a8 8 0 0 0 16 0v-2 M12 20v2` },
    // What is off is struck through and broken where the stroke crosses it, as the crossed-out eye is.
    "microphone-off": { outline: `M3 3l18 18 M9 4a4 4 0 0 1 7 2v5 M8 9v3a4 4 0 0 0 6 3.5 M4 10v2a8 8 0 0 0 13 6 M20 10v2l-.5 2.5 M12 20v2` },
    // A handset held up to be spoken into, and the same one laid down.
    phone: { outline: `M4 3h5l2 5-3 2c1 3 3 5 6 6l2-3 5 2v5l-2 1C10 21 3 14 3 5Z` },
    "phone-down": { outline: `M2 13c5-7 15-7 20 0v3l-2 1-5-1v-4c-2-1-4-1-6 0v4l-5 1-2-1Z` },
    palette: { outline: `M12 3a9 9 0 1 0 0 18h1c2 0 3-2 1-4s0-4 2-4h2c5 0 3-10-6-10Z`, solid: `M7 7h2v2H7Z M13 6h2v2h-2Z M5 12h2v2H5Z` },
    paperclip: { outline: `M9 14l6.5-6.5a2.5 2.5 0 0 1 3.5 3.5l-8.5 8.5a4.6 4.6 0 0 1-6.5-6.5L14.5 2.5` },
    // A capability: something plugged into the sandbox (a connector, an account, a machine).
    plug: { outline: `M9 2v5 M15 2v5 M5 7h14v4l-4 5H9l-4-5Z M12 16v6` },
    print: { outline: `M6 9V3h12v6 M6 17H3V9h18v8h-3 M6 14h12v7H6Z M17 11h1` },
    // A flatbed with its lid up.
    scan: { outline: `M3 14h18v6H3Z M4 11l16-7 M7 17h5` },
    save: { outline: `M3 3h15l3 3v15H3Z M7 3v6h9V3 M7 21v-7h10v7` },
    server: {
        outline: `M5 3h14l2 2v5H3V5Z M3 14h18v5l-2 2H5l-2-2Z M12 6.5h5 M12 17.5h5`,
        solid: `m7 5 1.5 1.5L7 8 5.5 6.5Z m0 11 1.5 1.5L7 19l-1.5-1.5Z`,
    },
    "th-large": { outline: `M3 3h7v7H3Z M14 3h7v7h-7Z M3 14h7v7H3Z M14 14h7v7h-7Z` },
    // A role: an identity the box acts as outward, so a card with a face on it, not the bare person (`user`) a member is.
    "id-card": { outline: `M2 5h20v14H2Z M15 10h4 M15 14h2`, solid: `M10.5 10.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z M4 17v-1l2-2h4l2 2v1Z` },
    // A cut-cornered toolbox, its clasp the pack's lozenge.
    toolbox: { outline: `M5 9h14l2 2v9H3v-9Z M8 9V6l2-2h4l2 2v3 M3 14h6 M15 14h6`, solid: `m12 11 3 3-3 3-3-3Z` },
    user: { outline: `M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M4 21v-3l4-4h8l4 4v3` },
    "user-plus": { outline: `M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M2 21v-4l4-3h8l4 3v4 M20 6v6 M17 9h6` },
    users: { outline: `M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M2 21v-4l3-3h8l3 3v4 M17 4a4 4 0 0 1 0 8 M19 15l3 3v3` },
    wrench: { outline: `m14 3-1 5 3 3 5-1a6 6 0 0 1-8 7l-6 5-4-4 6-6a6 6 0 0 1 5-9Z` },
    // App sections that used to borrow an unrelated object from the generic set.
    usage: { outline: `M5 20a10 10 0 1 1 14 0Z M12 6v1 M6 11l1 .5 M12 15l4-5`, solid: `M12 12.5l2.5 2.5-2.5 2.5L9.5 15Z` },
    // A puzzle piece fits into the app. Connections keeps the two-pin plug.
    extensions: { outline: `M3 6h5V5a3 3 0 0 1 6 0v1h4v5h1a3 3 0 0 1 0 6h-1v4H3v-5h1a3 3 0 0 0 0-6H3Z` },
    knowledge: { outline: `M12 7 8 5H2v14h6l4 2 4-2h6V5h-2 M12 7v14 M12 7l4-2`, solid: `M15 2h5v11l-2.5-2-2.5 2Z` },
    // A lidded drawer for filed conversations and compressed files.
    archive: { outline: `M2 4h20v5H2Z M4 9v10l2 2h12l2-2V9 M10 14h4` },
    spreadsheet: { outline: `M3 4h16l2 2v14H3Z M3 14h18 M10 9v11`, solid: `M3 4h16l2 2v4H3Z` },
    presentation: { outline: `M2 4h20 M4 4v12h16V4 M12 16v2 M7 21l5-3 5 3 M8 12l3-3 2 2 3-3` },
    video: { outline: `M2 6h12l2 2v8l-2 2H2Z M16 10l6-3v10l-6-3` },
    "video-off": { outline: `M3 3l18 18 M9 6h5l2 2v5 M16 16l-2 2H2V6h4 M16 10l6-3v10l-3-1.5` },
    "broadcast-tower": {
        outline: `M5 3a9 9 0 0 0 0 12 M19 3a9 9 0 0 1 0 12 M8 6a5 5 0 0 0 0 6 M16 6a5 5 0 0 1 0 6 M12 9v12 M8 21h8`,
        solid: `M12 6.5l2.5 2.5-2.5 2.5L9.5 9Z`,
    },
    wallet: { outline: `M4 7l12-4 2 4 M21 11V7H5l-2 2v10l2 2h16v-5 M22 11h-7l-2 2v1l2 2h7Z` },
    "network-drive": { outline: `M3 8l3-5h12l3 5v5H3Z M3 8h18 M12 13v6 M4 19h16`, solid: `M3 17h4v4H3Z M17 17h4v4h-4Z` },
    ssh: { outline: `M7 8l4 4-4 4 M14 16h3 M3 4h16l2 2v14H3Z` },
    "geo-exit": { outline: `M12 22l-6-8a7.5 7.5 0 1 1 12 0Z M9 10h6 M12 7l3 3-3 3` },
    mcp: { outline: `M3 14v-3l7-7a3 3 0 0 1 4 4l-6 6 M21 10v3l-7 7a3 3 0 0 1-4-4l6-6 M17 18l4 4` },
} satisfies Record<string, Glyph>;
