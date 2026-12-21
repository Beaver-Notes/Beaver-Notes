import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';
import * as Y from 'yjs';

const ctl = vi.hoisted(() => ({
  dismissed: '',
  setCalls: [],
  status: { legacyDir: '/legacy', alreadyMigrated: true },
  legacyRaw: null,
  manifestRaw: null,
  workspace: null,
  importCalls: [],
  deletedIds: [],
}));

vi.mock('@/composable/useTranslations', () => ({
  useTranslations: () => ({ translations: ref({}) }),
}));

vi.mock('@/lib/settings-internal', () => ({
  getInternalSetting: vi.fn(async () => ctl.dismissed),
  setInternalSetting: vi.fn(async (key, value) => {
    ctl.setCalls.push([key, value]);
  }),
}));

vi.mock('@/lib/native/app', () => ({
  getMigrationStatus: vi.fn(async () => ctl.status),
  readLegacyData: vi.fn(async () => ctl.legacyRaw),
  getAppDirectory: vi.fn(async () => '/app'),
}));

vi.mock('@/lib/native/fs', () => ({
  readFile: vi.fn(async () => ctl.manifestRaw),
}));

vi.mock('@/lib/native/workspaces', () => ({
  getDeletedNoteIds: vi.fn(async () => ctl.deletedIds),
}));

vi.mock('@/store/workspace', () => ({
  useWorkspaceStore: () => ({ activeId: 'ws-1' }),
}));

vi.mock('@/lib/yjs/meta-doc.js', () => ({
  getWorkspaceDoc: () => ctl.workspace,
}));

vi.mock('@/lib/yjs/workspace-doc', () => ({
  writeStoresFromWorkspace: vi.fn(async () => {}),
}));

vi.mock('@/utils/onboarding/legacyStoreImport', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    importLegacyNotesIntoWorkspace: vi.fn(async (data, options) => {
      ctl.importCalls.push([data, options]);
      return { convertResult: {}, seedResult: {} };
    }),
  };
});

import {
  useLegacyImportRecovery,
  missingLegacyNoteIds,
  LEGACY_RECOVERY_DISMISSED_KEY,
} from '../useLegacyImportRecovery.js';
import { writeStoresFromWorkspace } from '@/lib/yjs/workspace-doc';

function seedWorkspace(ids) {
  const doc = new Y.Doc();
  for (const id of ids) {
    const note = new Y.Map();
    note.set('id', id);
    note.set('title', `edited ${id}`);
    doc.getMap('notes').set(id, note);
  }
  ctl.workspace = doc;
}

beforeEach(() => {
  ctl.dismissed = '';
  ctl.setCalls = [];
  ctl.importCalls = [];
  ctl.deletedIds = [];
  ctl.status = { legacyDir: '/legacy', alreadyMigrated: true };
  ctl.manifestRaw = null;
  ctl.legacyRaw = JSON.stringify({
    notes: {
      n1: { id: 'n1', title: 'legacy one' },
      n2: { id: 'n2', title: 'legacy two' },
      n3: { id: 'n3', title: 'deleted in the legacy app' },
    },
    deletedIds: { n3: 123 },
  });
  seedWorkspace(['n1']);
  vi.clearAllMocks();
});

describe('missingLegacyNoteIds', () => {
  it('ignores legacy deletions and ids already in the workspace meta', () => {
    const legacyData = JSON.parse(ctl.legacyRaw);
    expect(missingLegacyNoteIds(legacyData, new Set(['n1']))).toEqual(['n2']);
  });
});

describe('useLegacyImportRecovery', () => {
  it('offers the repair for legacy notes missing from the workspace', async () => {
    const recovery = useLegacyImportRecovery();
    await recovery.detect();

    expect(recovery.banner.show).toBe(true);
    expect(recovery.banner.missing).toBe(1);
  });

  it('does not offer ids a completed import already settled', async () => {
    // n2 was imported once; its meta was deleted later in this app.
    ctl.manifestRaw = JSON.stringify(['n2']);
    const recovery = useLegacyImportRecovery();
    await recovery.detect();

    expect(recovery.banner.show).toBe(false);
  });

  it('does not offer anything when the import marker is absent', async () => {
    ctl.status = { legacyDir: '/legacy', alreadyMigrated: false };
    const recovery = useLegacyImportRecovery();
    await recovery.detect();

    expect(recovery.banner.show).toBe(false);
  });

  it('stays quiet once dismissed, and persists the dismissal', async () => {
    const recovery = useLegacyImportRecovery();
    await recovery.detect();
    expect(recovery.banner.show).toBe(true);

    await recovery.dismiss();

    expect(recovery.banner.show).toBe(false);
    expect(ctl.setCalls).toEqual([[LEGACY_RECOVERY_DISMISSED_KEY, 'n2']]);

    // Next launch: the same gap stays dismissed.
    ctl.dismissed = 'n2';
    const next = useLegacyImportRecovery();
    await next.detect();
    expect(next.banner.show).toBe(false);
  });

  it('surfaces a different gap after an earlier dismissal', async () => {
    const recovery = useLegacyImportRecovery();
    await recovery.detect();
    await recovery.dismiss();

    ctl.dismissed = 'n2';
    ctl.legacyRaw = JSON.stringify({
      notes: {
        n1: { id: 'n1' },
        n2: { id: 'n2' },
        n4: { id: 'n4' },
      },
      deletedIds: {},
    });
    const next = useLegacyImportRecovery();
    await next.detect();
    expect(next.banner.show).toBe(true);
  });

  it('never offers or imports a note tombstoned in this app', async () => {
    ctl.deletedIds = ['n2'];
    const recovery = useLegacyImportRecovery();
    await recovery.detect();
    expect(recovery.banner.show).toBe(false);

    await recovery.repair();
    expect(ctl.importCalls).toHaveLength(0);
  });

  it('repairs only missing notes and keeps existing meta untouched', async () => {
    const recovery = useLegacyImportRecovery();
    await recovery.repair();

    expect(ctl.importCalls).toHaveLength(1);
    const [data] = ctl.importCalls[0];
    // n1 already exists (edited meta), n3 was deleted in the legacy app.
    expect(Object.keys(data.notes)).toEqual(['n2']);
    expect(data.deletedIds).toEqual({ n3: 123 });
    expect(ctl.workspace.getMap('notes').get('n1').get('title')).toBe(
      'edited n1',
    );
    expect(writeStoresFromWorkspace).toHaveBeenCalled();
    expect(recovery.banner.show).toBe(false);
  });
});
