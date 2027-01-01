import { dom } from "@intentic/testing/dom";
import { Hiding } from "./hiding.js";
import { twitchBreaks } from "./twitch.js";

const player = () => {
    const box = document.createElement(`div`);
    box.dataset[`aTarget`] = `video-player`;
    const video = document.createElement(`video`);
    const label = document.createElement(`span`);
    label.dataset[`aTarget`] = `video-ad-label`;
    box.append(video);
    document.body.append(box);
    return { box, video, label };
};

afterEach(() => document.body.replaceChildren());

it(`covers only a marked Twitch player and returns its sound when the last marker leaves`, () => {
    const styles: string[] = [];
    const check = twitchBreaks(`www.twitch.tv`, (style) => styles.push(style));
    const { box, video, label } = player();
    const other = player();
    document.body.append(other.label);
    check?.();
    expect(video.muted).toBe(false);
    const countdown = document.createElement(`span`);
    countdown.dataset[`aTarget`] = `video-ad-countdown`;
    box.append(label, countdown);
    check?.();
    expect(video.muted).toBe(true);
    expect(other.video.muted).toBe(false);
    expect(styles[0]).toContain(`[data-a-target="video-player"]:has(`);
    expect(styles[0]).toContain(`video{visibility:hidden!important}`);
    label.remove();
    check?.();
    expect(video.muted).toBe(true);
    countdown.remove();
    check?.();
    expect(video.muted).toBe(false);
});

it(`leaves a muted player muted and releases a video replaced during a break`, () => {
    const check = twitchBreaks(`player.twitch.tv`, () => undefined);
    const { box, video, label } = player();
    box.append(label);
    check?.();
    expect(video.muted).toBe(true);
    const next = document.createElement(`video`);
    next.muted = true;
    video.replaceWith(next);
    check?.();
    expect(video.muted).toBe(false);
    label.remove();
    check?.();
    expect(next.muted).toBe(true);
});

it(`respects the viewer changing the sound during the break`, () => {
    const check = twitchBreaks(`twitch.tv`, () => undefined);
    const { box, video, label } = player();
    box.append(label);
    check?.();
    video.muted = false;
    video.dispatchEvent(new Event(`volumechange`));
    check?.();
    expect(video.muted).toBe(false);
    video.muted = true;
    label.remove();
    check?.();
    expect(video.muted).toBe(true);
});

it(`installs nothing on unrelated hosts`, () => {
    const style = jest.fn();
    for (const host of [`www.twitch.tv.example.org`, `nottwitch.tv`, `dashboard.twitch.tv`]) {
        expect(twitchBreaks(host, style)).toBeUndefined();
    }
    expect(style).not.toHaveBeenCalled();
});

it(`follows an existing control when Twitch changes it into a countdown and back`, async () => {
    const url = location.href;
    dom.reconfigure({ url: `https://www.twitch.tv/channel` });
    jest.useFakeTimers();
    try {
        Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [] });
        const { box, video, label } = player();
        box.append(label);
        new Hiding(
            { hide: [], anywhere: [], rules: [], generic: false, tells: true },
            { hidden: async () => undefined, stopped: async () => [] },
        ).begin();
        expect(video.muted).toBe(true);
        label.dataset[`aTarget`] = `player-controls`;
        await Promise.resolve();
        expect(video.muted).toBe(false);
        label.dataset[`aTarget`] = `ad-countdown-progress-bar`;
        await Promise.resolve();
        expect(video.muted).toBe(true);
        label.remove();
        await Promise.resolve();
        expect(video.muted).toBe(false);
    } finally {
        dom.reconfigure({ url });
        jest.useRealTimers();
    }
});
