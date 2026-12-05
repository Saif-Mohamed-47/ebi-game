const roomMutationLocks = new Map<string, Promise<unknown>>();

/**
 * Serializes async room mutations per room code within the current Node process.
 * Note: In multi-instance serverless deployments, cross-instance ordering relies on
 * store-level compare-and-set / idempotency checks.
 */
export async function withRoomLock<T>(code: string, task: () => Promise<T>): Promise<T> {
  const prev = roomMutationLocks.get(code) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  roomMutationLocks.set(code, chained);
  await prev;
  try {
    return await task();
  } finally {
    release();
    if (roomMutationLocks.get(code) === chained) {
      roomMutationLocks.delete(code);
    }
  }
}
