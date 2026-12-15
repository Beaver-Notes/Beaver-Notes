// Reverse index of note links: targetNoteId -> Set<sourceNoteId>.
// Maintained incrementally on note save/delete to keep backlinks O(1).

interface LinkContent {
  type?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: { href?: string } }[];
  content?: LinkContent[];
}

export const linkIndex: Record<string, Set<string>> = {};

// Forward index: sourceNoteId -> Set<targetNoteId>.
// Used by rebuildLinkIndexForNote to find old outgoing targets in O(1)
// instead of scanning the entire reverse index.
const outgoingIndex: Record<string, Set<string>> = {};

export function extractLinkNoteTargets(content: LinkContent | null | undefined): string[] {
  if (!content) return [];
  const ids = new Set<string>();
  const walk = (node: LinkContent | null | undefined) => {
    if (!node) return;

    if (node.type === 'linkNote' && node.attrs?.id) {
      ids.add(node.attrs.id as string);
    }

    if (node.marks) {
      for (const mark of node.marks) {
        if (mark.type === 'link' && mark.attrs?.href?.startsWith('note://')) {
          ids.add(mark.attrs.href.slice('note://'.length));
        }
      }
    }

    if (Array.isArray(node.content)) {
      for (const child of node.content) walk(child);
    }
  };
  walk(content);
  return [...ids];
}

/**
 * True when the document in hand carries at least one node.
 *
 * A note whose content lives in its Yjs doc has no document in the store until
 * it is opened (or saved on leaving), and the mirror there is `null` or
 * `{type:'doc',content:[]}`. That is "links unknown", not "no links": rebuilding
 * the index from it deletes every backlink the note had, so a caller that may
 * hold such a mirror has to ask this first. A note the user actually emptied
 * keeps its single empty paragraph, so it still has a body and still prunes.
 */
export function contentHasBody(content: LinkContent | null | undefined): boolean {
  const nodes = content?.content;
  return Array.isArray(nodes) && nodes.length > 0;
}

function getSources(targetId: string): Set<string> {
  if (!linkIndex[targetId]) linkIndex[targetId] = new Set();
  return linkIndex[targetId];
}

// Recompute this note's outgoing links and update the index. Returns true when
// this note's own edges changed, so the caller knows the index has to be
// persisted: the links blob used to be written only on load, which is why a link
// made in a session never reached the snapshot.
export function rebuildLinkIndexForNote(noteId: string, content: LinkContent | null | undefined): boolean {
  if (!noteId) return false;

  const newTargets = new Set(extractLinkNoteTargets(content));
  const oldTargets = outgoingIndex[noteId] || new Set();
  const changed =
    newTargets.size !== oldTargets.size ||
    [...newTargets].some((target) => !oldTargets.has(target));

  for (const target of oldTargets) {
    if (!newTargets.has(target)) {
      linkIndex[target]?.delete(noteId);
      if (linkIndex[target]?.size === 0) delete linkIndex[target];
    }
  }

  for (const target of newTargets) {
    getSources(target).add(noteId);
  }

  outgoingIndex[noteId] = newTargets;
  return changed;
}

/** This note's outgoing edges, for the page that persists them. */
export function outgoingLinkTargets(noteId: string): string[] {
  return [...(outgoingIndex[noteId] ?? [])];
}

/**
 * Replace the whole graph from (source, target) rows — the shape `note_links`
 * stores. Both maps are rebuilt, because a backlink reads the reverse one.
 */
export function loadLinkEdges(
  edges: { sourceId?: string; targetId?: string }[] | null | undefined,
): void {
  for (const key of Object.keys(linkIndex)) delete linkIndex[key];
  for (const key of Object.keys(outgoingIndex)) delete outgoingIndex[key];
  for (const edge of edges ?? []) {
    const sourceId = edge?.sourceId;
    const targetId = edge?.targetId;
    if (!sourceId || !targetId) continue;
    getSources(targetId).add(sourceId);
    if (!outgoingIndex[sourceId]) outgoingIndex[sourceId] = new Set();
    outgoingIndex[sourceId].add(targetId);
  }
}

export function removeNoteFromLinkIndex(noteId: string): void {
  if (!noteId) return;
  const targets = outgoingIndex[noteId];
  if (targets) {
    for (const target of targets) {
      linkIndex[target]?.delete(noteId);
      if (linkIndex[target]?.size === 0) delete linkIndex[target];
    }
    delete outgoingIndex[noteId];
  }
}

export function rebuildLinkIndexFromAll(notesData: Record<string, { id?: string; content?: LinkContent }> | null | undefined): void {
  for (const key of Object.keys(linkIndex)) delete linkIndex[key];
  for (const key of Object.keys(outgoingIndex)) delete outgoingIndex[key];
  if (!notesData) return;
  for (const note of Object.values(notesData)) {
    if (note?.id) rebuildLinkIndexForNote(note.id, note.content);
  }
}

// Pinia getter: (noteId) => Note[]  (sources that link to noteId)
import type { NoteData } from './index';

export function getBacklinks(state: { data: Record<string, NoteData> }) {
  return (noteId: string) => {
    const sources = linkIndex[noteId];
    if (!sources) return [];
    return [...sources].map((id) => state.data[id]).filter(Boolean);
  };
}

export function getBacklinkCount(_state: { data: Record<string, NoteData> }) {
  return (noteId: string): number => linkIndex[noteId]?.size ?? 0;
}

export function getLinkIndexJSON() {
  return JSON.stringify({
    linkIndex: Object.fromEntries(
      Object.entries(linkIndex).map(([k, v]) => [k, [...v]])
    ),
    outgoingIndex: Object.fromEntries(
      Object.entries(outgoingIndex).map(([k, v]) => [k, [...v]])
    ),
  });
}

export function loadLinkIndex(json: string) {
  const parsed = JSON.parse(json);
  for (const [k, v] of Object.entries(parsed.linkIndex || {})) {
    linkIndex[k] = new Set(v as string[]);
  }
  for (const [k, v] of Object.entries(parsed.outgoingIndex || {})) {
    outgoingIndex[k] = new Set(v as string[]);
  }
}
