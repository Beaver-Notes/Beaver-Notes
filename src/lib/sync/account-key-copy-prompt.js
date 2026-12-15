/**
 * Confirm-and-publish prompt for a stale account-scope vault-key copy (C-44).
 * The device that changed the key is the only safe source, so publishing is
 * never silent: the user confirms, then sees whether the copy was refreshed.
 */
export function promptPublishAccountKeyCopy({
  copy,
  translations,
  dialog,
  publish,
  onSettled,
}) {
  const app = translations?.app || {};
  const t = translations || {};
  dialog.confirm({
    title: copy.primaryText,
    body:
      app.publishKeyCopyBody ||
      "Your other devices will be told to use this device's vault key. Publish it now?",
    okText: app.publish || 'Publish',
    cancelText: t.dialog?.cancel || 'Cancel',
    onConfirm: async () => {
      let published = false;
      try {
        published = (await publish()) !== false;
      } catch {
        published = false;
      }
      onSettled?.(published);
      dialog.alert({
        title: copy.primaryText,
        body: published
          ? app.publishKeyCopyDone ||
            "This account now uses this device's vault key."
          : app.publishKeyCopyFailed ||
            'The key copy could not be published. Check that you are online.',
        okText: t.dialog?.close || 'Close',
      });
      return published;
    },
  });
}
