import { useEffect, useState } from "react";
import { useAuth } from "../../features/identity/AuthContext";
import {
  getFileRequestHeaders,
  resolveFileUrl,
} from "../../utils/authenticatedFileUrl";
import { sessionFetch as fetch } from "../../features/identity/sessions/sessionRequest";

export default function AuthenticatedImage({ src, alt, onError, ...props }) {
  const { token } = useAuth();
  const [result, setResult] = useState(null);
  const resolved = src ? resolveFileUrl(src) : null;
  const trustedUrl = resolved?.isApi ? resolved.url : null;

  useEffect(() => {
    if (!trustedUrl) return undefined;
    const controller = new AbortController();
    let objectUrl;
    setResult(null);
    fetch(trustedUrl, {
      headers: getFileRequestHeaders(trustedUrl, token),
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.blob();
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setResult({ source: trustedUrl, token, url: objectUrl });
      })
      .catch((error) => {
        if (error.name !== "AbortError") {
          setResult({ source: trustedUrl, token, error: true });
          onError?.(error);
        }
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [trustedUrl, token]);

  if (!src) return null;
  if (resolved.error) return <span role="alert">{resolved.error}</span>;
  if (!trustedUrl)
    return <img src={resolved.url} alt={alt} onError={onError} {...props} />;
  if (result?.source !== trustedUrl || result.token !== token)
    return <span role="status">Đang tải ảnh…</span>;
  if (result.error) return <span role="alert">Không tải được ảnh</span>;
  return <img src={result.url} alt={alt} onError={onError} {...props} />;
}
