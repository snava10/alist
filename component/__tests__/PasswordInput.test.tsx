import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import PasswordInput from '../PasswordInput';

describe('PasswordInput', () => {
  it('hides the text by default and shows the eye-off icon', () => {
    render(
      <PasswordInput
        testID="password-input"
        value="secret"
        onChangeText={jest.fn()}
        placeholder="Password"
      />
    );
    expect(screen.getByTestId('password-input').props.secureTextEntry).toBe(true);
    expect(screen.getByTestId('eye-off-outline')).toBeTruthy();
    expect(screen.queryByTestId('eye-outline')).toBeNull();
  });

  it('shows the text and the eye icon after tapping the eye, and hides it again on a second tap', () => {
    render(
      <PasswordInput
        testID="password-input"
        value="secret"
        onChangeText={jest.fn()}
        placeholder="Password"
      />
    );
    fireEvent.press(screen.getByTestId('password-input-visibility-toggle'));
    expect(screen.getByTestId('password-input').props.secureTextEntry).toBe(false);
    expect(screen.getByTestId('eye-outline')).toBeTruthy();
    fireEvent.press(screen.getByTestId('password-input-visibility-toggle'));
    expect(screen.getByTestId('password-input').props.secureTextEntry).toBe(true);
    expect(screen.getByTestId('eye-off-outline')).toBeTruthy();
  });

  it('toggles each field independently', () => {
    const onFirstChange = jest.fn();
    render(
      <>
        <PasswordInput
          testID="first-password-input"
          value="first"
          onChangeText={onFirstChange}
          placeholder="First"
        />
        <PasswordInput
          testID="second-password-input"
          value="second"
          onChangeText={jest.fn()}
          placeholder="Second"
        />
      </>
    );
    fireEvent.press(screen.getByTestId('first-password-input-visibility-toggle'));
    expect(screen.getByTestId('first-password-input').props.secureTextEntry).toBe(false);
    expect(screen.getByTestId('second-password-input').props.secureTextEntry).toBe(true);
  });

  it('passes value, placeholder, and typed text through', () => {
    const onChangeText = jest.fn();
    render(
      <PasswordInput
        testID="password-input"
        value="typed"
        onChangeText={onChangeText}
        placeholder="Password"
      />
    );
    expect(screen.getByTestId('password-input').props.value).toBe('typed');
    expect(screen.getByPlaceholderText('Password')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('password-input'), 'new secret');
    expect(onChangeText).toHaveBeenCalledWith('new secret');
  });
});
