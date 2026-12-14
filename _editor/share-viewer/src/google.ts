// Google Identity Services, loaded only for a share whose host has a Google client id, and only when its sign-in wall
// is on screen. The script is the one third-party code this page runs, which its CSP names
// (https://accounts.google.com/gsi/client); the button it draws is Google's own frame. What it hands back is an ID
// token, which goes to the share host for a pass and nowhere else.

const GIS_SRC = `https://accounts.google.com/gsi/client`;

interface GoogleButtonOptions {
    readonly type: `standard`;
    readonly theme: `outline` | `filled_black`;
    readonly size: `large`;
    readonly text: `signin_with`;
    readonly width: number;
    readonly locale: string;
}

export interface GoogleIdentity {
    readonly initialize: (options: { readonly client_id: string; readonly callback: (answer: { readonly credential: string }) => void; readonly ux_mode: `popup` }) => void;
    readonly renderButton: (parent: HTMLElement, options: GoogleButtonOptions) => void;
}

// allow(module-state): one script tag for the page, shared by every render of the wall; cleared when it fails.
let loading: Promise<GoogleIdentity> | undefined;

const identityOf = (): GoogleIdentity | undefined =>
    // SAFETY: this reads what the GIS script defines on the window, the shape GoogleIdentity names; it is checked for
    // presence before use and nothing else writes `google`.
    (globalThis as { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;

export const loadGoogleIdentity = (): Promise<GoogleIdentity> => {
    loading ??= new Promise<GoogleIdentity>((resolve, reject) => {
        const ready = identityOf();
        if (ready !== undefined) {
            resolve(ready);
            return;
        }
        const script = document.createElement(`script`);
        script.src = GIS_SRC;
        script.async = true;
        script.addEventListener(`load`, () => {
            const identity = identityOf();
            if (identity === undefined) {
                reject(new Error(`Google Identity Services loaded without accounts.id`));
            } else {
                resolve(identity);
            }
        });
        script.addEventListener(`error`, () => reject(new Error(`Google Identity Services did not load`)));
        document.head.append(script);
    });
    loading.catch(() => {
        loading = undefined;
    });
    return loading;
};
