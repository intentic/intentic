//! The account's picture, the platform's `user.image`, which the app's avatars draw (the web's `Avatar.vue`). A picture
//! uploaded in the web's settings is a data URL its cropper saved (WebP, 128 px). A Google account's is the address of
//! its photo, read here with no credential, as the web's `<img referrerpolicy="no-referrer">` reads it. The picture is
//! kept with where it came from, so the session says it as the core starts, and an unchanged address is not read again.

use super::{Client, logo};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};

/// Store key of the [`Kept`] picture.
pub(super) const PICTURE: &str = "picture";

/// What a data URL is kept as having come from: the picture is in it, so there is nothing to read again.
const FROM_DATA: &str = "data:";

/// The most of a photo read. Google's are a few kilobytes; anything past this is not an avatar.
const MOST: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Kept {
    /// The `user.image` it was read from: an address, or [`FROM_DATA`].
    pub from: String,
    /// Its bytes, in base64.
    pub data: String,
}

/// Where `image` says the picture is.
#[derive(Debug, PartialEq, Eq)]
enum Source {
    None,
    /// In a data URL: its bytes in base64, or `None` for one the app cannot draw (an SVG).
    Data(Option<String>),
    Address(String),
}

fn source(image: Option<&str>) -> Source {
    let Some(image) = image.map(str::trim).filter(|image| !image.is_empty()) else {
        return Source::None;
    };
    if image.starts_with("data:") {
        return Source::Data(logo::picture(image));
    }
    match reqwest::Url::parse(image) {
        Ok(url) if url.scheme() == "https" => Source::Address(image.to_owned()),
        _ => Source::None,
    }
}

impl Client {
    /// The picture kept from the last read, for the session the core says as it starts.
    pub(super) fn kept_picture(&self) -> Option<String> {
        let kept: Option<Kept> = self.stored(|store| store.get_json(PICTURE));
        kept.map(|kept| kept.data)
    }

    /// Reads the account's picture from what the platform says of it, and says the session again if it changed. An
    /// address that does not answer leaves the picture last read: offline, the avatar keeps its face.
    pub(super) async fn account_picture(&'static self, image: Option<String>) {
        let kept: Option<Kept> = self.stored(|store| store.get_json(PICTURE));
        let next = match source(image.as_deref()) {
            Source::None | Source::Data(None) => None,
            Source::Data(Some(data)) => Some(Kept {
                from: FROM_DATA.to_owned(),
                data,
            }),
            Source::Address(url) if kept.as_ref().is_some_and(|kept| kept.from == url) => {
                kept.clone()
            }
            Source::Address(url) => match self.http.picture(&url, MOST).await {
                Ok(bytes) if !bytes.is_empty() => Some(Kept {
                    from: url,
                    data: STANDARD.encode(bytes),
                }),
                Ok(_) => return,
                Err(error) => {
                    log::info!("picture: {error}");
                    return;
                }
            },
        };
        let mut state = self.state.lock().await;
        // Signed out while the picture was read: nothing of the account is kept.
        if state.platform.is_none() || next == kept {
            return;
        }
        self.stored(|store| store.put_json(PICTURE, &next));
        state.picture = next.map(|kept| kept.data);
        self.say_session(&state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_uploaded_picture_is_its_bytes() {
        let webp = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=";
        assert_eq!(
            source(Some(&format!("data:image/webp;base64,{webp}"))),
            Source::Data(Some(webp.to_owned()))
        );
    }

    #[test]
    fn an_svg_draws_no_picture() {
        assert_eq!(
            source(Some("data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E")),
            Source::Data(None)
        );
    }

    #[test]
    fn a_google_photo_is_read_from_its_address() {
        let photo = "https://lh3.googleusercontent.com/a/ACg8ocJ=s96-c";
        assert_eq!(source(Some(photo)), Source::Address(photo.to_owned()));
    }

    #[test]
    fn nothing_else_is_a_picture() {
        for image in [
            None,
            Some(""),
            Some("  "),
            Some("http://example.com/a.png"),
            Some("not a url"),
        ] {
            assert_eq!(source(image), Source::None, "{image:?}");
        }
    }
}
