# Harvey

Personal macOS voice desktop agent. Call it with **Option+H**, **Option+J** (talk), or **“Hey Siri, Harvey”** and ask in plain English. Quick requests run on Apple's on-device model; bigger jobs go to your Grok Build models, which drive Harvey's own Chrome window and, inside JW Library, Music and Finder, the app itself. It opens apps, sets the volume, talks back, and always asks before buying, sending, deleting, or submitting anything, or running a terminal command.

Personal Mac project: runs as `Harvey.app` with a local ad-hoc signature (no Apple Developer account or notarization), and not meant for work machines.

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
4. Click **+** → **Model** and pick a fast variant such as **Grok 4.7 Low Fast**. Harvey remembers it.
5. Try `set volume to 30` (instant), then `a bit louder` (on-device), then press **Option+J** and say “open amazon.com and search for wireless headphones” (Grok Build). Allow microphone access for **Harvey** when macOS asks.
6. Optional: set up “Hey Siri, Harvey” with [docs/siri-shortcut.md](docs/siri-shortcut.md).
7. Optional: to let Harvey act inside JW Library, Music and Finder, turn on **Harvey** in System Settings › Privacy & Security › Accessibility (see [Mac apps](#mac-apps)).

### Daily use

| Do | What happens |
| --- | --- |
| **Option+H** | Shows Harvey and focuses the input. Press again, or **Escape**, to hide. Drag the window by any empty area. |
| **Option+J** or the **mic** button | Listens; start talking when the mic turns bright green. Your words appear in the input box. Harvey sends them after about 2.5 seconds of quiet at the end of a sentence, or 4 seconds after an unfinished phrase such as “send an email to”. Tap the mic or press **Option+J** again to send right away. |
| Type (or use macOS dictation), then **Enter** | Runs the request. Each request becomes a card; click it for the full steps and reply. |
| `set volume to 30`, `mute`, `unmute`, `open Safari` | Runs instantly on the Mac with no model turn (installed apps only). |
| `make it louder`, `open my music app`, `go to apple.com`, `thanks` | Apple's on-device model answers in about a second. Anything bigger goes to Grok Build in the same card; each card shows **On-device** or **Grok Build** in its steps. |
| `play the first video in the Videos section of JW Library`, `pause it` | Grok Build reads and presses inside JW Library, Music or Finder (see [Mac apps](#mac-apps)). |
| **“Hey Siri, Harvey”** | Siri dictates on-device and hands the text to Harvey. Harvey must already be running. |
| **Confirm** / **Cancel** | Shown before any buy, pay, send, delete, move to Trash, submit, book, transfer, donate, free trial, or unsubscribe click. The card shows the target: a picture of the element (also outlined in Harvey's Chrome window), the site and page title, and who an email goes to (“Send this email to abcdxx@example.com?”); in JW Library, Music and Finder, the app, window and control. Nothing happens until you confirm (see [Voice](#voice) for spoken answers). |
| `How much storage do I have left?` | Grok Build runs a read-only terminal command such as `df -h /` right away and answers in plain words. Commands that could change something show in full with **Allow** / **Deny** first (see [Terminal commands](#terminal-commands)). |
| Follow-ups | Harvey remembers the chat, so “a bit louder” works. **+** → **New chat** starts fresh. |
| **+** → **Conversation** | After each spoken reply, Harvey listens again for about 8 seconds so you can follow up hands-free. |
| **Stop** | The send button turns into Stop while Harvey works (also in the **+** menu). |
| **Option+Escape** | Stops everything, from any app: the running request, a waiting confirmation (as Cancel), speech and listening. |
| **+** → **Speak** | Typed requests get spoken replies too. |
| **+** → **Open at login** | Harvey opens when you log in to your Mac. Off by default; only in Harvey.app (see [Desktop app](#desktop-app)). |
| **×** (top right) or **Cmd+Q** | Quits Harvey completely: stops whatever is running, including a terminal command, and closes its Chrome window. Open it again from Applications, Spotlight or the Dock (or `npm start` in development). |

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

## What Harvey can do

- Open http/https pages in its own Chrome window, read them, click, and type into non-sensitive fields
- Open a macOS app by name; set, mute, or unmute the system volume
- Read and act inside JW Library, Music and Finder: press buttons, tabs and list rows, type into search fields, and pause or resume a video (see [Mac apps](#mac-apps))
- Run simple commands instantly, without a model turn: “set volume to 30”, “mute”, “unmute”, “open Safari” (installed apps only; anything else goes to the model)
- Run terminal commands to answer questions about your Mac (“How much storage do I have left?”): read-only ones right away, anything else only after you click **Allow** (see [Terminal commands](#terminal-commands))
- Open a project in Codex, put a task in Codex with your prompt filled in, or run a Codex task in the background
- Answer everyday requests and small talk with Apple's on-device model, and hand searches, lookups and web tasks to Grok Build
- Listen through the mic and answer out loud, including hands-free follow-ups in **Conversation** mode
- Show each request as a card with its latest step; click a card for the full steps and reply
- Remember earlier requests within a chat
- Stop everything (Stop, Option+Escape, or a spoken “stop”), or start a new chat (disposes the agent and deletes its temp folder)

## What Harvey will not do

- Type into password, card number, CVV, passcode, or SSN fields
- Click or press a final action (buy, place order, pay, send, delete, move to Trash, submit, book, transfer, donate, free trial, unsubscribe, …) without your confirmation. A spoken “yes” counts only for send, delete, remove, or unsubscribe buttons with no money words, currency symbols, or digits; everything else needs a click on **Confirm** (see [Voice](#voice)).
- Run a terminal command that could change something, or that touches passwords or keys, without your **Allow**: **Deny**, Stop, or no answer within 2 minutes means it doesn't run. `sudo` is refused outright; Harvey tells you to run it yourself.
- See your screen outside its Chrome window and the three allowed apps
- Log in or pay for you
- Use the SDK's built-in shell or file tools (`tools: ['mcp']` exposes only Harvey's eleven tools)
- Let the on-device model read, click or type on pages or in apps: it only gets `open_app`, `set_volume` and `browser_open`, so every confirmation-gated action goes through Grok Build
- Replay a failed turn (`enableAgentRetries: false`), so a confirmation can't fire twice

“Add to Cart” and “Proceed to checkout” count as intermediate steps and don't ask. “Place your order” and “Buy Now” do.

## Voice

- **Spoken replies:** requests made by voice (mic, Option+J, Siri) always get a spoken reply: the final answer, cut at a sentence end around 400 characters. Typed requests are spoken only when **Speak** is on.
- **Spoken progress:** during those same requests, Harvey also says each short update it writes before acting, such as “I'll open JW Library and look for the 2020 convention.” It skips an update while it is still talking, and stays quiet while the mic is open or a confirmation is waiting.
- **Interrupt:** tapping the mic or pressing **Option+J** while Harvey is speaking stops the speech and starts listening.
- **Stop by voice:** while Harvey works or talks, tap the mic or press **Option+J** and say only “stop”, “stop it”, “cancel” or “never mind”. Anything longer is a request. If the mic is still open when a reply is ready, Harvey shows it without speaking.
- **Pauses:** pauses of about 2 seconds are fine, and longer ones after words like “to”, “and”, “at”, “dot”, a comma, or half an address. Listening also ends after 8 seconds without speech (the **Conversation** window) or after a minute in total.
- **Email addresses:** say them naturally, for example “abcd x x at example dot com”. The recognizer writes “abcdxx at example.com” and Grok Build turns it into abcdxx@example.com. For Gmail it opens a pre-filled draft and asks before clicking **Send**; a spoken “yes” works for a plain Send button.
- **On-device:** recognition runs on this Mac with Apple's `SpeechAnalyzer`. The mic is open while the mic button is lit: dim green while the input starts (Bluetooth headsets take a moment), bright green with green robot eyes once sound is flowing. Nearby voices are heard too.
- **Confirmations by voice:** for spoken requests Harvey reads the question aloud and listens for a short, exact answer.
  - **“No”, “cancel”, or “stop”** cancels any confirmation.
  - **“Yes”, “confirm”, “do it”, or “go ahead”** approves only a button that is already gated as a final action, uses send, delete, remove, or unsubscribe, and contains no money words, currency symbols, or digits.
  - Everything else needs a click on **Confirm**: buy, order, pay, checkout, transfer, book, subscribe, labels such as “Send $20”, generic Submit or Confirm buttons, and forms with password or card fields. Harvey says “Click Confirm to go ahead, or say cancel.”
  - `voiceMayApprove` in `src/gate.ts` decides this from the clicked button's label, never from what you said.

Voice setup:

- **Microphone:** the first time you tap the mic, macOS asks whether **“Harvey”** (**“Electron”** under `npm start`) may use the microphone → **Allow**. If you denied it, turn it on in System Settings › Privacy & Security › Microphone. Rebuilding Harvey.app with changed code, or reinstalling `node_modules/electron`, can make macOS ask again. No Speech Recognition permission is needed.
- **Natural voice (optional):** System Settings › Accessibility › Spoken Content › System Voice › **Manage Voices…** → English (US), for example **Ava (Premium)** or **Zoe (Premium)**, then select it as the System Voice. Harvey speaks with the system voice.
- **Bluetooth headphones (optional):** with Beats or similar, set System Settings › Sound › Input to the Mac's built-in microphone. Otherwise the headphones drop to call-quality audio while Harvey listens, and listening starts about a second later.
- **Problems:** if listening can't start, Harvey shows a **Voice** card with the fix, for example rebuilding the helper (`npm run build`, then restart Harvey) or turning microphone access back on.

## Terminal commands

Grok Build can run a terminal command with `run_command` to check things such as free storage, battery or the macOS version.

- **Read-only commands run right away** and show in the request's card: `ls`, `find`, `du`, `df`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `sed -n '1,20p'`, `sort`, `mdfind`, `defaults read`, `PlistBuddy -c Print`, `sw_vers`, `pmset -g`, `diskutil list`/`info`, `top`, `ps` and a few more. Every part of the command (split at `|`, `;`, `&&`) must be one of them, called by name, with no `$(…)`, backticks, `${…}`, braces, parentheses, `>` into a file, `find -delete`/`-exec`, `sed -i` or `sort -o`. `isReadOnlyCommand` in `src/gate.ts` decides.
- **Everything else asks first:** a card, “Harvey wants to run a terminal command”, shows the reason and the exact command in full, plus **Allow** and **Deny**. Commands that can change or delete things (`rm`, `mv`, `cp`, `chmod`, `kill`, `dd`, `diskutil erase…`, `curl … | sh`, `>` into a file, …) get a red warning (`isRiskyCommand`). A spoken “yes” never allows a command; “no” or “cancel” denies it.
- **Allow all commands in this chat:** a button on the card. After it, commands run without asking until **New chat** or quit, except risky ones and any that mention passwords, keys or tokens (`~/.ssh`, `.env`, Keychains, `auth.json`, cookies, “token”, …), which always ask. Read-only commands that mention those also ask.
- **One card at a time:** when Grok Build asks for several things at once, the cards queue.
- **Running:** `/bin/zsh -c` in your home folder, with no input, a 60-second limit and 1 MB of output. Stop kills the command, including pipelines. The card shows the command and its output; Grok Build gets the exit code and the first 8,000 characters.
- **Refused:** `sudo`, because it needs your password in a real terminal.
- **Routing:** requests that mention Terminal, the command line, a shell or running a command skip the on-device model, which would otherwise just open Terminal.
- **Codex:** Harvey's instructions include `codex app FOLDER` (opens a project), the `codex://threads/new?path=…&prompt=…` link (puts a task in the Codex app with the prompt filled in), and, when you ask it to run a task, `nohup codex exec -C FOLDER "TASK" … > /tmp/codex-task.log 2>&1 &` in the background, so it outlasts the 60-second limit. That last one writes a file, so it always asks, with the red warning. Harvey never passes Codex's `--dangerously-bypass-approvals-and-sandbox`.

## Mac apps

Grok Build can work inside three apps: **JW Library**, **Music** and **Finder**. It reads the front window through macOS Accessibility, the same interface VoiceOver uses, and acts on it without moving your mouse.

- **Tools:** `app_snapshot` brings the app to the front (opening it if needed) and lists its buttons, tabs, rows and fields with refs such as `a3`, plus visible text. `app_press` presses a control, `app_type` types into a field, and `app_key` sends **space** (pause or resume the video or song that is playing) or **escape** (close a player).
- **Safety:** before each press, Harvey checks that the control still has the same place, role and label as in the last snapshot; if the window changed, the model must look again. Final actions such as **Delete**, **Move to Trash**, **Empty Trash**, **Buy**, **Subscribe**, **Accept Free Trial** or **Donate** go through the same **Confirm** card and voice rules as web pages. Harvey refuses password fields, apps outside the list, and space while a button or field has focus.
- **Setup (once):** the first time Grok Build uses an app, macOS asks whether **Harvey** may control this computer. Open System Settings › Privacy & Security › Accessibility, turn on **Harvey**, then ask again. After a rebuild with changed code macOS may ask again (see [Desktop app](#desktop-app)). Under `npm start` the permission belongs to **Electron** (`node_modules/electron`) instead.
- **Privacy:** while Grok Build works in an app, that app's on-screen text (video titles, song names, Finder locations) goes to Grok Build, like web pages do.
- **Limits:**
  - JW Library starts a video as soon as you press it, in a player with no readable controls, so Harvey pauses it with space and closes it with escape. Streaming takes a few seconds to start.
  - JW Library's search button doesn't respond to Accessibility, so Harvey finds things through the tabs and categories (Library › Video › …).
  - Finder: Harvey switches sidebar locations (Downloads, Documents, …) and uses the toolbar, but never opens files or folders inside a window, so it can't launch an app or script from there.
  - Music: Harvey picks sidebar views, selects songs and uses the play controls. It doesn't buy or subscribe without your click.
  - Only the front window, and only what is on the current Space. Controls without a label are listed, but the model is told not to guess. Apps that expose little to Accessibility can't be controlled. Harvey's instructions tell it to take the simplest route (Occam's razor) and keep app tasks in the app: when an app tool fails, a screen has no labels to tell items apart, or two or three tries get nowhere, it tells you why and asks before using the website (jw.org for JW Library). Its Chrome window opens only for tasks that need a website.
  - Bringing an app to the front can switch Spaces away from a full-screen window.

## How it works

- **Window:** Electron, frameless, transparent and always on top (420×640). The renderer is sandboxed (`contextIsolation`, no Node, strict CSP, plain-text rendering) and never gets the mic or network. Its only images are `data:` URLs: the PNG of the element in the Confirm card, made by the main process.
- **Three tiers:** each request goes to the first one that can handle it.
  1. **Instant commands:** exact phrases in `src/quick.ts`, no model.
  2. **On-device model:** Apple's Foundation Models through `out/harvey-brain` (built from `native/brain.swift`), started at launch and prewarmed at launch, on New chat and when listening starts. It gets `open_app`, `set_volume`, `browser_open` (bare domains get `https://`) and `hand_off`; the tools still run in Harvey's code. It keeps the last six exchanges, including instant commands, and forgets them on New chat.
  3. **Grok Build:** gets the original request, once, in the same card, when the on-device model calls `hand_off` (searches, lookups such as weather, reading, clicking or typing on pages or in apps, multi-step tasks, anything it's unsure of), errors, takes over 8 seconds, fills its 4K context, answers with a refusal, or isn't available. If an on-device action already ran, Harvey reports it instead of repeating it, unless the reply claims work no local tool can do (sent, composed, ordered, played, …). A reply that claims an action without any tool call also goes to Grok Build. Requests to play, pause, resume, watch or listen skip the on-device model, which would otherwise open an app or change the volume instead.
- **Grok Build brain:** one agent per chat through `@cursor/sdk`, in a throwaway temp folder. Harvey's instructions are written there as `AGENTS.md` (loaded with `settingSources: ['project']`), because the SDK's `systemPrompt` option is gated per account.
- **Hands:** eleven custom tools: `browser_open`, `browser_snapshot`, `browser_click`, `browser_type`, `app_snapshot`, `app_press`, `app_type`, `app_key`, `open_app`, `set_volume` and `run_command`. The browser tools use `playwright-core` with your installed Chrome (`channel: 'chrome'`) and a persistent profile. The Mac tools call `open -a` and `osascript` through `execFile`, never a shell. `run_command` is the only tool that uses a shell: read-only commands, or ones you allowed (see [Terminal commands](#terminal-commands)).
- **App control:** each `app_*` call runs `out/harvey-apps` (built from `native/apps.swift`) once, with one JSON request as its argument and one JSON reply. A ref is the element's child-index path from the app's focused window; `src/apps.ts` keeps the path, role and label from the last snapshot, and the helper walks the path again and compares them (and the window title) before acting. The helper checks the app's bundle identifier against its own list (`org.jw.jwlibrary`, `com.apple.Music`, `com.apple.finder`). Tables report only their visible rows, and snapshots stop at 100 controls and 3,000 characters of text.
- **Confirmation gate:** `src/gate.ts` decides what counts as a final action, a sensitive field, or a voice-approvable button, and `src/browser.ts`, `src/apps.ts` and `src/terminal.ts` ask before acting, one card at a time (`oneAtATime` queues parallel requests). The check lives in Harvey's tool code because the SDK has no human-approval step for custom tools.
- **Confirm card:** on web pages Harvey scrolls the element into view, outlines it in amber (removed after your answer or on Stop), and takes a PNG of it with a little margin (at most 480×200). It reads the surrounding dialog or form: recipients from Gmail-style chips (`email` and `data-hovercard-id` attributes) and To, Cc and Bcc fields, and up to 200 characters of visible text, which never includes field values; sensitive fields are skipped and numbers of six or more digits show as •••. For app presses there is no picture: the card names the app, window, control role and label.
- **Instant commands:** `src/quick.ts` matches volume, mute, unmute and open-app phrases and runs them directly. An app counts as installed if it's in `/Applications`, `/System/Applications`, `/System/Applications/Utilities` or `~/Applications`.
- **On-device helper:** one long-running process speaking JSON lines on stdin/stdout. Tool calls come back to Harvey, and tool errors return to the model as text. If the helper is missing or stops, Harvey uses Grok Build, shows the fix once, and restarts the helper on the next request.
- **Listening:** each mic session spawns `out/harvey-listen` (built from `native/listen.swift`). It reports `listening` only once the input carries real sound, streams every recognizer result as a JSON line, and finalizes and exits when Harvey closes its stdin. `src/listen.ts` joins the finalized segments and decides when you've finished. `out/harvey-listen file.aiff` plays a recording through the same path in real time.
- **Siri:** a Unix socket at `~/Library/Application Support/Harvey/harvey.sock` (mode `0600`), recreated on start and removed on quit. There's no `harvey://` URL scheme, so web pages can't trigger Harvey.
- **Speech:** `/usr/bin/say`, with text passed on stdin.

## Setup details and troubleshooting

Requirements: macOS 26 or later (on-device speech recognition), Google Chrome, Xcode Command Line Tools (`xcrun swiftc`), Node.js **22.13+** (Homebrew `node@22`), and a Grok Build account. Apple Intelligence is optional; without it everything goes to Grok Build.

| Path | Holds |
| --- | --- |
| `~/Library/Application Support/Harvey/settings.json` | The chosen model |
| `~/Library/Application Support/Harvey/browser` | Harvey's Chrome profile. Log in to Amazon and other sites here once; sessions persist. |
| `~/Library/Application Support/Harvey/harvey.sock` | The Siri socket, while Harvey runs |

- **Sign-in:** Harvey uses your Grok Build account but signs in separately, through the SDK, with a one-time browser approval. It doesn't reuse the Grok Build app's session.
- **Slow replies:** pick a **Fast** variant (for example **Grok 4.7 Medium Fast** or **Low Fast**) rather than **Auto Intelligence**, which thinks for several seconds on every step; without a saved choice Harvey uses the first model in the list. Instant commands skip the model entirely, and everyday requests stay on-device.
- **“On-device model” card at start (Apple Intelligence off):** Harvey uses Grok Build for everything. Turn on System Settings › Apple Intelligence & Siri, let the model finish downloading, then restart Harvey. If the card says the helper is missing or stopped, run `npm run build` and restart Harvey.
- **Gmail or another Google site asks you to sign in:** Google may refuse sign-in inside an automated browser, so sign in once with plain Chrome on Harvey's profile. Quit Harvey first (or use **+** → **New chat**) so its Chrome window is closed, then run the command below, sign in, and quit that Chrome.

  ```sh
  open -na "Google Chrome" --args --user-data-dir="$HOME/Library/Application Support/Harvey/browser" --use-mock-keychain
  ```

  Keep `--use-mock-keychain`: Harvey's Chrome (Playwright's default) encrypts cookies with Chrome's fixed test key instead of your Keychain, so a session saved without the flag is invisible to Harvey. It also means anything that can read your user files can reuse that session; keep FileVault on.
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
# {"app":"Music","elements":[{"enabled":true,"label":"Home","path":[…],"role":"AXRow"},…],"text":"…","window":"Music"}
```

```text
src/main.ts          Window, Option+H/Option+J/Option+Escape, Siri socket, voice state, IPC, settings
src/agent.ts         Grok Build session, model list, Harvey's eleven tools
src/terminal.ts      run_command: read-only runs, Allow/Allow all/Deny, zsh in its own process group, timeout, output cap
src/browser.ts       Playwright Chrome profile: open, snapshot, click, type; Confirm card target and outline
src/apps.ts          JW Library, Music and Finder through the app helper: snapshot refs, press, type, key
src/gate.ts          Final-action, sensitive-field, voice-approval and risky-command rules (pure)
src/quick.ts         Instant local commands (volume, mute, open app)
src/mac.ts           open -a and osascript volume via execFile
src/listen.ts        Mic sessions: joins recognizer segments, decides when you've finished; yes/no and stop parsing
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
