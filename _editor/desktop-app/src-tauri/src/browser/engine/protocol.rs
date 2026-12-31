//! The engine's DevTools protocol, one page at a time and with no port open to it. Never by turning its `Runtime` on, which a
//! page can tell and some refuse (looks/native.rs has the same on Windows): a world is asked for by its name.

use super::{send_with, with_page};
use intentic_browser_wire::Order;
use serde_json::{json, Value};
use std::future::Future;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::oneshot;

/// The page itself, among the sessions of its frames: a frame of another site's is a page of its own to the engine.
pub const PAGE: &str = "";

const GONE: &str = "The page went away first.";

/// What a call is answered with, once it is. It was asked already, whether or not anybody hears this.
pub struct Answer(oneshot::Receiver<Result<Value, String>>);

impl Answer {
    pub async fn heard(self) -> Result<Value, String> {
        self.0.await.unwrap_or_else(|_| Err(GONE.into()))
    }
}

/// Asks the engine for `method`: it takes what it is asked in the order of these calls.
pub fn call(app: &AppHandle, id: u32, session: &str, method: &str, given: Value) -> Answer {
    let (say, heard) = oneshot::channel();
    let line = with_page(app, id, |page| {
        page.next += 1;
        page.calls.insert(page.next, say);
        let mut line = json!({ "id": page.next, "method": method, "params": given });
        if session != PAGE {
            line["sessionId"] = json!(session);
        }
        line
    });
    if let Some(line) = line {
        send_with(
            app,
            Order::Protocol { page: id },
            line.to_string().into_bytes(),
        );
    }
    Answer(heard)
}

/// What came of page `id`: the answer to one of the calls, or something that happened, which `on` hears with the session
/// it was in.
pub fn heard(app: &AppHandle, id: u32, bytes: &[u8], on: impl FnOnce(&str, &str, Value)) {
    let Ok(mut said) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    if let Some(number) = said["id"].as_i64() {
        let waits = with_page(app, id, |page| page.calls.remove(&number)).flatten();
        if let Some(waits) = waits {
            let _ = waits.send(match said["error"]["message"].as_str() {
                Some(error) => Err(error.to_string()),
                None => Ok(said["result"].take()),
            });
        }
        return;
    }
    let given = said["params"].take();
    if let Some(method) = said["method"].as_str() {
        on(said["sessionId"].as_str().unwrap_or(PAGE), method, given);
    }
}

/// The page's own document.
pub async fn document(app: &AppHandle, id: u32, session: &str) -> Result<Value, String> {
    let mut tree = call(app, id, session, "Page.getFrameTree", json!({}))
        .heard()
        .await?;
    Ok(tree["frameTree"]["frame"]["id"].take())
}

/// The world called `name` in `frame`'s document: the same each time for as long as the document is there.
pub async fn world(
    app: &AppHandle,
    id: u32,
    session: &str,
    frame: Value,
    name: &str,
) -> Result<Value, String> {
    let given = json!({ "frameId": frame, "worldName": name });
    let mut made = call(app, id, session, "Page.createIsolatedWorld", given)
        .heard()
        .await?;
    Ok(made["executionContextId"].take())
}

/// Runs `line` in `world`, and hears nothing of it.
pub fn say(app: &AppHandle, id: u32, session: &str, world: &Value, line: &str) {
    let given = json!({ "expression": line, "contextId": world });
    call(app, id, session, "Runtime.evaluate", given);
}

/// Lets `world` say something by the function `name`, heard as `Runtime.bindingCalled`. No other world has it.
pub fn bind(app: &AppHandle, id: u32, session: &str, world: &Value, name: &str) {
    let given = json!({ "name": name, "executionContextId": world });
    call(app, id, session, "Runtime.addBinding", given);
}

/// How often a page that is asked something is woken: the engine lets one it had resting work for five seconds.
const WAKES: Duration = Duration::from_secs(4);

/// What comes of `answer`, which page `id` is asked for and works on until it is there. One that is long behind others
/// rests (`RESTS` in the windows' program), and would get to it only now and then.
pub async fn awake<T>(app: &AppHandle, id: u32, answer: impl Future<Output = T>) -> T {
    let mut answer = std::pin::pin!(answer);
    loop {
        let on = json!({ "state": "active" });
        call(app, id, PAGE, "Page.setWebLifecycleState", on);
        if let Ok(answer) = tokio::time::timeout(WAKES, answer.as_mut()).await {
            return answer;
        }
    }
}

/// Runs `body`, that of an async function answering text, in `world`.
pub async fn run(app: &AppHandle, id: u32, world: &Value, body: &str) -> Result<String, String> {
    let given = json!({
        "expression": format!("(async () => {{ {body}\n }})()"),
        "contextId": world,
        "awaitPromise": true,
        "returnByValue": true,
        "userGesture": true,
    });
    let answer = call(app, id, PAGE, "Runtime.evaluate", given).heard();
    let ran = awake(app, id, answer).await?;
    ran["result"]["value"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| {
            let thrown = &ran["exceptionDetails"]["text"];
            thrown.as_str().unwrap_or("The page did not run it.").into()
        })
}
