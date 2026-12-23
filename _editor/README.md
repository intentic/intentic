# The editor

The editor is the screen the user works in, with files, chat, terminals and agents, built as one web app that desktop, iOS and Android shells open.

```mermaid
flowchart LR
    desktop["desktop-app<br/>Tauri window"] --> web(["web<br/>the editor"])
    ios["ios-app<br/>Capacitor shell"] --> web
    android["android-app<br/>native: Kotlin views"] --> core(["mobile-core<br/>Rust client"])
    core --> daemon
    core --> api
    android -.->|"long tail in a WebView"| web
    ui["ui<br/>components · theme · i18n"] -.->|"compiled in"| web
    web --> api["Platform api"]
    web --> daemon["Sandbox daemon"]
    desktop -->|"starts a local one"| daemon
    daemon -->|"publishes a share"| share["share-view<br/>public page"]
    ui -.->|"compiled in"| share
    api -->|"serves a shared link"| viewer["share-viewer<br/>shared link page"]
    share -.->|"conversations, compiled in"| viewer
```

| Package | Role |
| --- | --- |
| [web](web) | The editor: Vue app talking to the platform api and the sandbox daemon. |
| [ui](ui) | Shared Vue components, composables, theme and i18n for every editor surface. |
| [desktop-app](desktop-app) | Tauri app that runs a local sandbox and opens the editor. |
| [browser-engine](browser-engine) | Our own Chromium for Intentic Browser: its version, its build and what it must pass. |
| [ios-app](ios-app) | Capacitor shell around the hosted editor, adding native push. |
| [android-app](android-app) | Native Android app: Kotlin views over the Rust core, the web editor in a WebView for the long tail. It also carries the phone's side of a sandbox (`_devices/android/device`), so the agent can use this phone. |
| [mobile-core](mobile-core) | Rust core of the native app: sessions, the daemon's streams, the local store, rendered rows. |
| [share-view](share-view) | Read-only page a shared conversation is published as. |
| [share-viewer](share-viewer) | Page a shared link opens: decrypts the copy in the recipient's browser and shows it. |
