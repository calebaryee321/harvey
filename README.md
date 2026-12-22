# Harvey

Personal macOS voice desktop agent. Call it with **Option+H**, **Option+J** (talk), or **“Hey Siri, Harvey”**. Simple commands run locally. Apple's on-device model can handle everyday requests; more complex requests go to your selected Grok Build model.

Personal Mac project: runs as `Harvey.app` with a local ad-hoc signature (no Apple Developer account or notarization), and not meant for work machines.

## Can Harvey see my screen?

**Harvey itself does not continuously capture or record your desktop.** During a request, Grok Build can ask for snapshots as needed, including after actions. These are structured lists, not desktop screenshots. The following goes to Grok Build **without a separate click**:

- **Harvey's own Chrome page:** title, URL origin and path (no credentials, query or fragment), and up to 80 visible controls with refs, roles, labels and types where available.
- **JW Library, Music or Finder:** the app name, front window title and up to 100 controls with refs, roles, labels and disabled state, via macOS Accessibility. Harvey can open the requested app and bring it forward.

Snapshots omit editable field values and general page or window text by default. Titles, URL paths and labels can still reveal personal information such as file names or song titles. If the model requests more text (`includeText`), Harvey shows a local preview of visible, non-editable text (up to 4,000 characters from a page or 3,000 from an app). Click **Share** to send that preview or **Decline** to withhold it. Declining doesn't withhold the default details above.

For a browser confirmation, Harvey can capture a cropped PNG around the outlined control (up to 480×200 CSS pixels, including nearby content). It's for the local card, not sent to Grok Build. App confirmations use text only.

