# Harvey

Personal macOS voice desktop agent. Call it with **Option+Space** or **“Hey Siri, Harvey”**. It plans with your Grok Build models, drives a dedicated Chrome window, can open apps and set volume, and always asks before buying, sending, deleting, or submitting anything sensitive.

Personal Mac only. Not packaged or signed for work machines.

## Requirements

- macOS with Google Chrome installed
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

1. `npm start` opens the always-on-top Harvey window.
2. Click **Sign in to Grok Build** and finish browser login.
3. Pick a model (every account model and variant appears).
4. The first time Harvey opens a site, log into Amazon (or others) inside **Harvey’s Chrome profile** at `~/Library/Application Support/Harvey/browser`. Sessions persist there.
5. Optional: turn on **Speak** for spoken summaries and confirmation prompts (`/usr/bin/say`).
6. Optional: create the Siri shortcut — see [docs/siri-shortcut.md](docs/siri-shortcut.md).

## How to call it

| Path | What happens |
| --- | --- |
| **Option+Space** | Focuses the Harvey window so you can type or use macOS dictation in the input box. |
| **Hey Siri, Harvey** | Shortcut dictates on-device and pipes text into `~/Library/Application Support/Harvey/harvey.sock` (mode `0600`). |
| Chat **Send** | Runs a Grok Build turn with Harvey’s tools. |

## What Harvey can do

- Open http/https pages in its own Chrome window
- Snapshot the page, click, and type (non-sensitive fields)
- Open a macOS app by name
- Set or mute system volume
- Stream steps and replies into the chat thread
- Stop a turn, start a new chat (disposes the agent and deletes its temp folder)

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

Offline only: gate rules, headless Chrome against local HTML fixtures, and a fake Grok Build SDK. No real websites.

## Safety limits (v1)

- Confirmation lives inside Harvey’s tool code; the SDK does not provide a human-approval step for custom tools.
- Socket access is local Unix + `0600`, not a custom URL scheme.
- No packaging/signing in v1 — run with `npm start`.
