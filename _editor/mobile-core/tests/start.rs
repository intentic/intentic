//! Several threads start the core at once, as an activity and a push that wakes the app can: they get the same one.

use intentic_mobile::Core;
use intentic_mobile::bridge::Config;
use std::sync::Barrier;

#[test]
fn threads_that_start_at_once_get_the_same_core() {
    let dir = std::env::temp_dir().join(format!("intentic-mobile-start-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let together = Barrier::new(8);
    let start = || {
        together.wait();
        let config = Config {
            // Nothing listens there: the core starts without a network.
            api_url: "http://127.0.0.1:9".into(),
            web_url: "https://app.test".into(),
            passkey_origin: None,
            secret_key: SECRET.into(),
        };
        let core = Core::start(&dir, config, |_| {}).map_err(|error| error.to_string());
        core.map(|core| std::ptr::from_ref(core) as usize)
    };
    let cores: Vec<_> = std::thread::scope(|threads| {
        let started: Vec<_> = (0..8).map(|_| threads.spawn(start)).collect();
        started.into_iter().map(|one| one.join().unwrap()).collect()
    });
    let _ = std::fs::remove_dir_all(&dir);
    for core in &cores {
        assert!(core.is_ok(), "{core:?}");
        assert_eq!(core, &cores[0]);
    }
}

/// 32 bytes that count up from nought.
const SECRET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
