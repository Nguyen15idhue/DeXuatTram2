import React from 'react';
import { createRoot } from 'react-dom/client';
import AuthContext from '../src/features/identity/AuthContext';
import HelpEditor from '../src/components/admin/HelpEditor';
import { Gallery, VideoBlock } from '../src/components/help/HelpMedia';
import { registerSessionCoordinator } from '../src/features/identity/sessions/sessionRequest';
import HelpHtml from '../src/components/help/HelpHtml';

export function mountHelpSessionHarness(article = null, html = '<p>Bài hướng dẫn</p><img alt="Ảnh nội dung" src="/api/files/8/image?token=old-secret" />') {
  registerSessionCoordinator({
    sessionForToken: token => token,
    refresh: async token => token,
    assertCurrent: () => {},
  });
  const target = document.createElement('div');
  target.id = 'help-session-test';
  document.body.appendChild(target);
  createRoot(target).render(
    <AuthContext.Provider value={{ token: 'test-access-token' }}>
      <VideoBlock token="test-access-token" videos={[{ type: 'file', file_id: 17, title: 'Video thử' }]} />
      <Gallery images={['/help/session-test.png']} title="Ảnh hướng dẫn" onZoom={() => {}} />
      <Gallery images={['/api/files/8/image?token=old-secret']} title="Ảnh API" onZoom={() => {}} />
      <Gallery images={['/api/files/8/image']} title="Ảnh API mới" onZoom={() => {}} />
      <Gallery images={['https://unverified.invalid/api/files/9/image?token=old-secret']} title="Ảnh không xác minh" onZoom={() => {}} />
      <Gallery images={['https://example.invalid/photo.png?token=old-secret']} title="Ảnh URL có token" onZoom={() => {}} />
      <HelpHtml html={html} />
      <HelpEditor article={article} categories={[]} allArticles={[]} onClose={() => {}} onSaved={() => {}} />
    </AuthContext.Provider>
  );
}
