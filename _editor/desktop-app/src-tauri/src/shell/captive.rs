//! A NETWORK THAT WANTS A SIGN-IN FIRST (2026-12-29): a hotel's, a train's, an airport's. It lets nothing through and answers
//! every page that is not encrypted with its own, which nobody comes across by themselves any more: every address people type
//! is encrypted, and only fails. So on Intentic OS, where no other system looks for it, the app asks for such a page as soon
//! as there is a network, and opens what comes in its place in a tab in front. Once the way is free the tab goes, unless the
//! person went on to another page in it.
//!
//! What it asks for is our own site's plain address, which says nothing but that it is at the encrypted one. Any other answer
//! is somebody else's. It says no more to us than that a computer asked, and the app's version.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::sync::PoisonError;
use std::time::Duration;

use reqwest::header::{HeaderMap, LOCATION};
use tauri::{AppHandle, Url};

use crate::browser::screen;
use crate::os_settings::{NetworkKind, NetworkStatus};

/// Answers with the way to [`OURS`], and nothing else.
const ASKED: &str = "http://intentic.dev/";
const OURS: &str = "https://intentic.dev/";
/// What stands before our site, and names itself on every answer, one that says it is down too.
const SIGNED: &str = "cf-ray";
/// Opened where the network answers in place, with no address of its own to go to: a page that is there to be asked for, and one
/// of the few the engine does not ask for encrypted (all of `.dev` it does).
const ANY_PLAIN: &str = "http://example.com/";

/// A network is there a moment before it carries anything, and may say what it wants later still.
const LOOKS: [Duration; 4] = [
    Duration::from_millis(500),
    Duration::from_secs(2),
    Duration::from_secs(6),
    Duration::from_secs(20),
];
const ANSWERS_WITHIN: Duration = Duration::from_secs(8);
/// How often it is seen whether the person is through, while they are at it.
const AT_IT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq)]
enum Found {
    /// The way is free.
    Open,
    /// The network answered, with this for the person.
    Asks(Url),
    /// Nobody did, or somebody who wants nothing: a network without a way out, a filter.
    Nothing,
}

/// What an answer to [`ASKED`] means. Pure.
fn judged(status: u16, headers: &HeaderMap) -> Found {
    let to = headers.get(LOCATION).and_then(|to| to.to_str().ok());
    let is_ours = headers.contains_key(SIGNED) || to.is_some_and(|to| to.starts_with(OURS));
    if is_ours {
        return Found::Open;
    }
    let plain = || Url::parse(ANY_PLAIN).map_or(Found::Nothing, Found::Asks);
    match status {
        300..=399 => match to.map(Url::parse) {
            Some(Ok(to)) if matches!(to.scheme(), "http" | "https") => Found::Asks(to),
            Some(_) => plain(),
            None => Found::Nothing,
        },
        // Network Authentication Required, which few of them say.
        200..=299 | 511 => plain(),
        _ => Found::Nothing,
    }
}

async fn look() -> Found {
    look_at(ASKED).await
}

async fn look_at(address: &str) -> Found {
    crate::tls::install_provider();
    let client = reqwest::Client::builder()
        .timeout(ANSWERS_WITHIN)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(format!("intentic-desktop/{}", crate::commands::VERSION))
        .build();
    let Ok(client) = client else {
        return Found::Nothing;
    };
    match client.get(address).send().await {
        Ok(answer) => judged(answer.status().as_u16(), answer.headers()),
        Err(_) => Found::Nothing,
    }
}

/// The network the computer is on, by what it is called; none while it is on none.
type On = Option<(NetworkKind, Option<String>)>;

static ON: Mutex<On> = Mutex::new(None);
/// Counts the networks, so that whoever looks at one stops once there is another.
static NTH: AtomicU64 = AtomicU64::new(0);

/// The computer is on `now`, as far as is known: whether that is one it was not on just before. Pure.
fn comes_on(was: &mut On, now: Option<&NetworkStatus>) -> bool {
    let now = now.filter(|now| now.connected);
    let now = now.map(|now| (now.kind, now.name.clone()));
    if *was == now {
        return false;
    }
    *was = now;
    was.is_some()
}

/// The system says how the computer is online (status.rs).
pub(super) fn heard(app: &AppHandle, network: Option<&NetworkStatus>) {
    // What could not be read says nothing of it.
    if network.is_none() {
        return;
    }
    let is_new = {
        let mut on = ON.lock().unwrap_or_else(PoisonError::into_inner);
        let was = on.clone();
        let is_new = comes_on(&mut on, network);
        if *on != was {
            NTH.fetch_add(1, Ordering::SeqCst);
        }
        is_new
    };
    if is_new {
        let nth = NTH.load(Ordering::SeqCst);
        tauri::async_runtime::spawn(first_looks(app.clone(), nth));
    }
}

fn is_on(nth: u64) -> bool {
    NTH.load(Ordering::SeqCst) == nth
}

