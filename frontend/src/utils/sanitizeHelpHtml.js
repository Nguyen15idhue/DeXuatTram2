import createDOMPurify from 'dompurify';

const purifier = createDOMPurify(window);
const youtubeHosts = new Set(['www.youtube-nocookie.com', 'youtube-nocookie.com', 'www.youtube.com', 'youtube.com']);

purifier.addHook('uponSanitizeAttribute', (node, data) => {
  if (!['href', 'src'].includes(data.attrName)) return;
  const value = data.attrValue.trim();
  if (value.startsWith('//') || value.startsWith('\\\\')) {
    data.keepAttr = false;
    return;
  }
  try {
    const url = new URL(value, window.location.origin);
    const protocols = data.attrName === 'href' ? ['http:', 'https:', 'mailto:', 'tel:'] : ['http:', 'https:'];
    if (!protocols.includes(url.protocol)) data.keepAttr = false;
  } catch {
    data.keepAttr = false;
  }
});

export function sanitizeHelpHtml(html) {
  const fragment = purifier.sanitize(String(html || ''), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i',
      'u', 's', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'div', 'span', 'hr', 'iframe',
    ],
    ALLOWED_ATTR: [
      'href', 'src', 'title', 'target', 'rel', 'alt', 'width', 'height', 'loading',
      'colspan', 'rowspan', 'data-colwidth', 'data-youtube-video', 'frameborder',
      'allow', 'allowfullscreen', 'start',
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  fragment.querySelectorAll('iframe').forEach((frame) => {
    try {
      const url = new URL(frame.getAttribute('src'));
      if (url.protocol !== 'https:' || !youtubeHosts.has(url.hostname) || !/^\/embed\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) frame.remove();
    } catch {
      frame.remove();
    }
  });
  fragment.querySelectorAll('a[target="_blank"]').forEach((link) => link.setAttribute('rel', 'noopener noreferrer'));
  return fragment;
}
