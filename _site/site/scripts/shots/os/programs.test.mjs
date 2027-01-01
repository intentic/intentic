import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blender, blenderBuilds, blenderFolders, checksumOf, download } from "./releases.mjs";
import { readDump } from "./screen.mjs";

const SUM = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"; // of "hello"

describe("the newest release", () => {
    it("is the highest number, not the last in the list, and no beta", () => {
        expect(blenderFolders('<a href="Blender4.5/"> <a href="Blender5.10/"> <a href="Blender5.9/">')).toEqual(["5.10", "5.9", "4.5"]);
        const folder = ["5.3.0-beta", "5.3.2", "5.3.10", "5.3.10"].map((each) => `<a href="blender-${each}-linux-x64.tar.xz">`).join("");
        expect(blenderBuilds(`${folder}<a href="blender-5.3.11-windows-x64.zip">`)).toEqual(["5.3.10", "5.3.2"]);
    });

    it("has the checksum its makers list for that very file", () => {
        const list = `${"0".repeat(64)}  blender-5.3.1-windows-x64.zip\n${SUM}  blender-5.3.1-linux-x64.tar.xz\n`;
        expect(checksumOf(list, "blender-5.3.1-linux-x64.tar.xz")).toBe(SUM);
        expect(() => checksumOf(list, "blender-5.3.2-linux-x64.tar.xz")).toThrow("no checksum");
    });

    it("comes from Blender's mirrors when its makers turn us away, and only when they all name one file", async () => {
        const sums = { "/a": SUM, "/b": SUM, "/c": "0".repeat(64) };
        const server = createServer(({ url }, answer) => {
            const sum = sums[url.slice(0, 2)];
            answer.statusCode = sum === undefined ? 403 : 200;
            const file = "blender-5.3.1-linux-x64.tar.xz";
            answer.end(url.endsWith(".sha256") ? `${sum}  ${file}\n` : `<a href="Blender5.3/"> <a href="${file}">`);
        }).listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        const at = (path) => `http://127.0.0.1:${server.address().port}/${path}`;
        const found = (path) => ({ version: "5.3.1", url: `${at(path)}/Blender5.3/blender-5.3.1-linux-x64.tar.xz`, sha256: SUM });
        expect(await blender(at("a"), [at("c")])).toEqual(found("a"));
        expect(await blender(at("refused"), [at("b"), at("a")])).toEqual(found("b"));
        await expect(blender(at("refused"), [at("a"), at("c")])).rejects.toThrow("do not name the same file");
        await expect(blender(at("refused"), [at("a"), at("refused")])).rejects.toThrow("403");
        server.close();
    });

    it("is refused when what came is another file", async () => {
        const folder = mkdtempSync(join(tmpdir(), "releases-"));
        const server = createServer((_request, answer) => answer.end("hello")).listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        const url = `http://127.0.0.1:${server.address().port}/file`;
        await download({ url, sha256: SUM }, join(folder, "right"));
        await expect(download({ url, sha256: "0".repeat(64) }, join(folder, "wrong"))).rejects.toThrow("not the file");
        server.close();
        rmSync(folder, { recursive: true });
    });
});

describe("a screen's picture", () => {
    it("is read past the header and the colours, row by row, with red first", () => {
        const [header, colours, width, height, stride] = [104, 2, 2, 2, 12];
        const dump = Buffer.alloc(header + colours * 12 + stride * height, 0xee);
        for (const [at, value] of [
            [0, header],
            [4, width],
            [5, height],
            [12, stride],
            [19, colours],
        ]) {
            dump.writeUInt32BE(value, at * 4);
        }
        // Blue, green, red and a byte of nothing for each; the end of a row is padding.
        [
            [1, 2, 3, 0, 4, 5, 6, 0],
            [7, 8, 9, 0, 10, 11, 12, 0],
        ].forEach((row, y) => dump.set(row, header + colours * 12 + y * stride));
        const { data, info } = readDump(dump);
        expect(info).toEqual({ width: 2, height: 2, channels: 3 });
        expect([...data]).toEqual([3, 2, 1, 6, 5, 4, 9, 8, 7, 12, 11, 10]);
    });
});