**Hiding Harvey doesn't stop a task.** Use **Stop** or **Option+Escape**. These privacy limits describe Harvey's own tools, not other programs. An [approved shell command](#terminal-commands) can access files, capture the screen or send data independently, subject to macOS permissions.

## Quick guide

### First run

1. Install Node 22, Google Chrome (if missing), and the Xcode Command Line Tools:
   ```sh
   brew install node@22
   xcode-select --install
   export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
   ```
2. Install Harvey and build the app, then open **Harvey** from Applications or Spotlight (see [Desktop app](#desktop-app)):
   ```sh
   cd /Users/calebaryee/HARVEY
   npm install --ignore-scripts
   npm run app
   ```
   For development, `npm start` runs Harvey from Terminal instead; macOS then asks permissions for **Electron** rather than **Harvey**.
3. Click **+** → **Sign in to Grok Build** and approve in the browser.
4. Click **+** → **Model** and choose a model or variant available on your account. Harvey remembers it for future requests.
5. Try `set volume to 30` (instant), then `a bit louder` (on-device), then press **Option+J** and say “open amazon.com and search for wireless headphones” (Grok Build). Allow microphone access for **Harvey** when macOS asks.
6. Optional: set up “Hey Siri, Harvey” with [docs/siri-shortcut.md](docs/siri-shortcut.md).
7. Optional: to let Harvey act inside JW Library, Music and Finder, turn on **Harvey** in System Settings › Privacy & Security › Accessibility (see [Mac apps](#mac-apps)).

### Daily use

| Do | What happens |
| --- | --- |
| **Option+H** | Shows Harvey and focuses the input. Press again, or **Escape** with the menu closed, to hide without cancelling. Drag the window by any empty area. |
| **Option+J** or the **mic** button | Listens; start talking when the mic turns bright green. Your words appear in the input box. Harvey sends them after about 2.5 seconds of quiet at the end of a sentence, or 4 seconds after an unfinished phrase such as “send an email to”. Tap the mic or press **Option+J** again to send right away. |
| Type (or use macOS dictation), then **Enter** | Runs the request. Each request becomes a card; click it for the full steps and reply. |
| `set volume to 30`, `mute`, `unmute`, `open Safari` | Runs instantly on the Mac with no model turn (installed apps only). |
| `make it louder`, `open my music app`, `go to apple.com`, `thanks` | Harvey tries Apple's on-device model when available. The card's steps show **On-device** and any handoff to **Grok Build**. |
| `play the first video in the Videos section of JW Library`, `pause it` | Grok Build reads and presses inside JW Library, Music or Finder (see [Mac apps](#mac-apps)). |
| **“Hey Siri, Harvey”** | The [Shortcut](docs/siri-shortcut.md) sends a new dictated request only when Harvey is running and idle. It can't answer a confirmation. |
| **Confirm** / **Cancel** | Review the detected action and target. Only a click in Harvey can approve it. |
| `How much storage do I have left?` | Storage and battery have [fixed checks](#terminal-commands). Other commands need **Allow** to run and a separate **Share** to send output. |
| **+** → **New chat** | Stops the current request, clears cards and on-device history, disposes the Grok Build agent and its temporary folder, and closes Harvey's Chrome. The Chrome profile and sign-ins persist. |
| **+** → **Conversation** | After each spoken reply, Harvey listens again for about 8 seconds so you can follow up hands-free. |
| **Stop** or **Option+Escape** from any app | Cancels the turn and its pending and queued approvals, stops active terminal commands, speech and listening, and clears the browser outline. Keeps the chat and Chrome open. Stop is in the **+** menu and replaces Send while working. |
| **+** → **Speak** | Typed requests get spoken replies too. |
| **+** → **Open at login** | Harvey opens when you log in to your Mac. Off by default; only in Harvey.app (see [Desktop app](#desktop-app)). |
| **×** (top right) or **Cmd+Q** | Stops the request and quits Harvey, closing its Chrome window, helpers and Siri socket. |

Stopping, starting a new chat or quitting can't undo actions already taken or reliably stop independent programs or detached jobs.

## Desktop app

`npm run app` builds Harvey.app for Apple Silicon, signs it ad hoc on this Mac, checks the signature, and installs it as `/Applications/Harvey.app`, replacing an older copy (a running Harvey.app is quit first). Open Harvey from Applications, Spotlight or the Dock like any app. Build output goes to `dist/` (not in git).

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm run app
```

First launch:

1. Harvey.app keeps its data in the same `~/Library/Application Support/Harvey` folder as `npm start` (model choice, Chrome profile, Siri socket) and uses the same Grok Build sign-in, so it's usually signed in already. If not: **+** → **Sign in to Grok Build**.
2. The first time Grok Build uses JW Library, Music or Finder, macOS asks about Accessibility: open System Settings › Privacy & Security › Accessibility, turn on **Harvey**, then ask again. The helpers Harvey starts are covered by Harvey's permission, so Terminal isn't needed.
3. Allow **Harvey** to use the microphone on the first mic tap, and answer **Automation** prompts (“Harvey wants to control …”) when a command you allowed uses AppleScript.

- **Open at login:** **+** → **Open at login**, off by default, adds Harvey to System Settings › General › Login Items (turn it off there or in the menu). If macOS wants you to approve it there first, Harvey says so. Under `npm start` the switch is greyed out with “Available in Harvey.app”, so the development copy of Electron never becomes a login item.
- **After a rebuild, macOS may ask for permissions again:** an ad-hoc signature identifies the app only by a hash of its exact contents, so after `npm run app` with changed code macOS treats Harvey as a new app. Accessibility (and the microphone) stop working or ask again, even though System Settings may still show Harvey switched on. Fix: in System Settings › Privacy & Security › Accessibility, select **Harvey**, click **−**, then let Harvey ask again (or run `tccutil reset Accessibility com.calebaryee.harvey`, no password needed). Rebuilding unchanged code keeps the same hash and the permissions.
- **Terminal commands:** apps opened from Finder get macOS's minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), so `run_command` in Harvey.app finds system tools but not Homebrew ones such as `brew` unless the command uses the full path (`/opt/homebrew/bin/brew`).
- **Development:** `npm start` still works as before. Don't run it alongside Harvey.app: both use the Siri socket and the shortcuts.
- **Inside the app:** `Contents/Resources/app` holds the compiled code, `ui/`, the three Swift helpers (`out/harvey-*`, each signed ad hoc) and the production `node_modules`, as plain files (no asar) so the helpers, the Grok Build SDK's native binaries and Playwright can run. The bundle id is `com.calebaryee.harvey`; `assets/` holds the icon (`icon.png`, drawn from the robot sprite, and `Harvey.icns`) and the Info.plist additions (microphone, speech recognition and Automation prompts).

## What needs a click

- **Confirm** approves one detected final action, such as Send, Buy Now, Delete, Move to Trash, Subscribe or Donate. **Cancel** declines it. Harvey checks control labels and form details, not intent; misleading or missing labels can fool it.
- Enter and implicit form submissions also ask unless recognized as ordinary search or navigation. “Add to Cart” and “Proceed to checkout” are intermediate steps; “Checkout” and “Place your order” ask. Detected sensitive fields or final actions override the navigation exception.
- The browser and app typing tools refuse recognized sensitive fields such as passwords, card numbers, CVVs, passcodes and SSNs. Enter those yourself.
- **Allow** runs one proposed shell command. **Share** separately releases one preview of command output or extra snapshot text. Each of these decisions expires after two minutes. Cards appear one at a time; a reply only applies to its own card.

## Voice

- **Spoken replies:** Harvey speaks the final answer to voice requests (mic, Option+J, Siri) unless the mic is open. Replies are cut at a sentence end around 400 characters. Typed requests are spoken only when **Speak** is on.
- **Spoken progress:** during those same requests, Harvey also says each short update it writes before acting, such as “I'll open JW Library and look for the 2020 convention.” It skips an update while it is still talking, and stays quiet while the mic is open or a confirmation is waiting.
- **Interrupt:** tapping the mic or pressing **Option+J** while Harvey is speaking stops the speech and starts listening.
- **Stop by voice:** outside a confirmation, use Harvey's mic and say only “stop”, “stop it”, “cancel” or “never mind”. If the mic is still open when a reply is ready, Harvey shows it without speaking.
- **Pauses:** pauses of about 2 seconds are fine, and longer ones after words like “to”, “and”, “at”, “dot”, a comma, or half an address. Listening also ends after 8 seconds without speech (the **Conversation** window) or after a minute in total.
- **Email addresses:** say them naturally, for example “abcd x x at example dot com”. Grok Build can open a pre-filled Gmail draft. Check the recipients before clicking **Confirm** for Send.
- **Harvey's mic:** recognition runs on this Mac with Apple's `SpeechAnalyzer`. Siri uses the Shortcut's separate Dictate Text action. Harvey's mic button is dim green while input starts, bright green with green robot eyes once sound is flowing. Nearby voices are heard too.
- **Voice can decline, never approve.** For spoken requests Harvey reads the question and listens. Command and sharing prompts use a generic reminder instead of reading the command or preview aloud. “No”, “cancel” or “stop” declines the current card only; a spoken “yes” leaves it pending. Use **Option+Escape** to stop the whole turn.

Voice setup:

- **Microphone:** the first time you tap the mic, macOS asks whether **“Harvey”** (**“Electron”** under `npm start`) may use the microphone → **Allow**. If you denied it, turn it on in System Settings › Privacy & Security › Microphone. Rebuilding Harvey.app with changed code, or reinstalling `node_modules/electron`, can make macOS ask again. No Speech Recognition permission is needed.
- **Natural voice (optional):** System Settings › Accessibility › Spoken Content › System Voice › **Manage Voices…** → English (US), for example **Ava (Premium)** or **Zoe (Premium)**, then select it as the System Voice. Harvey speaks with the system voice.
- **Bluetooth headphones (optional):** with Beats or similar, set System Settings › Sound › Input to the Mac's built-in microphone. Otherwise the headphones drop to call-quality audio while Harvey listens, and listening starts about a second later.
- **Problems:** if listening can't start, Harvey shows a **Voice** card with the fix, for example rebuilding the helper (`npm run build`, then restart Harvey) or turning microphone access back on.

## Terminal commands

Only two exact `run_command` requests run without approval: `df -h /` runs `/bin/df -h /` for free and total storage; `pmset -g batt` runs `/usr/bin/pmset -g batt` for battery percentage. These bypass the shell and return just those facts or a failure notice, not raw output.

Harvey refuses commands containing the word `sudo`. All other shell requests, even read-only commands, variants of the checks, pipelines and repeats, need fresh decisions:

1. **Allow / Deny:** review the purpose and full command even if there's no risk or credential warning. **Allow** runs the entire command once, including any chained steps, via `/bin/zsh -c` in your home folder with no stdin. There's no chat-wide permission.
2. **Share / Decline:** review the local result (exit status, stdout and stderr, truncated after 8,000 characters with a notice). **Share** sends exactly that preview to Grok Build. **Decline** leaves the result in the local card and tells the model only that the command ran and output was withheld. It doesn't undo execution or block the command's own network access.

Stop targets the active command's process group, including pipelines. The 60-second and 1 MiB combined output limits stop the command and return a notice without sharing partial output.

**Other AI tools:** opening a Codex project, preparing a prompt or starting a background Codex task through `run_command` follows the same rules. A launched tool can use its own permissions, contact its own services and keep running after Harvey stops.

## Mac apps

Grok Build can work inside three apps: **JW Library**, **Music** and **Finder**. It reads the front window through macOS Accessibility, the same interface VoiceOver uses, and acts on it without moving your mouse.

- **Tools:** `app_snapshot` lists controls with refs such as `a3` (see [snapshot privacy](#can-harvey-see-my-screen)). `app_press` presses a control, `app_type` types into a field, and `app_key` sends **space** (pause or resume) or **escape** (close a player).
- **Safety:** before pressing or typing, Harvey checks the window title, default button label, control path, role and label against the snapshot. A mismatch requires a new snapshot. Harvey also rechecks after typing before submitting and refuses space when a pressable or editable control has focus.
- **Setup (once):** the first time Grok Build uses an app, macOS asks whether **Harvey** may control this computer. Open System Settings › Privacy & Security › Accessibility, turn on **Harvey**, then ask again. After a rebuild with changed code macOS may ask again (see [Desktop app](#desktop-app)). Under `npm start` the permission belongs to **Electron** (`node_modules/electron`) instead.
- **Limits:**
  - JW Library starts a video as soon as you press it, in a player with no readable controls, so Harvey pauses it with space and closes it with escape. Streaming takes a few seconds to start.
  - JW Library's search button doesn't respond to Accessibility, so Harvey finds things through the tabs and categories (Library › Video › …).
  - Finder: the helper uses `AXOpen` only for sidebar locations, not files in the window.
  - Music: Harvey picks sidebar views, selects songs and uses the play controls.
  - Controls without a label are listed, but the model is instructed not to guess. If app controls are unavailable or attempts fail, the model is told to explain why and ask before using a website instead.
  - Bringing an app to the front can switch Spaces away from a full-screen window.

## How it works

- **Window:** Electron, frameless, transparent and always on top (420×640). The renderer is sandboxed (`contextIsolation`, no Node, strict CSP, plain-text rendering). Harvey blocks navigation and pop-ups and only accepts IPC from its own local UI's main frame.
- **Three tiers:** each request goes to the first one that can handle it.
  1. **Instant commands:** exact phrases in `src/quick.ts`, no model.
  2. **On-device model:** Apple's Foundation Models through `out/harvey-brain` (built from `native/brain.swift`), started at launch and prewarmed at launch, on New chat and when listening starts. It gets `open_app`, `set_volume`, `browser_open` (bare domains get `https://`) and `hand_off`; the tools still run in Harvey's code. It keeps the last six exchanges, including instant commands, and forgets them on New chat.
  3. **Grok Build:** gets the original prompt on handoff, including searches, lookups and multi-step tasks. Harvey also escalates if the local model is unavailable, fails before acting, times out, refuses or claims unsupported work. After instant commands, media controls and explicit terminal or shell requests skip the on-device model.
- **Grok Build brain:** one agent per chat through `@cursor/sdk`, in a throwaway temp folder. Harvey's instructions are written there as `AGENTS.md` (loaded with `settingSources: ['project']`), because the SDK's `systemPrompt` option is gated per account.
- **AI tools:** the on-device model can't take snapshots, click, type or run commands. Grok Build gets Harvey's eleven custom tools: `browser_open`, `browser_snapshot`, `browser_click`, `browser_type`, `app_snapshot`, `app_press`, `app_type`, `app_key`, `open_app`, `set_volume` and `run_command`. The SDK's built-in shell and file tools are disabled (`tools: ['mcp']`), as are automatic agent retries. Harvey's `run_command` is separate.
- **Browser and apps:** `browser_open` accepts HTTP(S) URLs in a dedicated persistent Chrome profile via `playwright-core`. Each `app_*` call runs `out/harvey-apps` once. The helper checks its own list of bundle IDs (`org.jw.jwlibrary`, `com.apple.Music`, `com.apple.finder`).
- **Confirm card:** the browser card shows the site, title, nearby context and detected recipients where available. Harvey rechecks the same page element, destination, labels and recipient details after confirmation and cancels if they changed. An app card identifies the app, window and target. Approvals are tied to the requesting turn and card ID.
- **Instant commands:** `src/quick.ts` matches volume, mute, unmute and open-app phrases and runs them directly. An app counts as installed if it's in `/Applications`, `/System/Applications`, `/System/Applications/Utilities` or `~/Applications`.
- **On-device helper:** one long-running process speaking JSON lines on stdin/stdout. Tool calls come back to Harvey, and tool errors return to the model as text. If the helper is missing or stops, Harvey uses Grok Build, shows the fix once, and restarts the helper on the next request.
- **Listening:** each mic session spawns `out/harvey-listen` (built from `native/listen.swift`). It reports `listening` only once the input carries real sound, streams every recognizer result as a JSON line, and finalizes and exits when Harvey closes its stdin. `src/listen.ts` joins the finalized segments and decides when you've finished. `out/harvey-listen file.aiff` plays a recording through the same path in real time.
- **Siri:** a local Unix socket (mode `0600`) accepts one UTF-8 request per connection, up to 16 KiB, closed within 5 seconds. No `harvey://` URL scheme. Other programs running as your user can also submit requests; this socket isn't proof they came from Siri.
- **Speech:** `/usr/bin/say`, with text passed on stdin.

## Setup details and troubleshooting

Requirements: macOS 26 or later (on-device speech recognition), Google Chrome, Xcode Command Line Tools (`xcrun swiftc`), Node.js **22.13+** (Homebrew `node@22`), and a Grok Build account. Apple Intelligence is optional; without it, requests other than instant commands go to Grok Build.

| Path | Holds |
| --- | --- |
| `~/Library/Application Support/Harvey/settings.json` | The chosen model |
| `~/Library/Application Support/Harvey/browser` | Harvey's Chrome profile. Log in to Amazon and other sites here once; sessions persist. |
| `~/Library/Application Support/Harvey/harvey.sock` | The Siri socket, while Harvey runs |

- **Sign-in:** Harvey uses your Grok Build account but signs in separately, through the SDK, with a one-time browser approval. It doesn't reuse the Grok Build app's session.
- **Model selection:** Harvey accepts only models and variants listed for the signed-in account. If the saved choice isn't available, Harvey selects the first listed model. Changes apply to future turns, not a running request.
- **“On-device model” card at start (Apple Intelligence off):** turn on System Settings › Apple Intelligence & Siri, let the model finish downloading, then restart Harvey. If the card says the helper is missing or stopped, run `npm run build` and restart Harvey.
- **Chrome and Keychain:** Harvey lets Chrome use macOS Keychain for its dedicated profile. You may need to sign in to sites again after upgrading from an older build that used a test key.
- **Gmail or another Google site asks you to sign in:** Google may refuse sign-in inside an automated browser, so sign in once with plain Chrome on Harvey's profile. Quit Harvey first (or use **+** → **New chat**) so its Chrome window is closed, then run the command below, sign in, and quit that Chrome.

  ```sh
  open -na "Google Chrome" --args --user-data-dir="$HOME/Library/Application Support/Harvey/browser"
  ```
- **“Could not register Option+H” (or Option+J, Option+Escape):** another app owns the shortcut. Use the window, the mic button, the Stop button, or Siri, or free the shortcut.
- **Siri says Harvey is not running:** open Harvey (or turn on **+** → **Open at login**). The Shortcut doesn't launch Harvey.
- **“Could not read … settings.json”:** delete the file and pick a model again.
- **First start is slow or Electron is missing:** `npm install --ignore-scripts` skips Electron's download, so the first `npm start` fetches it. If that fails, follow the fix Electron prints.

## Development

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm run build   # TypeScript → out/, Swift helpers → out/harvey-listen, out/harvey-brain, out/harvey-apps
npm test        # clean build + offline tests
npm start       # build + launch
npm run app     # build Harvey.app into dist/, sign it ad hoc and install it in /Applications
```

Tests are offline only: gate rules, quick-command parsing, headless Chrome against local HTML fixtures, a fake Grok Build SDK, and fake speech, brain and app helpers. No real websites, accounts, microphone, apps, or model.

Check the speech helper without a microphone:

```sh
say -o /tmp/harvey-check.aiff "Order more paper towels" && out/harvey-listen /tmp/harvey-check.aiff
# {"type":"final","text":"Order more paper towels."}
```

Check the on-device brain (needs Apple Intelligence; a chat prompt runs no tools):

```sh
(echo '{"type":"ask","id":1,"text":"thanks"}'; sleep 3) | out/harvey-brain
# {"available":true,"type":"ready"}
# {"id":1,"text":"You're welcome! …","type":"reply"}
```

Check the app helper (brings Music to the front; run from Terminal, macOS asks for Accessibility for **Terminal**):

```sh
out/harvey-apps '{"command":"snapshot","app":"Music"}'
# {"app":"Music","defaultButton":"","elements":[{"enabled":true,"label":"Home","path":[…],"role":"AXRow"},…],"text":"","window":"Music"}
```

```text
src/main.ts          Window, Option+H/Option+J/Option+Escape, voice state, IPC, settings
src/host.ts          Trusted UI and IPC sender checks, Siri socket
src/approvals.ts     Turn-scoped confirmation queue, card IDs and timeouts
src/agent.ts         Grok Build session, model list, Harvey's eleven tools
src/terminal.ts      Fixed checks, one-command permission, process groups and output sharing
src/browser.ts       Playwright Chrome profile: open, snapshot, click, type; Confirm card target and outline
src/apps.ts          JW Library, Music and Finder through the app helper: snapshot refs, press, type, key
src/gate.ts          Final actions, submits, sensitive fields, fixed checks and command warnings
src/quick.ts         Instant local commands (volume, mute, open app)
src/mac.ts           open -a and osascript volume via execFile
src/listen.ts        Mic sessions: joins recognizer segments, decides when you've finished; decline and stop parsing
src/stop.ts          What Stop ends (Stop button, Option+Escape, spoken stop)
src/brain.ts         On-device model through the brain helper; routing to Grok Build
src/speech.ts        /usr/bin/say wrapper and spoken-reply trimming
src/preload.ts       Bridge between the window and the main process
native/listen.swift  Swift SpeechAnalyzer helper; npm run build compiles it to out/harvey-listen
native/brain.swift   Swift Foundation Models helper; npm run build compiles it to out/harvey-brain
native/apps.swift    Swift Accessibility helper; npm run build compiles it to out/harvey-apps
ui/                  index.html, app.js, style.css (cards, robot, mic, input bar)
scripts/app.sh       npm run app: package, sign and install Harvey.app
assets/              App icon (icon.png, Harvey.icns) and Info.plist additions
tests/               node --test suites and local HTML fixtures
docs/                siri-shortcut.md
```

## Credits and sources

### Reference projects

Harvey's design is based on two open-source desktop voice agents, used as reference projects: talk to your computer and it acts, while asking before anything final. Harvey is not a git fork of either and contains no code from them.

- **[OpenDive](https://github.com/sahilmahendrakar/opendive)**: “Talk to your Mac. It acts while you're still talking.”
- **[Freefall](https://github.com/walidboulanouar/freefall)**: “Talk, it clicks.”

### Origin

Harvey is an original project. It started on 21 December 2026 in an empty folder, while the author was working on an earlier private project, when he wanted an assistant he could tell: “hey … Harvey, perform XYZ, go to Amazon, do something.”

Code copied and adapted from the author's earlier private project (not published):

- The Grok Build SDK wrapper, now in `src/agent.ts` (Node 22.13 check, model and variant list, a temp folder with `JsonlLocalAgentStore` per agent, `enableAgentRetries: false`, the user-facing error class, and the fake-SDK interface for tests)
- The `say` helper, `LocalSpeech` in `src/speech.ts`, which pipes text to `/usr/bin/say` on stdin
- The `tsconfig.json` settings and the offline test style (`node --test` with a fake SDK)

The test pages in `tests/fixtures/` were written for this repo.

### Inspiration

- **OpenAI Skydive:** research into it shaped Harvey and the author's earlier project. Freefall describes itself as an open-source alternative to it.
- **The author's earlier private project:** its confirm-before-acting design inspired Harvey's rule of asking before anything final. The gate code itself is new.
- **ChatGPT's desktop app:** the first window was planned as “a small, always-on-top chat window, similar to ChatGPT's desktop app.”
- **The current look:** a reference screenshot provided by the author (glass task cards with status checks, a cloud-headed pixel robot with a `>_` chest, a pill input bar). Harvey's robot is an original pixel drawing in that style.

### Built with

| Component | Version | Used for |
| --- | --- | --- |
| [Grok Build TypeScript SDK](https://cursor.com/docs/sdk/typescript) (`@cursor/sdk`) | 1.6.1 | Sign-in, model list, agent runs, custom tools |
| [Electron](https://www.electronjs.org/) | 45.8.2 | Window, [global shortcuts](https://www.electronjs.org/docs/latest/api/global-shortcut) |
| [Playwright](https://playwright.dev/) (`playwright-core`) | 1.66.1 | Driving Chrome through a [persistent context](https://playwright.dev/docs/api/class-browsertype) |
| [Zod](https://zod.dev/) | 4.6.7 | Peer dependency of the Grok Build SDK, listed directly so Harvey.app includes it |
| [Electron Packager](https://github.com/electron/packager) (`@electron/packager`) | 20.3.1 | Building Harvey.app (`npm run app`) |
| [TypeScript](https://www.typescriptlang.org/) | 5.8.3 | Source language |
| [Node.js](https://nodejs.org/) with [`node:test`](https://nodejs.org/api/test.html) | 22.13+ (`@types/node` 22.15.3) | Build and tests ([Homebrew `node@22`](https://formulae.brew.sh/formula/node@22)) |
| [Swift](https://www.swift.org/) (`xcrun swiftc`, Xcode Command Line Tools) | Installed toolchain | Compiling the speech, brain and app helpers |
| [Apple SpeechAnalyzer](https://developer.apple.com/documentation/speech/speechanalyzer) | macOS 26 | On-device speech recognition in `native/listen.swift` |
| [Apple Foundation Models](https://developer.apple.com/documentation/foundationmodels) | macOS 26 | On-device language model in `native/brain.swift` |
| [macOS Accessibility API](https://developer.apple.com/documentation/applicationservices/axuielement_h) (`AXUIElement`) | Built in | Reading and pressing controls in `native/apps.swift` |
| [Google Chrome](https://www.google.com/chrome/) | Installed copy | Harvey's browser |
| macOS `say`, `osascript`, `open` | Built in | Speech, volume, opening apps (see `man say`, `man osascript`, `man open`) |
| [Apple Shortcuts](https://support.apple.com/guide/shortcuts-mac/welcome/mac) and Siri | Built in | “Hey Siri, Harvey” |

## License

No license yet: there is no `LICENSE` file, so no reuse terms have been granted.
