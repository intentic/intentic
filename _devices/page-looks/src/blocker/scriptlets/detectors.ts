import type { Any } from "./helpers.js";

// Stand where the page looks for a blocker, an advert's library, or a way round the network.

export function noWebRtc(): void {
    const page = window as Any;
    const name = page.RTCPeerConnection === undefined ? `webkitRTCPeerConnection` : `RTCPeerConnection`;
    if (page[name] === undefined) {
        return;
    }
    const none = function (this: Any): void {} as Any;
    const nothing = (): void => {};
    none.prototype = {
        close: nothing,
        createDataChannel: () => ({ close: nothing, send: nothing, addEventListener: nothing }),
        createOffer: () => new Promise(nothing),
        createAnswer: () => new Promise(nothing),
        setLocalDescription: () => Promise.resolve(),
        setRemoteDescription: () => Promise.resolve(),
        addIceCandidate: () => Promise.resolve(),
        addEventListener: nothing,
        removeEventListener: nothing,
        toString: () => `[object RTCPeerConnection]`,
    };
    page[name] = none.bind(window);
}

export function noPopAds(): void {
    const page = window as Any;
    for (const name of [`PopAds`, `popns`]) {
        Reflect.deleteProperty(page, name);
        Object.defineProperty(page, name, { configurable: false, value: Object.freeze({}), writable: false });
    }
}

export function noDetector(): void {
    // The detectors most sites took from a library: each asked, and each finding no blocker.
    const page = window as Any;
    class Detector {
        check(): boolean {
            return true;
        }
        clearEvent(): void {}
        emitEvent(): this {
            return this;
        }
        on(blocked: boolean, heard: () => void): this {
            if (!blocked) {
                setTimeout(heard, 1);
            }
            return this;
        }
        onDetected(): this {
            return this;
        }
        onNotDetected(heard: () => void): this {
            setTimeout(heard, 1);
            return this;
        }
        setOption(): this {
            return this;
        }
    }
    for (const name of [`FuckAdBlock`, `BlockAdBlock`, `SniffAdBlock`, `fuckAdBlock`, `blockAdBlock`, `sniffAdBlock`]) {
        const is = /^[A-Z]/.test(name) ? Detector : new Detector();
        Object.defineProperty(page, name, { configurable: true, get: () => is, set: () => {} });
    }
}
