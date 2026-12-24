import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { pageNameOf } from "./pageName";

// What a page is called where a chat lists it, and what the line under the name says of where it is.
it.each<[string, string | undefined, readonly [string, string | undefined, string | undefined]]>([
    // Its own title, and where it lies: a file whose name says nothing goes by its folder.
    [`${ARTIFACTS_DIR}audit/index.html`, `Link audit`, [`Link audit`, `audit`, `audit`]],
    [`shop-site/pages/september.html`, `Studio news`, [`Studio news`, `shop-site/pages/september.html`, `september.html`]],
    // No title: the folder of a file whose name says nothing, else the file.
    [`${ARTIFACTS_DIR}design/blocks/page.html`, undefined, [`blocks`, `design/blocks/page.html`, `page.html`]],
    [`shop-site/september.html`, undefined, [`september.html`, `shop-site/september.html`, `shop-site`]],
    // At the top there is no folder to name it by, nor one to say.
    [`index.html`, undefined, [`index.html`, undefined, undefined]],
])(`%s, titled %s`, (path, heading, [name, place, short]) => {
    expect(pageNameOf(path, heading)).toEqual({ name, place, short });
});
