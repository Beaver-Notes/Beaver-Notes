import { describe, it, expect } from 'vitest';
import {
  getShortcutCombo,
  isEditableTarget,
} from '../globalShortcuts.js';

// A global shortcut that reverses a list action (Cmd+Z) must step aside for
// anything that owns its own undo, or typing loses its undo.
describe('isEditableTarget', () => {
  it('accepts the fields and editables that own their undo', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <input id="a" />
      <textarea id="b"></textarea>
      <select id="c"></select>
      <div id="d" contenteditable="true"><span id="e">x</span></div>
      <div id="f"></div>
    `;
    document.body.appendChild(wrap);
    try {
      expect(isEditableTarget(wrap.querySelector('#a'))).toBe(true);
      expect(isEditableTarget(wrap.querySelector('#b'))).toBe(true);
      expect(isEditableTarget(wrap.querySelector('#c'))).toBe(true);
      // A child of an editable is inside it, so it counts as editable too.
      expect(isEditableTarget(wrap.querySelector('#e'))).toBe(true);
      expect(isEditableTarget(wrap.querySelector('#f'))).toBe(false);
      expect(isEditableTarget(document.body)).toBe(false);
      expect(isEditableTarget(null)).toBe(false);
    } finally {
      wrap.remove();
    }
  });
});

describe('getShortcutCombo', () => {
  it('names Cmd+Z as mod+z and ignores bare modifiers', () => {
    expect(getShortcutCombo({ key: 'z', metaKey: true })).toBe('mod+z');
    expect(getShortcutCombo({ key: 'z', ctrlKey: true })).toBe('mod+z');
    expect(getShortcutCombo({ key: 'Meta', metaKey: true })).toBe('');
    expect(getShortcutCombo({ key: 'z', metaKey: true, isComposing: true })).toBe('');
  });
});
