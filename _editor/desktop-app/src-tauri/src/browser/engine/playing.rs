//! WHAT PLAYS IN A PAGE OF THE ENGINE'S (playing.rs), said by a script in every document of it and every frame, a sandbox's
//! page and a file's among them. The engine itself says only that something is heard.
//!
//! It takes both worlds of a document. What a site calls its track is the document's, which any world reads; what it does
//! when it is asked for the next one is a function it hands the engine and nobody else, so the page's own world keeps that
//! as it goes by ([`HANDS`]), and does it when the app's world asks.

use super::super::playing::{self, Does, Place, Word};
use super::super::small;
use super::protocol::{bind, call, say, world};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::AppHandle;

/// The world of a document's own that says it, and what it says it by.
const WORLD: &str = "intentic-playing";
pub const SAY: &str = "intenticPlayingSay";

/// What a document's own world begins with: it hands the app's one thing that nobody else has, by which the two speak of what
/// is played, played out of the document too, and of what the site answers to. A site finds nothing of this that would tell this
/// browser from another of the same.
const HANDS: &str = "(() => {
    const media = globalThis.HTMLMediaElement?.prototype;
    const session = globalThis.MediaSession?.prototype;
    if (media === undefined) return;
    const { apply } = Reflect;
    const { parse } = JSON;
    const { addEventListener: listen, dispatchEvent: send } = EventTarget.prototype;
    const [Said, Handed] = [Event, MouseEvent];
    const between = document.createComment('');
    dispatchEvent(new Handed('intentic-playing', { relatedTarget: between }));
    const read = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data').get;
    const tell = (event) => apply(send, between, [event]);
    media.play = new Proxy(media.play, { apply(of, by, given) {
        try { tell(new Handed('plays', { relatedTarget: by })); } catch {}
        return apply(of, by, given);
    } });
    if (session === undefined) return;
    const hands = { __proto__: null };
    session.setActionHandler = new Proxy(session.setActionHandler, { apply(of, by, given) {
        const made = apply(of, by, given);
        const [action, hand] = [`${given[0]}`, given[1]];
        if (!(action in hands)) {
            apply(listen, between, [`do:${action}`, () => hands[action]?.({ action, ...parse(apply(read, between, [])) })]);
        }
        hands[action] = typeof hand === 'function' ? hand : undefined;
        tell(new Said(`${hands[action] === undefined ? 'cannot' : 'can'}:${action}`));
        return made;
    } });
})();";

/// The app's half. None where the app is served by the dev server, which its bundle is not in.
fn script(app: &AppHandle) -> Option<String> {
    let asset = app.asset_resolver().get("page/playing.js".into())?;
    std::str::from_utf8(asset.bytes()).ok().map(str::to_string)
}

/// Has the documents of `session` say it: in this order, for the first has to be there for what the second hands over. The
/// one there is as well where it has `begun`.
pub fn begin(app: &AppHandle, id: u32, session: &str, begun: bool) {
    let Some(script) = script(app) else {
        return;
    };
    for given in [
        json!({ "source": script, "worldName": WORLD, "runImmediately": begun }),
        json!({ "source": HANDS, "runImmediately": begun }),
    ] {
        let method = "Page.addScriptToEvaluateOnNewDocument";
        call(app, id, session, method, given);
    }
}

/// `frame` of `session` has a new document: what played in the one before is over, and this one is heard.
pub fn hears(app: &AppHandle, id: u32, session: &str, frame: Value) {
    if let Some(frame) = frame.as_str() {
        playing::over(app, id, Some(frame));
    }
    let (app, session) = (app.clone(), session.to_string());
    tauri::async_runtime::spawn(async move {
        if let Ok(world) = world(&app, id, &session, frame.clone(), WORLD).await {
            bind(&app, id, &session, &world, SAY);
            let heard = format!("globalThis.intenticPlayingHeard?.({frame})");
            say(&app, id, &session, &world, &heard);
        }
    });
}

#[derive(Deserialize)]
struct Said {
    frame: String,
    #[serde(default)]
    plays: Option<Word>,
    /// What became of a film of it, and nothing else then.
    #[serde(default)]
    small: Option<small::Turn>,
}

/// A document of page `id` said `text`, out of `world` of `session`.
pub fn heard(app: &AppHandle, id: u32, session: &str, world: &Value, text: &str) {
    let Ok(said) = serde_json::from_str::<Said>(text) else {
        return;
    };
    if let Some(turn) = said.small {
        small::turned(app, id, turn);
    } else {
        let Said { frame, plays, .. } = said;
        let place = Place {
            session: session.to_string(),
            world: world.clone(),
            frame,
        };
        playing::hear(app, id, place, plays);
    }
}

pub fn act(app: &AppHandle, id: u32, place: &Place, does: Does) {
    let line = format!("globalThis.intenticPlayingDo?.({})", json!(does));
    // As a press on the page itself would count: some play nothing without one.
    let given = json!({ "expression": line, "contextId": place.world, "userGesture": true, "silent": true });
    call(app, id, &place.session, "Runtime.evaluate", given);
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = include_str!("../../../../../../_devices/page-looks/src/playing/page.ts");
    const PLAYING: &str =
        include_str!("../../../../../../_devices/page-looks/src/playing/playing.ts");

    #[test]
    fn the_two_worlds_of_a_document_know_each_other_by_the_same_names() {
        assert!(HANDS.contains("'intentic-playing'") && PAGE.contains("`intentic-playing`"));
        for name in ["plays", "can:", "cannot:", "do:"] {
            assert!(PLAYING.contains(&format!("= `{name}`")), "{name}");
        }
        assert!(HANDS.contains("'plays'") && HANDS.contains("`do:${action}`"));
        assert!(HANDS.contains("'cannot' : 'can'"));
        assert!(PAGE.contains(&format!("{SAY}?.")));
        assert!(!HANDS.contains(SAY), "the page has no way to say it");
    }
}
