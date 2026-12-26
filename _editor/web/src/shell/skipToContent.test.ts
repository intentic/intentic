import "@intentic/testing/dom";
import { mounting } from "../testing/mounting";

const realNativeApp = { ...(await import("../app/environments/nativeApp")) };
let inApp = false;
jest.doMock("../app/environments/nativeApp", () => ({ ...realNativeApp, embedded: () => inApp }));

const { default: SkipToContent } = await import("./SkipToContent.vue");
const mount = mounting();

const linksWhere = (app: boolean): number => {
    inApp = app;
    return mount(SkipToContent).querySelectorAll(`a[href="#main-content"]`).length;
};

it(`offers the way past the rail in a browser, and none in the phone app, whose page is all content`, () => {
    expect([linksWhere(false), linksWhere(true)]).toEqual([1, 0]);
});
