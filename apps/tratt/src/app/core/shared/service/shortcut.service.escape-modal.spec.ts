/**
 * Escape belongs to an open dialog: hotkeys.filter must refuse the key while
 * its target sits inside an <ngb-modal-window>, or the app's own ESC shortcut
 * preventDefault()s it and ng-bootstrap never dismisses (review item ESCAPE).
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import hotkeys from 'hotkeys-js';
import { ShortcutService } from './shortcut.service';

function keydown(key: string, inModal: boolean) {
  const target = document.createElement('button');
  if (inModal) {
    const modalWindow = document.createElement('ngb-modal-window');
    modalWindow.append(target);
  }
  const event = new KeyboardEvent('keydown', { key, bubbles: true });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

describe('hotkeys.filter and Escape inside a dialog', () => {
  beforeAll(() => new ShortcutService().initShortcuts());

  it('refuses Escape whose target is inside an open ngb-modal-window', () => {
    expect(hotkeys.filter(keydown('Escape', true))).toBe(false);
  });

  it('keeps Escape outside a dialog and other keys inside one', () => {
    expect(hotkeys.filter(keydown('Escape', false))).toBe(true);
    expect(hotkeys.filter(keydown('a', true))).toBe(true);
  });
});
