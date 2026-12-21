# Harvey

Personal macOS voice desktop agent. Call it with **Option+H**, **Option+J** (talk), or **“Hey Siri, Harvey”**. It plans with your Grok Build models, drives a dedicated Chrome window, can open apps and set volume, talks back, and always asks before buying, sending, deleting, or submitting anything sensitive.

Personal Mac only. Not packaged or signed for work machines.

## Requirements

- macOS 26 or later (on-device speech recognition) with Google Chrome installed
- Xcode Command Line Tools for `xcrun swiftc` (`xcode-select --install`); `npm run build` compiles the speech helper `native/listen.swift` into `out/harvey-listen`
- Node.js **22.13+** (Homebrew: `node@22`)
- A Grok Build account (same sign-in as Cursor / ATLAS)

## Setup

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
cd /Users/calebaryee/HARVEY
npm install --ignore-scripts
npm test
npm start
```

## First run

1. `npm start` opens the always-on-top, transparent Harvey window. Drag it by any empty area; **Escape** hides it.
2. Click **+** → **Sign in to Grok Build** and finish browser login.
3. Pick a model in the **+** menu (every account model and variant appears). Harvey remembers it in `~/Library/Application Support/Harvey/settings.json`. Fast variants such as **Grok 4.7 Low Fast** respond much quicker than **Auto Intelligence**.
4. The first time Harvey opens a site, log into Amazon (or others) inside **Harvey’s Chrome profile** at `~/Library/Application Support/Harvey/browser`. Sessions persist there.
5. The first time you tap the mic, macOS asks **“Electron” would like to access the microphone** → **Allow**. If you denied it, turn on **Electron** in System Settings › Privacy & Security › Microphone. Reinstalling or upgrading `node_modules/electron` can make macOS ask again. No Speech Recognition permission is needed.
6. Optional: download a natural voice. System Settings › Accessibility › Spoken Content › System Voice › **Manage Voices…** → English (US), for example **Ava (Premium)** or **Zoe (Premium)**, then select it as the System Voice. Harvey speaks with the system voice.
7. Optional: with Bluetooth headphones (such as Beats), set System Settings › Sound › Input to **MacBook Air Microphone**. Otherwise the headphones drop to call-quality audio while Harvey listens, and listening starts about a second later.
8. Optional: turn on **Speak** in the **+** menu so typed requests get spoken replies too (`/usr/bin/say`).
9. Optional: create the Siri shortcut — see [docs/siri-shortcut.md](docs/siri-shortcut.md).

## How to call it

| Path | What happens |
| --- | --- |
| **Option+H** | Shows Harvey and focuses the input box (type or use macOS dictation). Press again, or **Escape**, to hide. |
| **Option+J** | Shows Harvey and starts listening right away. |
| **Mic** (pill bar) | Tap to talk. Your words appear in the input box; stop talking for about a second and Harvey sends them. Tap again to stop listening. |
| **Hey Siri, Harvey** | Shortcut dictates on-device and pipes text into `~/Library/Application Support/Harvey/harvey.sock` (mode `0600`). |
| **Send** (↑) | Runs a Grok Build turn with Harvey’s tools. While Harvey works it becomes **Stop**. |

## Talking to Harvey

- Spoken requests (mic, Option+J, Siri) always get a spoken reply: the final answer, cut at a sentence end around 400 characters. Typed requests are spoken only when **Speak** is on.
- **Conversation** (+ menu, off by default): after Harvey finishes speaking, it listens again for about 8 seconds so you can follow up hands-free. Silence returns it to idle.
- Tapping the mic or pressing **Option+J** while Harvey is speaking stops the speech and starts listening.
- Speech recognition runs on this Mac (Apple `SpeechAnalyzer`). The mic is open only while the robot shows green listening eyes, and nearby voices are heard too.
- Confirmations by voice: Harvey reads the question and listens for an exact short answer.
  - **“No”, “cancel”, “stop”** cancel any confirmation.
  - **“Yes”, “confirm”, “do it”, “go ahead”** approve only clearly non-money actions: send, delete, remove, unsubscribe.
  - Anything that may spend money (buy, order, pay, checkout, transfer, book, subscribe, amounts…), ambiguous buttons such as Confirm or Submit, and forms with password or card fields always need a click on **Confirm**. Harvey says “Click Confirm to go ahead, or say cancel.”
  - The decision comes from the clicked button’s label in `src/gate.ts`, never from what you said.

## What Harvey can do

- Open http/https pages in its own Chrome window
- Snapshot the page, click, and type (non-sensitive fields)
- Open a macOS app by name
- Set or mute system volume
- Run simple commands instantly, without a model turn: “set volume to 30”, “mute”, “unmute”, “open Safari” (installed apps only; anything else goes to the model)
- Show each request as a card with its latest step; click a card for the full steps and reply
- Remember earlier requests within a chat, so follow-ups like “a bit louder” work
- Listen through the mic and answer out loud, including hands-free follow-ups in **Conversation** mode
- Stop a turn, start a new chat from the **+** menu (disposes the agent and deletes its temp folder)

## What Harvey will not do

- Type passwords, card numbers, CVV, passcodes, or SSN fields
- Click final actions (buy, place order, pay, send, delete, submit, book, transfer, unsubscribe, …) without your Confirm
- Run terminal commands or see your screen outside its Chrome window
- Log in or pay for you
- Use built-in shell/file tools (SDK `tools: ['mcp']` only exposes Harvey’s custom tools)
- Replay a failed turn (`enableAgentRetries: false`) so a confirm cannot double-fire from a retry

“Add to Cart” and “Proceed to checkout” are treated as intermediate and do not ask. “Place your order” / “Buy Now” do.

## Tests

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm test
```

Offline only: gate rules, headless Chrome against local HTML fixtures, a fake Grok Build SDK, and a fake speech helper. No real websites, no microphone.

Check the speech helper without a microphone:

```sh
say -o /tmp/harvey-check.aiff "Order more paper towels" && out/harvey-listen /tmp/harvey-check.aiff
# {"type":"final","text":"Order more paper towels."}
```

## Safety limits (v1)

- Confirmation lives inside Harvey’s tool code; the SDK does not provide a human-approval step for custom tools.
- Socket access is local Unix + `0600`, not a custom URL scheme.
- No packaging/signing in v1 — run with `npm start`.
