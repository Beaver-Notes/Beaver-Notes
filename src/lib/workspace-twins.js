import { useWorkspaceStore } from '@/store/workspace';

/**
 * One device, two workspaces holding the same notes.
 *
 * Before a new account could adopt the workspace this device already had, the
 * app copied the notes into a workspace the server minted and left the original
 * here. Both then stayed editable, they drifted apart from the first edit, and
 * the user had no way to say which one was theirs. This is the one place that
 * resolves a pair like that: it compares the two, asks once, and either brings
 * the notes over and retires the copy or records that they stay separate.
 *
 * The same function serves every way in — a sign-in, an account switch, a boot
 * with a restored session — so the question cannot be asked twice in two
 * different wordings, and cannot be skipped because the app happened to arrive
 * by another path. The registry marker is written only once the user has
 * answered (or once the comparison proves there is nothing to move), so an app
 * that quits on the dialog asks again instead of forgetting the pair.
 */

// A switch and a boot can overlap; they must not ask the same question twice.
let inFlight = null;

/**
 * The workspace an account's notes belong to: its personal one, where the user
 * can write. A team workspace is never a target — merging one user's notes into
 * a shared space is not a repair, it is a broadcast — and neither is a workspace
 * without an id. No personal workspace listed means no target: the caller leaves
 * the pair open rather than guessing.
 */
function pickTarget(workspaces) {
  const personal = (workspaces || []).filter(
    (ws) => ws && ws.id && !ws.local && !ws.orgId,
  );
  return (
    personal.find((ws) => ws.role === 'owner') ??
    personal.find((ws) => ['admin', 'editor'].includes(ws.role)) ??
    null
  );
}

