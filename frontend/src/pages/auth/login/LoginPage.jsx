import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../../features/identity/AuthContext";
import ErrorMessage from "../../../components/ErrorMessage";
import { LogIn } from "lucide-react";
import { recoveryAvailable } from "../../../features/identity/password-recovery/recoveryCoordinator";
import { sessionMode } from "../../../features/identity/sessions/sessionMode";
import useAuthRetry from "../../../features/identity/authentication/useAuthRetry";

const OTP_CHALLENGE_STORAGE_KEY = "tmt.otp.active-generation";

const LoginPage = () => {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(
    () => localStorage.getItem("remember_login") === "1",
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [trustBrowser, setTrustBrowser] = useState(false);
  const [otpBusy, setOtpBusy] = useState(null);
  const [clockSkew, setClockSkew] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [recoveryEnabled, setRecoveryEnabled] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const autoLogoutAttempted = useRef(false);
  const {
    login,
    logout,
    sessionState,
    sessionMessage,
    sessionChecking,
    retrySession,
    changeExpiredPassword,
    verifyOtp,
    resendOtp,
    cancelOtp,
    abandonOtp,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const retry = useAuthRetry();
  const previousStatusRef = useRef(sessionState?.status ?? null);

  useEffect(() => {
    let active = true;
    if (!sessionMode || !navigator.locks?.request) return undefined;
    if (retry.seconds("recovery-state") > 0) {
      setRecoveryEnabled(false);
      setRecoveryError("Không thể kiểm tra chức năng khôi phục ngay lúc này.");
      return undefined;
    }
    setRecoveryError("");
    recoveryAvailable(window.fetch.bind(window))
      .then((enabled) => {
        if (active) setRecoveryEnabled(enabled);
      })
      .catch((cause) => {
        if (active) {
          retry.record("recovery-state", cause);
          setRecoveryEnabled(false);
          setRecoveryError(
            cause.message || "Không thể kiểm tra chức năng khôi phục.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [recoveryAttempt]);

  useEffect(() => {
    setOtpCode("");
    setTrustBrowser(false);
    if (sessionState?.status === "otp" || sessionState?.status === "challenge")
      setPassword("");
    const previousStatus = previousStatusRef.current;
    if (sessionState?.status !== "otp") {
      previousStatusRef.current = sessionState?.status ?? null;
      setClockSkew(false);
      try {
        localStorage.removeItem(OTP_CHALLENGE_STORAGE_KEY);
      } catch { /* Storage is optional. */ }
      return undefined;
    }
    let seenGeneration = null;
    try {
      seenGeneration = localStorage.getItem(OTP_CHALLENGE_STORAGE_KEY);
    } catch { /* Storage is optional; fall back to clearing. */ }
    if (seenGeneration !== sessionState.generation) {
      retry.clear("otp-verify", "otp-resend", "otp-cancel");
      try {
        localStorage.setItem(OTP_CHALLENGE_STORAGE_KEY, sessionState.generation);
      } catch { /* Storage is optional; the cooldown is already cleared. */ }
    }
    const expiry = Date.parse(sessionState.expiresAt);
    const enteredFresh = previousStatus !== "otp";
    const remainingMs = expiry - Date.now();
    setClockSkew(
      enteredFresh &&
        Number.isFinite(expiry) &&
        (remainingMs <= 0 || remainingMs > 10 * 60 * 1000),
    );
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sessionState?.generation]);

  const navigateAfterLogin = () => {
    const returnTo = location.state?.returnTo;
    navigate(
      typeof returnTo === "string" && /^\/xem-tep\/[1-9]\d*$/.test(returnTo)
        ? returnTo
        : "/map",
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const result = await login(identifier, password, remember);
      retry.record("login", result);
      if (result.success) {
        navigateAfterLogin();
      } else {
        if (
          result.code !== "PASSWORD_CHANGE_REQUIRED" &&
          result.code !== "OTP_REQUIRED"
        )
          setError(result.message);
      }
    } catch (cause) {
      retry.record("login", cause);
      setError(
        cause instanceof TypeError
          ? "Không kết nối được server. Vui lòng thử lại sau."
          : cause.message || "Đăng nhập thất bại.",
      );
    } finally {
      setPassword("");
      setLoading(false);
    }
  };

  const handleOtp = async (action, e) => {
    e?.preventDefault();
    setError("");
    setLoading(true);
    setOtpBusy(action);
    let clearCode = action !== "verify";
    try {
      const expected = sessionState;
      if (action === "verify" && !/^\d{6}$/.test(otpCode)) {
        setError("Vui lòng nhập mã OTP gồm 6 chữ số.");
        return;
      }
      if (action === "restart") {
        await abandonOtp(expected);
        return;
      }
      const result =
        action === "verify"
          ? await verifyOtp(expected, otpCode, trustBrowser)
          : action === "resend"
            ? await resendOtp(expected)
            : await cancelOtp(expected);
      retry.record(`otp-${action}`, result);
      if (result.success && action === "verify") {
        clearCode = true;
        navigateAfterLogin();
      } else if (
        !result.success &&
        !["OTP_REQUIRED", "PASSWORD_CHANGE_REQUIRED"].includes(result.code)
      ) {
        setError(result.message || "Không thể xử lý yêu cầu OTP.");
      }
    } catch (cause) {
      retry.record(`otp-${action}`, cause);
      setError(cause.message || "Không thể xử lý yêu cầu OTP.");
    } finally {
      if (clearCode) setOtpCode("");
      setLoading(false);
      setOtpBusy(null);
    }
  };

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setError("");
    if (newPassword.length < 6)
      return setError("Mật khẩu mới phải có ít nhất 6 ký tự");
    if (newPassword !== confirmPassword)
      return setError("Mật khẩu xác nhận không khớp");
    setLoading(true);
    try {
      const result = await changeExpiredPassword(newPassword);
      retry.record("expired-password", result);
      if (result.success) {
        setNewPassword("");
        setConfirmPassword("");
        setPassword("");
      } else setError(result.message || "Đổi mật khẩu thất bại.");
    } catch (cause) {
      retry.record("expired-password", cause);
      setError(cause.message || "Đổi mật khẩu thất bại.");
    } finally {
      setLoading(false);
    }
  };

  const retryLogout = async () => {
    setLoading(true);
    setError("");
    try {
      const result = await logout();
      if (!result.success) setError(result.message);
    } catch (cause) {
      setError(cause.message || "Không thể xác nhận đăng xuất.");
    } finally {
      setLoading(false);
    }
  };

  const challenge = sessionState?.status === "challenge";
  const otp = sessionState?.status === "otp";
  const parsedExpiresAt = Date.parse(sessionState?.expiresAt);
  const parsedResendAt = Date.parse(sessionState?.resendAt);
  const expiresSeconds =
    otp && Number.isFinite(parsedExpiresAt)
      ? Math.max(0, Math.ceil((parsedExpiresAt - clock) / 1000))
      : 0;
  const resendSeconds =
    otp && Number.isFinite(parsedResendAt)
      ? Math.max(0, Math.ceil((parsedResendAt - clock) / 1000))
      : 0;
  const needsLogout = !!sessionState?.pendingLogout;
  const loginWait = retry.seconds("login");
  const verifyWait = retry.seconds("otp-verify");
  const resendWait = Math.max(resendSeconds, retry.seconds("otp-resend"));
  const passwordWait = retry.seconds("expired-password");
  const cancelWait = retry.seconds("otp-cancel");
  const recoveryStateWait = retry.seconds("recovery-state");

  useEffect(() => {
    if (!needsLogout || autoLogoutAttempted.current) return;
    autoLogoutAttempted.current = true;
    const performAutoLogout = async () => {
      try {
        await logout();
      } catch (cause) {
        setError(cause.message || "Phiên đã hết hạn. Vui lòng đăng nhập lại.");
      }
    };
    performAutoLogout();
  }, [needsLogout, logout]);

  return (
    <div className="card bg-base-100 shadow-xl w-full max-w-md">
      <div className="card-body p-6 sm:p-8">
        <h2 className="card-title text-2xl font-bold justify-center mb-2">
          {challenge
            ? "Đổi mật khẩu hết hạn"
            : otp
              ? "Xác thực email"
              : "Đăng nhập"}
        </h2>

        {error && <ErrorMessage message={error} />}
        {location.state?.message && (
          <div role="status" className="alert alert-success mb-3">
            {location.state.message}
          </div>
        )}
        {otp && location.state?.otpMessage && (
          <div role="status" className="mb-3">
            {location.state.otpMessage}
          </div>
        )}

        {otp ? (
          <form onSubmit={(e) => handleOtp("verify", e)}>
            {clockSkew && (
              <div role="alert" className="alert alert-warning mb-3">
                Đồng hồ máy tính có thể sai lệch so với hệ thống. Vui lòng
                kiểm tra lại giờ máy.
              </div>
            )}
            <p className="mb-2">
              Mã xác thực gửi đến <strong>{sessionState.maskedEmail}</strong>
            </p>
            <p className="mb-3">
              Nếu không nhận được mã, hãy kiểm tra hộp thư rác hoặc yêu cầu gửi
              lại.
            </p>
            <p className="mb-3" role="status">
              {expiresSeconds
                ? `Mã còn hiệu lực ${expiresSeconds} giây`
                : "Mã đã hết hạn"}
            </p>
            <label className="form-control mb-3">
              <span className="label-text mb-1">Mã OTP</span>
              <input
                className="input input-bordered w-full"
                value={otpCode}
                onChange={(e) =>
                  setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
              />
            </label>
            {sessionState.trustEnabled !== false && (
              <label className="label cursor-pointer justify-start gap-2 mb-4">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  checked={trustBrowser}
                  onChange={(e) => setTrustBrowser(e.target.checked)}
                />
                <span className="label-text">Tin cậy trình duyệt này</span>
              </label>
            )}
            <button
              type="submit"
              className="btn btn-primary w-full"
              disabled={loading || !expiresSeconds || verifyWait > 0}
            >
              {otpBusy === "verify"
                ? "Đang xác thực..."
                : verifyWait
                  ? `Thử lại sau ${verifyWait} giây`
                  : "Xác thực"}
            </button>
            <button
              type="button"
              className="btn btn-outline w-full mt-2"
              disabled={loading || resendWait > 0}
              onClick={() => handleOtp("resend")}
            >
              {otpBusy === "resend"
                ? "Đang gửi lại..."
                : resendWait
                  ? `Gửi lại sau ${resendWait} giây`
                  : "Gửi lại mã"}
            </button>
            <button
              type="button"
              className="btn btn-ghost w-full mt-2"
              disabled={loading || cancelWait > 0}
              onClick={() => handleOtp("cancel")}
            >
              {otpBusy === "cancel"
                ? "Đang hủy..."
                : cancelWait
                  ? `Thử hủy sau ${cancelWait} giây`
                  : "Hủy yêu cầu"}
            </button>
            <button
              type="button"
              className="btn btn-ghost w-full"
              disabled={loading}
              onClick={() => handleOtp("restart")}
            >
              Bắt đầu lại
            </button>
          </form>
        ) : challenge ? (
          <form onSubmit={handlePasswordChange}>
            <p className="mb-3">
              Mật khẩu đã hết hạn. Vui lòng đặt mật khẩu mới rồi đăng nhập lại.
            </p>
            <label className="form-control mb-3">
              <span className="label-text mb-1">Mật khẩu mới</span>
              <input
                type="password"
                className="input input-bordered w-full"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </label>
            <label className="form-control mb-4">
              <span className="label-text mb-1">Xác nhận mật khẩu mới</span>
              <input
                type="password"
                className="input input-bordered w-full"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </label>
            <button
              type="submit"
              className="btn btn-primary w-full"
              disabled={loading || passwordWait > 0}
            >
              {loading
                ? "Đang đổi mật khẩu..."
                : passwordWait
                  ? `Thử lại sau ${passwordWait} giây`
                  : "Đổi mật khẩu"}
            </button>
          </form>
        ) : (
          <form onSubmit={handleSubmit}>
            <div className="form-control mb-3">
              <label className="label py-1">
                <span className="label-text font-medium">
                  Email hoặc số điện thoại
                </span>
              </label>
              <input
                type="text"
                placeholder="email@example.com hoặc 0912345678"
                className="input input-bordered w-full"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                autoComplete="username"
                required
              />
            </div>

            <div className="form-control mb-4">
              <label className="label py-1">
                <span className="label-text font-medium">Mật khẩu</span>
              </label>
              <input
                type="password"
                placeholder="••••••••"
                className="input input-bordered w-full"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </div>

            <label className="label cursor-pointer justify-start gap-2 mb-4 py-0">
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary"
                checked={remember}
                onChange={(e) => {
                  setRemember(e.target.checked);
                  localStorage.setItem(
                    "remember_login",
                    e.target.checked ? "1" : "0",
                  );
                }}
              />
              <span className="label-text">Ghi nhớ đăng nhập 30 ngày</span>
            </label>

            <div className="form-control">
              <button
                type="submit"
                className={`btn btn-primary w-full gap-2 ${loading ? "btn-disabled" : ""}`}
                disabled={
                  loading ||
                  sessionChecking ||
                  sessionState?.status === "active" ||
                  loginWait > 0
                }
              >
                <LogIn size={18} />
                {loading
                  ? "Đang đăng nhập..."
                  : loginWait
                    ? `Thử lại sau ${loginWait} giây`
                    : "Đăng nhập"}
              </button>
            </div>
            {recoveryEnabled && (
              <div className="text-center mt-3">
                <Link to="/forgot-password" className="link link-primary">
                  Quên mật khẩu?
                </Link>
              </div>
            )}
            {recoveryError && (
              <div className="text-center mt-3">
                <p role="status" className="text-sm">
                  {recoveryError}
                </p>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={recoveryStateWait > 0}
                  onClick={() => setRecoveryAttempt((value) => value + 1)}
                >
                  {recoveryStateWait
                    ? `Thử kiểm tra sau ${recoveryStateWait} giây`
                    : "Thử kiểm tra khôi phục"}
                </button>
              </div>
            )}
          </form>
        )}
        {sessionState?.status === "active" && sessionMessage && (
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              className="btn btn-outline"
              onClick={retrySession}
            >
              Thử tải lại phiên
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={loading}
              onClick={retryLogout}
            >
              Đăng xuất
            </button>
          </div>
        )}

        {/* <div className="divider my-2">HOẶC</div>

        <p className="text-center text-sm text-base-content/60">
          Chưa có tài khoản?{' '}
          <Link to="/register" className="link link-primary font-medium">
            Đăng ký
          </Link>
        </p> */}
      </div>
    </div>
  );
};

export default LoginPage;
