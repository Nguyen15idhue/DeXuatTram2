export const sessionMode = import.meta.env?.VITE_AUTH_SESSION_ENABLED === 'true' ||
  import.meta.env?.VITE_LOCAL_SESSION_TEST === 'true';