function countLabel(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The dialog, awaitable: the sign-in path has to know the answer. */
function ask(options) {
  return new Promise((resolve) => {
    let settled = false;
    const once = (answer) => {
      if (settled) return;
      settled = true;
      resolve(answer);
    };
    import('@/lib/dialog')
      .then(({ useDialog }) => {
        useDialog().confirm({
          ...options,
          onConfirm: () => once(true),
          onCancel: () => once(false),
        });
      })
      .catch(() => once(false));
  });
}

async function retire(localWorkspaceId) {
  const { markLocalNotesCopied, archiveLocalWorkspace, markLocalNotesMerged } = await import(
    '@/lib/native/workspaces'
  );
  // The notes are in the account now, and the pair is answered. Two markers
  // because they mean different things: a declined answer never copied them.
  await markLocalNotesCopied(localWorkspaceId).catch(() => {});
  await markLocalNotesMerged(localWorkspaceId).catch(() => {});
  await archiveLocalWorkspace(localWorkspaceId);
}

async function run({ reason = 'boot' } = {}) {
  let store;
  try {
    store = useWorkspaceStore();
  } catch {
    return { skipped: 'no-store' };
  }
  const locals = (store.workspaces || []).filter((ws) => ws && ws.local);
  // Nothing to resolve: no second copy on this device, or no account workspace
  // to resolve it against yet. Returning without a marker keeps the pair open
  // for the next run, which is what makes this independent of the order the app
  // hydrates in.
  if (!locals.length) return { skipped: 'no-local' };
  const target = pickTarget(store.workspaces);
  if (!target) return { skipped: 'no-target' };

  const { localNotesMerged, compareLocalWorkspaces } = await import('@/lib/native/workspaces');
  const { readActiveWorkspaceMeta, readWorkspaceMeta, newerNoteIds } = await import(
    '@/lib/workspace-repair'
  );

  let resolved = 0;
  for (const local of locals) {
    // Answered before: this pair is closed for good, whatever the answer was.
    // An unreadable marker is not an answer, and asking on a registry this
    // broken would ask on every launch; skip and log instead.
    let answered = false;
    try {
      answered = await localNotesMerged(local.id);
    } catch (err) {
      console.warn('[twin] workspace marker unreadable:', err?.message || err);
      continue;
    }
    if (answered) continue;

    let difference;
    try {
      difference = await compareLocalWorkspaces(local.id, target.id);
    } catch (err) {
      // A compare that failed is not a clean pair: leave it open for the next run.
      console.warn('[twin] workspace compare failed:', err?.message || err);
      continue;
    }

    const source = await readWorkspaceMeta(local.id);
    const active = readActiveWorkspaceMeta();
    const localOnly = difference?.localOnly || [];
    // A local workspace whose meta cannot be read is not an empty one: its notes
    // may be exactly what the compare counted. Only a readable meta can tell
    // whether an edit made after the copy still needs carrying.
    const newer = source.readable ? newerNoteIds(source, active) : [];
    const toBring = [...new Set([...localOnly.map((note) => note.id), ...newer])];
    const cloudOnly = (difference?.cloudOnly || []).length;
    const missingFolders = source.readable
      ? Object.keys(source.folders || {}).filter((id) => !active.folders?.[id]).length
      : 0;
    const missingLabels = source.readable
      ? (source.labels || []).filter((name) => !(active.labels || []).includes(name)).length
      : 0;
    const missingLabelColors = source.readable
      ? Object.entries(source.labelColors || {}).filter(
          ([name, color]) => color && !active.labelColors?.[name],
        ).length
      : 0;
    const needsMeta = missingFolders > 0 || missingLabels > 0 || missingLabelColors > 0;

    if (toBring.length === 0 && !needsMeta && source.readable) {
      // The account already holds everything this workspace holds, at least as
      // new. Nothing to choose, nothing to ask: the extra copy just goes.
      try {
        await retire(local.id);
        store.workspaces = store.workspaces.filter((ws) => ws.id !== local.id);
        resolved++;
      } catch (err) {
        console.warn('[twin] could not retire the extra workspace:', err?.message || err);
      }
      continue;
    }

    if (toBring.length === 0 && !needsMeta) {
      // Same shapes on both sides but no readable meta to compare freshness
      // with: do not quietly archive a workspace that may hold an edit. Leave
      // the pair open; a build that can read it, or the next launch, decides.
      continue;
    }

    const newCount = localOnly.length;
    const updatedCount = newer.length;
    const sentences = [];
    if (newCount > 0 && updatedCount > 0) {
      sentences.push(
        `“${local.name}” has ${countLabel(newCount, 'note')} your account doesn't have and ${countLabel(updatedCount, 'note')} with newer edits.`,
      );
    } else if (newCount > 0) {
      sentences.push(
        `“${local.name}” has ${countLabel(newCount, 'note')} your account doesn't have.`,
      );
    } else if (updatedCount > 0) {
      sentences.push(
        `“${local.name}” has ${countLabel(updatedCount, 'note')} with newer edits.`,
      );
    }
    if (cloudOnly > 0) {
      sentences.push(
        `${target.name ? `“${target.name}”` : 'Your account'} keeps its ${countLabel(cloudOnly, 'note')}.`,
      );
    }
    if (needsMeta) {
      const parts = [];
      if (missingFolders > 0) parts.push(countLabel(missingFolders, 'folder'));
      if (missingLabels > 0) parts.push(countLabel(missingLabels, 'label'));
      if (missingLabels === 0 && missingLabelColors > 0) {
        parts.push(countLabel(missingLabelColors, 'label color'));
      }
      sentences.push(`Missing ${parts.join(' and ')} are added.`);
    }
    if (toBring.length > 0) sentences.push('Attachments for these notes come along.');
    sentences.push(
      'This extra copy is kept as deleted for 10 days, so you can restore it from the workspace switcher.',
    );

    const move = await ask({
      title: 'Bring these notes into your account?',
      body: sentences.join(' '),
      okText: 'Bring them over',
      cancelText: 'Keep both',
      icon: 'riGitMergeLine',
    });

    // Answered either way: this pair is never asked about again.
    const { markLocalNotesMerged } = await import('@/lib/native/workspaces');
    await markLocalNotesMerged(local.id).catch(() => {});
    if (!move) continue;

    const { useSyncProgressStore } = await import('@/store/sync-progress');
    const progress = useSyncProgressStore();
    // A merge over a large workspace takes seconds: the pill says so instead of
    // the app looking stuck.
    progress.status = 'syncing';
    progress.phase = 'merge';
    progress.message = 'Bringing your notes over…';
    try {
      const { carryNotesIntoActiveWorkspace } = await import('@/lib/workspace-repair');
      const carried = await carryNotesIntoActiveWorkspace(local.id, toBring);
      if (toBring.length > 0 && !carried.ids.length) {
        throw new Error('The notes could not be read from this device.');
      }
      // Bodies first, then the metadata that makes them show up. Only the
      // account's workspace is written; the local copy is untouched until the
      // retirement below. Shared notes with newer local meta merge in place.
      const { seedWorkspaceDocFromData, writeStoresFromWorkspace } = await import(
        '@/lib/yjs/meta-store'
      );
      const meta = Object.fromEntries(carried.meta.map((note) => [note.id, note]));
      await seedWorkspaceDocFromData(
        meta,
        carried.folders,
        carried.labels,
        carried.labelColors,
        {},
        {},
        new Set(),
        { mergeExistingNotes: true },
      );
      await writeStoresFromWorkspace();
      // Push the carried notes on the next cycle rather than waiting for an
      // edit in one of them.
      const { kickRustSync } = await import('@/utils/sync/rust-shim');
      kickRustSync?.();
      await retire(local.id);
      await store.retrieve();
      resolved++;
    } catch (err) {
      const { useDialog } = await import('@/lib/dialog');
      useDialog().alert({
        title: 'Could not bring the notes over',
        body: err?.message || 'Nothing was changed.',
      });
    } finally {
      // The pill describes this merge only; anything left to sync reports its
      // own state on the next tick.
      progress.status = 'idle';
      progress.phase = '';
      progress.message = '';
    }
  }

  if (resolved) console.warn(`[twin] resolved ${resolved} workspace(s) from ${reason}`);
  return { resolved };
}

/**
 * Resolve every local workspace this device still holds beside an account's.
 *
 * Safe to call from anywhere and as often as the app likes: a pair is compared
 * and asked about once, and the in-flight guard keeps a switch and a boot from
 * asking concurrently.
 */
export function resolveWorkspaceTwins(options) {
  if (!inFlight) {
    inFlight = run(options).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}
