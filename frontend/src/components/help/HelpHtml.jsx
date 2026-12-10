import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { sessionMode } from '../../features/identity/sessions/sessionRequest';
import { resolveFileUrl } from '../../utils/authenticatedFileUrl';
import { sanitizeHelpHtml } from '../../utils/sanitizeHelpHtml';
import { HelpImage } from './HelpMedia';

function prepareHtml(html) {
  const template = document.createElement('template');
  template.content.appendChild(sanitizeHelpHtml(html));
  template.content.querySelectorAll('[data-help-image]').forEach(node => node.removeAttribute('data-help-image'));
  const images = [];
  template.content.querySelectorAll('img').forEach(image => {
    const src = image.getAttribute('src');
    if (!sessionMode) {
      const resolved = src && resolveFileUrl(src);
      if (!resolved?.isApi || new URL(src, window.location.origin).searchParams.has('token')) return;
    }
    image.closest('picture')?.querySelectorAll('source').forEach(source => source.remove());
    const placeholder = document.createElement('span');
    placeholder.dataset.helpImage = String(images.length);
    images.push({
      src,
      alt: image.getAttribute('alt') || '',
      title: image.getAttribute('title') || undefined,
      className: image.getAttribute('class') || undefined,
      width: image.getAttribute('width') || undefined,
      height: image.getAttribute('height') || undefined,
      loading: 'lazy',
    });
    image.replaceWith(placeholder);
  });
  return { html: template.innerHTML, images };
}

export default function HelpHtml({ html, className }) {
  const container = useRef(null);
  const [targets, setTargets] = useState(null);
  const prepared = useMemo(() => prepareHtml(html), [html]);
  useLayoutEffect(() => {
    const nodes = [...container.current.querySelectorAll('[data-help-image]')];
    setTargets({ prepared, nodes });
  }, [prepared]);
  return (
    <>
      <div ref={container} className={className} dangerouslySetInnerHTML={{ __html: prepared.html }} />
      {targets?.prepared === prepared && prepared.images.map((image, index) =>
        targets.nodes[index] ? createPortal(<HelpImage {...image} />, targets.nodes[index], index) : null
      )}
    </>
  );
}
