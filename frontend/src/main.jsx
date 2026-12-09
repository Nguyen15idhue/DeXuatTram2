import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { installPreloadRecovery } from './utils/preloadRecovery'

if (import.meta.env.PROD) installPreloadRecovery()

// App chỉ dùng theme sáng của daisyUI. Ghim `data-theme="light"` để trình duyệt
// không tự đổi sang theme tối khi hệ điều hành (máy tính/điện thoại) đang bật
// chế độ sáng tối — daisyUI v5 dùng `@media (prefers-color-scheme: dark)` cho
// `:root:not([data-theme])`, nên chỉ cần có `data-theme` là nền không bị đảo.
document.documentElement.setAttribute('data-theme', 'light')

const localSessionTest = import.meta.env.VITE_LOCAL_SESSION_TEST === 'true'
const regularSession = import.meta.env.VITE_AUTH_SESSION_ENABLED === 'true'
let sessionNotice = ''
if (regularSession) {
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  if (localSessionTest || import.meta.env.VITE_API_URL !== '/api' ||
      (window.location.protocol !== 'https:' && !(loopback && window.location.protocol === 'http:'))) {
    sessionNotice = 'Phiên đăng nhập yêu cầu HTTPS (hoặc HTTP local) và API /api trên cùng website.'
  } else if (!window.isSecureContext || !navigator.locks?.request) {
    sessionNotice = 'Trình duyệt không hỗ trợ Web Locks; vui lòng cập nhật Chrome, Edge hoặc Firefox.'
  }
} else if (localSessionTest) {
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  if (!import.meta.env.DEV || !loopback || window.location.protocol !== 'http:' || import.meta.env.VITE_API_URL !== '/api') {
    sessionNotice = 'Chế độ phiên thử nghiệm chỉ được dùng tại địa chỉ local với API /api.'
  } else if (!window.isSecureContext || !navigator.locks?.request) {
    sessionNotice = 'Trình duyệt không hỗ trợ Web Locks trong ngữ cảnh an toàn; không thể thử phiên mới.'
  } else if (import.meta.env.VITE_LOCAL_SESSION_MANUAL !== 'true') {
    sessionNotice = 'Chế độ phiên mới chưa hoàn tất kết nối frontend. Ứng dụng tạm khóa để tránh dùng phiên cũ.'
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {sessionNotice ? <main role="alert" className="p-6">{sessionNotice}</main> : (
      <>
        {localSessionTest && <div role="status" className="fixed bottom-0 left-0 z-[9999] bg-amber-200 px-2 py-1 text-xs text-black">Bản thử local — chỉ dùng dữ liệu giả</div>}
        <App />
      </>
    )}
  </React.StrictMode>,
)
