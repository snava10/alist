jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn().mockResolvedValue(undefined),
  getStringAsync: jest.fn().mockResolvedValue(''),
}));

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import RecoveryKeyDisplay, { RECOVERY_KEY_CLIPBOARD_CLEAR_MS } from '../RecoveryKeyDisplay';

const DISPLAY_KEY = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH-JJJJ-KKKK-MMMM-NNNN-PPPP';

function renderDisplay(onDone: jest.Mock = jest.fn()) {
  render(
    <RecoveryKeyDisplay
      displayKey={DISPLAY_KEY}
      heading="Save your recovery key"
      description="Save it before continuing."
      onDone={onDone}
    />
  );
  return onDone;
}

describe('RecoveryKeyDisplay', () => {
  let scheduled: Array<{ run: () => void; ms: number }> = [];
  let setTimeoutSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    scheduled = [];
    setTimeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms?: number
    ) => {
      scheduled.push({ run: fn, ms: ms ?? 0 });
      return 0 as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
  });

  afterEach(() => {
    setTimeoutSpy.mockRestore();
  });

  it('lets the button dismiss without any typing', () => {
    const onDone = renderDisplay();
    expect(screen.getByTestId('recovery-key-acknowledge-button').props.disabled).toBeFalsy();
    expect(screen.queryAllByTestId('recovery-key-confirm-input')).toHaveLength(0);
    fireEvent.press(screen.getByTestId('recovery-key-acknowledge-button'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('copies the recovery key when the key is tapped', async () => {
    renderDisplay();
    await act(async () => {
      fireEvent.press(screen.getByTestId('recovery-key-copy-button'));
    });
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(DISPLAY_KEY);
    await waitFor(() => {
      expect(screen.getByTestId('recovery-key-copied-message')).toBeTruthy();
    });
  });

  it('clears the clipboard after 30 seconds when it still holds the key', async () => {
    (Clipboard.getStringAsync as jest.Mock).mockResolvedValue(DISPLAY_KEY);
    renderDisplay();
    await act(async () => {
      fireEvent.press(screen.getByTestId('recovery-key-copy-button'));
    });
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.ms).toBe(RECOVERY_KEY_CLIPBOARD_CLEAR_MS);
    await act(async () => {
      scheduled[0]?.run();
    });
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(2);
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('');
  });

  it('does not clear the clipboard when the user copied something else meanwhile', async () => {
    (Clipboard.getStringAsync as jest.Mock).mockResolvedValue('something else');
    renderDisplay();
    await act(async () => {
      fireEvent.press(screen.getByTestId('recovery-key-copy-button'));
    });
    await act(async () => {
      scheduled[0]?.run();
    });
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(1);
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(DISPLAY_KEY);
  });
});
