import { invoke } from '@tauri-apps/api/core';
import { bufToBase64 } from '@/utils/crypto/codec.js';

const textEncoder = new TextEncoder();

const commandAliases = {
  'app:info': 'app_info',
  'app:directory': 'app_directory',
  'app:get-high-contrast': 'get_high_contrast',
  'app:set-high-contrast': 'set_high_contrast',
  'app:get-reduced-motion': 'get_reduced_motion',
  'app:set-reduced-motion': 'set_reduced_motion',
  'migration:status': 'migration_status',
  'migration:run': 'migration_run',
  'migration:probe-path': 'migration_probe_path',
  'migration:run-with-path': 'migration_run_with_path',
  'app:spellcheck': 'set_spellcheck',
  'app:set-zoom': 'set_zoom',
  'app:get-zoom': 'get_zoom',
  'app:change-menu-visibility': 'change_menu_visibility',
  'open-file-external': 'open_file_external',
  'fs:output-json': 'fs_output_json',
  'fs:read-json': 'fs_read_json',
  'fs:ensureDir': 'fs_ensure_dir',
  'fs:pathExists': 'fs_path_exists',
  'fs:readFile': 'fs_read_file',
  'fs:readData': 'fs_read_data',
  'fs:readFileBinary': 'fs_read_file_binary',
  'fs:writeFile': 'fs_write_file',
  'fs:appendFile': 'fs_append_file',
  'fs:copy': 'fs_copy',
  'import:bea': 'import_bea',
  'fs:isFile': 'fs_is_file',
  'fs:access': 'fs_access',
  'fs:downloadUrl': 'fs_download_url',
  'fs:readdir': 'fs_readdir',
  'fs:stat': 'fs_stat',
  'fs:fileIcon': 'fs_file_icon',
  'fs:unlink': 'fs_unlink',
  'fs:remove': 'fs_remove',
  'fs:mkdir': 'fs_mkdir',
  'storage:store': 'storage_get_store',
  'storage:replace': 'storage_replace',
  'storage:clear': 'storage_clear',
  'storage:get': 'storage_get',
  'storage:set': 'storage_set',
  'storage:delete': 'storage_delete',
  'storage:has': 'storage_has',
  'storage:reencryptLegacyRows': 'storage_reencrypt_legacy_rows',
  'storage:repairSettings': 'storage_repair_settings',
  'safeStorage:isEncryptionAvailable': 'safe_storage_is_available',
  'safeStorage:getBackendInfo': 'safe_storage_get_backend_info',
  'safeStorage:encryptString': 'safe_storage_encrypt',
  'safeStorage:decryptString': 'safe_storage_decrypt',
  'safeStorage:storeBlob': 'safe_storage_store_blob',
  'safeStorage:fetchBlob': 'safe_storage_fetch_blob',
  'safeStorage:clearBlob': 'safe_storage_clear_blob',
  'safeStorage:setDevicePassword': 'safe_storage_set_device_password',
  'assetCrypto:setAppPassphrase': 'asset_crypto_set_passphrase',
  'assetCrypto:clearAppPassphrase': 'asset_crypto_clear_passphrase',
  'assetCrypto:migrateDir': 'asset_crypto_migrate_dir',
  'crypto:clearDecryptedCaches': 'encryption_clear_decrypted_caches',
  'encryption:getState': 'encryption_get_state',
  'encryption:submitPassword': 'encryption_submit_password',
  'encryption:changePassphrase': 'encryption_change_passphrase',
  'encryption:enable': 'encryption_enable',
  'encryption:unlock': 'encryption_unlock',
  'encryption:lock': 'encryption_lock',
  'encryption:encryptNotePayload': 'encryption_encrypt_note_payload',
  'encryption:decryptNotePayload': 'encryption_decrypt_note_payload',
  'sync:encryptPayload': 'sync_encrypt_payload',
  'sync:decryptPayload': 'sync_decrypt_payload',
  'sync:keyReady': 'sync_key_ready',
  'sync:parentFolderGet': 'sync_parent_folder_get',
  'sync:parentFolderSet': 'sync_parent_folder_set',
  'sync:start': 'sync_start',
  'sync:stop': 'sync_stop',
  'sync:kick': 'sync_kick',
  'sync:kick-dirty': 'sync_kick_dirty',
  'sync:registerSharedKey': 'sync_register_shared_key',
  'sync:registerSharedKeys': 'sync_register_shared_keys',
  'sync:expectSharedNote': 'sync_expect_shared_note',
  'sync:expectedSharedNotes': 'sync_expected_shared_notes',
  'sync:clearSharedKeys': 'sync_clear_shared_keys',
  'sync:cloud-note': 'sync_cloud_note',
  'sync:registerSharedNoteLocation': 'sync_register_shared_note_location',
  'encryption:reconcileKeyParams': 'encryption_reconcile_key_params',
  'encryption:adoptKeyParams': 'encryption_adopt_key_params',
  'encryption:hasRemoteKeyParams': 'encryption_has_remote_key_params',
  'encryption:localKeyParamsJson': 'encryption_local_key_params_json',
  'encryption:remoteParamsDiffer': 'encryption_remote_params_differ',
  'encryption:rotateKey': 'encryption_rotate_key',
  'encryption:generateRecoveryCode': 'encryption_generate_recovery_code',
  'encryption:revokeRecoveryCode': 'encryption_revoke_recovery_code',
  'encryption:recoverWithCode': 'encryption_recover_with_code',

  'assetCrypto:decryptAssetStream': 'encryption_decrypt_asset_stream',
  'assetCrypto:encryptAssetStream': 'encryption_encrypt_asset_stream',
  'crypto:cacheDecryptedNote': 'encryption_cache_decrypted_note',
  'crypto:getCachedDecryptedNote': 'encryption_get_cached_decrypted_note',
  'crypto:decryptLegacyNote': 'decrypt_legacy_cryptojs_note',
  'crypto:deriveArgon2Key': 'derive_argon2_key',
  'vault:deriveProof': 'vault_derive_proof',
  'vault_key_persist_failed_at': 'vault_key_persist_failed_at',
  'vault_key_persist_mark_failed': 'vault_key_persist_mark_failed',
  'clear_vault_key_persist_failed': 'clear_vault_key_persist_failed',
  'passwd:hash': 'passwd_hash',
  'passwd:compare': 'passwd_compare',
  'passwd:recordFailure': 'passwd_record_failure',
  'passwd:resetFailures': 'passwd_reset_failures',
  'dialog:open': 'dialog_open',
  'dialog:message': 'dialog_message',
  'dialog:save': 'dialog_save',
  'get-system-fonts': 'get_system_fonts',
  'check-for-updates': 'check_for_updates',
  'download-update': 'download_update',
  'install-update': 'install_update',
  'toggle-auto-update': 'toggle_auto_update',
  'get-auto-update-status': 'get_auto_update_status',
  'is-update-downloading': 'is_update_downloading',
  'get-update-info': 'get_update_info',
  'app-ready': 'app_ready',
  'helper:relaunch': 'helper_relaunch',
  'helper:get-path': 'helper_get_path',
  'helper:is-dark-theme': 'helper_is_dark_theme',
  'import:evernote': 'import_evernote',
  'import:apple-notes': 'import_apple_notes',
  'show-edit-context-menu': 'show_edit_context_menu',
  'backup:export': 'backup_export',
  'backup:import': 'backup_import',
  'spotsearch:enableIndexing': 'enable_indexing',
  'spotsearch:indexItems': 'index_items',
  'spotsearch:deleteItems': 'delete_items',
  'spotsearch:deleteDomain': 'delete_domain',
  'app-icon:isSupported': 'is_supported',
  'app-icon:getName': 'get_name',
  'app-icon:change': 'change',
  'app-icon:reset': 'reset',
  'pdf:render': 'render_pdf',
  'yjs:append': 'yjs_append',
  'yjs:appendBatch': 'yjs_append_batch',
  'yjs:getUpdates': 'yjs_get_updates',
  'yjs:getStateVector': 'yjs_get_state_vector',
  'yjs:contentVersion': 'yjs_content_version',
  'yjs:getSnapshot': 'yjs_get_snapshot',
  'yjs:getSnapshots': 'yjs_get_snapshots',
  'yjs:compact': 'yjs_compact',
  'yjs:compactBatch': 'yjs_compact_batch',
  'yjs:delete': 'yjs_delete',
  'activity:append': 'activity_append',
  'activity:list': 'activity_list',
  'activity:clear': 'activity_clear',
  'workspace:list': 'workspace_list',
  'workspace:getActive': 'workspace_get_active',
  'workspace:create': 'workspace_create',
  'workspace:registerCloud': 'workspace_register_cloud',
  'workspace:adoptCloud': 'workspace_adopt_cloud',
  'workspace:compare': 'workspace_compare',
  'workspace:readSnapshots': 'workspace_read_snapshots',
  'workspace:switch': 'workspace_switch',
  'workspace:rename': 'workspace_rename',
  'workspace:detach': 'workspace_detach',
  'workspace:delete': 'workspace_delete',
  'workspace:archive': 'workspace_archive',
  'workspace:archivedList': 'workspace_archived_list',
  'workspace:restore': 'workspace_restore',
  'workspace:notesCopied': 'workspace_notes_copied',
  'workspace:markNotesCopied': 'workspace_mark_notes_copied',
  'workspace:notesMerged': 'workspace_notes_merged',
  'workspace:deletedNoteIds': 'workspace_deleted_note_ids',
  'workspace:markNotesMerged': 'workspace_mark_notes_merged',
  'fetch_page_html': 'fetch_page_html',
  'get_pending_shares': 'get_pending_shares',
  'clear_pending_shares': 'clear_pending_shares',
  'sync_folders_to_extension': 'sync_folders_to_extension',
  'sync_workspaces_to_extension': 'sync_workspaces_to_extension',
  'sync_notes_to_extension': 'sync_notes_to_extension',
  'read_shared_file': 'read_shared_file',
};

