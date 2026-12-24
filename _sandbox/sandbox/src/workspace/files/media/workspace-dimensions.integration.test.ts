import { join } from "node:path";
import sharp from "sharp";
import { diskTree } from "../../disk-tree.testing.js";
import { measure } from "./workspace-dimensions.js";

// A gallery lays its rows out from every picture's box before any picture loads, so the box must be the one the picture
// is shown in, and one file with no picture in it must not cost the others theirs.
test("measures each picture as it is shown, a phone photo's turn applied, and answers nothing for a file with none", async () => {
    const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 90, b: 200 } } });
    const root = await diskTree({
        "broken.png": "this is not a png",
        "wide.png": await picture(1600, 900).png().toBuffer(),
        // Stored landscape with the EXIF turn a phone writes for a portrait shot (6: a quarter turn clockwise).
        "turned.jpg": await picture(1200, 800).jpeg().withMetadata({ orientation: 6 }).toBuffer(),
    });
    expect(await measure(["broken.png", "absent.png", "wide.png", "turned.jpg"].map((name) => join(root, name)))).toEqual([
        undefined,
        undefined,
        { width: 1600, height: 900 },
        { width: 800, height: 1200 },
    ]);
});
