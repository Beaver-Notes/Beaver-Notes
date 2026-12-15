import { beforeEach, describe, expect, it } from 'vitest';
import {
  contentHasBody,
  getLinkIndexJSON,
  loadLinkEdges,
  loadLinkIndex,
  outgoingLinkTargets,
  rebuildLinkIndexForNote,
} from '../backlinks';

const doc = (...blocks) => ({ type: 'doc', content: blocks });

// The load pass re-indexes a note's links from `note.content`. For a note whose
// document lives in its Yjs doc the mirror is empty, and rebuilding from it
// deleted every backlink that note had (a restart emptied the graph).
describe('contentHasBody', () => {
  it('separates "links unknown" from "no links"', () => {
    expect(contentHasBody(null)).toBe(false);
    expect(contentHasBody(undefined)).toBe(false);
    expect(contentHasBody(doc())).toBe(false);
    expect(contentHasBody({})).toBe(false);
    // An empty document the user really emptied still has its paragraph.
    expect(contentHasBody(doc({ type: 'paragraph' }))).toBe(true);
    expect(
      contentHasBody(doc({ type: 'paragraph', content: [{ type: 'text', text: 'x' }] })),
    ).toBe(true);
  });
});

describe('rebuildLinkIndexForNote', () => {
  beforeEach(() => {
    loadLinkIndex(JSON.stringify({ linkIndex: {}, outgoingIndex: {} }));
  });

  it('removes a note\'s links when its own document no longer has them', () => {
    const linked = doc({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'target',
          marks: [{ type: 'link', attrs: { href: 'note://target-1' } }],
        },
      ],
    });
    expect(rebuildLinkIndexForNote('source-1', linked)).toBe(true);
    expect(JSON.parse(getLinkIndexJSON()).linkIndex['target-1']).toEqual(['source-1']);
    // The same document again changes nothing, so the caller does not have to
    // persist the whole graph on every keystroke.
    expect(rebuildLinkIndexForNote('source-1', linked)).toBe(false);

    expect(rebuildLinkIndexForNote('source-1', doc({ type: 'paragraph' }))).toBe(true);
    expect(JSON.parse(getLinkIndexJSON()).linkIndex['target-1']).toBeUndefined();
  });
});

// The graph is rows in `note_links` now: one row per edge, per note. Hydrating
// from them has to fill both directions, or a backlink (the reverse lookup)
// reads empty while the note's own links look fine.
describe('loadLinkEdges', () => {
  beforeEach(() => {
    loadLinkIndex(JSON.stringify({ linkIndex: {}, outgoingIndex: {} }));
  });

  it('fills the reverse and the forward index from rows', () => {
    loadLinkEdges([
      { sourceId: 'a', targetId: 't1' },
      { sourceId: 'a', targetId: 't2' },
      { sourceId: 'b', targetId: 't2' },
    ]);
    const { linkIndex, outgoingIndex } = JSON.parse(getLinkIndexJSON());
    expect(linkIndex['t1']).toEqual(['a']);
    expect(linkIndex['t2'].sort()).toEqual(['a', 'b']);
    expect(outgoingIndex['a'].sort()).toEqual(['t1', 't2']);
    expect(outgoingLinkTargets('a').sort()).toEqual(['t1', 't2']);
  });

  it('replaces whatever was in memory, and skips an incomplete row', () => {
    rebuildLinkIndexForNote('old', {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'note://gone' } }] }],
        },
      ],
    });
    loadLinkEdges([{ sourceId: 'a', targetId: 't1' }, { sourceId: 'a' }, { targetId: 't2' }, null]);
    const { linkIndex, outgoingIndex } = JSON.parse(getLinkIndexJSON());
    expect(linkIndex['gone']).toBeUndefined();
    expect(linkIndex['t2']).toBeUndefined();
    expect(linkIndex['t1']).toEqual(['a']);
    expect(Object.keys(outgoingIndex)).toEqual(['a']);
  });
});
