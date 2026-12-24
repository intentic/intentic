import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { mounting } from "../../../testing/mounting";
import BringProjectButton from "./BringProjectButton.vue";
import { useBringProject } from "./useBringProject";

const mount = mounting();

beforeEach(() => {
    jest.useFakeTimers();
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `test`, update: null };
    useBringProject().open.value = false;
});

afterEach(() => {
    jest.advanceTimersByTime(1000);
    jest.useRealTimers();
    delete window.__INTENTIC_LOCAL__;
    delete window.__INTENTIC_DESKTOP__;
    unstubAllGlobals();
});

test(`a local folder's home asks the desktop app for its native folder picker`, async () => {
    window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:1`, token: `test`, id: `folder`, name: `project`, path: `/projects/app` };
    const location = { href: `` };
    stubGlobal(`location`, location);
    const button = mount(BringProjectButton, { look: `home` }).querySelector(`button`)!;
    expect(button.textContent).toContain(`Open a folder…`);
    button.click();
    // The desktop link queue waits for load when the test DOM is still loading.
    window.dispatchEvent(new Event(`load`));
    await nextTick();
    expect(location.href).toBe(`intentic://local?do=open-folder`);
    expect(useBringProject().open.value).toBe(false);
});
