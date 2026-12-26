import { freshImport } from "@intentic/testing/bun";
import { computed } from "vue";
import { desktopPages } from "../../testing/desktopPages";

const page = desktopPages();
const FACE = { daemonUrl: `http://127.0.0.1:47201`, token: `t`.repeat(64), id: `w1`, name: `project`, path: `/home/me/project` };
/* The page's window as local.ts reads it: an ordinary tab's until a test marks it as a local window of the app. */
const load = async (local: object | undefined = FACE) => {
    const window = Object.assign(new EventTarget(), local === undefined ? {} : { __INTENTIC_LOCAL__: local });
    const links = page(window);
    return { ...(await freshImport<typeof import("./local")>("./local", import.meta.url)), links, window };
};

/* What the app hands over crossed a process boundary: a whole face is one, and anything short of it is nothing. */
test("a face handed over by the app is read only when it is whole", async () => {
    const { faceOf } = await load();
    expect(faceOf(FACE)).toEqual(FACE);
    const full = { ...FACE, file: `notes.md`, sandbox: true, home: false, tab: true, unpacked: true };
    expect(faceOf(full)).toEqual(full);
    expect([{ ...FACE, token: undefined }, { ...FACE, sandbox: `yes` }, { ...FACE, tab: `yes` }, `face`, null].map(faceOf)).toEqual(
        Array.from({ length: 5 }, () => undefined),
    );
});

/* The link the app hears from a local window (setup_link.rs `LocalVerb`): the verb, and its own one value encoded. An
   absent value is no value: a reveal with nothing picked names no entry, a bring-back with no list is everything. */
test("a local window asks the app by link", async () => {
    const { askLocalApp, links } = await load();
    askLocalApp(`reveal`, { path: `docs/a b.md` });
    askLocalApp(`reveal`, { path: undefined });
    askLocalApp(`bring-back`);
    askLocalApp(`bring-back`, { paths: [`a b.md`, `src/x&y.ts`] });
    askLocalApp(`restore`, { point: `rp-7` });
    askLocalApp(`direction`, { value: `to-sandbox` });
    expect(links()).toEqual([
        `intentic://local?do=reveal&path=docs%2Fa+b.md`,
        `intentic://local?do=reveal`,
        `intentic://local?do=bring-back`,
        `intentic://local?do=bring-back&paths=%5B%22a+b.md%22%2C%22src%2Fx%26y.ts%22%5D`,
        `intentic://local?do=restore&point=rp-7`,
        `intentic://local?do=direction&value=to-sandbox`,
    ]);
});

/* Another folder pointed at in the window's place (local/folderSwitch.ts), with no reload. */
test("a face worn in place is the window's from then on, and a computed reading it follows", async () => {
    const { localFace, wearFace } = await load();
    const name = computed(() => localFace()?.name);
    expect(name.value).toBe(`project`);
    wearFace({ ...FACE, id: `w2`, name: `other`, path: `/home/me/other` });
    expect(name.value).toBe(`other`);
});

/* The app's navigation said while the page still boots (desktop-app local/main.ts holds it from its first line). */
test("keeps the last navigation said before the shell listens, for the shell alone", async () => {
    const { holdEarlyNavigation, takeEarlyNavigation, LOCAL_NAVIGATE_EVENT, window } = await load();
    const say = (path: string): void => void window.dispatchEvent(new CustomEvent(LOCAL_NAVIGATE_EVENT, { detail: { path } }));
    holdEarlyNavigation();
    say(`/agents`);
    say(`/device`);
    expect(takeEarlyNavigation()).toEqual({ detail: { path: `/device` } });
    say(`/workspace`);
    expect(takeEarlyNavigation()).toBeUndefined();
});
