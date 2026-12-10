// The transcript panel of the live screen can be hidden to its edge tab. The choice is remembered per person in this browser.
// Pure, with the storage passed in, so tests run it in Node. Storage can be missing or throw (private window, blocked site data): the panel
// then simply starts at its default, open on a wide screen and closed on a phone.
export const txKey = (userId) => `kritt.live.transcript.${userId || "anon"}`;

/** True when the panel should start open. A stored "open" or "closed" wins; anything else (or no storage) falls back to the screen. */
export function readTxOpen(storage, userId, wide) {
  try {
    const v = storage?.getItem(txKey(userId));
    if (v === "open") return true;
    if (v === "closed") return false;
  } catch {
    /* storage is not available */
  }
  return Boolean(wide);
}

export function writeTxOpen(storage, userId, open) {
  try {
    storage?.setItem(txKey(userId), open ? "open" : "closed");
  } catch {
    /* the choice is simply not remembered */
  }
}
