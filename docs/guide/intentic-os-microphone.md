# Use the microphone and camera on Intentic OS

Call from an app in a sandbox, such as Discord, Zoom or OBS, with the microphone and camera of your PC.

## The first time

1. Start a call or a recording in the app. It finds one microphone and one camera; there is nothing to pick or install.
2. The PC asks whether this sandbox may use them. Press **Allow**.

Until you answer, the app gets silence and a dark picture. It keeps running, so you need not join again.

The answer is for the whole sandbox, with every app and agent in it. Keep apps you trust less in a sandbox of their own.

## While one is used

The bar shows the sandbox's name in red. Press it to stop at once. The next time, the PC asks again.

## Change your answer

Open **System settings ▸ Sandbox windows**, unfold the sandbox and switch **Microphone** or **Camera**. It counts at once, also in a running call.

Switched off, the sandbox is not asked about any more. No agent can switch it on.

## Choose which one

Apps get the microphone that **System settings ▸ Sound** has chosen. Choose another or unplug it, and the call goes on with the next one.

## The built-in camera of a newer laptop

In many laptops since 2021 the camera is not on USB. Intentic OS has drivers for the most common ones, but **this is untried on a real laptop**. To find out:

1. Run `ic os check` in a terminal. It shows a small picture from the camera.
2. Open a video call in Intentic Browser. The camera is called **Built-in camera**.

The first picture takes a second or two. Colours are plainer than on Windows: Intel's own software is not included. A camera without a driver is listed in **System settings ▸ System**. A webcam on USB always works.

## Good to know

- Nothing is recorded while no app listens, and nothing starts while the screen is locked. A call that runs goes on.
- A sandbox that runs as a virtual machine can use neither. Its row in **Sandbox windows** says so.
- The picture is 1280×720, up to 30 a second. One app in a sandbox can use the camera at a time.
- An app that fills the screen hides the bar, and the red name with it. **Ctrl+Alt+Delete** brings it back.
