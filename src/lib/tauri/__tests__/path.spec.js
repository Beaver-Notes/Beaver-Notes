import { describe, it, expect } from 'vitest';
import {
  buildPath,
  dirnameSync,
  basenameSync,
  extnameSync,
} from '../path.js';

// The app joins note and asset paths with this hand-rolled helper, and every
// live run of the audit happened on macOS: nothing exercised the Windows shapes
// (drive letters, UNC shares) until this spec. They are load-bearing — a wrong
// join writes a note outside its folder.
describe('buildPath', () => {
  it('joins POSIX parts', () => {
    expect(buildPath('/data', 'notes', 'x.md')).toBe('/data/notes/x.md');
    expect(buildPath('/data/', '/notes/')).toBe('/data/notes');
    expect(buildPath('relative', 'x.md')).toBe('relative/x.md');
  });

  it('joins a drive path with backslashes', () => {
    expect(buildPath('C:\\Users\\dan', 'notes', 'x.md')).toBe(
      'C:\\Users\\dan\\notes\\x.md',
    );
  });

  it('keeps the double separator of a UNC share', () => {
    // With a single backslash the result is a path on the current drive, not
    // the share: `\server\share\a` is not `\\server\share\a`.
    expect(buildPath('\\\\server\\share', 'a')).toBe('\\\\server\\share\\a');
    expect(buildPath('\\\\server\\share\\notes', 'x.md')).toBe(
      '\\\\server\\share\\notes\\x.md',
    );
  });

  it('never returns a bare drive when the parts walk above its root', () => {
    // `C:` means "the current directory of drive C", so a bare drive would
    // silently resolve to wherever the process happens to be.
    expect(buildPath('C:\\a', '..', '..')).toBe('C:\\');
    expect(buildPath('C:\\a', '..', '..', 'b')).toBe('C:\\b');
  });

  it('clamps .. at a POSIX root the way node does', () => {
    expect(buildPath('/data', '..', '..', 'etc')).toBe('/etc');
  });

  it('lets a later absolute drive path win over an earlier part', () => {
    expect(buildPath('C:\\a\\b', 'C:\\c')).toBe('C:\\c');
  });
});

describe('dirname/basename/extname on Windows shapes', () => {
  it('splits a drive path', () => {
    expect(dirnameSync('C:\\Users\\dan')).toBe('C:\\Users');
    expect(dirnameSync('C:')).toBe('C:\\');
    expect(basenameSync('C:\\Users\\dan\\note.md')).toBe('note.md');
    expect(extnameSync('C:\\Users\\dan\\note.md')).toBe('.md');
  });

  it('splits a UNC path', () => {
    expect(dirnameSync('\\\\server\\share\\notes\\x.md')).toBe(
      '\\\\server\\share\\notes',
    );
    expect(basenameSync('\\\\server\\share\\notes\\x.md')).toBe('x.md');
  });
});
