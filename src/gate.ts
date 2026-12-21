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

/** Paths and words that point at passwords, keys or tokens. */
const CREDENTIALS =
  /\.(?:ssh|aws|gnupg|kube|docker|netrc|npmrc|pypirc|git-credentials)\b|(?:^|[\s/'"])\.env\b|keychain|auth\.json|credential|id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|p12|key)\b|cookies|login data|application\\? support\/harvey|token|secret|passw/i;

/** Programs that only read. `readOnlyCall` checks the arguments that make some of them write or run other programs. */
const READ_ONLY_PROGRAMS = new Set([
  'basename', 'cat', 'cd', 'column', 'cut', 'defaults', 'df', 'dirname', 'diskutil', 'du', 'echo', 'find', 'grep', 'head',
  'id', 'ls', 'lsof', 'mdfind', 'mdls', 'pmset', 'printf', 'ps', 'pwd', 'readlink', 'realpath', 'rg', 'sed', 'sort', 'stat',
  'strings', 'sw_vers', 'system_profiler', 'tail', 'top', 'tr', 'uname', 'uniq', 'uptime', 'vm_stat', 'wc', 'which', 'whoami',
  '/usr/libexec/PlistBuddy'
]);

/** Redirections that write no file: into /dev/null, or one output into another (`2>&1`). Digits count only at a word start. */
const HARMLESS_REDIRECT =
  /(?:(?<=^|[\s;|&])\d+|&)?>>?[ \t]*\/dev\/null(?=[\s;|&]|$)|(?:(?<=^|[\s;|&])\d+)?>&(?:\d+|-)(?=[\s;|&]|$)/g;

/**
 * Splits a command at `|`, `;`, `&` and newlines into calls of unquoted words. Null when zsh could run or write
 * something the words don't show: substitutions, `${…}`, `=(…)`, glob qualifiers, braces, grouping, `>` into a file.
 */
function simpleCalls(command: string): string[][] | null {
  if (/`|\$\(|\$\{|[<>=]\(/.test(command)) return null;
  const calls: string[][] = [[]];
  let word: string | null = null;
  let quote = '';
  const add = (text: string) => { word = (word ?? '') + text; };
  const endWord = () => {
    if (word !== null) calls[calls.length - 1].push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = '';
      else add(c === '\\' && quote === '"' && /[$`"\\\n]/.test(command[i + 1] ?? '') ? command[++i] : c);
    } else if (c === "'" || c === '"') {
      quote = c;
      add('');
    } else if (c === '\\') {
      add(command[++i] ?? '');
    } else if (/[>(){}]/.test(c)) {
      return null;
    } else if (/[|;&\n]/.test(c)) {
      endWord();
      calls.push([]);
    } else if (/[\s<]/.test(c)) {
      endWord();
    } else {
      add(c);
    }
  }
  if (quote) return null;
  endWord();
  return calls.filter(words => words.length > 0);
}

function readOnlyCall([program, ...args]: string[]): boolean {
  if (!READ_ONLY_PROGRAMS.has(program)) return false;
  switch (program) {
    case 'find': return !args.some(arg => /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)$/.test(arg));
    case 'sed': return args[0] === '-n' && /^\d+(?:,(?:\d+|\$))?p$/.test(args[1] ?? '') && args.slice(2).every(arg => !arg.startsWith('-'));
    case 'sort': return !args.some(arg => /^-\w*o/.test(arg) || /^--(?:output|compress)/.test(arg));
    case 'uniq': return args.filter(arg => !arg.startsWith('-')).length <= 1;
    case 'rg': return !args.some(arg => arg.startsWith('--pre'));
    case 'defaults': return ['read', 'read-type', 'domains', 'find'].includes(args[0]);
    case 'diskutil': return ['list', 'info'].includes(args[0]) || (args[0] === 'apfs' && args[1] === 'list');
    case 'pmset': return args[0] === '-g';
    case '/usr/libexec/PlistBuddy': return args.every((arg, i) => args[i - 1] !== '-c' || /^Print\b/.test(arg));
    default: return true;
  }
}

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

/** True when a terminal command may change or delete things. It always asks, with a warning. */
export function isRiskyCommand(command: string): boolean {
  return RISKY_COMMAND.test(command) || WRITES_FILE.test(command);
}

/** True when a terminal command mentions files or words that hold passwords, keys or tokens. It always asks. */
export function touchesCredentials(command: string): boolean {
  return CREDENTIALS.test(command);
}

/** True when every part of a command is a known read-only call and no credentials are involved, so it runs without asking. */
export function isReadOnlyCommand(command: string): boolean {
  if (touchesCredentials(command)) return false;
  const calls = simpleCalls(command.replace(HARMLESS_REDIRECT, ' '));
  return calls !== null && calls.length > 0 && calls.every(readOnlyCall);
}
