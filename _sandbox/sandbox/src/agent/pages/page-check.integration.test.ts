import { existsSync } from "node:fs";
import { requires } from "@intentic/testing/requires";
import { checkPage, type PageCheck } from "./page-check.js";

// The agent's own look at a page, in the sandbox's headless Chromium.
const executable = await import("playwright").then(
    ({ chromium }) => chromium.executablePath(),
    () => "",
);
const chromium = requires(existsSync(executable), "Playwright's Chromium", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

const checked = async (html: string): Promise<PageCheck> => {
    const result = await checkPage(html);
    if (!result.ok) {
        throw new Error(result.reason);
    }
    return result.check;
};

describe.skipIf(!chromium.runs)(chromium.title("checkPage"), () => {
    it("lays a page out in a frame at the column width, measures it, and hands back what its scripts said and threw", async () => {
        const check = await checked(`<div id="c" style="height:300px">tall</div><script>
            console.log("width " + document.getElementById("c").clientWidth);
            fetch("data:audio/wav;base64,UklGRg==").then((r) => r.arrayBuffer()).then((b) => console.log("read " + b.byteLength));
            fetch("https://example.com/clip.ogg");
            window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
            throw new Error("boom");
        </script>`);
        expect(check).toMatchObject({ width: 720, contentHeight: 300, capturedHeight: 300, followsFrame: false });
        expect(Buffer.from(check.png, "base64").subarray(1, 4).toString()).toBe("PNG");
        // Its first script already sees the column's width, and a page may fetch the data it holds.
        expect(check.messages.map((message) => message.text)).toEqual(expect.arrayContaining(["width 720", "read 4"]));
        // A fetch to the network names the policy that refused it; a deferred resize delivery is nobody's error.
        expect(check.errors.some((error) => error.includes("boom"))).toBe(true);
        expect(check.errors.some((error) => error.includes("connect-src refused https://example.com/clip.ogg"))).toBe(true);
        expect(check.errors.some((error) => error.includes("ResizeObserver"))).toBe(false);
    }, 60_000);

    it("measures overflow beyond the picture but ignores a table's own scrollbar", async () => {
        const wide = '<div style="width:960px;height:80px">wide</div>';
        expect((await checked(wide)).overflowX).toBe(240);
        expect((await checked(`<div style="overflow:auto">${wide}</div>`)).overflowX).toBe(0);
    });

    it("says when a page's height follows its frame rather than its content, and what a rejected promise threw", async () => {
        const check = await checked(`<style>body{height:100vh;box-sizing:border-box;padding:16px}</style><p>fills</p><script>Promise.reject("nope")</script>`);
        expect(check.followsFrame).toBe(true);
        expect(check.errors.some((error) => error.includes("nope"))).toBe(true);
    }, 60_000);
});
