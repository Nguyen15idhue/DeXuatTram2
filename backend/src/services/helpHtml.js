const sanitizeHtml = require('sanitize-html');

const options = {
  allowedTags: [
    'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i',
    'u', 's', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'div', 'span', 'hr', 'iframe',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
    th: ['colspan', 'rowspan', 'data-colwidth'],
    td: ['colspan', 'rowspan', 'data-colwidth'],
    div: ['data-youtube-video'],
    iframe: ['src', 'title', 'width', 'height', 'frameborder', 'allow', 'allowfullscreen'],
    ol: ['start'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https'], iframe: ['https'] },
  allowProtocolRelative: false,
  allowedIframeHostnames: ['www.youtube-nocookie.com', 'youtube-nocookie.com', 'www.youtube.com', 'youtube.com'],
  allowIframeRelativeUrls: false,
  exclusiveFilter(frame) {
    if (frame.tag !== 'iframe') return false;
    try {
      const url = new URL(frame.attribs.src);
      return url.protocol !== 'https:' || !/^\/embed\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
    } catch {
      return true;
    }
  },
  transformTags: {
    a: (tagName, attribs) => ({
      tagName,
      attribs: attribs.target === '_blank' ? { ...attribs, rel: 'noopener noreferrer' } : attribs,
    }),
  },
};

function sanitizeHelpHtml(html) {
  return sanitizeHtml(String(html || ''), options);
}

module.exports = { sanitizeHelpHtml };
