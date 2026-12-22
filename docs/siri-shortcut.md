# Hey Siri, Harvey

Harvey listens on a Unix socket that only your account can write to:

`~/Library/Application Support/Harvey/harvey.sock` (mode `0600`)

Create a macOS Shortcut named **Harvey** so you can say “Hey Siri, Harvey”.

## Steps

1. Open **Shortcuts**.
2. Create a new shortcut named exactly `Harvey` (Siri uses the name).
3. Add **Dictate Text**.
   - Stop Listening: After Pause
   - Keep the language set to your usual dictation language.
4. Add **Run Shell Script**.
   - Shell: `/bin/zsh`
   - Input: **Shortcut Input** (the dictated text)
   - Pass input: **to stdin**
   - Script:

```sh
SOCKET="$HOME/Library/Application Support/Harvey/harvey.sock"
if [ ! -S "$SOCKET" ]; then
  echo "Harvey is not running. Open Harvey first." >&2
  exit 1
fi
nc -U "$SOCKET"
```

5. In Shortcuts settings for this shortcut, enable **Allow Running Scripts** if macOS asks.
6. Optionally pin the shortcut to the Dock or Menu Bar.

## Try it

1. Open **Harvey** from Applications or Spotlight (or, for development, `cd /Users/calebaryee/HARVEY && npm start`).
2. Sign in to Grok Build in the Harvey window.
3. Say **“Hey Siri, Harvey”**, dictate a request, and wait for Siri to finish.
4. Harvey’s window should come forward and run the request, then speak the reply (Siri requests always get a spoken reply).
5. With **Conversation** on in the **+** menu, Harvey listens on its own mic after replying, so you can follow up without saying “Hey Siri” again.

## Notes

- Harvey must already be running; the shortcut does not launch the app.
- The shortcut sends a new request only when Harvey is idle. It cannot answer a confirmation. Click in Harvey to approve, or use Harvey’s own mic to cancel.
- Send one UTF-8 request of at most 16 KiB and close the connection within 5 seconds. Harvey discards incomplete or oversized requests.
- The socket is recreated each time Harvey starts and removed on quit.
- Do not use a `harvey://` URL scheme for Siri — web pages could trigger that. The socket stays local to your user account.
