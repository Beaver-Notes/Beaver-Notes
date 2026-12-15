import { describe, expect, it, vi } from 'vitest';

const keyCtl = vi.hoisted(() => ({
  ensure: vi.fn(async () => {}),
  setCached: vi.fn(),
}));

// The workspace-key envelope is decrypted by the shared vault-key helper; this
// suite exercises the join-side selection and registration, not the crypto.
vi.mock('@/lib/api/workspaces', () => ({
  unwrapWorkspaceKeysFromVault: vi.fn(async (env) =>
    env === 'good-envelope' ? { workspaceKeyHex: 'ab'.repeat(32) } : null,
  ),
  setCachedWorkspaceKey: (...a) => keyCtl.setCached(...a),
}));
vi.mock('@/lib/yjs/workspace-doc', () => ({
  ensureMetaRoomKey: (...a) => keyCtl.ensure(...a),
}));

import {
  detectRemoteVaultJoin,
  completeRemoteVaultJoin,
  adoptActiveWorkspaceKeysFromVault,
} from '../remote-vault-join.js';

describe('remote vault onboarding', () => {
  it('fetches remote params before detecting an existing vault without a folder', async () => {
    const calls = [];
    const detected = await detectRemoteVaultJoin({
      fetchCloudKeyParams: vi.fn(async () => {
        calls.push('fetch');
        return true;
      }),
      hasRemoteVaultKeyParams: vi.fn(async () => {
        calls.push('has');
        return true;
      }),
    });

    expect(detected).toBe(true);
    expect(calls).toEqual(['fetch']);
  });

  it('rejects wrong passphrases before native adoption or sync advancement', async () => {
    const adopt = vi.fn();
    await expect(completeRemoteVaultJoin({
      workspaceId: 'ws-123',
      passphrase: 'wrong',
      proofBlob: 'remote-blob',
      paramsBlob: '{"version":3}',
      challenge: 'challenge-1',
      deriveProof: vi.fn(async () => 'wrong-proof'),
      verify: vi.fn(async () => { throw new Error('invalid_passphrase'); }),
      adopt,
    })).rejects.toThrow('invalid_passphrase');

    expect(adopt).not.toHaveBeenCalled();
  });

  it('adopts supplied remote key params only after verification', async () => {
    const fetched = await (async () => {
      const result = { proofBlob: 'remote-proof', paramsBlob: '{"version":3}' };
      expect(await detectRemoteVaultJoin({
        fetchCloudKeyParams: vi.fn(async () => result),
        hasRemoteVaultKeyParams: vi.fn(),
      })).toBe(true);
      return result;
    })();
    const adopt = vi.fn(async () => ({ ok: true }));
    const result = await completeRemoteVaultJoin({
      workspaceId: 'ws-123',
      passphrase: 'correct',
     proofBlob: fetched.proofBlob,
     paramsBlob: fetched.paramsBlob,
    challenge: 'challenge-1',
    deriveProof: vi.fn(async (passphrase, workspaceId, proofBlob, challenge) => {
      expect(passphrase).toBe('correct');
      expect(workspaceId).toBe('ws-123');
       expect(proofBlob).toBe('remote-proof');
      expect(challenge).toBe('challenge-1');
      return 'proof';
    }),
    verify: vi.fn(async (workspaceId, proof, challenge) => {
      expect(workspaceId).toBe('ws-123');
      expect(proof).toBe('proof');
      expect(challenge).toBe('challenge-1');
      }),
      adopt,
    });

    expect(result).toEqual({ ok: true });
    expect(adopt).toHaveBeenCalledWith('correct', '{"version":3}');
  });

  it('adopts the active workspace key after an account-scope join and registers the meta room', async () => {
    const cloud = {
      workspaces: {
        value: [{ id: 'ws-active', vaultWrappedKeys: 'good-envelope' }],
      },
    };

    const ok = await adoptActiveWorkspaceKeysFromVault({
      cloud,
      activeId: 'ws-active',
    });

    expect(ok).toBe(true);
    expect(keyCtl.setCached).toHaveBeenCalledWith('ws-active', 'ab'.repeat(32));
    expect(keyCtl.ensure).toHaveBeenCalledWith('ws-active');
  });

  it('falls back to a workspace with a vault-wrapped key when the active id is local', async () => {
    const cloud = {
      workspaces: {
        value: [
          { id: 'local', vaultWrappedKeys: null },
          { id: 'ws-cloud', vaultWrappedKeys: 'good-envelope' },
        ],
      },
    };

    const ok = await adoptActiveWorkspaceKeysFromVault({
      cloud,
      activeId: 'default',
    });

    expect(ok).toBe(true);
    expect(keyCtl.setCached).toHaveBeenCalledWith('ws-cloud', 'ab'.repeat(32));
    expect(keyCtl.ensure).toHaveBeenCalledWith('ws-cloud');
  });

  it('is a no-op when no workspace has a vault-wrapped envelope', async () => {
    const cloud = {
      workspaces: {
        value: [{ id: 'ws-active', vaultWrappedKeys: null }],
      },
    };

    const ok = await adoptActiveWorkspaceKeysFromVault({
      cloud,
      activeId: 'ws-active',
    });

    expect(ok).toBe(false);
    expect(keyCtl.ensure).not.toHaveBeenCalled();
  });
});
