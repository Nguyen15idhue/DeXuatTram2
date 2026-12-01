const RELOAD_KEY = 'vite-preload-reload-at';
const RETRY_INTERVAL_MS = 60_000;

function showLoadError() {
  if (document.getElementById('preload-recovery-error')) return;
  const alert = document.createElement('div');
  alert.id = 'preload-recovery-error';
  alert.setAttribute('role', 'alert');
  Object.assign(alert.style, {
    position: 'fixed', inset: '0', zIndex: '2147483647', background: '#fff',
    color: '#222', display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', gap: '16px', padding: '24px', textAlign: 'center'
  });
  const message = document.createElement('p');
  message.textContent = 'Không thể tải trang sau khi cập nhật. Vui lòng kiểm tra kết nối và thử tải lại.';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Tải lại trang';
  Object.assign(button.style, { padding: '8px 16px', cursor: 'pointer' });
  button.addEventListener('click', () => window.location.reload());
  alert.append(message, button);
  document.body.appendChild(alert);
}

export function installPreloadRecovery() {
  window.addEventListener('vite:preloadError', (event) => {
    try {
      const now = Date.now();
      const previous = Number(window.sessionStorage.getItem(RELOAD_KEY));
      if (previous > 0 && now >= previous && now - previous < RETRY_INTERVAL_MS) {
        console.error('[preloadRecovery] Không thể tải trang sau khi thử tải lại:', event.payload);
        showLoadError();
        return;
      }
      window.sessionStorage.setItem(RELOAD_KEY, String(now));
    } catch (error) {
      console.error('[preloadRecovery] Không thể lưu trạng thái thử tải lại:', error);
      showLoadError();
      return;
    }
    console.warn('[preloadRecovery] Không thể tải file trang; đang tải lại để cập nhật.');
    event.preventDefault();
    window.location.reload();
  });
}
