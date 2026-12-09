import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SessionAuthProvider, useAuth } from '../src/features/identity/AuthContext';
import LoginPage from '../src/features/identity/pages/LoginPage';
import ProfilePage from '../src/features/identity/pages/ProfilePage';

function Content() {
  const { user, loading } = useAuth();
  if (loading) return <p>Đang tải...</p>;
  return user ? <ProfilePage /> : <LoginPage />;
}

export function mount() {
  const target = document.createElement('div');
  target.id = 'otp-trusted-test';
  document.body.appendChild(target);
  createRoot(target).render(<SessionAuthProvider><MemoryRouter><Content /></MemoryRouter></SessionAuthProvider>);
}
