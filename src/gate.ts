/** Pure confirmation rules for browser clicks and form submits. No I/O. */

const FINAL_ACTION =
  /\b(buy(\s+now)?|place(\s+your)?\s+order|pay(\s+now)?|purchase|subscribe|send|delete|remove|submit|book|transfer|unsubscribe|confirm(\s+purchase)?|complete(\s+purchase)?|place\s+order)\b/i;

const SENSITIVE_NAME =
  /\b(password|passcode|passwd|card|cc[-_]?num|credit|debit|cvv|cvc|ssn|social|security[-_]?code|cardnumber|card[-_]?number)\b/i;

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

/** Clicks on final-action labels need confirmation. */
export function needsClickConfirmation(label: string): boolean {
  return isFinalAction(label);
}

/** Submitting a form that contains a sensitive field needs confirmation. */
export function needsSubmitConfirmation(fields: readonly FieldAttrs[]): boolean {
  return fields.some(isSensitiveField);
}
