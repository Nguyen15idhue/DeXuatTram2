import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { authService, resetAuthExpiredFlag, API_URL } from "../../services/api";
import { createSessionCoordinator, STORAGE_KEY } from "./sessions/sessionCoordinator";
import { registerSessionCoordinator } from "./sessions/sessionRequest";
import { sessionMode } from "./sessions/sessionMode";
import { readAuthResponse } from "./authentication/authRetry";

const AuthContext = createContext(null);

const REMEMBER_PREF_KEY = "remember_login";
const REMEMBER_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const EXPIRY_CHECK_INTERVAL_MS = 30 * 1000;
const TOKEN_REFRESH_INTERVAL_MS = 2 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 2 * 60 * 1000;
const ME_REQUEST_TIMEOUT_MS = 30 * 1000;
const ME_RETRY_DELAYS_MS = [1000, 2000];
const RESTORE_RETRY_DELAYS_MS = [10000, 30000];

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function legacyAuthenticate(action, body) {
  const response = await window.fetch(`${API_URL}/auth/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await readAuthResponse(response)).payload;
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};

const LegacyAuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem("token"));
  const [loading, setLoading] = useState(true);

  const logout = useCallback(() => {
    localStorage.removeItem("token");
    localStorage.removeItem("remember_until");
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    if (token) {
      fetchUser();
    } else {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const onExpired = () => logout();
    window.addEventListener("auth:expired", onExpired);
    return () => window.removeEventListener("auth:expired", onExpired);
  }, [logout]);

  useEffect(() => {
    if (!token) return undefined;
    const checkExpiry = () => {
      const until = Number(localStorage.getItem("remember_until"));
      if (until && Date.now() >= until) logout();
    };
    checkExpiry();
    const intervalId = setInterval(checkExpiry, EXPIRY_CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (!document.hidden) checkExpiry();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", checkExpiry);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", checkExpiry);
    };
  }, [token, logout]);

  const fetchUser = async () => {
    const currentToken = token;
    try {
      const data = await authService.fetchUser(currentToken);
      if (localStorage.getItem("token") !== currentToken) return;

      if (data.success) {
        setUser(data.data.user);
      } else {
        logout();
      }
    } catch (error) {
      if (localStorage.getItem("token") !== currentToken) return;
      console.error("Fetch user error:", error);
      logout();
    } finally {
      setLoading(false);
    }
  };

  const login = async (identifier, password, remember = false) => {
    const data = await legacyAuthenticate("login", { email: identifier, password, remember });

    if (data.success) {
      localStorage.setItem("token", data.data.token);
      localStorage.setItem(REMEMBER_PREF_KEY, remember ? "1" : "0");
      if (remember)
        localStorage.setItem(
          "remember_until",
          String(Date.now() + REMEMBER_DURATION_MS),
        );
      else localStorage.removeItem("remember_until");
      resetAuthExpiredFlag();
      setToken(data.data.token);
      setUser(data.data.user);
      return { success: true };
    }
    return data;
  };

  const register = async (full_name, email, phone, password) => {
    const data = await legacyAuthenticate("register", { full_name, email, phone, password });

    if (data.success) {
      localStorage.setItem("token", data.data.token);
      resetAuthExpiredFlag();
      setToken(data.data.token);
      setUser(data.data.user);
      return { success: true };
    }
    return data;
  };

  const updateUser = (userData) => {
    setUser((prev) => ({ ...prev, ...userData }));
  };

  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
  const isSuperAdmin = user?.role === "SUPER_ADMIN";
  const isSales = user?.role === "SALES";
  const isMkt = user?.role === "MKT";
  const isUser = user?.role === "CTV" || user?.role === "NPP";
  const canAccessPanel = [
    "SUPER_ADMIN",
    "ADMIN",
    "SALES",
    "MKT",
    "CTV",
    "NPP",
  ].includes(user?.role);
  const isAuthenticated = !!user;

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        login,
        register,
        logout,
        updateUser,
        isAdmin,
        isSuperAdmin,
        isSales,
        isMkt,
        isUser,
        canAccessPanel,
        isAuthenticated,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const SessionAuthProvider = ({ children }) => {
  const [coordinator] = useState(() => createSessionCoordinator({
    storage: window.localStorage,
    locks: navigator.locks,
    fetch: window.fetch.bind(window),
    newGeneration: () => crypto.randomUUID(),
  }));
  const [account, setAccount] = useState(null);
  const user = account?.user || null;
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionState, setSessionState] = useState(null);
  const [sessionMessage, setSessionMessage] = useState("");
  const [sessionChecking, setSessionChecking] = useState(false);
  const [activityMessage, setActivityMessage] = useState("");
  const activeGeneration = useRef(null);
  const pendingLoad = useRef(null);
  const mounted = useRef(false);

  const loadSession = useCallback(async () => {
    const expected = coordinator.getState();
    if (expected?.status !== "active") throw new Error("Không có phiên để khôi phục.");
    if (pendingLoad.current?.generation === expected.generation) return pendingLoad.current.promise;
    const isCurrent = () => {
      const current = coordinator.getState();
      return current?.status === "active" && current.generation === expected.generation &&
        current.sessionId === expected.sessionId;
    };
    const promise = (async () => {
      const currentToken = await coordinator.refresh(expected);
      if (!isCurrent()) throw new Error("Phiên đã thay đổi ở tab khác.");
      const requestMe = async () => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), ME_REQUEST_TIMEOUT_MS);
        try {
          return await fetch("/api/auth/me", {
            headers: { Authorization: `Bearer ${currentToken}` },
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          });
        } finally {
          window.clearTimeout(timer);
        }
      };
      let response;
      for (let attempt = 0; ; attempt += 1) {
        try {
          response = await requestMe();
        } catch {
          if (!isCurrent()) throw new Error("Phiên đã thay đổi ở tab khác.");
          if (attempt < ME_RETRY_DELAYS_MS.length) {
            await delay(ME_RETRY_DELAYS_MS[attempt]);
            if (!isCurrent()) throw new Error("Phiên đã thay đổi ở tab khác.");
            continue;
          }
          throw new Error("Không kết nối được server để tải thông tin tài khoản.");
        }
        if (response.status >= 500 && attempt < ME_RETRY_DELAYS_MS.length) {
          await delay(ME_RETRY_DELAYS_MS[attempt]);
          if (!isCurrent()) throw new Error("Phiên đã thay đổi ở tab khác.");
          continue;
        }
        break;
      }
      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error("Server trả thông tin tài khoản không hợp lệ.");
      }
      if (!isCurrent()) throw new Error("Phiên đã thay đổi ở tab khác.");
      if (!response.ok || data?.success !== true || !data.data?.user) {
        if (response.status === 401 &&
            ["SESSION_INVALID", "PASSWORD_CHANGE_REQUIRED", "DEVICE_SESSION_CONFLICT"].includes(data?.code)) {
          await coordinator.observeAuthFailure(expected, currentToken, data.code, data.message);
        }
        throw new Error(data?.message || "Không thể tải thông tin tài khoản.");
      }
      if (mounted.current) {
        setToken(currentToken);
        setAccount({ user: data.data.user, session: expected });
        setSessionMessage("");
      }
      return data.data.user;
    })();
    pendingLoad.current = { generation: expected.generation, promise };
    try {
      return await promise;
    } finally {
      if (pendingLoad.current?.promise === promise) pendingLoad.current = null;
    }
  }, [coordinator]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    let pendingStateWait = null;
    let settledUncertainGeneration = null;
    const unregisterCoordinator = registerSessionCoordinator(coordinator);
    const cancelStateWait = () => {
      pendingStateWait?.controller.abort();
      pendingStateWait = null;
    };
    const matchesGeneration = (generation) => {
      try {
        return coordinator.getState()?.generation === generation;
      } catch {
        return false;
      }
    };
    let restoreAttempts = 0;
    let restoreTimer = null;
    const clearRestore = () => {
      if (restoreTimer) {
        window.clearTimeout(restoreTimer);
        restoreTimer = null;
      }
    };
    const restoreSession = (state) => {
      setLoading(true);
      loadSession().catch((error) => {
        if (!active || !matchesGeneration(state.generation)) return;
        if (error?.code === "SESSION_CHANGED") return;
        if (restoreAttempts < RESTORE_RETRY_DELAYS_MS.length) {
          const waitMs = RESTORE_RETRY_DELAYS_MS[restoreAttempts];
          restoreAttempts += 1;
          setSessionMessage("Đang khôi phục phiên...");
          restoreTimer = window.setTimeout(() => {
            if (!active || !matchesGeneration(state.generation)) return;
            restoreSession(state);
          }, waitMs);
          return;
        }
        setSessionMessage(error.message || "Không thể khôi phục phiên.");
      }).finally(() => {
        if (active && matchesGeneration(state.generation)) setLoading(false);
      });
    };
    const sync = (state) => {
      if (!active) return;
      setSessionState(state);
      // Trạng thái uncertain + sessionId do bản cũ lưu lại: khôi phục thành active
      // thay vì xoá phiên. Nếu phiên thật sự hết hạn, refresh sẽ trả 401 và chuyển signed_out.
      if (state?.status === "uncertain" && state.sessionId) {
        setSessionMessage("Đang khôi phục phiên...");
        setSessionChecking(true);
        coordinator.resumeSession(state).catch((error) => {
          if (!active) return;
          if (error?.code === "SESSION_CHANGED") {
            try {
              coordinator.storageChanged();
            } catch (storageError) {
              setSessionChecking(false);
              setLoading(false);
              setSessionMessage(storageError.message || "Không thể đọc trạng thái phiên.");
            }
            return;
          }
          setSessionChecking(false);
          setLoading(false);
          setSessionMessage(error.message || "Không thể khôi phục phiên.");
        });
        return;
      }
      if (state?.status !== "active") {
        activeGeneration.current = null;
        clearRestore();
        restoreAttempts = 0;
        setActivityMessage("");
        setAccount(null);
        setToken(null);
        setLoading(false);
        if (state?.status === "uncertain" && !state.pendingLogout) {
          if (settledUncertainGeneration === state.generation) {
            setSessionChecking(false);
            setSessionMessage("Không xác định được trạng thái phiên. Vui lòng kiểm tra trước khi thử lại.");
          } else if (pendingStateWait?.generation !== state.generation) {
            cancelStateWait();
            const pending = { generation: state.generation, controller: new AbortController() };
            pendingStateWait = pending;
            setSessionChecking(true);
            setSessionMessage("");
            coordinator.waitForStableState(pending.controller.signal).then(() => {
              if (!active || pendingStateWait !== pending) return;
              const current = coordinator.getState();
              pendingStateWait = null;
              if (current?.status === "uncertain" && current.generation === pending.generation) {
                settledUncertainGeneration = current.generation;
              }
              sync(current);
            }).catch((error) => {
              if (!active || pendingStateWait !== pending) return;
              pendingStateWait = null;
              setSessionChecking(false);
              setSessionMessage(error.message || "Không thể kiểm tra trạng thái phiên.");
            });
          }
        } else {
          cancelStateWait();
          settledUncertainGeneration = null;
          setSessionChecking(false);
          if (state?.pendingLogout) setSessionMessage("Server chưa xác nhận đăng xuất. Hãy thử lại.");
          else if (state?.reason === "PASSWORD_CHANGE_REQUIRED") setSessionMessage("Mật khẩu đã hết hạn. Vui lòng đăng nhập để đổi mật khẩu.");
          else if (state?.reason === "SESSION_INVALID") setSessionMessage("Phiên không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.");
          else if (state?.reason === "DEVICE_SESSION_CONFLICT") setSessionMessage("Phiên đã đăng xuất vì tài khoản đang hoạt động trên thiết bị khác.");
          else if (state?.reason === "LOGOUT_ABANDONED") setSessionMessage("Đã bỏ trạng thái trên trình duyệt này; chưa xác nhận thu hồi phiên cũ. Bạn có thể đăng nhập lại.");
          else setSessionMessage("");
        }
        return;
      }
      cancelStateWait();
      settledUncertainGeneration = null;
      clearRestore();
      setSessionChecking(false);
      if (activeGeneration.current === state.generation) {
        setToken((previous) => coordinator.getToken() || previous);
        return;
      }
      if (window.location.pathname === "/forgot-password") {
        activeGeneration.current = null;
        setAccount(null);
        setToken(null);
        setLoading(false);
        return;
      }
      activeGeneration.current = state.generation;
      restoreAttempts = 0;
      setActivityMessage("");
      setAccount(null);
      setToken(null);
      setSessionMessage("");
      restoreSession(state);
    };
    const unsubscribe = coordinator.subscribe(sync);
    const onStorage = (event) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        try {
          coordinator.storageChanged();
        } catch (error) {
          cancelStateWait();
          settledUncertainGeneration = null;
          clearRestore();
          setSessionChecking(false);
          activeGeneration.current = null;
          setSessionState(null);
          setAccount(null);
          setToken(null);
          setLoading(false);
          setSessionMessage(error.message || "Không thể đọc trạng thái phiên.");
        }
      }
    };
    window.addEventListener("storage", onStorage);
    const reconcile = () => {
      if (document.visibilityState !== "visible") return;
      onStorage({ key: STORAGE_KEY });
    };
    window.addEventListener("focus", reconcile);
    const onRecoveryExit = () => {
      if (window.location.pathname === "/forgot-password") return;
      const current = coordinator.getState();
      if (current?.status !== "active" || activeGeneration.current !== current.generation) {
        reconcile();
        return;
      }
      loadSession().catch(error => {
        if (active && matchesGeneration(current.generation)) {
          setSessionMessage(error.message || "Không thể kiểm tra lại phiên.");
        }
      });
    };
    window.addEventListener("recovery:exit", onRecoveryExit);
    document.addEventListener("visibilitychange", reconcile);
    try {
      sync(coordinator.getState());
    } catch (error) {
      setLoading(false);
      setSessionMessage(error.message || "Không thể đọc trạng thái phiên.");
    }
    return () => {
      active = false;
      cancelStateWait();
      clearRestore();
      mounted.current = false;
      activeGeneration.current = null;
      unsubscribe();
      unregisterCoordinator();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("recovery:exit", onRecoveryExit);
      document.removeEventListener("visibilitychange", reconcile);
    };
  }, [coordinator, loadSession]);

  useEffect(() => {
    if (!user) return undefined;
    let active = true;
    let pending = false;
    const onActivity = (event) => {
      if (window.location.pathname === "/forgot-password" || !event.isTrusted || event.repeat ||
          document.visibilityState !== "visible" || pending) return;
      const expected = account.session;
      pending = true;
      coordinator.activity(expected).then(() => {
        if (active && coordinator.getState()?.generation === expected.generation) setActivityMessage("");
      }).catch((error) => {
        if (!active) return;
        try {
          if (error.code === "SESSION_CHANGED") {
            coordinator.storageChanged();
            return;
          }
          const current = coordinator.getState();
          if (current?.status === "active" && current.generation === expected.generation &&
              current.sessionId === expected.sessionId) {
            setActivityMessage(error.message || "Không thể ghi nhận hoạt động.");
          }
        } catch (stateError) {
          setAccount(null);
          setToken(null);
          setSessionMessage(stateError.message || "Không thể đọc trạng thái phiên.");
        }
      }).finally(() => { pending = false; });
    };
    const options = { capture: true, passive: true };
    for (const type of ["pointerdown", "keydown", "wheel"]) document.addEventListener(type, onActivity, options);
    return () => {
      active = false;
      for (const type of ["pointerdown", "keydown", "wheel"]) document.removeEventListener(type, onActivity, options);
    };
  }, [coordinator, user?.id, account?.session.generation, account?.session.sessionId]);

  useEffect(() => {
    if (!user?.id || !account?.session) return undefined;
    const expected = account.session;
    let active = true;
    let pending = false;
    const ensureFresh = async () => {
      if (!active || pending || document.visibilityState !== "visible") return;
      pending = true;
      try {
        await coordinator.refresh(expected, TOKEN_REFRESH_MARGIN_MS, true);
      } catch (error) {
        if (active && error?.code === "SESSION_CHANGED") {
          try {
            coordinator.storageChanged();
          } catch (storageError) {
            console.warn('[AuthContext] storageChanged failed:', storageError?.code, storageError?.message);
          }
        }
      } finally {
        pending = false;
      }
    };
    const timer = window.setInterval(ensureFresh, TOKEN_REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", ensureFresh);
    ensureFresh();
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ensureFresh);
    };
  }, [coordinator, user?.id, account?.session.generation, account?.session.sessionId]);

  const authenticate = async (action) => {
    setSessionMessage("");
    const result = await action();
    if (!result.success) return result;
    const current = coordinator.getState();
    if (current?.status !== "active" || current.sessionId !== result.data?.sessionId) {
      return { success: false, message: "Phiên đã thay đổi ở tab khác." };
    }
    const generation = current.generation;
    try {
      await loadSession();
      if (coordinator.getState()?.generation !== generation) {
        return { success: false, message: "Phiên đã thay đổi ở tab khác." };
      }
      return { success: true };
    } catch (error) {
      if (coordinator.getState()?.generation === generation) {
        setSessionMessage(error.message || "Không thể tải thông tin tài khoản.");
      }
      return { success: false, message: error.message || "Không thể tải thông tin tài khoản." };
    }
  };
  const login = (identifier, password, remember = false) =>
    authenticate(() => coordinator.login(identifier, password, remember));
  const register = (fullName, email, phone, password) =>
    authenticate(() => coordinator.register(fullName, email, phone, password));
  const verifyOtp = (expected, code, trustBrowser) =>
    authenticate(() => coordinator.verifyOtp(expected, code, trustBrowser));
  const completeDeviceLogin = (expected, deviceId) =>
    authenticate(() => coordinator.completeDeviceLogin(expected, deviceId));
  const cancelDeviceLogin = expected => coordinator.cancelDeviceLogin(expected);
  const resendOtp = (expected) => coordinator.resendOtp(expected);
  const cancelOtp = (expected) => coordinator.cancelOtp(expected);
  const abandonOtp = (expected) => coordinator.abandonOtp(expected);
  const logout = async (options) => {
    const expected = account?.session || sessionState;
    if (!expected) {
      setSessionMessage("");
      return { success: true, confirmed: true };
    }
    try {
      const result = await coordinator.logout(expected, options);
      if (result.success === false) setSessionMessage(result.message);
      else setSessionMessage("");
      return result;
    } catch (error) {
      if (error.code === "SESSION_CHANGED") {
        coordinator.storageChanged();
        return { success: false, message: error.message };
      }
      const message = error.message || "Không thể xác nhận đăng xuất.";
      setSessionMessage(message);
      return { success: false, message };
    }
  };
  const retrySession = async () => {
    setLoading(true);
    try {
      await loadSession();
    } catch (error) {
      setSessionMessage(error.message || "Không thể khôi phục phiên.");
    } finally {
      setLoading(false);
    }
  };
  const changeExpiredPassword = async (password) => {
    const challengeId = coordinator.getState()?.challengeId;
    const result = await coordinator.changeExpiredPassword(challengeId, password);
    if (result.success) setSessionMessage(`Đổi mật khẩu thành công. Vui lòng đăng nhập lại.${result.audit_warning ? ` ${result.audit_warning}` : ""}`);
    return result;
  };
  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
  return (
    <AuthContext.Provider value={{
      user, token, loading, login, register, logout, retrySession, changeExpiredPassword,
      verifyOtp, completeDeviceLogin, cancelDeviceLogin, resendOtp, cancelOtp, abandonOtp,
      abandonPendingLogout: expected => coordinator.abandonPendingLogout(expected),
      sessionState, sessionMessage, sessionChecking, localSessionTest: true,
      updateUser: (data) => setAccount((previous) => previous
        ? { ...previous, user: { ...previous.user, ...data } } : previous),
      isAdmin,
      isSuperAdmin: user?.role === "SUPER_ADMIN",
      isSales: user?.role === "SALES",
      isMkt: user?.role === "MKT",
      isUser: user?.role === "CTV" || user?.role === "NPP",
      canAccessPanel: ["SUPER_ADMIN", "ADMIN", "SALES", "MKT", "CTV", "NPP"].includes(user?.role),
      isAuthenticated: !!user,
    }}>
      {sessionChecking && (
        <div role="status" className="alert">
          Đang kiểm tra trạng thái phiên...
        </div>
      )}
      {sessionMessage && (
        <div role="status" className="alert alert-warning">
          <span>{sessionMessage}</span>
        </div>
      )}
      {activityMessage && <div role="alert" className="alert alert-warning">{activityMessage}</div>}
      {children}
    </AuthContext.Provider>
  );
};

export const AuthProvider = ({ children }) =>
  sessionMode
    ? <SessionAuthProvider>{children}</SessionAuthProvider>
    : <LegacyAuthProvider>{children}</LegacyAuthProvider>;

export default AuthContext;
