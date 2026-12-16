(function (global) {
  'use strict';

  const IMAGE_MIMES = global.WSShared?.IMAGE_MIMES || Object.freeze({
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

  const MAX_RASTER_BYTES = 20 * 1024 * 1024;
  const MAX_SVG_BYTES = 2 * 1024 * 1024;
  const SVG_SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
  const SVG_URL_ATTRS = ['fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end', 'style'];

  function classifyImageSrc(rawSrc) {
    const src = String(rawSrc || '').trim();
    if (!src) return { kind: 'invalid', rawSrc: src };
    if (/^data:image\//i.test(src) || /^blob:/i.test(src)) {
      return { kind: 'inline', rawSrc: src };
    }
    if (/^\/\//.test(src) || /^https?:/i.test(src)) {
      return { kind: 'remote', rawSrc: src };
    }
    if (/^file:/i.test(src) || /^[A-Za-z]:[\\/]/.test(src) || /^\\\\/.test(src)) {
      return { kind: 'local', rawSrc: src };
    }
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(src)) {
      return { kind: 'remote', rawSrc: src };
    }
    return { kind: 'local', rawSrc: src };
  }

  function safeDecodeSegment(seg) {
    return String(seg).replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }

  function stripQueryAndHash(raw) {
    let s = String(raw || '').trim();
    const hashIdx = s.indexOf('#');
    if (hashIdx !== -1) s = s.slice(0, hashIdx);
    const queryIdx = s.indexOf('?');
    if (queryIdx !== -1) s = s.slice(0, queryIdx);
    return s;
  }

  function decodeFileUri(rawUri) {
    let rest = rawUri.slice(5);
    if (rest.startsWith('///')) {
      rest = rest.slice(3);
      return /^[A-Za-z]:[\\/]/.test(rest) ? rest : '/' + rest;
    }
    if (/^\/\/localhost\//i.test(rest)) {
      rest = rest.slice(12);
      return /^[A-Za-z]:[\\/]/.test(rest) ? rest : '/' + rest;
    }
    if (rest.startsWith('//')) {
      return rest;
    }
    if (/^\/[A-Za-z]:[\\/]/.test(rest)) {
      return rest.slice(1);
    }
    return rest;
  }

  function decodePathParts(rawPath) {
    if (/%2f|%5c/i.test(rawPath)) return null;
    const parts = rawPath.split(/([\\/]+)/);
    for (let i = 0; i < parts.length; i += 2) {
      parts[i] = safeDecodeSegment(parts[i]);
      if (parts[i].includes('\0')) return null;
    }
    return parts.join('');
  }

  function isUncPath(p) {
    return /^\\\\/.test(p) || /^\/\/[^/]/.test(p);
  }

  function isWindowsPath(p) {
    return /^[A-Za-z]:[\\/]/.test(p) || isUncPath(p);
  }

  function parseAbsPrefix(absPath) {
    const winDrive = /^([A-Za-z]:)[\\/](.*)$/.exec(absPath);
    if (winDrive) {
      return { isWin: true, isUnc: false, sep: '\\', root: `${winDrive[1]}\\`, rest: winDrive[2] };
    }
    const winUnc = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/.exec(absPath);
    if (winUnc) {
      return {
        isWin: true,
        isUnc: true,
        sep: '\\',
        root: `\\\\${winUnc[1]}\\${winUnc[2]}\\`,
        rest: winUnc[3] || '',
      };
    }
    if (absPath.startsWith('/')) {
      return { isWin: false, isUnc: false, sep: '/', root: '/', rest: absPath.slice(1) };
    }
    return null;
  }

  function normalizeAbsPath(absPath) {
    const parsed = parseAbsPrefix(absPath);
    if (!parsed) return '';
    const stack = [];
    for (const seg of parsed.rest.split(/[\\/]+/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
        continue;
      }
      stack.push(seg);
    }
    return parsed.root + stack.join(parsed.sep);
  }

  function dirnameAbs(absPath) {
    const parsed = parseAbsPrefix(absPath);
    if (!parsed) return '';
    const stack = [];
    for (const seg of parsed.rest.split(/[\\/]+/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
        continue;
      }
      stack.push(seg);
    }
    stack.pop();
    return parsed.root + stack.join(parsed.sep);
  }

  function joinAndNormalizeAbs(baseAbs, relPath) {
    const parsed = parseAbsPrefix(baseAbs);
    if (!parsed) return '';
    const combined = `${baseAbs}${baseAbs.endsWith(parsed.sep) ? '' : parsed.sep}${relPath}`;
    return normalizeAbsPath(combined);
  }

  function isUnderRoot(candidate, root, isWin) {
    if (!candidate || !root) return false;
    const sep = isWin ? '\\' : '/';
    const c = isWin ? candidate.toLowerCase() : candidate;
    const r = isWin ? root.toLowerCase() : root;
    if (c === r) return true;
    const prefix = r.endsWith(sep) ? r : r + sep;
    return c.startsWith(prefix);
  }

  function findBestWorkspaceRoot(docPath, workspaceRoots, isWin) {
    if (!docPath || !Array.isArray(workspaceRoots)) return '';
    let best = '';
    for (const rawRoot of workspaceRoots) {
      if (typeof rawRoot !== 'string' || !rawRoot.trim()) continue;
      const normRoot = normalizeAbsPath(rawRoot.trim());
      if (!normRoot) continue;
      if (isUnderRoot(docPath, normRoot, isWin) && normRoot.length > best.length) {
        best = normRoot;
      }
    }
    return best;
  }

  function extractBrainConvDir(posixPath) {
    const m = /^(\/(?:[^/]+\/)*\.gemini\/antigravity\/brain\/[^/]+)(?:\/|$)/.exec(posixPath)
      || /^(\/(?:[^/]+\/)*brain\/[^/]+)(?:\/|$)/.exec(posixPath);
    return m ? m[1] : '';
  }

  function getImageExt(resolvedPath) {
    const lastSlash = Math.max(resolvedPath.lastIndexOf('/'), resolvedPath.lastIndexOf('\\'));
    const base = lastSlash >= 0 ? resolvedPath.slice(lastSlash + 1) : resolvedPath;
    const dotIdx = base.lastIndexOf('.');
    return dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : '';
  }

  function resolveLocalImagePath(rawSrc, { docPath = '', workspaceRoots = [] } = {}) {
    const stripped = stripQueryAndHash(rawSrc);
    if (!stripped) return { ok: false, reason: 'invalid', resolvedPath: '' };

    const isFileUri = /^file:/i.test(stripped);
    const rawTarget = isFileUri ? decodeFileUri(stripped) : stripped;
    const decodedTarget = decodePathParts(rawTarget);
    if (!decodedTarget) {
      return { ok: false, reason: 'failed', resolvedPath: '' };
    }

    const normDocPath = docPath ? normalizeAbsPath(docPath) : '';
    const isWinDoc = Boolean(normDocPath && isWindowsPath(normDocPath));
    const normRoots = (Array.isArray(workspaceRoots) ? workspaceRoots : [])
      .map((r) => (typeof r === 'string' && r.trim() ? normalizeAbsPath(r.trim()) : ''))
      .filter(Boolean);
    const matchedRoot = findBestWorkspaceRoot(normDocPath, normRoots, isWinDoc);

    let resolvedPath = '';
    if (isWindowsPath(decodedTarget)) {
      resolvedPath = normalizeAbsPath(decodedTarget);
    } else if (isFileUri && decodedTarget.startsWith('/')) {
      resolvedPath = normalizeAbsPath(decodedTarget);
    } else if (decodedTarget.startsWith('/')) {
      if (isWinDoc) {
        if (!matchedRoot) {
          return { ok: false, reason: 'outside', resolvedPath: decodedTarget };
        }
        resolvedPath = joinAndNormalizeAbs(matchedRoot, decodedTarget.slice(1));
      } else {
        const candidateAbs = normalizeAbsPath(decodedTarget);
        const docDir = normDocPath ? dirnameAbs(normDocPath) : '';
        const docBrainDir = normDocPath ? extractBrainConvDir(normDocPath) : '';
        const underAnyRoot = normRoots.some((r) => isUnderRoot(candidateAbs, r, false));
        const underDocDir = docDir && isUnderRoot(candidateAbs, docDir, false);
        const underSameBrain = docBrainDir && isUnderRoot(candidateAbs, docBrainDir, false);

        if (underAnyRoot || underDocDir || underSameBrain) {
          resolvedPath = candidateAbs;
        } else if (matchedRoot) {
          resolvedPath = joinAndNormalizeAbs(matchedRoot, decodedTarget.slice(1));
        } else if (normRoots.length === 0) {
          resolvedPath = candidateAbs;
        } else {
          return { ok: false, reason: 'outside', resolvedPath: candidateAbs };
        }
      }
    } else {
      if (!normDocPath) {
        return { ok: false, reason: 'failed', resolvedPath: decodedTarget };
      }
      const docDir = dirnameAbs(normDocPath);
      if (!docDir) {
        return { ok: false, reason: 'failed', resolvedPath: decodedTarget };
      }
      resolvedPath = joinAndNormalizeAbs(docDir, decodedTarget);
    }

    if (!resolvedPath) {
      return { ok: false, reason: 'failed', resolvedPath: '' };
    }

    if (isUncPath(resolvedPath)) {
      const underUncRoot = normRoots.some((r) => isUncPath(r) && isUnderRoot(resolvedPath, r, true));
      if (!underUncRoot) {
        return { ok: false, reason: 'outside', resolvedPath };
      }
    }

    const ext = getImageExt(resolvedPath);
    const mime = IMAGE_MIMES[ext];
    if (!mime) {
      return { ok: false, reason: 'unsupported', resolvedPath };
    }

    return { ok: true, resolvedPath, ext, mime };
  }

  function hasOnlyInternalCssUrls(text) {
    for (const m of String(text || '').matchAll(/url\s*\(([^)]*)\)/gi)) {
      const inner = m[1].trim().replace(/^['"]|['"]$/g, '').trim();
      if (!inner.startsWith('#')) return false;
    }
    return true;
  }

  function sanitizeSvgText(svgText) {
    if (typeof global.DOMPurify?.sanitize !== 'function') return '';
    const sanitized = global.DOMPurify.sanitize(String(svgText || ''), {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ['use'],
      FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
    });
    if (!sanitized || !/<svg[\s>]/i.test(sanitized)) return '';
    if (typeof global.document?.createElement !== 'function') return sanitized;

    const tpl = global.document.createElement('template');
    tpl.innerHTML = sanitized;
    const svgEl = tpl.content.querySelector('svg');
    if (!svgEl) return '';

    for (const styleEl of [...svgEl.querySelectorAll('style')]) {
      const css = styleEl.textContent || '';
      if (/@import|expression\s*\(|-moz-binding/i.test(css) || !hasOnlyInternalCssUrls(css)) {
        styleEl.remove();
      }
    }

    for (const el of [svgEl, ...svgEl.querySelectorAll('*')]) {
      const tag = (el.tagName || '').toLowerCase();
      for (const attr of ['href', 'xlink:href', 'src']) {
        if (!el.hasAttribute(attr)) continue;
        const val = (el.getAttribute(attr) || '').trim();
        const isSafeInternal = val.startsWith('#');
        const isSafeRaster = tag === 'image' && SVG_SAFE_DATA_IMAGE_RE.test(val);
        if (!isSafeInternal && !isSafeRaster) {
          el.removeAttribute(attr);
        }
      }
      if (tag === 'use' && !el.hasAttribute('href') && !el.hasAttribute('xlink:href')) {
        el.remove();
        continue;
      }
      for (const attr of SVG_URL_ATTRS) {
        if (!el.hasAttribute(attr)) continue;
        const val = el.getAttribute(attr) || '';
        if (/url\s*\(/i.test(val) && !hasOnlyInternalCssUrls(val)) {
          el.removeAttribute(attr);
        }
      }
    }

    if (typeof global.XMLSerializer === 'function') {
      return new global.XMLSerializer().serializeToString(svgEl);
    }
    return svgEl.outerHTML || '';
  }

  async function createSafeImageBlob(rawBlob, ext, mime) {
    if (!rawBlob) return null;
    if (ext === '.svg') {
      if (rawBlob.size > MAX_SVG_BYTES) return null;
      const svgText = await rawBlob.text();
      const sanitized = sanitizeSvgText(svgText);
      if (!sanitized) return null;
      return new global.Blob([sanitized], { type: 'image/svg+xml' });
    }
    if (rawBlob.size > MAX_RASTER_BYTES) return null;
    return rawBlob.type === mime ? rawBlob : new global.Blob([rawBlob], { type: mime });
  }

  global.WSMarkdownImageUtils = {
    IMAGE_MIMES,
    MAX_RASTER_BYTES,
    MAX_SVG_BYTES,
    classifyImageSrc,
    resolveLocalImagePath,
    sanitizeSvgText,
    createSafeImageBlob,
    isWindowsPath,
    isUncPath,
  };
})(typeof window !== 'undefined' ? window : globalThis);
