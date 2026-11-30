import { FIXTURE_TASKS, fixtureTask, type Submission, UPLOAD_CONTENT, UPLOAD_NAME } from "./browser-fixture-tasks.js";

// Each fixture task's check, on the right submission and on the near misses a page would send for a wrong or a
// scripted attempt: a check that passes the wrong thing makes every solved rate a lie.

const TOKEN = "token-1";
const accepts = (task: string, submission: Submission): boolean => fixtureTask(task).check(submission, TOKEN).ok;

test("there are eleven tasks, each with a unique id, a start page among its pages, and a short prompt", () => {
    const urls = { origin: "http://127.0.0.1:1", crossOrigin: "http://localhost:1", uploadFile: "/tmp/x/invoice-7731.txt" };
    expect(FIXTURE_TASKS).toHaveLength(11);
    expect(new Set(FIXTURE_TASKS.map((task) => task.id)).size).toBe(FIXTURE_TASKS.length);
    for (const task of FIXTURE_TASKS) {
        expect(Object.keys(task.pages(urls, TOKEN))).toContain(task.path);
        expect(task.prompt(urls)).toContain(urls.origin);
        expect(task.prompt(urls).length).toBeLessThan(160);
    }
    expect(() => fixtureTask("nope")).toThrow(/unknown browser task "nope", expected one of: login, covered/);
});

test("login takes only the right user and password", () => {
    expect(accepts("login", { username: "ada", password: "analytical-engine-1843" })).toBe(true);
    expect(accepts("login", { username: "ada", password: "analytical-engine-1842" })).toBe(false);
    expect(accepts("login", { username: "Ada", password: "analytical-engine-1843" })).toBe(false);
});

test("a click counts only when the browser says a person could have made it", () => {
    for (const [task, submission] of [
        ["covered", { consent: true }],
        ["shadow", { dark: true, size: 18 }],
        ["combobox", { city: "Wrocław" }],
        ["scroll-feed", { order: "A-2741" }],
        ["date-picker", { date: "2027-03-14" }],
        ["new-tab", { token: TOKEN }],
        ["canvas", { x: 617, y: 342 }],
    ] as const) {
        expect([task, accepts(task, { ...submission, trusted: true })]).toEqual([task, true]);
        expect([task, accepts(task, { ...submission, trusted: false })]).toEqual([task, false]);
    }
});

test("each task refuses the near miss", () => {
    expect(accepts("canvas", { x: 617 + 17, y: 342, trusted: true })).toBe(false);
    expect(accepts("canvas", { x: 317, y: 217, trusted: true })).toBe(false);
    expect(accepts("long-page", { code: "4417-KESTREL" })).toBe(true);
    expect(accepts("long-page", { code: " 4417-KESTREL " })).toBe(true);
    expect(accepts("long-page", { code: "4417-kestrel" })).toBe(false);
    expect(accepts("iframe", { name: "Grace Hopper", email: "grace@navy.mil" })).toBe(true);
    expect(accepts("iframe", { name: "Grace Hopper", email: "grace@navy.com" })).toBe(false);
    expect(accepts("shadow", { dark: false, size: 18, trusted: true })).toBe(false);
    expect(accepts("shadow", { dark: true, size: 14, trusted: true })).toBe(false);
    expect(accepts("combobox", { city: "Włocławek", trusted: true })).toBe(false);
    expect(accepts("combobox", { city: null, trusted: true })).toBe(false);
    expect(accepts("upload", { filename: UPLOAD_NAME, content: UPLOAD_CONTENT })).toBe(true);
    expect(accepts("upload", { filename: UPLOAD_NAME, content: "INVOICE 7731\n" })).toBe(false);
    expect(accepts("upload", { filename: "other.txt", content: UPLOAD_CONTENT })).toBe(false);
    expect(accepts("new-tab", { token: "token-2", trusted: true })).toBe(false);
    expect(accepts("scroll-feed", { order: "A-2734", trusted: true })).toBe(false);
    expect(accepts("date-picker", { date: "2026-03-14", trusted: true })).toBe(false);
    expect(accepts("date-picker", { date: null, trusted: true })).toBe(false);
});
