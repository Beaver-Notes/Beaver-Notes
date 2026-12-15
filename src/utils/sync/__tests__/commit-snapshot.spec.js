import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Y from 'yjs';

vi.mock('@/lib/yjs/shared.js', () => ({
  getActiveDoc: vi.fn(),
}));

describe('captureNoteSnapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns null when no active doc exists', async () => {
    const { getActiveDoc } = await import('@/lib/yjs/shared.js');
    getActiveDoc.mockReturnValue(null);

    const { captureNoteSnapshot } = await import('../commit-snapshot.js');
    const result = await captureNoteSnapshot('note-1');
    expect(result).toBeNull();
  });

  it('returns null when doc has empty content and title', async () => {
    const { getActiveDoc } = await import('@/lib/yjs/shared.js');
    const doc = new Y.Doc();
    getActiveDoc.mockReturnValue(doc);

    const { captureNoteSnapshot } = await import('../commit-snapshot.js');
    const result = await captureNoteSnapshot('note-1');
    expect(result).toBeNull();
    doc.destroy();
  });

  it('captures title from the Yjs doc', async () => {
    const { getActiveDoc } = await import('@/lib/yjs/shared.js');
    const doc = new Y.Doc();
    getActiveDoc.mockReturnValue(doc);

    // Seed title
    const titleFrag = doc.getXmlFragment('title');
    doc.transact(() => {
      const text = new Y.XmlText();
      text.insert(0, 'My Note Title');
      titleFrag.push([text]);
    });

    const { captureNoteSnapshot } = await import('../commit-snapshot.js');
    const result = await captureNoteSnapshot('note-1');
    expect(result).not.toBeNull();
    expect(result.title).toContain('My Note Title');
    doc.destroy();
  });
});

describe('captureNoteSnapshot heading support', () => {
  it('captures heading nodes with their level and text', async () => {
    const { getActiveDoc } = await import('@/lib/yjs/shared.js');
    const { getSchema } = await import('@tiptap/core');
    const { prosemirrorJSONToYXmlFragment } = await import('@tiptap/y-tiptap');
    const { extensions, CollapseHeading } = await import('@/lib/tiptap');
    const doc = new Y.Doc();
    getActiveDoc.mockReturnValue(doc);

    // Seed with the collapsible-heading editor schema so stored nodes carry
    // its extra attrs (open/collapsedContent), as real notes do.
    const schema = getSchema([...extensions, CollapseHeading]);
    prosemirrorJSONToYXmlFragment(
      schema,
      {
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 2, open: true },
            content: [{ type: 'text', text: 'Section Two' }],
          },
        ],
      },
      doc.getXmlFragment('content')
    );

    const { captureNoteSnapshot } = await import('../commit-snapshot.js');
    const result = await captureNoteSnapshot('note-1');
    expect(result).not.toBeNull();
    // Blocks carry `dir="auto"` so the snapshot preview resolves RTL the same
    // way the editor does (issue #444).
    expect(result.content).toContain('<h2 dir="auto">Section Two</h2>');
    doc.destroy();
  });
});

describe('captureNoteSnapshotFromBytes', () => {
  it('round-trips content+title through full-state bytes', async () => {
    const { captureNoteSnapshotFromBytes } = await import('../commit-snapshot.js');
    const src = new Y.Doc();
    src.getText('title').insert(0, 'Bytes Title');
    const bytes = Y.encodeStateAsUpdate(src);
    src.destroy();

    const result = await captureNoteSnapshotFromBytes('note-1', bytes);
    expect(result).not.toBeNull();
    expect(result.title).toContain('Bytes Title');
  });

  it('returns null for empty/corrupt bytes', async () => {
    const { captureNoteSnapshotFromBytes } = await import('../commit-snapshot.js');
    expect(await captureNoteSnapshotFromBytes('n', new Uint8Array(0))).toBeNull();
    expect(await captureNoteSnapshotFromBytes('n', new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
