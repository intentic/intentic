import { appSaves } from "../../../../testing/appSaves";
import { ref } from "vue";
import { mounting } from "../../../../testing/mounting";
import { usePagePictures } from "./usePagePictures";

const mount = mounting();

it(`saves a page's picture under its words, in the Android app too`, async () => {
    let pictures: ReturnType<typeof usePagePictures> | undefined;
    mount({
        setup() {
            pictures = usePagePictures(ref(null));
            return () => null;
        },
    });
    pictures?.take({ kind: `pictureOpen`, index: 0, pictures: [{ src: `data:image/jpeg;base64,AAAA`, alt: `Sales by month` }] }, () => true);
    expect(await appSaves(() => pictures?.download())).toEqual([`Sales-by-month.jpg`]);
});