async fn first_looks(app: AppHandle, nth: u64) {
    for wait in LOOKS {
        tokio::time::sleep(wait).await;
        if !is_on(nth) {
            return;
        }
        match look().await {
            Found::Open => return,
            Found::Nothing => {}
            Found::Asks(page) if is_on(nth) => {
                if let Some(tab) = screen::open_sign_in(&app, &page) {
                    while_at_it(&app, nth, tab).await;
                }
                return;
            }
            Found::Asks(_) => return,
        }
    }
}

/// Follows the person through the sign-in in tab `tab`, until they are through, close it, or leave the network.
async fn while_at_it(app: &AppHandle, nth: u64, tab: u32) {
    let mut its = HashSet::new();
    // allow(product-polling): nobody says when a network lets a computer through; asked only while its sign-in is open.
    loop {
        tokio::time::sleep(AT_IT).await;
        let Some(site) = screen::site_in(app, tab).filter(|_| is_on(nth)) else {
            return;
        };
        if look().await != Found::Open {
            its.insert(site);
            continue;
        }
        // Where it is still at what it was signed in at there is no more to do in it.
        if its.is_empty() || its.contains(&site) {
            screen::close(app, tab);
        }
        return;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read as _, Write as _};

    fn answer(status: u16, headers: &[(&'static str, &'static str)]) -> Found {
        let headers = headers.iter().map(|(name, value)| {
            let value = reqwest::header::HeaderValue::from_static(value);
            (reqwest::header::HeaderName::from_static(name), value)
        });
        judged(status, &headers.collect())
    }

    #[test]
    fn only_our_own_answer_says_that_the_way_is_free() {
        assert_eq!(
            answer(301, &[("location", "https://intentic.dev/")]),
            Found::Open
        );
        // Ours, on a bad day.
        assert_eq!(
            answer(522, &[("cf-ray", "a71882aa2a147abf-WAW")]),
            Found::Open
        );
        assert_eq!(answer(200, &[("cf-ray", "a7")]), Found::Open);
        let hotel = "http://login.hotel.test/?from=intentic.dev";
        let asks = |url: &str| Found::Asks(Url::parse(url).unwrap());
        assert_eq!(answer(302, &[("location", hotel)]), asks(hotel));
        assert_eq!(
            answer(307, &[("location", "https://intentic.dev.hotel.test/")]),
            asks("https://intentic.dev.hotel.test/")
        );
    }

    #[test]
    fn a_page_in_place_of_ours_is_asked_for_by_an_address_the_network_can_answer() {
        let plain = Found::Asks(Url::parse(ANY_PLAIN).unwrap());
        assert_eq!(answer(200, &[]), plain);
        assert_eq!(answer(511, &[]), plain);
        assert_eq!(answer(302, &[("location", "/login")]), plain);
    }

    #[test]
    fn a_filter_or_a_broken_way_out_asks_for_nothing() {
        for status in [403, 404, 502, 503] {
            assert_eq!(answer(status, &[]), Found::Nothing);
        }
        assert_eq!(answer(302, &[]), Found::Nothing);
        assert_eq!(
            answer(302, &[("location", "javascript:alert(1)")]),
            Found::Asks(Url::parse(ANY_PLAIN).unwrap())
        );
    }

    #[test]
    fn a_network_is_looked_at_as_the_computer_comes_on_it_and_not_again() {
        let on = |name: &str, signal: u8, connected: bool| NetworkStatus {
            connected,
            kind: NetworkKind::Wifi,
            name: Some(name.into()),
            signal: Some(signal),
        };
        let mut was = None;
        assert!(comes_on(&mut was, Some(&on("Hotel", 40, true))));
        assert!(!comes_on(&mut was, Some(&on("Hotel", 80, true))));
        assert!(comes_on(&mut was, Some(&on("Train", 80, true))));
        assert!(!comes_on(&mut was, Some(&on("Train", 0, false))));
        assert!(comes_on(&mut was, Some(&on("Train", 80, true))), "again");
    }

    /// A network's own answer, over a real connection.
    #[tokio::test]
    async fn the_way_it_sends_the_person_is_found_and_not_followed() {
        let door = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}/", door.local_addr().unwrap());
        let network = std::thread::spawn(move || {
            let (mut asked, _) = door.accept().unwrap();
            let mut heard = [0; 1024];
            let size = asked.read(&mut heard).unwrap();
            let said = b"HTTP/1.1 302 Found\r\nLocation: http://hotel.test/login\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            asked.write_all(said).unwrap();
            String::from_utf8_lossy(&heard[..size]).into_owned()
        });
        let found = look_at(&at).await;
        assert_eq!(
            found,
            Found::Asks(Url::parse("http://hotel.test/login").unwrap())
        );
        assert!(network.join().unwrap().starts_with("GET / "));
        assert_eq!(look_at(&at).await, Found::Nothing, "nobody is there");
    }
}
