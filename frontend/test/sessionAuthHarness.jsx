import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SessionAuthProvider, useAuth } from '../src/features/identity/AuthContext';
import LoginPage from '../src/features/identity/pages/LoginPage';
import RegisterPage from '../src/features/identity/pages/RegisterPage';
import { api } from '../src/services/api';
import { useState } from 'react';
import AuthenticatedImage from '../src/components/common/AuthenticatedImage';
import PdfPageViewer from '../src/components/common/PdfPageViewer';
import FileListPopup from '../src/components/dynamic/FileListPopup';

function Probe() {
  const { user, token, loading, logout } = useAuth();
  const [result, setResult] = useState('');
  const [showImage, setShowImage] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const [zipFiles, setZipFiles] = useState(null);
  const openFiles = async () => {
    try {
      const responses = await Promise.all([1, 2].map(id => api.getWithAuth(`/files/${id}`, token)));
      setZipFiles(responses.map(response => response.data));
    } catch (error) {
      setResult(error.message);
    }
  };
  const loadProtected = async () => {
    try {
      const response = await api.getWithAuth('/test/protected', token);
      setResult(response.data?.value || response.message || '');
    } catch (error) {
      setResult(error.message);
    }
  };
  const upload = async () => {
    try {
      const body = new FormData();
      body.append('file', new Blob(['fixture'], { type: 'text/plain' }), 'fixture.txt');
      const response = await api.uploadWithAuth('/test/upload', body, token);
      setResult(response.data?.value || response.message || '');
    } catch (error) {
      setResult(error.message);
    }
  };
  return (
    <div>
      <output data-testid="session-user">{loading ? 'loading' : user?.full_name || 'signed out'}</output>
      <output data-testid="session-request">{result}</output>
      {user && <button type="button">Thao tác thử</button>}
      {user && <button type="button" onClick={loadProtected}>Tải dữ liệu thử</button>}
      {user && <button type="button" onClick={upload}>Upload thử</button>}
      {user && <button type="button" onClick={() => setShowImage(true)}>Xem ảnh thử</button>}
      {user && <button type="button" onClick={() => setShowPdf(true)}>Xem PDF thử</button>}
      {user && <button type="button" onClick={openFiles}>Tải bộ tệp thử</button>}
      {user && showImage && <AuthenticatedImage src="/api/files/1/image" alt="Ảnh thử" />}
      {user && showPdf && <div style={{ height: 600 }}><PdfPageViewer fileId={2} token={token} /></div>}
      {user && zipFiles && <FileListPopup files={zipFiles} onClose={() => setZipFiles(null)} />}
      {user && <button type="button" onClick={logout}>Đăng xuất thử</button>}
    </div>
  );
}

export function mountSessionAuthHarness(page = 'login') {
  const target = document.createElement('div');
  target.id = 'session-test';
  document.body.appendChild(target);
  createRoot(target).render(
    <React.StrictMode>
      <SessionAuthProvider>
        <MemoryRouter>{page === 'register' ? <RegisterPage /> : <LoginPage />}<Probe /></MemoryRouter>
      </SessionAuthProvider>
    </React.StrictMode>
  );
}
