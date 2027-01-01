import { buffer } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { iconReader, pngsOf } from "./archive-icons.js";

test("only a regular PNG at the root of the signed tarball can become a mark", async () => {
    const tar = pack();
    const bytes = buffer(tar);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    tar.entry({ name: "app.png" }, png);
    tar.entry({ name: "../other.png" }, png);
    tar.entry({ name: "link.png", type: "symlink", linkname: "app.png" });
    tar.entry({ name: "not.png" }, Buffer.from("<svg/>"));
    tar.entry({ name: "huge.png" }, Buffer.concat([png, Buffer.alloc(65536)]));
    tar.finalize();
    expect(await pngsOf(gzipSync(await bytes))).toEqual(new Map([["app.png", png]]));
});

test("no icon digest in the verified Release means no icons", async () => {
    const read = iconReader("https://example.invalid", "/unused", undefined);
    expect((await read()).size).toBe(0);
});
