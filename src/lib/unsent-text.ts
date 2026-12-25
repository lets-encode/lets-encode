// Text typed into a form and not received by the campaign, kept in this tab's
// session storage across a reload the app makes itself (the login changed in
// another tab), while its form is not shown, or after its submission was
// rejected, so the form opens again with it — for the account it was typed
// under only.

const PREFIX = "lets-encode:unsent:";
const sources = new Map<string, () => unknown>();

/**
 * Register a form's unsent content under `key`; `read` returns null when there
 * is nothing to keep. Returns the function that unregisters it.
 */
export function keepUnsent(key: string, read: () => unknown): () => void {
  sources.set(key, read);
  return () => {
    if (sources.get(key) === read) sources.delete(key);
  };
}

/** Store a form's content `value` under `key` for `account`; nothing without
    either. */
export function storeUnsent(
  key: string,
  account: string | null,
  value: unknown,
): void {
  if (value == null || !account) return;
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify({ account, value }));
  } catch {
    // Storage refused: the text is not kept.
  }
}

/**
 * Store every registered form's unsent content with the `account` it was
 * typed under, then reload the page.
 */
export function reloadKeepingUnsent(account: string | null): void {
  for (const [key, read] of sources) storeUnsent(key, account, read());
  location.reload();
}

/**
 * The content stored under `key`, when it was typed under
 * `account`; removed as it is read. Content of another account stays stored.
 */
export function takeUnsent<T>(key: string, account: string | null): T | null {
  if (!account) return null;
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    if (raw === null) return null;
    const stored = JSON.parse(raw) as { account: string; value: T };
    if (stored.account !== account) return null;
    sessionStorage.removeItem(PREFIX + key);
    return stored.value;
  } catch {
    return null;
  }
}

/** A comment not in the campaign's log: its text and the id of the comment it
    replies to, "" for none. */
export interface UnsentComment {
  text: string;
  parent: string;
}

const refusedKey = (repoId: number, task: string) =>
  `refused:${repoId}/${task}`;

/** Keep a comment on `task` that was refused, after those kept before it. */
export function storeRefusedComment(
  repoId: number,
  task: string,
  account: string,
  comment: UnsentComment,
): void {
  const key = refusedKey(repoId, task);
  const kept = takeUnsent<UnsentComment[]>(key, account) ?? [];
  storeUnsent(key, account, [...kept, comment]);
}

/** The first refused comment kept for `task`, removed as it is read; null
    without one. */
export function takeRefusedComment(
  repoId: number,
  task: string,
  account: string,
): UnsentComment | null {
  const key = refusedKey(repoId, task);
  const [first, ...rest] = takeUnsent<UnsentComment[]>(key, account) ?? [];
  if (rest.length) storeUnsent(key, account, rest);
  return first ?? null;
}
