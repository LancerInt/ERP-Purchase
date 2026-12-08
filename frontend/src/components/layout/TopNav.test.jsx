/**
 * The Top Nav layout shows the notifications bell on every page — same as the
 * Sidebar pins it at the top of its rail — with the unread count as a badge,
 * and it opens /notifications.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import authReducer from '../../store/slices/authSlice.js';
import notificationReducer from '../../store/slices/notificationSlice.js';
import offlineReducer from '../../store/slices/offlineSlice.js';
import TopNav from './TopNav.jsx';

vi.mock('../../hooks/usePermissions.js', () => ({
  default: () => ({
    isAdmin: true, isSuperuser: true, role: 'Warehouse Manager', isLoading: false, error: false,
    permissions: [], staff: null, canView: () => true,
  }),
  clearPermissionsCache: () => {},
  PERMISSION_FIELDS: [],
}));

function Probe() {
  return <div data-testid="path">{useLocation().pathname}</div>;
}

function renderNav(unreadCount) {
  const store = configureStore({
    reducer: { auth: authReducer, notifications: notificationReducer, offline: offlineReducer },
    preloadedState: { notifications: { items: [], unreadCount, isLoading: false, error: null } },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/purchase/requests']}>
        <TopNav />
        <Routes><Route path="*" element={<Probe />} /></Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('TopNav notifications bell', () => {
  it('shows the bell with the unread count and opens /notifications', () => {
    renderNav(3);
    const bell = screen.getByRole('button', { name: 'Notifications, 3 unread' });
    expect(bell).toHaveTextContent('3');
    fireEvent.click(bell);
    expect(screen.getByTestId('path')).toHaveTextContent('/notifications');
  });

  it('shows a plain bell with no badge when nothing is unread', () => {
    renderNav(0);
    const bell = screen.getByRole('button', { name: 'Notifications' });
    expect(bell).toHaveTextContent('');
  });
});
