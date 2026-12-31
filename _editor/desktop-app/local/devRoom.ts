import type { LocalBrowserAct, LocalBrowserRoom, LocalBrowserRoomPlace } from "@intentic/web/local-host";

/* WHERE THE PERSON TALKS TO THEIR ASSISTANT ON INTENTIC OS, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/room.rs): a frame
   where the browser's page says it has room for it, with a field to write in that says what is typed and which keys it has no use
   for. `?room=failed` or `coming` has it so for good, and `?room=http…` has the editor's own page in the frame, which on another
   origin is seen and not heard. */

const asked = new URLSearchParams(window.location.search).get(`room`) ?? ``;
const COMES_MS = 900;

const html = `<!doctype html><meta name="color-scheme" content="light dark"><body style="margin:0;height:100vh;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;font:14px system-ui"><textarea placeholder="What do you need done?" style="box-sizing:border-box;width:min(42rem,90%);height:92px;margin-bottom:16px;padding:16px;border:0;border-radius:16px;resize:none;font:inherit;background:Canvas"></textarea></body>`;

export interface DevRoom {
    readonly said: () => { readonly room?: LocalBrowserRoom };
    readonly place: (at: LocalBrowserRoomPlace | null, clip: (at: LocalBrowserRoomPlace) => string) => void;
    readonly act: (does: Extract<LocalBrowserAct, { do: `room` }>[`does`]) => void;
}

export const devRoom = (isWanted: () => boolean, tell: () => void, ask: (what: `row` | `roomAway`) => void): DevRoom => {
    let is: LocalBrowserRoom[`is`] = asked === `failed` ? `failed` : `coming`;
    let typed = ``;
    let at: LocalBrowserRoomPlace | null = null;
    let frame: HTMLIFrameElement | undefined;
    const field = (): HTMLTextAreaElement | null | undefined => (asked.startsWith(`http`) ? undefined : frame?.contentDocument?.querySelector(`textarea`));
    const isLaid = (): boolean => at !== null && is === `there`;
    const begin = (): void => {
        const made = document.createElement(`iframe`);
        made.style.cssText = `position:fixed;border:0;display:none;color-scheme:normal`;
        frame = made;
        document.documentElement.append(made);
        if (asked.startsWith(`http`)) {
            made.src = asked;
        } else {
            made.srcdoc = html;
        }
        made.addEventListener(`load`, () => {
            const own = field();
            own?.addEventListener(`input`, () => {
                typed = own.value.trim().slice(0, 40);
                tell();
            });
            own?.addEventListener(`keydown`, (event) => {
                if (event.key === `ArrowDown` && own.selectionStart === own.value.length) {
                    event.preventDefault();
                    window.focus();
                    ask(`row`);
                } else if (event.key === `Escape`) {
                    ask(`roomAway`);
                }
            });
        });
        if (asked !== `failed` && asked !== `coming`) {
            setTimeout(() => {
                is = `there`;
                show();
                tell();
            }, COMES_MS);
        }
    };
    let clipOf = (_at: LocalBrowserRoomPlace): string => ``;
    const show = (): void => {
        if (frame === undefined) {
            return;
        }
        if (at === null || !isLaid()) {
            frame.style.display = `none`;
            return;
        }
        Object.assign(frame.style, {
            display: `block`,
            left: `${at.x}px`,
            top: `${at.y}px`,
            width: `${at.width}px`,
            height: `${at.height}px`,
            zIndex: at.over ? `2147483647` : `2147483645`,
            clipPath: at.over ? `` : clipOf(at),
        });
    };
    return {
        said: () => (isWanted() ? { room: { is, laid: isLaid(), ...(typed === `` ? {} : { typed }) } } : {}),
        place: (now, clip) => {
            const was = isLaid();
            [at, clipOf] = [now, clip];
            if (at !== null && frame === undefined) {
                begin();
            }
            show();
            if (isLaid() !== was) {
                tell();
            }
        },
        act: (does) => {
            if (does === `keys` || does === `comes`) {
                field()?.focus();
            } else if (does === `took`) {
                typed = ``;
                const own = field();
                if (own !== null && own !== undefined) {
                    own.value = ``;
                }
            }
        },
    };
};
