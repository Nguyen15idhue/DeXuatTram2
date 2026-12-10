import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ErrorMessage from '../../../components/ErrorMessage';
import { createRecoveryCoordinator, recoveryAvailable, RECOVERY_STORAGE_KEY } from '../../../features/identity/password-recovery/recoveryCoordinator';
import useAuthRetry from '../../../features/identity/authentication/useAuthRetry';

const requestMessage = 'Yêu cầu đã được ghi nhận. Nếu thông tin khớp tài khoản đủ điều kiện, mã khôi phục sẽ được gửi tới email đã đăng ký. Hãy kiểm tra cả thư rác. Nếu chưa nhận được, bạn có thể gửi lại sau thời gian chờ hoặc liên hệ SUPER_ADMIN.';

export default function ForgotPasswordPage() {
  const [setup] = useState(() => {
    try {
      return { coordinator: createRecoveryCoordinator({
        storage: window.localStorage, locks: navigator.locks, fetch: window.fetch.bind(window),
        newRevision: () => crypto.randomUUID(),
      }) };
    } catch (cause) { return { error: cause.message || 'Không thể khởi tạo khôi phục an toàn.' }; }
  });
  const coordinator = setup.coordinator;
  const [state, setState] = useState(null);
  const [enabled, setEnabled] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [attempt, setAttempt] = useState(0);
  const [invalidRaw, setInvalidRaw] = useState(null);
  const [reconcileError, setReconcileError] = useState(false);
  const retry = useAuthRetry();

  useEffect(() => {
    if (!coordinator) { setError(setup.error); setBusy(false); return undefined; }
    let active = true;
    const unsubscribe = coordinator.subscribe(next => { if (active) { setInvalidRaw(null); setState(next); } });
    const onStorage = event => {
      if (event.key === RECOVERY_STORAGE_KEY || event.key === null) {
        try { coordinator.storageChanged(); } catch {
          if (active) { setInvalidRaw(coordinator.getRawState()); setError('Không đọc được trạng thái khôi phục.'); }
        }
      }
    };
    window.addEventListener('storage', onStorage);
    (async () => {
      setBusy(true);
      setError('');
      setEnabled(null);
      setReconcileError(false);
      let available = false;
      try {
        if (retry.seconds('recovery-state') > 0) {
          setError('Không thể kiểm tra trạng thái khôi phục ngay lúc này.');
          if (active) setBusy(false);
          return;
        }
        available = await recoveryAvailable(window.fetch.bind(window));
        if (!active) return;
        setEnabled(available);
        if (available) {
          setState(coordinator.getState());
          setInvalidRaw(null);
          await coordinator.reconcile();
        }
      } catch (cause) {
        if (active) {
          retry.record('recovery-state', cause);
          if (available) setReconcileError(true);
          try { coordinator.getState(); } catch { setInvalidRaw(coordinator.getRawState()); }
          setError(cause.message || 'Không thể kiểm tra khôi phục.');
        }
      }
      if (active) setBusy(false);
    })();
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('storage', onStorage);
    };
  }, [coordinator, setup.error, attempt]);

  useEffect(() => () => window.dispatchEvent(new Event('recovery:exit')), []);

  useEffect(() => {
    setCode('');
    setPassword('');
    setConfirmation('');
    setIdentifier('');
  }, [state?.revision]);

  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const execute = async (action, retryAction) => {
    setError('');
    setBusy(true);
    try { await action(); } catch (cause) {
      if (retryAction) retry.record(`recovery-${retryAction}`, cause);
      setError(cause.message || 'Không thể xử lý yêu cầu.');
    }
    finally { setCode(''); setPassword(''); setConfirmation(''); setBusy(false); }
  };
  const submitRequest = event => {
    event.preventDefault();
    if (!identifier.trim()) return setError('Vui lòng nhập email hoặc số điện thoại.');
    execute(() => coordinator.request(state, identifier.trim()), 'request');
  };
  const submitCode = event => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) return setError('Vui lòng nhập mã gồm 6 chữ số.');
    execute(() => coordinator.action('verify', state, { code }), 'verify');
  };
  const submitPassword = event => {
    event.preventDefault();
    if (password.length < 6 || password.length > 1024) return setError('Mật khẩu mới phải có từ 6 đến 1024 ký tự.');
    if (password !== confirmation) return setError('Mật khẩu xác nhận không khớp.');
    execute(() => coordinator.action('confirm', state, { new_password: password }), 'confirm');
  };
  const seconds = value => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.ceil((parsed - clock) / 1000)) : null;
  };
  const expiry = seconds(state?.expiresAt);
  const resend = Math.max(seconds(state?.resendAt) || 0, retry.seconds('recovery-resend'));
  const requestWait = retry.seconds('recovery-request');
  const verifyWait = retry.seconds('recovery-verify');
  const confirmWait = retry.seconds('recovery-confirm');
  const cancelWait = retry.seconds('recovery-cancel');
  const stateWait = retry.seconds('recovery-state');

  return (
    <div className="card bg-base-100 shadow-xl w-full max-w-md">
      <div className="card-body p-6 sm:p-8">
        <h2 className="card-title text-2xl font-bold justify-center mb-2">Khôi phục mật khẩu</h2>
        {error && <ErrorMessage message={error} />}
        {!busy && enabled === null && coordinator && <button type="button" className="btn btn-outline w-full"
          disabled={stateWait > 0} onClick={() => setAttempt(value => value + 1)}>
          {stateWait ? `Thử kiểm tra sau ${stateWait} giây` : 'Thử kiểm tra lại'}</button>}
        {!busy && invalidRaw !== null && <div>
          <p className="mb-2">Trạng thái lưu trên trình duyệt không hợp lệ. Kiểm tra email hoặc thử đăng nhập trước khi bỏ trạng thái này.</p>
          <button type="button" className="btn btn-outline w-full" onClick={() => execute(async () => {
            await coordinator.discardInvalid(invalidRaw);
            setAttempt(value => value + 1);
          })}>Bỏ trạng thái không hợp lệ</button>
        </div>}
        {enabled === false && <p role="status">Tính năng khôi phục hiện chưa khả dụng. Vui lòng liên hệ SUPER_ADMIN.</p>}
        {enabled && reconcileError && state?.stage !== 'UNCERTAIN' && <button type="button" className="btn btn-outline w-full"
          disabled={busy || stateWait > 0} onClick={() => execute(async () => {
            await coordinator.reconcile();
            setReconcileError(false);
          }, 'state')}>{stateWait ? `Thử kiểm tra sau ${stateWait} giây` : 'Kiểm tra trạng thái'}</button>}
        {enabled && invalidRaw === null && !state && <form onSubmit={submitRequest}>
          <label className="form-control mb-3">
            <span className="label-text mb-1">Email hoặc số điện thoại</span>
            <input className="input input-bordered w-full" value={identifier} onChange={e => setIdentifier(e.target.value)}
              autoComplete="username" required />
          </label>
          <button type="submit" className="btn btn-primary w-full" disabled={busy || requestWait > 0}>{requestWait ? `Thử lại sau ${requestWait} giây` : 'Gửi mã khôi phục'}</button>
        </form>}
        {enabled && invalidRaw === null && state?.stage === 'CODE' && <form onSubmit={submitCode}>
          <p role="status" className="mb-3">{requestMessage}</p>
          {expiry !== null && <p className="mb-2">{expiry ? `Mã còn hiệu lực ${expiry} giây` : 'Mã đã hết hạn'}</p>}
          <label className="form-control mb-3">
            <span className="label-text mb-1">Mã khôi phục</span>
            <input className="input input-bordered w-full" value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric" autoComplete="one-time-code" maxLength={6} required />
          </label>
          <button className="btn btn-primary w-full" disabled={busy || expiry === 0 || verifyWait > 0}>{verifyWait ? `Thử lại sau ${verifyWait} giây` : 'Xác minh mã'}</button>
          <button type="button" className="btn btn-outline w-full mt-2" disabled={busy || resend > 0}
            onClick={() => execute(() => coordinator.action('resend', state), 'resend')}>
            {resend > 0 ? `Gửi lại sau ${resend} giây` : 'Gửi lại mã'}
          </button>
          <button type="button" className="btn btn-ghost w-full mt-2" disabled={busy || cancelWait > 0}
            onClick={() => execute(() => coordinator.action('cancel', state), 'cancel')}>
            {cancelWait ? `Thử hủy sau ${cancelWait} giây` : 'Hủy yêu cầu'}</button>
        </form>}
        {enabled && invalidRaw === null && state?.stage === 'VERIFIED' && <form onSubmit={submitPassword}>
          <p className="mb-3">Hoàn tất sẽ đăng xuất các phiên và xóa hiệu lực tin cậy của tài khoản được khôi phục.</p>
          <label className="form-control mb-3">
            <span className="label-text mb-1">Mật khẩu mới</span>
            <input type={showPassword ? 'text' : 'password'} className="input input-bordered w-full"
              value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" maxLength={1024} required />
          </label>
          <label className="form-control mb-3">
            <span className="label-text mb-1">Xác nhận mật khẩu mới</span>
            <input type={showPassword ? 'text' : 'password'} className="input input-bordered w-full"
              value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="new-password" maxLength={1024} required />
          </label>
          <label className="label cursor-pointer justify-start gap-2 mb-3">
            <input type="checkbox" className="checkbox checkbox-sm" checked={showPassword} onChange={e => setShowPassword(e.target.checked)} />
            <span className="label-text">Hiện mật khẩu</span>
          </label>
          <button className="btn btn-primary w-full" disabled={busy || confirmWait > 0}>{confirmWait ? `Thử lại sau ${confirmWait} giây` : 'Đặt mật khẩu mới'}</button>
          <button type="button" className="btn btn-ghost w-full mt-2" disabled={busy || cancelWait > 0}
            onClick={() => execute(() => coordinator.action('cancel', state), 'cancel')}>
            {cancelWait ? `Thử hủy sau ${cancelWait} giây` : 'Hủy yêu cầu'}</button>
        </form>}
        {enabled && invalidRaw === null && state?.stage === 'CONSUMED' && <div>
          <p role="status">Đã đổi mật khẩu. Vui lòng đăng nhập lại; hệ thống không tự đăng nhập.</p>
          <button type="button" className="btn btn-ghost w-full mt-2" disabled={busy}
            onClick={() => execute(() => coordinator.restart(state))}>Bắt đầu yêu cầu khác</button>
        </div>}
        {enabled && invalidRaw === null && state?.stage === 'UNCERTAIN' && <div>
          <p role="status" className="mb-3">Chưa xác định được kết quả thao tác. Không tự gửi lại yêu cầu hoặc đổi mật khẩu.</p>
          {state.recoveryId && <button type="button" className="btn btn-outline w-full" disabled={busy || stateWait > 0}
            onClick={() => execute(() => coordinator.reconcile(), 'state')}>
            {stateWait ? `Thử kiểm tra sau ${stateWait} giây` : 'Kiểm tra trạng thái'}</button>}
          <p className="mt-3 text-sm">Nếu không thể kiểm tra, hãy kiểm tra email hoặc thử đăng nhập trước khi bắt đầu lại.</p>
          <button type="button" className="btn btn-ghost w-full mt-2" disabled={busy}
            onClick={() => execute(() => coordinator.restart(state))}>Bỏ trạng thái và bắt đầu lại</button>
        </div>}
        <Link to="/login" className="link link-primary text-center mt-3">Về đăng nhập</Link>
      </div>
    </div>
  );
}
