(function (global) {
  'use strict';

  const EXT_CATEGORY_MAP = Object.freeze({
    '.docx': 'docx',
    '.xlsx': 'xlsx',
    '.xls': 'xlsx',
    '.csv': 'xlsx',
    '.pptx': 'pptx',
    '.pdf': 'pdf',
    '.mp4': 'video',
    '.md': 'markdown',
    '.mdx': 'markdown',
    '.markdown': 'markdown',
    '.html': 'html',
    '.htm': 'html',
    '.png': 'image',
    '.jpg': 'image',
    '.jpeg': 'image',
    '.webp': 'image',
    '.svg': 'image',
    '.gif': 'image',
    '.bmp': 'image',
    '.ico': 'image',
  });

  const IMAGE_MIMES = Object.freeze({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
  });

  function apiFetch(url, options) {
    const f = global.sidecar && typeof global.sidecar.fetch === 'function'
      ? global.sidecar.fetch.bind(global.sidecar)
      : global.fetch.bind(global);
    return f(url, options);
  }

  async function createHttpError(resp, prefix) {
    let detail = '';
    let payload = null;
    try {
      const raw = (await resp.text()).trim();
      if (raw.startsWith('{')) {
        payload = JSON.parse(raw);
        if (typeof payload?.error === 'string' && payload.error.trim()) {
          detail = payload.error.trim();
        }
      } else if (raw && raw.length <= 300) {
        detail = raw;
      }
    } catch {}
    const err = new Error(
      detail ? `${prefix}: HTTP ${resp.status} (${detail})` : `${prefix}: HTTP ${resp.status}`
    );
    err.status = resp.status;
    if (payload?.code) err.code = payload.code;
    if (typeof payload?.canRequestExternalPreview === 'boolean') {
      err.canRequestExternalPreview = payload.canRequestExternalPreview;
    }
    if (detail) err.serverError = detail;
    return err;
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function readEditableDomText(root) {
    let out = '';
    function walk(node, isBlockStart) {
      if (!node) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      const isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
      if (isBlock && !isBlockStart && out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      for (let i = 0; i < node.childNodes.length; i++) {
        walk(node.childNodes[i], false);
      }
    }
    walk(root, true);
    return out.replace(/\r\n/g, '\n');
  }

  function classifyClientExt(ext, fallback = 'other') {
    const norm = String(ext || '').trim().toLowerCase();
    return EXT_CATEGORY_MAP[norm] || fallback;
  }

  global.WSShared = {
    EXT_CATEGORY_MAP,
    IMAGE_MIMES,
    apiFetch,
    createHttpError,
    escapeHtml,
    readEditableDomText,
    classifyClientExt,
  };
})(window);