type Channel = keyof typeof commandAliases;

type Payload = Record<string, unknown> | undefined;

function withKeyVariants(
  key: string,
  value: unknown
): Record<string, unknown> {
  if (key.includes('_')) {
    const camel = key.replace(/_([a-z])/g, (_, char) => char.toUpperCase());
    return { [key]: value, [camel]: value };
  }

  const snake = key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
  return { [key]: value, [snake]: value };
}

function normalizeBinaryData(data: unknown): string {
  // Binary crosses JSON IPC as base64, Rust decodes. ~3x smaller than JSON number array, cuts IPC cost.
  if (data == null) return '';
  if (typeof data === 'string') {
    // Plain-text callers (e.g. writing markdown) must be utf-8 encoded before
    // base64; binary callers pass Uint8Array / ArrayBuffer.
    return bufToBase64(textEncoder.encode(data));
  }
  if (data instanceof ArrayBuffer) return bufToBase64(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return bufToBase64(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    );
  }
  if (Array.isArray(data)) return bufToBase64(new Uint8Array(data));
  return bufToBase64(textEncoder.encode(String(data)));
}

// Yjs payloads are binary, never text. String here is already base64, must pass untouched: double encode otherwise.
function normalizeYjsBinary(data: unknown): string {
  if (typeof data === 'string') return data;
  return normalizeBinaryData(data);
}

