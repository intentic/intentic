import type { LocalTerminal, LocalTerminalsHost } from "../../app/environments/localHost";
import type { TerminalTab } from "../../features/terminal/useTerminal";
import type { SocketLike } from "../../client/transport/streamSocket";
import { UNDO_MS } from "../../models/terminal/terminalsQuery";
import { localTerminalSource } from "./localTerminalSource";

const shells = (...names: string[]) => {
    const open: LocalTerminal[] = names.map((name, at) => ({ name, title: `zsh`, openedAt: at }));
    const closed: string[] = [];
    const host: LocalTerminalsHost = {
        list: async () => open,
        open: () => new EventTarget() as SocketLike,
        close: async (name) => void closed.push(name),
    };
    return { host, open, closed };
};
const names = (tabs: readonly TerminalTab[]): string[] => tabs.map((tab) => tab.name);

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

it(`lists a shell just named before the app has opened it, and once when it has`, async () => {
    const app = shells(`web-old`);
    const source = localTerminalSource(app.host, () => {});
    const made = source.create?.() ?? ``;
    expect(names(await source.list())).toEqual([`web-old`, made]);
    app.open.push({ name: made, title: `zsh`, openedAt: 9 });
    expect(names(await source.list())).toEqual([`web-old`, made]);
});

it(`says what a shell runs in front as its own socket said it last, not as the list was`, async () => {
    const app = shells(`web-a`);
    const source = localTerminalSource(app.host, () => {});
    const [tab] = await source.list();
    const door = source.door(tab!);
    door.heard?.({ type: `foreground`, command: `pnpm` });
    expect((await source.list())[0]?.command).toBe(`pnpm`);
    expect(source.changes?.()).toEqual([`web-a:pnpm`]);
    door.heard?.({ type: `foreground` });
    expect((await source.list())[0]).not.toHaveProperty(`command`);
});

it(`ends a closed shell only once its Undo has passed`, async () => {
    const app = shells(`web-a`, `web-b`);
    const source = localTerminalSource(app.host, () => {});
    await source.close?.(`web-a`);
    await source.close?.(`web-b`);
    expect(await source.reopen?.(`web-a`)).toBe(true);
    jest.advanceTimersByTime(UNDO_MS + 1);
    expect(app.closed).toEqual([`web-b`]);
    expect(await source.reopen?.(`web-b`)).toBe(false);
});

it(`dials the app itself, hands it every link, and force quits on the shell's own socket`, async () => {
    const app = shells(`web-a`);
    const links: string[] = [];
    const source = localTerminalSource(app.host, (address) => links.push(address));
    const door = source.door({ name: `web-a`, kind: `shell`, running: true, activityAt: 0 });
    expect(await door.address({ session: `web-a`, cols: `80`, rows: `24` })).toHaveProperty(`dial`);
    door.openLink?.(`http://localhost:5173/`);
    expect(links).toEqual([`http://localhost:5173/`]);
    const said: unknown[] = [];
    door.opened?.((message) => said.push(message));
    door.forceQuit?.();
    expect(said).toEqual([{ type: `kill` }]);
});

it(`goes on hearing a shell opened before the reader left the page and came back`, async () => {
    const app = shells(`web-a`);
    const door = localTerminalSource(app.host, () => {}).door({ name: `web-a`, kind: `shell`, running: true, activityAt: 0 });
    const back = localTerminalSource(app.host, () => {});
    door.heard?.({ type: `foreground`, command: `pnpm` });
    expect((await back.list())[0]?.command).toBe(`pnpm`);
});
