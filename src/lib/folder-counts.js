export function countNotesInFolderTree(folderId, folderStore, noteStore) {
  if (!folderId) return 0;
  const counts = noteStore.notesCountByFolder;
  const descendants = folderStore.getDescendants(folderId) || [];
  return [folderId, ...descendants.map((folder) => folder.id)]
    .reduce((total, id) => total + (counts.get(id) || 0), 0);
}