function normalizePayload(channel: Channel, payload: Payload): Record<string, unknown> {
  switch (channel) {
    case 'app:spellcheck':
      return withKeyVariants('enabled', payload);
    case 'open-file-external':
      return withKeyVariants('src', payload);
    case 'app:set-zoom':
      return withKeyVariants('level', payload);
    case 'app:change-menu-visibility':
      return withKeyVariants('visible', payload);
    case 'fs:read-json':
    case 'fs:ensureDir':
    case 'fs:pathExists':
    case 'fs:readFile':
    case 'fs:readdir':
    case 'fs:stat':
    case 'fs:fileIcon':
    case 'fs:unlink':
    case 'fs:readData':
    case 'fs:readFileBinary':
    case 'fs:remove':
      return {
        ...withKeyVariants('path', payload?.path ?? payload),
        ...(payload?.skipDecryption != null
          ? withKeyVariants('skipDecryption', payload.skipDecryption)
          : {}),
        ...(payload?.size != null
          ? withKeyVariants('size', payload.size)
          : {}),
      };
    case 'fs:isFile':
    case 'fs:access':
      return withKeyVariants('path', payload);
    case 'fs:copy':
      return {
        ...withKeyVariants('path', payload?.path),
        ...withKeyVariants('dest', payload?.dest),
      };
    case 'fs:mkdir':
      return {
        ...withKeyVariants('path', payload?.path),
        ...(payload?.mode != null ? withKeyVariants('mode', payload.mode) : {}),
      };
    case 'fs:writeFile':
      return {
        ...payload,
        ...withKeyVariants('path', payload?.path),
        ...withKeyVariants('data', normalizeBinaryData(payload?.data)),
        ...withKeyVariants('mode', payload?.mode),
      };
    case 'fs:appendFile':
      return {
        ...payload,
        ...withKeyVariants('path', payload?.path),
        ...withKeyVariants('data', normalizeBinaryData(payload?.data)),
      };
    case 'storage:store':
    case 'storage:clear':
      return withKeyVariants('name', payload);
    case 'storage:get':
      return {
        ...payload,
        ...withKeyVariants('name', payload?.name),
        ...withKeyVariants('key', payload?.key),
        ...withKeyVariants('def', payload?.def ?? null),
      };
    case 'storage:replace':
      return {
        ...withKeyVariants('name', payload?.name),
        data: payload?.data ?? {},
      };
    case 'storage:set':
      return {
        ...payload,
        ...withKeyVariants('name', payload?.name),
        ...withKeyVariants('key', payload?.key),
        ...withKeyVariants('value', payload?.value),
      };
    case 'storage:delete':
    case 'storage:has':
      return {
        ...payload,
        ...withKeyVariants('name', payload?.name),
        ...withKeyVariants('key', payload?.key),
      };
    case 'safeStorage:getBackendInfo':
      return {};
    case 'safeStorage:encryptString':
      return withKeyVariants('plain_text', payload);
    case 'safeStorage:setDevicePassword':
      return withKeyVariants('password', payload);
    case 'safeStorage:decryptString':
      return withKeyVariants('encrypted_base64', payload);
    case 'safeStorage:fetchBlob':
    case 'safeStorage:clearBlob':
      return withKeyVariants('key', payload);
    case 'assetCrypto:setAppPassphrase':
      return withKeyVariants('passphrase', payload);
    case 'assetCrypto:migrateDir':
      return {};
    case 'encryption:getState':
      return {};
    case 'encryption:submitPassword':
      return {
        ...withKeyVariants('password', payload?.password),
        ...(payload?.createIfMissing != null
          ? withKeyVariants('create_if_missing', payload.createIfMissing)
          : {}),
      };
    case 'encryption:changePassphrase':
      return {
        ...withKeyVariants('current_password', payload?.currentPassword),
        ...withKeyVariants('new_password', payload?.newPassword),
      };
    case 'encryption:enable':
      return withKeyVariants('password', payload);
    case 'encryption:unlock':
      return withKeyVariants('password', payload?.password);
    case 'encryption:lock':
      return {};
    case 'encryption:rotateKey':
    case 'encryption:generateRecoveryCode':
    case 'encryption:revokeRecoveryCode':
      return {};
    case 'encryption:recoverWithCode':
      return withKeyVariants('code', payload?.code);
    case 'crypto:cacheDecryptedNote':
      return {
        ...withKeyVariants('note_id', payload?.noteId),
        content: payload?.content,
      };
    case 'crypto:decryptLegacyNote':
      return {
        ...withKeyVariants(
          'ciphertext_b64',
          payload?.ciphertextB64 ?? payload?.ciphertext_b64 ?? payload
        ),
        ...withKeyVariants('password', payload?.password),
      };
    case 'encryption:encryptNotePayload':
      return withKeyVariants('plain_bytes', payload);
    case 'encryption:decryptNotePayload':
      return withKeyVariants('payload', payload);
    case 'sync:encryptPayload':
      return {
        ...withKeyVariants('meta', payload?.meta),
        ...withKeyVariants('data', payload?.data),
        ...withKeyVariants('aad', payload?.aad),
      };
    case 'sync:decryptPayload':
      return {
        ...withKeyVariants('enc', payload?.enc),
        ...withKeyVariants('aad', payload?.aad),
      };
    case 'sync:keyReady':
    case 'sync:stop':
    case 'sync:clearSharedKeys':
      return {};
    case 'sync:registerSharedKey':
      return {
        ...withKeyVariants('note_id', payload?.noteId ?? payload?.note_id),
        ...withKeyVariants('key_hex', payload?.keyHex ?? payload?.key_hex),
        ...withKeyVariants('previous_keys', payload?.previousKeys ?? payload?.previous_keys),
      };
    case 'sync:registerSharedKeys': {
      const entries = Array.isArray(payload?.entries) ? payload.entries : [];
      return {
        entries: entries.map((entry) => ({
          ...withKeyVariants('note_id', entry?.noteId ?? entry?.note_id),
          ...withKeyVariants('key_hex', entry?.keyHex ?? entry?.key_hex),
        })),
      };
    }
    case 'sync:expectSharedNote':
      return {
        ...withKeyVariants('note_id', payload?.noteId ?? payload?.note_id),
        ...withKeyVariants('expected', payload?.expected),
      };
    case 'sync:registerSharedNoteLocation':
      return {
        ...withKeyVariants('note_id', payload?.noteId ?? payload?.note_id),
        ...withKeyVariants('workspace_id', payload?.workspaceId ?? payload?.workspace_id),
      };
    case 'sync:cloud-note':
      return {
        ...withKeyVariants('note_id', payload?.noteId ?? payload?.note_id),
        ...withKeyVariants('workspace_id', payload?.workspaceId ?? payload?.workspace_id),
        ...withKeyVariants('server_url', payload?.serverUrl ?? payload?.server_url),
        ...withKeyVariants('token', payload?.token),
      };
    case 'sync:start':
    case 'sync:kick':
    case 'sync:kick-dirty':
      return {
        ...withKeyVariants('workspace_id', payload?.workspaceId ?? payload?.workspace_id),
        ...withKeyVariants('server_url', payload?.serverUrl ?? payload?.server_url),
        ...withKeyVariants('token', payload?.token),
        ...withKeyVariants('folder_id', payload?.folderId ?? payload?.folder_id),
        ...withKeyVariants('transport', payload?.transport),
        ...withKeyVariants('device_label', payload?.deviceLabel ?? payload?.device_label),
      };
    case 'encryption:reconcileKeyParams':
      return withKeyVariants('passphrase', payload?.passphrase);
    case 'encryption:localKeyParamsJson':
      return {};
    case 'encryption:remoteParamsDiffer':
      return withKeyVariants('paramsJson', payload?.paramsJson);
    case 'encryption:adoptKeyParams':
      return {
        ...withKeyVariants('passphrase', payload?.passphrase),
        ...(payload?.keyParams != null ? withKeyVariants('keyParams', payload.keyParams) : {}),
      };
    case 'vault:deriveProof':
      return {
        ...withKeyVariants('passphrase', payload?.passphrase),
        ...withKeyVariants('workspace_id', payload?.workspaceId ?? payload?.workspace_id),
        ...withKeyVariants('key_params_blob', payload?.keyParamsBlob ?? payload?.key_params_blob),
      };
    case 'passwd:hash':
      return withKeyVariants('password', payload);
    case 'dialog:open':
    case 'dialog:message':
    case 'dialog:save':
      return { props: payload };
    case 'migration:probe-path':
    case 'migration:run-with-path':
      return withKeyVariants('path', payload);
    case 'toggle-auto-update':
      return withKeyVariants('enabled', payload);
    case 'helper:get-path':
      return withKeyVariants('name', payload);
    case 'show-edit-context-menu':
      return payload ?? {};
    case 'yjs:append':
      return {
        ...withKeyVariants('noteId', payload?.noteId),
        ...withKeyVariants('update', normalizeYjsBinary(payload?.update)),
        ...withKeyVariants('device', payload?.device ?? ''),
      };
    case 'yjs:appendBatch':
      return {
        ...withKeyVariants('noteIds', payload?.noteIds),
        updates: Array.isArray(payload?.updates) ? payload.updates.map((u: unknown) => normalizeYjsBinary(u)) : [],
        ...withKeyVariants('devices', payload?.devices ?? []),
      };
    case 'yjs:getUpdates':
      return withKeyVariants('noteId', payload);
    case 'yjs:getStateVector':
      return withKeyVariants('noteId', payload?.noteId ?? payload);
    case 'yjs:getSnapshot':
      return withKeyVariants('noteId', payload);
    case 'yjs:getSnapshots':
      return withKeyVariants('noteIds', payload);
    case 'yjs:compact':
      return {
        ...withKeyVariants('noteId', payload?.noteId),
        ...withKeyVariants('snapshot', normalizeYjsBinary(payload?.snapshot)),
      };
    case 'yjs:compactBatch':
      return withKeyVariants('noteId', payload);
    case 'yjs:delete':
      return withKeyVariants('noteId', payload);
    case 'workspace:list':
      return {};
    case 'workspace:getActive':
      return {};
    case 'workspace:create':
      return {
        name: payload?.name ?? payload,
        copySettings: payload?.copySettings ?? false,
      };
    case 'workspace:registerCloud':
      return {
        ...withKeyVariants('id', payload?.id),
        ...withKeyVariants('name', payload?.name),
        ...withKeyVariants('org_id', payload?.orgId ?? payload?.org_id),
        ...withKeyVariants('owner_id', payload?.ownerId ?? payload?.owner_id),
        ...withKeyVariants(
          'workspace_type',
          payload?.workspaceType ?? payload?.workspace_type
        ),
        ...withKeyVariants('created_at', payload?.createdAt ?? payload?.created_at),
      };
    case 'workspace:switch':
      return withKeyVariants('id', payload?.id ?? payload);
    case 'workspace:rename':
      return {
        ...withKeyVariants('id', payload?.id),
        ...withKeyVariants('name', payload?.name),
      };
    case 'workspace:delete':
      return withKeyVariants('id', payload?.id ?? payload);
    case 'workspace:detach':
      return withKeyVariants('id', payload?.id ?? payload);
    case 'workspace:archivedList':
      return {};
    case 'workspace:adoptCloud':
      return {
        id: payload?.id,
        targetId: payload?.targetId,
        target_id: payload?.targetId,
        orgId: payload?.orgId ?? null,
        org_id: payload?.orgId ?? null,
        ownerId: payload?.ownerId ?? null,
        owner_id: payload?.ownerId ?? null,
        name: payload?.name ?? null,
      };
    case 'workspace:compare':
      return {
        localId: payload?.localId,
        local_id: payload?.localId,
        cloudId: payload?.cloudId,
        cloud_id: payload?.cloudId,
      };
    case 'workspace:readSnapshots':
      // The Rust command takes `note_ids`; the JS callers pass camelCase.
      return {
        id: payload?.id,
        noteIds: payload?.noteIds ?? [],
        note_ids: payload?.noteIds ?? [],
      };
    case 'workspace:archive':
    case 'workspace:restore':
    case 'workspace:notesCopied':
    case 'workspace:markNotesCopied':
    case 'workspace:notesMerged':
    case 'workspace:markNotesMerged':
      return withKeyVariants('id', payload?.id ?? payload);
    default:
      return payload ?? {};
  }
}

function mapCommand(channel: Channel): string {
  return commandAliases[channel] || channel.replace(/[:-]/g, '_');
}

export async function invokeCommand<T = unknown>(
  channel: Channel,
  payload?: Record<string, unknown>
): Promise<T> {
  return invoke<T>(mapCommand(channel), normalizePayload(channel, payload));
}
