/** Pure confirmation rules for browser clicks, app presses, form submits and terminal commands. No I/O. */

const FINAL_ACTION =
  /\b(buy|order now|place\s+(?:(?:your|my|the)\s+)?(?:order|bid)|pay|make (?:a )?payment|purchase|subscribe|renew|reserve|rent|upgrade|send|resend|post|publish|share|delete|remove|erase|wipe|discard|destroy|clear\s+(?:all|history|data)|submit|book|transfer|unsubscribe|confirm|complete|move\s+to\s+(the\s+)?trash|empty\s+(the\s+)?trash|donate|free\s+trial)\b/i;

const NAVIGATION = /^(?:add to cart|(?:proceed|go) to checkout|view cart|search|find|filter)$/i;

const SENSITIVE_NAME =
  /\b(password|passcode|passwd|card|cc[-_]?num|credit|debit|cvv|cvc|ssn|social|security[-_]?code|cardnumber|card[-_]?number)\b/i;

/** Case-insensitive because macOS finds /bin/rm for `RM` too. `mv` and `cp` always count: a pure rule can't see whether the target exists. */
const RISKY_COMMAND =
  /\b(?:rm|rmdir|unlink|shred|srm|truncate|mv|cp|chmod|chown|chgrp|dd|mkfs|newfs\w*|kill|killall|pkill|shutdown|reboot|halt|sudo)\b|\bdiskutil\s+(?:\w*erase|partitiondisk|zerodisk|randomdisk|reformat|apfs\s+delete)|\bfind\b.*\s-delete\b|\|\s*(?:ba|z)?sh\b/i;

/** Redirection into a file (`>`, `>>`, `&>`, `>|`), but not `2>&1` or `> /dev/null`. */
const WRITES_FILE = /(?<!>)>>?\|?(?![>&]|\s*\/dev\/null\b)/;

/** Paths and words that point at passwords, keys or tokens. */
const CREDENTIALS =
  /\.(?:ssh|aws|gnupg|kube|docker|netrc|npmrc|pypirc|git-credentials)\b|(?:^|[\s/'"])\.env\b|keychain|auth\.json|credential|id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|p12|key)\b|cookies|login data|application\\? support\/harvey|token|secret|passw/i;

export interface FieldAttrs {
  readonly type?: string;
  readonly name?: string;
  readonly id?: string;
  readonly autocomplete?: string;
  readonly placeholder?: string;
  readonly label?: string;
}

/** True when a control label looks like a final purchase/send/delete action. */
export function isFinalAction(label: string): boolean {
  const text = label.replace(/[_\s-]+/g, ' ').trim();
  return FINAL_ACTION.test(text) || /^check ?out(?: now)?$/i.test(text);
}

/** True when a field looks like a password, card, CVV, passcode, or SSN input. */
export function isSensitiveField(attrs: FieldAttrs): boolean {
  const type = (attrs.type ?? '').toLowerCase();
  if (type === 'password') return true;

  const autocomplete = (attrs.autocomplete ?? '').toLowerCase();
  if (autocomplete.startsWith('cc-') || autocomplete === 'current-password' || autocomplete === 'new-password') {
    return true;
  }

  const haystack = [attrs.name, attrs.id, attrs.placeholder, attrs.label]
    .filter((value): value is string => !!value)
    .join(' ');
  return SENSITIVE_NAME.test(haystack);
}

/** Voice can cancel, never authorize an action. */
export function voiceMayApprove(_label: string): boolean {
  return false;
}

/** Clicks on final-action labels need confirmation. */
export function needsClickConfirmation(label: string): boolean {
  return isFinalAction(label);
}

/** Enter and implicit submits are actions too. Only clear search/navigation submits run unattended. */
export function needsSubmitConfirmation(fields: readonly FieldAttrs[], action = '', search = false): boolean {
  if (fields.some(isSensitiveField) || isFinalAction(action)) return true;
  return !search && !NAVIGATION.test(action.trim());
}

/** True when a terminal command may change or delete things. It always asks, with a warning. */
export function isRiskyCommand(command: string): boolean {
  return RISKY_COMMAND.test(command) || WRITES_FILE.test(command);
}

/** True when a terminal command mentions files or words that hold passwords, keys or tokens. It always asks. */
export function touchesCredentials(command: string): boolean {
  return CREDENTIALS.test(command);
}

/** Only these exact requests can run without a click. Never pass them to a shell. */
export function terminalDiagnostic(command: string) {
  if (command === 'df -h /') return { file: '/bin/df', args: ['-h', '/'] } as const;
  if (command === 'pmset -g batt') return { file: '/usr/bin/pmset', args: ['-g', 'batt'] } as const;
  return undefined;
}
