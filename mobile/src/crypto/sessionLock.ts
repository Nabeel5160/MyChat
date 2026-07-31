/**
 * Serialize all encrypt/decrypt mutations for a given peer device session.
 * Prevents concurrent load→mutate→save races that diverge Double Ratchet state.
 */

const tails = new Map<string, Promise<unknown>>();

export function sessionLockKey(remoteUserId: string, remoteDeviceId: string): string {
  return `${remoteUserId}\0${remoteDeviceId}`;
}

/** Run `fn` exclusively for this session key (FIFO). */
export async function withSessionLock<T>(
  remoteUserId: string,
  remoteDeviceId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = sessionLockKey(remoteUserId, remoteDeviceId);
  const prev = tails.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const tail = prev.then(() => gate);
  tails.set(key, tail.catch(() => {}));

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
