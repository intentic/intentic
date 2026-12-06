// The stall scenario shortens the production watchdog's window once the scripted model has received a request.
interface StallProbe {
    readonly ms: number;
    readonly firstRequest: Promise<void>;
}

interface StallWindow {
    current: StallProbe | undefined;
}

export const stallWindow: StallWindow = { current: undefined };
