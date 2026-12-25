// Cloudflare Turnstile bot check: one token spent on a visitor thread's first message, then the rate limit takes over.
// Rendered into a light-DOM container since it is a third-party iframe; the secret half is verified server-side.

interface Turnstile {
    render: (container: HTMLElement, options: { sitekey: string; callback: (token: string) => void; "error-callback": () => void }) => void;
}

/**
 * A third party's script and the global it sets, loaded once per page, waiting on the page's own tag where it has one. A
 * failed load is not kept: a blocked or flaky first fetch would otherwise cost the visitor the chat until a reload.
 */
export const pageScript = <T>(src: string, name: string, failure: string): (() => Promise<T>) => {
    let load: Promise<T> | undefined;
    const loaded = (): T | undefined => (window as unknown as Record<string, T | undefined>)[name];
    const inject = (): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
            const script = existing ?? document.createElement("script");
            const fail = (): void => {
                // Ours goes, so the retry adds a fresh tag rather than wait on one that has already had its chance.
                if (existing === null) {
                    script.remove();
                }
                reject(new Error(failure));
            };
            script.addEventListener("load", () => {
                const global = loaded();
                if (global === undefined) {
                    fail();
                    return;
                }
                resolve(global);
            });
            script.addEventListener("error", fail);
            if (existing === null) {
                script.src = src;
                script.async = true;
                document.head.append(script);
                return;
            }
            // The page's own tag may have loaded already, and a `load` listener added now would never fire.
            const global = loaded();
            if (global !== undefined) {
                resolve(global);
            }
        });
    return async () => {
        const mine = (load ??= inject());
        try {
            return await mine;
        } catch (error) {
            if (load === mine) {
                load = undefined;
            }
            throw error;
        }
    };
};

const loadTurnstile = pageScript<Turnstile>("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", "turnstile", "The bot check failed to load");

export const solveTurnstile = async (container: HTMLElement, siteKey: string): Promise<string> => {
    const turnstile = await loadTurnstile();
    return new Promise<string>((resolve, reject) => {
        turnstile.render(container, {
            sitekey: siteKey,
            callback: resolve,
            "error-callback": () => reject(new Error("Bot check failed. Reload the page.")),
        });
    });
};
