import { describe, expect, it, vi } from 'vitest';
import { promptPublishAccountKeyCopy } from '../account-key-copy-prompt.js';

const copy = {
  primaryText: 'Publish from this device',
  content: 'stale',
  secondaryText: 'Dismiss',
};

function setup(publishImpl) {
  const dialog = { confirm: vi.fn(), alert: vi.fn() };
  const publish = vi.fn(publishImpl);
  const onSettled = vi.fn();
  promptPublishAccountKeyCopy({
    copy,
    translations: { app: {}, dialog: {} },
    dialog,
    publish,
    onSettled,
  });
  return { dialog, publish, onSettled };
}

describe('account vault-key copy prompt (C-44)', () => {
  it('asks for confirmation and publishes nothing until confirmed', () => {
    const { dialog, publish } = setup(async () => true);
    expect(dialog.confirm).toHaveBeenCalledTimes(1);
    expect(dialog.confirm.mock.calls[0][0]).toMatchObject({
      title: 'Publish from this device',
      okText: 'Publish',
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it('publishes on confirm, hides the banner and reports success', async () => {
    const { dialog, publish, onSettled } = setup(async () => true);
    const { onConfirm } = dialog.confirm.mock.calls[0][0];
    await expect(onConfirm()).resolves.toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(true);
    expect(dialog.alert.mock.calls[0][0].body).toBe(
      "This account now uses this device's vault key."
    );
  });

  it('reports an offline failure and says the copy was not published', async () => {
    const { dialog, onSettled } = setup(async () => false);
    await dialog.confirm.mock.calls[0][0].onConfirm();
    expect(onSettled).toHaveBeenCalledWith(false);
    expect(dialog.alert.mock.calls[0][0].body).toBe(
      'The key copy could not be published. Check that you are online.'
    );
  });

  it('treats a rejected publish as failure rather than hanging the prompt', async () => {
    const { dialog, onSettled } = setup(async () => {
      throw new Error('network down');
    });
    await dialog.confirm.mock.calls[0][0].onConfirm();
    expect(onSettled).toHaveBeenCalledWith(false);
    expect(dialog.alert).toHaveBeenCalledTimes(1);
  });

  it('only the confirming click publishes, even if the dialog calls twice', async () => {
    const { dialog, publish, onSettled } = setup(async () => true);
    await dialog.confirm.mock.calls[0][0].onConfirm();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });
});
