/** Pure confirmation rules for browser clicks, app presses, form submits and terminal commands. No I/O. */

const FINAL_ACTION =
  /\b(buy(\s+now)?|place(\s+your)?\s+order|pay(\s+now)?|purchase|subscribe|send|delete|remove|submit|book|transfer|unsubscribe|confirm(\s+purchase)?|complete(\s+purchase)?|place\s+order|move\s+to\s+(the\s+)?trash|empty\s+(the\s+)?trash|donate|free\s+trial)\b/i;

const VOICE_APPROVABLE = /\b(send|delete|remove|unsubscribe|trash)\b/i;

const MAY_SPEND_MONEY =
  /\b(buy|purchase|order|pay|payment|checkout|check\s+out|transfer|book|subscribe|donate|money|cash|funds|tip|bid|rent|reserve|renew|upgrade)\b|[$€£¥\d]/i;

const SENSITIVE_NAME =
  /\b(password|passcode|passwd|card|cc[-_]?num|credit|debit|cvv|cvc|ssn|social|security[-_]?code|cardnumber|card[-_]?number)\b/i;

/** Case-insensitive because macOS finds /bin/rm for `RM` too. `mv` and `cp` always count: a pure rule can't see whether the target exists. */
const RISKY_COMMAND =
  /\b(?:rm|rmdir|unlink|shred|srm|truncate|mv|cp|chmod|chown|chgrp|dd|mkfs|newfs\w*|kill|killall|pkill|shutdown|reboot|halt|sudo)\b|\bdiskutil\s+(?:\w*erase|partitiondisk|zerodisk|randomdisk|reformat|apfs\s+delete)|\bfind\b.*\s-delete\b|\|\s*(?:ba|z)?sh\b/i;

/** Redirection into a file (`>`, `>>`, `&>`, `>|`), but not `2>&1` or `> /dev/null`. */
const WRITES_FILE = /(?<!>)>>?\|?(?![>&]|\s*\/dev\/null\b)/;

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
  const text = label.trim();
  if (!text) return false;
  // Cart and checkout navigation are intermediate, not final.
  if (/\badd\s+to\s+cart\b/i.test(text)) return false;
  if (/\bproceed\s+to\s+checkout\b/i.test(text)) return false;
  if (/\bgo\s+to\s+checkout\b/i.test(text)) return false;
  if (/\bview\s+cart\b/i.test(text)) return false;
  return FINAL_ACTION.test(text);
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

/**
 * True when a spoken "yes" may approve this final action: only clearly non-monetary verbs.
 * Anything that may spend money, and ambiguous labels such as Confirm or Submit, need a click.
 */
export function voiceMayApprove(label: string): boolean {
  return isFinalAction(label) && VOICE_APPROVABLE.test(label) && !MAY_SPEND_MONEY.test(label);
}

/** Clicks on final-action labels need confirmation. */
export function needsClickConfirmation(label: string): boolean {
  return isFinalAction(label);
}

/** Submitting a form that contains a sensitive field needs confirmation. */
export function needsSubmitConfirmation(fields: readonly FieldAttrs[]): boolean {
  return fields.some(isSensitiveField);
}

/** True when a terminal command may change or delete things. Only adds a warning: every command needs Allow. */
export function isRiskyCommand(command: string): boolean {
  return RISKY_COMMAND.test(command) || WRITES_FILE.test(command);
}
