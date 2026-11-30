import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { KeyboardAvoidingView, Pressable, StyleSheet, Text } from 'react-native';
import BottomDrawer from '../BottomDrawer';

describe('BottomDrawer', () => {
  it('renders children in a bottom sheet with a drag handle when visible', () => {
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={jest.fn()}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    expect(screen.getByText('Drawer content')).toBeTruthy();
    expect(screen.getByTestId('test-drawer-handle')).toBeTruthy();
    expect(screen.getByTestId('test-drawer-sheet')).toBeTruthy();
  });

  it('styles the sheet with rounded top corners and a white background', () => {
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={jest.fn()}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    const sheetStyle = StyleSheet.flatten(screen.getByTestId('test-drawer-sheet').props.style);
    expect(sheetStyle.borderTopLeftRadius).toBe(24);
    expect(sheetStyle.borderTopRightRadius).toBe(24);
    expect(sheetStyle.backgroundColor).toBe('white');
    expect(sheetStyle.height).toBe('80%');
    const handleStyle = StyleSheet.flatten(screen.getByTestId('test-drawer-handle').props.style);
    expect(handleStyle.width).toBe(40);
    expect(handleStyle.height).toBe(5);
  });

  it('renders nothing when not visible', () => {
    render(
      <BottomDrawer testID="test-drawer" visible={false} onRequestClose={jest.fn()}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    expect(screen.queryByText('Drawer content')).toBeNull();
    expect(screen.queryByTestId('test-drawer-handle')).toBeNull();
  });

  it('passes the testID through to the modal and forwards hardware back to onRequestClose', () => {
    const onRequestClose = jest.fn();
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={onRequestClose}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    fireEvent(screen.getByTestId('test-drawer'), 'requestClose');
    expect(onRequestClose).toHaveBeenCalledTimes(1);
  });

  it('dismisses on backdrop tap using onBackdropPress when provided', () => {
    const onRequestClose = jest.fn();
    const onBackdropPress = jest.fn();
    render(
      <BottomDrawer
        testID="test-drawer"
        visible={true}
        onRequestClose={onRequestClose}
        onBackdropPress={onBackdropPress}
      >
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    fireEvent.press(screen.getByTestId('test-drawer-backdrop'));
    expect(onBackdropPress).toHaveBeenCalledTimes(1);
    expect(onRequestClose).not.toHaveBeenCalled();
  });

  it('falls back to onRequestClose for backdrop taps when no backdrop handler is given', () => {
    const onRequestClose = jest.fn();
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={onRequestClose}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    fireEvent.press(screen.getByTestId('test-drawer-backdrop'));
    expect(onRequestClose).toHaveBeenCalledTimes(1);
  });

  it('shrinks for the keyboard instead of pushing the sheet off screen', () => {
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={jest.fn()}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe('height');
  });

  it('scrolls sheet content with taps persisting so textboxes stay reachable under the keyboard', () => {
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={jest.fn()}>
        <Text>Drawer content</Text>
      </BottomDrawer>
    );
    const scrollView = screen.getByTestId('test-drawer-scroll');
    expect(scrollView.props.keyboardShouldPersistTaps).toBe('handled');
    expect(within(scrollView).getByText('Drawer content')).toBeTruthy();
    expect(within(scrollView).queryByTestId('test-drawer-handle')).toBeNull();
  });

  it('keeps sheet content pressable above the backdrop', () => {
    const onChildPress = jest.fn();
    render(
      <BottomDrawer testID="test-drawer" visible={true} onRequestClose={jest.fn()}>
        <Pressable testID="drawer-child-button" onPress={onChildPress}>
          <Text>Tap me</Text>
        </Pressable>
      </BottomDrawer>
    );
    fireEvent.press(screen.getByTestId('drawer-child-button'));
    expect(onChildPress).toHaveBeenCalledTimes(1);
  });
});
