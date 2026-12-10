import { sessionFetch, sessionMode } from '../features/identity/sessions/sessionRequest';
import { getFileRequestHeaders } from './authenticatedFileUrl';

const CHUNK_SIZE = 65536;

export async function loadPdfDocument(pdfjs, url, token, signal, onError) {
  const headers = getFileRequestHeaders(url, token);
  if (!sessionMode || !headers.Authorization) {
    return pdfjs.getDocument({ url, httpHeaders: headers });
  }

  const fetchRange = async (begin, end) => {
    const response = await sessionFetch(url, {
      headers: { ...headers, Range: `bytes=${begin}-${end - 1}` },
      signal,
    });
    if (!response.ok) throw new Error(`Không tải được PDF (HTTP ${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (response.status === 200 && begin === 0) return { bytes, total: bytes.length, complete: true };
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
    if (response.status !== 206 || !match || Number(match[1]) !== begin ||
        Number(match[2]) !== begin + bytes.length - 1 || Number(match[3]) < begin + bytes.length ||
        bytes.length !== Math.min(end, Number(match[3])) - begin) {
      throw new Error('Server trả phạm vi PDF không hợp lệ.');
    }
    return { bytes, total: Number(match[3]), complete: false };
  };

  const first = await fetchRange(0, CHUNK_SIZE);
  if (signal.aborted) throw new DOMException('Đã hủy tải PDF.', 'AbortError');
  if (first.complete) return pdfjs.getDocument({ data: first.bytes });

  class SessionRangeTransport extends pdfjs.PDFDataRangeTransport {
    requestDataRange(begin, end) {
      fetchRange(begin, end).then((part) => {
        if (part.complete || part.total !== first.total) throw new Error('Nội dung PDF đã thay đổi.');
        if (!signal.aborted) this.onDataRange(begin, part.bytes);
      }).catch((error) => { if (!signal.aborted) onError(error); });
    }
  }
  return pdfjs.getDocument({ range: new SessionRangeTransport(first.total, first.bytes), disableStream: true });
}
