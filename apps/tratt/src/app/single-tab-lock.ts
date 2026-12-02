const LOCK_NAME = 'tratt-single-tab';

/**
 * Claims the right to run TRATT in this tab. Two tabs share one IndexedDB but
 * not one store: each keeps re-writing its own view of the bundles, so a bundle
 * deleted in one tab comes back from the other. The lock is held until the tab
 * closes. Embedded / URL launches keep no bundles and never take part.
 *
 * Resolves true when this tab may start; true as well where Web Locks are
 * unavailable (no protection, but no regression either).
 */
export function acquireSingleTabLock(
  locks: LockManager | undefined = globalThis.navigator?.locks,
  search: string = globalThis.location?.search ?? '',
): Promise<boolean> {
  const params = new URLSearchParams(search);
  if (!locks || params.has('embedded') || params.has('audio_url')) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    locks
      .request(LOCK_NAME, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        // never settles while we hold the lock: released when the tab closes
        return lock ? new Promise<void>(() => undefined) : undefined;
      })
      .catch(() => resolve(true));
  });
}
