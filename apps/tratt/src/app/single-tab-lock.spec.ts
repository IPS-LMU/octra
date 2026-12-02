import { describe, expect, it } from '@jest/globals';
import { acquireSingleTabLock } from './single-tab-lock';

/** Minimal LockManager: grants the lock once, then reports it taken. */
const fakeLocks = (): LockManager => {
  let held = false;
  return {
    request: (_name: string, _opts: unknown, cb: (l: unknown) => unknown) => {
      if (held) {
        return Promise.resolve(cb(null));
      }
      held = true;
      return Promise.resolve(cb({ name: 'x' }));
    },
  } as unknown as LockManager;
};

describe('acquireSingleTabLock', () => {
  it('lets the first tab start and refuses the second', async () => {
    const locks = fakeLocks();
    expect(await acquireSingleTabLock(locks, '')).toBe(true);
    expect(await acquireSingleTabLock(locks, '')).toBe(false);
  });

  it('skips the lock for embedded launches and without Web Locks', async () => {
    const locks = fakeLocks();
    expect(await acquireSingleTabLock(locks, '?embedded=1')).toBe(true);
    expect(await acquireSingleTabLock(locks, '?audio_url=x')).toBe(true);
    expect(await acquireSingleTabLock(locks, '')).toBe(true); // first real claim
    expect(await acquireSingleTabLock(undefined, '')).toBe(true);
  });
});
