// Twitch can put a commercial in the broadcast itself. Dropping its media requests would also stop the
// broadcast. Keep the player and countdown running and cover only the video for the marked break.
const PLAYER = `[data-a-target="video-player"]`;
const BREAK = `[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"],[data-a-target="ad-countdown-progress-bar"]`;

export const twitchBreaks = (host: string, style: (rule: string) => void): (() => void) | undefined => {
    if (![`twitch.tv`, `www.twitch.tv`, `m.twitch.tv`, `player.twitch.tv`].includes(host)) {
        return undefined;
    }
    style(`${PLAYER}:has(${BREAK}) video{visibility:hidden!important}`);
    const videos = document.getElementsByTagName(`video`);
    // Remember which ones we muted. A viewer who unmutes during the break can then choose to mute again.
    const breaks = new Map<HTMLVideoElement, boolean>();
    const changed = (event: Event): void => {
        const video = event.target;
        if (video instanceof HTMLVideoElement && !video.muted) {
            breaks.set(video, false);
        }
    };
    return () => {
        for (const [video, restore] of breaks) {
            if (video.isConnected && video.closest(PLAYER)?.querySelector(BREAK)) {
                continue;
            }
            video.removeEventListener(`volumechange`, changed);
            breaks.delete(video);
            if (restore) {
                video.muted = false;
            }
        }
        for (const video of videos) {
            if (!breaks.has(video) && video.closest(PLAYER)?.querySelector(BREAK)) {
                breaks.set(video, !video.muted);
                if (!video.muted) {
                    video.muted = true;
                    video.addEventListener(`volumechange`, changed);
                }
            }
        }
    };
};
