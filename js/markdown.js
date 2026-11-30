/**
 * Motor de compilación Markdown y exportación limpia para Moodle.
 * Blindado contra XSS, fallos de CDN, errores de sintaxis y colisiones LaTeX.
 * Soporte integral para Diagramas Mermaid, Alertas GFM (Callouts), Tablas responsivas,
 * Listas de verificación (Task Lists), Bloques de código con copiado rápido y Notas al pie.
 * @module markdown
 * @version 3.2.5
 */
(() => {
  'use strict';

  const globalScope = typeof window !== 'undefined' ? window : globalThis;

  /**
   * Metadatos visuales para Alertas GitHub Flavored Markdown (Callouts / Admonitions).
   */
  const ALERT_META = {
    NOTE: { title: 'Nota', icon: 'icon-alert-note', cls: 'markdown-alert-note' },
    TIP: { title: 'Consejo', icon: 'icon-alert-tip', cls: 'markdown-alert-tip' },
    IMPORTANT: { title: 'Importante', icon: 'icon-alert-important', cls: 'markdown-alert-important' },
    WARNING: { title: 'Advertencia', icon: 'icon-alert-warning', cls: 'markdown-alert-warning' },
    CAUTION: { title: 'Precaución', icon: 'icon-alert-caution', cls: 'markdown-alert-caution' }
  };

  const SAFE_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);
  const SAFE_IMAGE_SCHEMES = new Set(['http:', 'https:']);
  const SAFE_DATA_IMAGE_REGEX = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i;
  const DOMPURIFY_CONFIG = {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    ADD_ATTR: ['target', 'rel', 'data-mermaid-code', 'data-alert-type', 'checked', 'disabled', 'start'],
    ADD_TAGS: ['use', 'annotation'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'style'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'ontoggle']
  };

  let isMarkedConfigured = false;
  let nonceCounter = 0;
  let diagramCounter = 0;
  let parseCache = null;

  /**
   * Escapa caracteres especiales en cadenas para inyección HTML segura.
   * @param {string} str
   * @returns {string}
   */
  function escapeHtml(str) {
    if (!str || typeof str !== 'string') return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Escapa lo mínimo necesario para nodos de texto y atributos HTML preservando legibilidad LaTeX.
   * @param {string} str
   * @returns {string}
   */
  function escapeMathForHtml(str) {
    if (!str || typeof str !== 'string') return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Codifica URI de forma segura frente a sustitutos UTF-16 desapareados.
   * @param {string} str
   * @returns {string}
   */
  function safeEncodeURIComponent(str) {
    if (typeof str !== 'string') return '';
    try {
      return encodeURIComponent(str);
    } catch {
      const cleaned = str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
      try {
        return encodeURIComponent(cleaned);
      } catch {
        return '';
      }
    }
  }

  /**
   * Decodifica URI de forma segura sin lanzar URIError.
   * @param {string} str
   * @returns {string}
   */
  function safeDecodeURIComponent(str) {
    if (typeof str !== 'string') return '';
    try {
      return decodeURIComponent(str);
    } catch {
      return str;
    }
  }

  const NAMED_SCHEME_ENTITIES = {
    colon: ':',
    tab: '\t',
    newline: '\n',
    nbsp: ' ',
    sol: '/',
    bsol: '\\',
    period: '.',
    plus: '+',
    hyphen: '-',
    dash: '-',
    semi: ';',
    lpar: '(',
    rpar: ')'
  };

  /**
   * Decodifica entidades numéricas y entidades nombradas críticas para inspeccionar esquemas URI ofuscados.
   * @param {string} str
   * @returns {string}
   */
  function decodeNumericEntities(str) {
    return str
      .replace(/&#(\d+);?/g, (_, dec) => {
        const code = Number(dec);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&([a-z][a-z0-9]*);?/gi, (match, name) => {
        const key = name.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_SCHEME_ENTITIES, key)
          ? NAMED_SCHEME_ENTITIES[key]
          : match;
      });
  }

  /**
   * Valida una URL frente a lista blanca de esquemas seguros.
   * @param {string} rawUrl
   * @param {{ allowDataImage?: boolean, fallback?: string }} [options]
   * @returns {string}
   */
  function sanitizeUrl(rawUrl, options = {}) {
    const fallback = options.fallback !== undefined ? options.fallback : '#';
    if (!rawUrl || typeof rawUrl !== 'string') return fallback;

    const trimmed = rawUrl.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!trimmed) return fallback;

    const inspected = decodeNumericEntities(trimmed).replace(/[\u0000-\u0020\u007F]/g, '');
    if (!inspected) return fallback;

    // Rechazar entidades nombradas desconocidas en el prefijo de esquema antes de ':', '/', '?' o '#'
    if (/^[^:/?#]*&[a-z][a-z0-9]*;?/i.test(inspected)) {
      return fallback;
    }

    if (inspected.startsWith('#') || (inspected.startsWith('/') && !inspected.startsWith('//')) ||
        inspected.startsWith('./') || inspected.startsWith('../')) {
      return trimmed;
    }

    if (options.allowDataImage && SAFE_DATA_IMAGE_REGEX.test(inspected)) {
      return trimmed;
    }

    const schemeMatch = inspected.match(/^([a-z][a-z0-9+.-]*):/i);
    if (schemeMatch) {
      const scheme = schemeMatch[1].toLowerCase() + ':';
      const allowedSet = options.allowDataImage ? SAFE_IMAGE_SCHEMES : SAFE_LINK_SCHEMES;
      return allowedSet.has(scheme) ? trimmed : fallback;
    }

    if (inspected.startsWith('//')) {
      return trimmed;
    }

    return trimmed;
  }

  /**
   * Sanitiza HTML mediante DOMPurify cuando está disponible, restringiendo <use> a iconos internos.
   * @param {string} html
   * @param {{ requirePurify?: boolean, fallbackText?: string }} [options]
   * @returns {string}
   */
  function sanitizeHtml(html, options = {}) {
    const purify = globalScope.DOMPurify;
    if (!purify || typeof purify.sanitize !== 'function') {
      if (options.requirePurify) {
        return `<pre>${escapeHtml(options.fallbackText !== undefined ? options.fallbackText : String(html || ''))}</pre>`;
      }
      return html;
    }

    const isSafeIconRef = (val) => typeof val === 'string' && /^#icon-[a-z0-9-]+$/i.test(val);

    const hook = (node) => {
      if (!node || !node.tagName) return;
      const tag = node.tagName.toLowerCase();
      if (tag === 'use') {
        const href = node.getAttribute('href');
        const xlinkHref = node.getAttribute('xlink:href');
        const hasAny = href !== null || xlinkHref !== null;
        const hrefValid = href === null || isSafeIconRef(href);
        const xlinkValid = xlinkHref === null || isSafeIconRef(xlinkHref);
        if (!hasAny || !hrefValid || !xlinkValid) {
          node.removeAttribute('href');
          node.removeAttribute('xlink:href');
          if (node.parentNode) {
            node.parentNode.removeChild(node);
          }
        }
      } else if (tag === 'a') {
        const href = node.getAttribute('href');
        if (href !== null) {
          node.setAttribute('href', sanitizeUrl(href, { allowDataImage: false, fallback: '#' }));
        }
        if (node.hasAttribute('target')) {
          node.setAttribute('rel', 'noopener noreferrer');
        }
      } else if (tag === 'img') {
        const src = node.getAttribute('src');
        if (src !== null) {
          const safeSrc = sanitizeUrl(src, { allowDataImage: true, fallback: '' });
          if (safeSrc) {
            node.setAttribute('src', safeSrc);
          } else {
            node.removeAttribute('src');
          }
        }
      }
    };

    const hasHooksApi = typeof purify.addHook === 'function' && typeof purify.removeHook === 'function';
    if (hasHooksApi) {
      purify.addHook('afterSanitizeAttributes', hook);
    }
    try {
      return purify.sanitize(html, DOMPURIFY_CONFIG);
    } finally {
      if (hasHooksApi) {
        purify.removeHook('afterSanitizeAttributes');
      }
    }
  }

  /**
   * Genera un prefijo de marcador único por ejecución para evitar colisiones con texto del usuario.
   * @returns {string}
   */
  function createNonce() {
    nonceCounter += 1;
    return `${Date.now().toString(36)}_${nonceCounter}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Determina si un carácter en `str[index]` está precedido por un número impar de barras invertidas.
   * @param {string} str
   * @param {number} index
   * @returns {boolean}
   */
  function isEscapedAt(str, index) {
    let count = 0;
    for (let i = index - 1; i >= 0 && str[i] === '\\'; i--) {
      count += 1;
    }
    return count % 2 === 1;
  }

  /**
   * Enmascara bloques de código cercados (3+ backticks o tildes, incluso dentro de citas/listas
   * o sin cerrar) y spans inline de uno o más backticks en O(N), protegiendo su contenido de prosa.
   * @param {string} text
   * @returns {{ maskedText: string, restoreCode: (content: string) => string }}
   */
  function maskCodeBlocks(text) {
    if (typeof text !== 'string') {
      return { maskedText: '', restoreCode: (c) => (typeof c === 'string' ? c : '') };
    }

    const normalized = text.replace(/\r\n?/g, '\n');
    const nonce = createNonce();
    const prefix = `@@CB_${nonce}_`;
    const codeBlocks = [];

    const pushCode = (raw) => {
      const idx = codeBlocks.length;
      codeBlocks.push(raw);
      return `${prefix}${idx}@@`;
    };

    const lines = normalized.split('\n');
    const fencedLines = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const fenceMatch = line.match(/^((?:[ ]{0,3}>[ \t]?)*)(?:[ \t]*(?:[-*+]|\d+[.)])[ \t]+|[ \t]{0,7})(`{3,}|~{3,})(.*)$/);
      if (fenceMatch) {
        const quotePrefix = fenceMatch[1] || '';
        const openQuoteDepth = quotePrefix ? (quotePrefix.match(/>/g) || []).length : 0;
        const fenceStr = fenceMatch[2];
        const fenceChar = fenceStr[0];
        const fenceLen = fenceStr.length;
        const info = fenceMatch[3] || '';
        const validBacktickInfo = fenceChar !== '`' || !info.includes('`');

        if (validBacktickInfo) {
          const blockLines = [line];
          i += 1;
          while (i < lines.length) {
            const cur = lines[i];
            if (openQuoteDepth > 0) {
              const curQuoteMatch = cur.match(/^(?:[ ]{0,3}>[ \t]?)+/);
              const curQuoteDepth = curQuoteMatch ? (curQuoteMatch[0].match(/>/g) || []).length : 0;
              if (curQuoteDepth < openQuoteDepth) {
                break;
              }
            }
            blockLines.push(cur);
            const closeMatch = cur.match(/^(?:[ ]{0,3}>[ \t]?)*[ \t]*(`{3,}|~{3,})[ \t]*$/);
            if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
              i += 1;
              break;
            }
            i += 1;
          }
          fencedLines.push(pushCode(blockLines.join('\n')));
          continue;
        }
      }
      fencedLines.push(line);
      i += 1;
    }

    const afterFences = fencedLines.join('\n');
    const outParts = [];
    let segStart = 0;

    while (segStart < afterFences.length) {
      const nlNlIdx = afterFences.indexOf('\n\n', segStart);
      const segEnd = nlNlIdx === -1 ? afterFences.length : nlNlIdx + 2;
      const seg = afterFences.slice(segStart, segEnd);

      const runsByLen = new Map();
      const ptrByLen = new Map();
      let scan = 0;
      while (scan < seg.length) {
        const tickIdx = seg.indexOf('`', scan);
        if (tickIdx === -1) break;
        let tickEnd = tickIdx + 1;
        while (tickEnd < seg.length && seg[tickEnd] === '`') tickEnd += 1;
        const len = tickEnd - tickIdx;
        let arr = runsByLen.get(len);
        if (!arr) {
          arr = [];
          runsByLen.set(len, arr);
        }
        arr.push(tickIdx);
        scan = tickEnd;
      }

      if (runsByLen.size === 0) {
        outParts.push(seg);
      } else {
        let pos = 0;
        while (pos < seg.length) {
          const tickIdx = seg.indexOf('`', pos);
          if (tickIdx === -1) {
            outParts.push(seg.slice(pos));
            break;
          }
          if (tickIdx > pos) {
            outParts.push(seg.slice(pos, tickIdx));
          }
          let tickEnd = tickIdx + 1;
          while (tickEnd < seg.length && seg[tickEnd] === '`') tickEnd += 1;
          const tickLen = tickEnd - tickIdx;

          if (isEscapedAt(seg, tickIdx)) {
            outParts.push(seg.slice(tickIdx, tickEnd));
            pos = tickEnd;
            continue;
          }

          const list = runsByLen.get(tickLen);
          let ptr = ptrByLen.get(tickLen) || 0;
          while (ptr < list.length && list[ptr] < tickEnd) {
            ptr += 1;
          }
          ptrByLen.set(tickLen, ptr);

          if (ptr < list.length) {
            const closeStart = list[ptr];
            const closeEnd = closeStart + tickLen;
            ptrByLen.set(tickLen, ptr + 1);
            outParts.push(pushCode(seg.slice(tickIdx, closeEnd)));
            pos = closeEnd;
          } else {
            outParts.push(seg.slice(tickIdx, tickEnd));
            pos = tickEnd;
          }
        }
      }

      segStart = segEnd;
    }

    const restoreRegex = new RegExp(`@@CB_${nonce}_(\\d+)@@`, 'g');
    const restoreCode = (content) => {
      if (typeof content !== 'string') return '';
      return content.replace(restoreRegex, (_, index) => {
        const idx = Number(index);
        return idx >= 0 && idx < codeBlocks.length ? codeBlocks[idx] : '';
      });
    };

    return { maskedText: outParts.join(''), restoreCode };
  }

  /**
   * Normaliza prefijos de cita (`> `) en fórmulas LaTeX multilínea capturadas dentro de blockquotes.
   * @param {string} mathExpr
   * @returns {string}
   */
  function stripBlockquotePrefixInMath(mathExpr) {
    if (!mathExpr.includes('\n')) return mathExpr;
    const lines = mathExpr.split('\n');
    const tail = lines.slice(1);
    if (tail.length > 0 && tail.every(l => /^[ \t]*>/.test(l))) {
      return [lines[0], ...tail.map(l => l.replace(/^[ \t]*>[ \t]?/, ''))].join('\n');
    }
    return mathExpr;
  }

  /**
   * Busca el cierre no escapado de un delimitador matemático de bloque o línea (`$$`, `\]`, `\)`).
   * @param {string} str
   * @param {number} fromIndex
   * @param {string} delim
   * @returns {number}
   */
  function findClosingMathDelimiter(str, fromIndex, delim) {
    let idx = str.indexOf(delim, fromIndex);
    while (idx !== -1) {
      if (!isEscapedAt(str, idx)) {
        return idx;
      }
      idx = str.indexOf(delim, idx + 1);
    }
    return -1;
  }

  /**
   * Busca el cierre válido de una fórmula inline `$ ... $` en la misma línea.
   * @param {string} str
   * @param {number} openIdx
   * @returns {number}
   */
  function findClosingInlineDollar(str, openIdx) {
    const nlIdx = str.indexOf('\n', openIdx + 1);
    const limit = nlIdx === -1 ? str.length : nlIdx;
    if (openIdx + 1 >= limit || /\s/.test(str[openIdx + 1])) return -1;

    let scan = openIdx + 1;
    while (scan < limit) {
      const dollarIdx = str.indexOf('$', scan);
      if (dollarIdx === -1 || dollarIdx >= limit) return -1;
      if (isEscapedAt(str, dollarIdx)) {
        scan = dollarIdx + 1;
        continue;
      }
      if (str[dollarIdx + 1] === '$') {
        return -1;
      }
      if (dollarIdx === openIdx + 1 || /\s/.test(str[dollarIdx - 1])) {
        return -1;
      }
      const prefixSpan = str.slice(openIdx, dollarIdx + 1);
      if (/^\$\d+(?:[.,]\d+)?-\$$/.test(prefixSpan) && /^\d/.test(str.slice(dollarIdx + 1))) {
        return -1;
      }
      return dollarIdx;
    }
    return -1;
  }

  /**
   * Protege expresiones matemáticas LaTeX contra interpolación de Markdown.
   * @param {string} markdownText
   * @param {{ restoreCode?: (s: string) => string, skipMaskCode?: boolean }} [options]
   * @returns {{ safeText: string, restoreMath: (html: string) => string }}
   */
  function protectMathDelimiters(markdownText, options = {}) {
    if (typeof markdownText !== 'string') {
      return { safeText: '', restoreMath: (h) => (typeof h === 'string' ? h : '') };
    }

    let workingText = markdownText.replace(/\r\n?/g, '\n');
    let restoreCodeFn = options.restoreCode;
    let ownsMask = false;

    if (!options.skipMaskCode) {
      const masked = maskCodeBlocks(workingText);
      workingText = masked.maskedText;
      restoreCodeFn = masked.restoreCode;
      ownsMask = true;
    }

    const mathNonce = createNonce();
    const mathPrefix = `@@MATH_${mathNonce}_`;
    const mathPlaceholders = [];
    const openTokenRegex = /\\\[|\\\(|\$\$|\$/g;
    const outParts = [];
    let lastCopied = 0;
    let tokenMatch;

    while ((tokenMatch = openTokenRegex.exec(workingText)) !== null) {
      const start = tokenMatch.index;
      const token = tokenMatch[0];

      if (isEscapedAt(workingText, start)) {
        openTokenRegex.lastIndex = start + 1;
        continue;
      }

      let end = -1;
      if (token === '$$') {
        const closeIdx = findClosingMathDelimiter(workingText, start + 2, '$$');
        if (closeIdx !== -1) end = closeIdx + 2;
      } else if (token === '\\[') {
        const closeIdx = findClosingMathDelimiter(workingText, start + 2, '\\]');
        if (closeIdx !== -1) end = closeIdx + 2;
      } else if (token === '\\(') {
        const closeIdx = findClosingMathDelimiter(workingText, start + 2, '\\)');
        if (closeIdx !== -1) end = closeIdx + 2;
      } else {
        const closeIdx = findClosingInlineDollar(workingText, start);
        if (closeIdx !== -1) end = closeIdx + 1;
      }

      if (end === -1) {
        continue;
      }

      outParts.push(workingText.slice(lastCopied, start));
      const rawMath = workingText.slice(start, end);
      const id = mathPlaceholders.length;
      let restoredMath = restoreCodeFn ? restoreCodeFn(rawMath) : rawMath;
      restoredMath = stripBlockquotePrefixInMath(restoredMath);
      restoredMath = restoredMath.replace(/`([^`\n]+)`/g, '\\texttt{$1}');
      mathPlaceholders.push(restoredMath);
      outParts.push(`${mathPrefix}${id}@@`);
      lastCopied = end;
      openTokenRegex.lastIndex = end;
    }

    outParts.push(workingText.slice(lastCopied));
    let safeText = outParts.join('');

    if (ownsMask && restoreCodeFn) {
      safeText = restoreCodeFn(safeText);
    }

    const restoreRegex = new RegExp(`@@MATH_${mathNonce}_(\\d+)@@`, 'g');
    const restoreMath = (html) => {
      if (typeof html !== 'string') return '';
      let restored = html.replace(restoreRegex, (_, index) => {
        const idx = Number(index);
        return idx >= 0 && idx < mathPlaceholders.length ? escapeMathForHtml(mathPlaceholders[idx]) : '';
      });
      if (ownsMask && restoreCodeFn) {
        restored = restoreCodeFn(restored);
      }
      return restored;
    };

    return { safeText, restoreMath };
  }

  /**
   * Soporta sintaxis de texto resaltado ==resaltado== -> <mark>resaltado</mark> sin romper URLs o código.
   * @param {string} text
   * @returns {string}
   */
  function processHighlights(text) {
    if (!text || typeof text !== 'string') return '';
    // Evitar URLs (https://... o ?a==1), comparaciones con espacios alrededor (a == b) o múltiples '='
    return text.replace(/(^|[\s(>'"*_\-])==(?![=\s])((?:[^=\n]|=(?!=))*?[^\s=])==(?=$|[\s)<.,;:!?'"*_\-])/gm, (m, lead, body, _o, full) => {
      if (/https?:\/\/[^\s]*$/.test(full.slice(0, _o))) return m;
      return `${lead}<mark>${body}</mark>`;
    });
  }

  /**
   * Extrae y procesa notas al pie en formato GFM ([^1] y [^1]: Definición),
   * soportando continuaciones multipárrafo indentadas.
   * @param {string} text
   * @param {(rawDef: string) => string} [compileBodyFn]
   * @returns {{ text: string, footnotesHtml: string }}
   */
  function extractAndProcessFootnotes(text, compileBodyFn) {
    if (!text || typeof text !== 'string') return { text: '', footnotesHtml: '' };

    const normalized = text.replace(/\r\n?/g, '\n');
    const footnoteDefs = Object.create(null);

    const lines = normalized.split('\n');
    const outLines = [];
    let li = 0;

    while (li < lines.length) {
      const defMatch = lines[li].match(/^\[\^([a-zA-Z0-9_-]+)\]:[ \t]*(.*)$/);
      if (defMatch) {
        const id = defMatch[1];
        const defLines = [];
        if (defMatch[2]) {
          defLines.push(defMatch[2]);
        }
        li += 1;
        while (li < lines.length) {
          const cur = lines[li];
          if (/^\[\^([a-zA-Z0-9_-]+)\]:/.test(cur)) {
            break;
          }
          if (cur.trim() === '') {
            let look = li + 1;
            while (look < lines.length && lines[look].trim() === '') {
              look += 1;
            }
            if (look < lines.length && /^(?: {2,}|\t)/.test(lines[look]) && !/^\[\^([a-zA-Z0-9_-]+)\]:/.test(lines[look])) {
              defLines.push('');
              li += 1;
              continue;
            }
            break;
          }
          if (/^(?: {2,}|\t)/.test(cur)) {
            defLines.push(cur.replace(/^(?: {1,4}|\t)/, ''));
            li += 1;
            continue;
          }
          if (defLines.length > 0 && defLines[defLines.length - 1] !== '') {
            defLines.push(cur);
            li += 1;
            continue;
          }
          break;
        }
        footnoteDefs[id] = defLines.join('\n').trim();
        continue;
      }
      outLines.push(lines[li]);
      li += 1;
    }

    let cleaned = outLines.join('\n');
    const usedIds = [];
    const refCounts = Object.create(null);

    cleaned = cleaned.replace(/\[\^([a-zA-Z0-9_-]+)\]/g, (match, id, offset) => {
      if (isEscapedAt(cleaned, offset)) {
        return match;
      }
      if (Object.prototype.hasOwnProperty.call(footnoteDefs, id)) {
        let order = usedIds.indexOf(id);
        if (order === -1) {
          usedIds.push(id);
          order = usedIds.length;
        } else {
          order += 1;
        }
        refCounts[id] = (refCounts[id] || 0) + 1;
        const safeId = escapeHtml(id);
        const refDomId = refCounts[id] === 1 ? `fnref-${safeId}` : `fnref-${safeId}-${refCounts[id]}`;
        return `<sup class="footnote-ref"><a href="#fn-${safeId}" id="${refDomId}">${order}</a></sup>`;
      }
      return match;
    });

    let footnotesHtml = '';
    if (usedIds.length > 0) {
      const items = usedIds.map((id) => {
        const safeId = escapeHtml(id);
        const rawDef = footnoteDefs[id] || '';
        const backrefHtml = `<a href="#fnref-${safeId}" class="footnote-backref" title="Regresar al texto">↩</a>`;
        const isMultiParagraph = /\n\s*\n/.test(rawDef);

        if (typeof compileBodyFn === 'function') {
          const compiled = compileBodyFn(rawDef, isMultiParagraph);
          if (isMultiParagraph) {
            const trimmedCompiled = compiled.trim();
            if (/<\/p>\s*$/i.test(trimmedCompiled)) {
              const withBackref = trimmedCompiled.replace(/<\/p>\s*$/i, ` ${backrefHtml}</p>`);
              return `<li id="fn-${safeId}">${withBackref}</li>`;
            }
            return `<li id="fn-${safeId}">${trimmedCompiled} ${backrefHtml}</li>`;
          }
          return `<li id="fn-${safeId}"><p>${compiled} ${backrefHtml}</p></li>`;
        }

        return `<li id="fn-${safeId}"><p>${escapeHtml(rawDef)} ${backrefHtml}</p></li>`;
      }).join('\n');
      footnotesHtml = `<section class="footnotes"><hr class="footnotes-sep"><ol>${items}</ol></section>`;
    }

    return { text: cleaned, footnotesHtml };
  }

  /**
   * Busca el primer delimitador de fin de cabecera (`<br>`, `</p>` o salto de línea)
   * fuera de etiquetas HTML abiertas.
   * @param {string} rest
   * @returns {{ index: number, length: number, isEndP: boolean } | null}
   */
  function findAlertHeaderBoundary(rest) {
    let inTag = false;
    let quote = null;

    for (let k = 0; k < rest.length; k++) {
      const ch = rest[k];
      if (inTag) {
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '>') {
          inTag = false;
        }
        continue;
      }

      if (ch === '\r') {
        const len = rest[k + 1] === '\n' ? 2 : 1;
        return { index: k, length: len, isEndP: false };
      }
      if (ch === '\n') {
        return { index: k, length: 1, isEndP: false };
      }
      if (ch === '<') {
        const slice = rest.slice(k);
        const brOrP = slice.match(/^<(?:br\s*\/?>|\/p>)/i);
        if (brOrP) {
          return { index: k, length: brOrP[0].length, isEndP: /^<\/p>/i.test(brOrP[0]) };
        }
        if (/^<\/?[a-z!]/i.test(slice)) {
          inTag = true;
          quote = null;
        }
      }
    }

    return null;
  }

  /**
   * Parser personalizado para citas y alertas GFM (> [!NOTE], > [!IMPORTANT], etc.).
   * Libre de backtracking cuadrático y compatible con títulos inline y alertas de una línea.
   * @param {string} quote
   * @returns {string}
   */
  function renderAlertBlockquote(quote) {
    if (typeof quote !== 'string') {
      return '<blockquote class="markdown-blockquote"></blockquote>';
    }

    const openMatch = quote.match(/^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i);
    if (!openMatch) {
      return `<blockquote class="markdown-blockquote">${quote}</blockquote>`;
    }

    const afterMarkerIdx = openMatch[0].length;
    const rest = quote.slice(afterMarkerIdx);
    const endMatch = findAlertHeaderBoundary(rest);
    if (!endMatch) {
      return `<blockquote class="markdown-blockquote">${quote}</blockquote>`;
    }

    const type = openMatch[1].toUpperCase();
    const meta = ALERT_META[type] || ALERT_META.NOTE;
    const firstLineHtml = rest.slice(0, endMatch.index).trim();
    const remainingAfterLine = rest.slice(endMatch.index + endMatch.length);
    const isEndP = endMatch.isEndP;

    let body = isEndP
      ? remainingAfterLine.trim()
      : (remainingAfterLine.trim() ? `<p>${remainingAfterLine.trim()}` : '');

    // Evitar <p> vacío sobrante tras remover cabecera de alerta
    if (body === '<p></p>' || body === '<p>') {
      body = '';
    }

    let titleHtml = escapeHtml(meta.title);
    if (firstLineHtml) {
      if (isEndP && !body) {
        // Alerta de una sola línea: el texto es contenido, no título personalizado
        body = `<p>${firstLineHtml}</p>`;
      } else {
        titleHtml = firstLineHtml;
      }
    }

    return `<div class="markdown-alert ${meta.cls}" data-alert-type="${type.toLowerCase()}">
  <div class="markdown-alert-title">
    <svg class="icon"><use href="#${meta.icon}"></use></svg>
    <span>${titleHtml}</span>
  </div>
  ${body ? `<div class="markdown-alert-content">${body}</div>` : ''}
</div>`;
  }

  /**
   * Parser personalizado para bloques de código (Mermaid y lenguajes estándar con botón de copia).
   * @param {string|object} codeArg
   * @param {string} infostring
   * @returns {string}
   */
  function renderCodeBlock(codeArg, infostring) {
    const rawCode = typeof codeArg === 'object' && codeArg !== null ? (codeArg.text || '') : (codeArg || '');
    const rawLang = (typeof codeArg === 'object' && codeArg !== null ? codeArg.lang : infostring) || '';
    const firstToken = String(rawLang).trim().split(/\s+/)[0] || '';
    const safeLang = (firstToken.match(/^[a-z0-9_+-]+/i) || [''])[0].toLowerCase();

    if (safeLang === 'mermaid') {
      diagramCounter += 1;
      const diagramId = `mermaid_blk_${diagramCounter}`;
      return `<div class="mermaid-block" data-mermaid-code="${escapeHtml(safeEncodeURIComponent(rawCode))}">
  <div class="mermaid-toolbar">
    <span class="mermaid-label">
      <svg class="icon"><use href="#icon-sparkles"></use></svg> Diagrama Mermaid
    </span>
    <div class="mermaid-actions">
      <button class="btn-mermaid-action btn-copy-mermaid-source" type="button" title="Copiar código fuente Mermaid">
        <svg class="icon"><use href="#icon-copy"></use></svg> <span>Copiar</span>
      </button>
      <button class="btn-mermaid-action btn-copy-mermaid-svg" type="button" title="Copiar diagrama vectorial SVG">
        <svg class="icon"><use href="#icon-sparkles"></use></svg> <span>SVG</span>
      </button>
    </div>
  </div>
  <div class="mermaid-viewport">
    <div class="mermaid-raw" style="display:none;">${escapeHtml(rawCode)}</div>
    <div class="mermaid-output" id="${diagramId}">
      <div class="mermaid-loading">Cargando diagrama...</div>
    </div>
  </div>
</div>`;
    }

    const displayLang = safeLang || 'código';
    const langClass = safeLang ? `language-${escapeHtml(safeLang)}` : 'language-plaintext';
    return `<div class="code-block-wrapper">
  <div class="code-block-header">
    <span class="code-block-lang">${escapeHtml(displayLang.toUpperCase())}</span>
    <button class="btn-copy-code-block" type="button" title="Copiar código al portapapeles">
      <svg class="icon"><use href="#icon-copy"></use></svg> <span>Copiar</span>
    </button>
  </div>
  <pre class="${langClass}"><code class="${langClass}">${escapeHtml(rawCode)}</code></pre>
</div>`;
  }

  /**
   * Verifica si el cuerpo de una lista contiene ítems de tareas directos (sin contar sublistas o texto).
   * @param {string} bodyHtml
   * @returns {boolean}
   */
  function hasDirectTaskListItem(bodyHtml) {
    if (!bodyHtml || typeof bodyHtml !== 'string') return false;
    let depth = 0;
    const tagRegex = /<\/?(?:ul|ol)\b[^>]*>|<li\s+class="task-list-item">/gi;
    let match;
    while ((match = tagRegex.exec(bodyHtml)) !== null) {
      const token = match[0].toLowerCase();
      if (token.startsWith('<ul') || token.startsWith('<ol')) {
        depth += 1;
      } else if (token.startsWith('</ul') || token.startsWith('</ol')) {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * Configura las extensiones y renderizadores personalizados de marked.js de forma idempotente
   * y compatible tanto con marked v12 (posicional) como con marked v13+ (objeto token).
   */
  function configureMarked() {
    if (isMarkedConfigured) return;
    if (typeof marked === 'undefined' || !marked.use) return;

    try {
      const customRenderer = {
        blockquote(quoteArg) {
          const quoteHtml = (typeof quoteArg === 'object' && quoteArg !== null)
            ? (this.parser ? this.parser.parse(quoteArg.tokens || []) : (quoteArg.text || ''))
            : String(quoteArg || '');
          return renderAlertBlockquote(quoteHtml);
        },

        code(codeArg, infostring) {
          return renderCodeBlock(codeArg, infostring);
        },

        table(tableArg, bodyArg) {
          let headerHtml = '';
          let bodyHtml = '';

          if (typeof tableArg === 'object' && tableArg !== null && Array.isArray(tableArg.header)) {
            if (this.tablecell && this.tablerow) {
              const hCells = tableArg.header.map((c) => this.tablecell(c)).join('');
              headerHtml = this.tablerow({ text: hCells });
              bodyHtml = (tableArg.rows || []).map((row) => {
                const rCells = row.map((c) => this.tablecell(c)).join('');
                return this.tablerow({ text: rCells });
              }).join('');
            }
          } else {
            headerHtml = String(tableArg || '');
            bodyHtml = String(bodyArg || '');
          }

          const thead = headerHtml ? `<thead>${headerHtml}</thead>` : '';
          const tbody = bodyHtml ? `<tbody>${bodyHtml}</tbody>` : '';
          return `<div class="table-responsive"><table class="table table-bordered table-striped">${thead}${tbody}</table></div>`;
        },

        listitem(itemArg, taskArg, checkedArg) {
          let isTask = false;
          let isChecked = false;
          let itemText = '';

          if (typeof itemArg === 'object' && itemArg !== null) {
            isTask = !!itemArg.task;
            isChecked = !!itemArg.checked;
            if (this.parser) {
              const tokens = (itemArg.tokens || []).filter((t, idx) => !(idx === 0 && t.type === 'checkbox'));
              itemText = this.parser.parse(tokens, !!itemArg.loose);
            } else {
              itemText = String(itemArg.text || '');
            }
          } else {
            isTask = !!taskArg;
            isChecked = !!checkedArg;
            itemText = String(itemArg || '');
          }

          if (isTask) {
            let clean = itemText.replace(/^(\s*(?:<p>\s*)?)<input\b[^>]*type=["']?checkbox["']?[^>]*>\s*/i, '$1').trim();
            // Evitar anidar <p>, <ul> o <ol> dentro de <span>
            const singlePMatch = clean.match(/^<p>([\s\S]*)<\/p>$/i);
            const hasBlockTags = (str) => /<\/p>\s*<p>|<(?:p|ul|ol|div|blockquote|pre|table)[\s>]/i.test(str);
            let contentMarkup;
            if (singlePMatch && !hasBlockTags(singlePMatch[1])) {
              contentMarkup = `<span class="task-list-text">${singlePMatch[1]}</span>`;
            } else if (hasBlockTags(clean)) {
              contentMarkup = `<div class="task-list-text">${clean}</div>`;
            } else {
              contentMarkup = `<span class="task-list-text">${clean}</span>`;
            }
            return `<li class="task-list-item"><input type="checkbox" class="task-list-checkbox" disabled ${isChecked ? 'checked' : ''}> ${contentMarkup}</li>`;
          }

          return `<li>${itemText}</li>`;
        },

        list(listArg, orderedArg, startArg) {
          let isOrdered = false;
          let startVal = 1;
          let bodyHtml = '';
          let isTask = false;

          if (typeof listArg === 'object' && listArg !== null) {
            isOrdered = !!listArg.ordered;
            startVal = listArg.start;
            const items = Array.isArray(listArg.items) ? listArg.items : [];
            isTask = items.some((it) => !!it.task);
            bodyHtml = items.map((it) => (this.listitem ? this.listitem(it) : '')).join('');
          } else {
            bodyHtml = String(listArg || '');
            isOrdered = !!orderedArg;
            startVal = startArg;
            isTask = hasDirectTaskListItem(bodyHtml);
          }

          const tag = isOrdered ? 'ol' : 'ul';
          const cls = isTask ? ' class="task-list"' : '';
          const startNum = Number(startVal);
          const startAttr = isOrdered && Number.isFinite(startNum) && startNum !== 1 ? ` start="${startNum}"` : '';
          return `<${tag}${cls}${startAttr}>${bodyHtml}</${tag}>`;
        },

        link(linkArg, titleArg, textArg) {
          let rawHref = '';
          let rawTitle = '';
          let linkText = '';

          if (typeof linkArg === 'object' && linkArg !== null) {
            rawHref = linkArg.href || '';
            rawTitle = linkArg.title || '';
            linkText = this.parser ? this.parser.parseInline(linkArg.tokens || []) : escapeHtml(linkArg.text || '');
          } else {
            rawHref = linkArg || '';
            rawTitle = titleArg || '';
            linkText = textArg !== undefined ? String(textArg) : '';
          }

          const safeHref = sanitizeUrl(rawHref, { allowDataImage: false, fallback: '#' });
          const titleAttr = rawTitle ? ` title="${escapeHtml(rawTitle)}"` : '';
          const isExternal = /^https?:\/\//i.test(safeHref);
          const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
          return `<a href="${escapeHtml(safeHref)}"${titleAttr}${targetAttr}>${linkText}</a>`;
        },

        image(imgArg, titleArg, textArg) {
          let rawHref = '';
          let rawTitle = '';
          let altText = '';

          if (typeof imgArg === 'object' && imgArg !== null) {
            rawHref = imgArg.href || '';
            rawTitle = imgArg.title || '';
            altText = imgArg.text || '';
          } else {
            rawHref = imgArg || '';
            rawTitle = titleArg || '';
            altText = textArg || '';
          }

          const safeSrc = sanitizeUrl(rawHref, { allowDataImage: true, fallback: '' });
          if (!safeSrc) {
            return `<span>${escapeHtml(altText)}</span>`;
          }
          const titleAttr = rawTitle ? ` title="${escapeHtml(rawTitle)}"` : '';
          return `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(altText)}"${titleAttr}>`;
        }
      };

      marked.use({
        gfm: true,
        breaks: true,
        pedantic: false,
        renderer: customRenderer
      });
      isMarkedConfigured = true;
    } catch (e) {
      console.warn('[MarkdownEngine] Advertencia al configurar extensiones de Marked:', e);
    }
  }

  /**
   * Reemplaza pares <mark>...</mark> de forma estrictamente lineal O(N) sin ReDoS.
   * @param {string} str
   * @param {(inner: string) => string} onMatch
   * @returns {string}
   */
  function replaceMarkTagsLinear(str, onMatch) {
    if (!str || !str.includes('<mark>')) return str;
    const out = [];
    let pos = 0;

    while (pos < str.length) {
      const openIdx = str.indexOf('<mark>', pos);
      if (openIdx === -1) {
        out.push(str.slice(pos));
        break;
      }
      const bodyStart = openIdx + 6;
      const closeIdx = str.indexOf('</mark>', bodyStart);
      if (closeIdx === -1) {
        out.push(str.slice(pos));
        break;
      }
      if (openIdx > pos) {
        out.push(str.slice(pos, openIdx));
      }
      out.push(onMatch(str.slice(bodyStart, closeIdx)));
      pos = closeIdx + 7;
    }

    return out.join('');
  }

  /**
   * Reemplaza enlaces Markdown [texto](url) en O(N) sin backtracking y soportando paréntesis balanceados simples.
   * @param {string} str
   * @param {(label: string, url: string) => string} onLink
   * @returns {string}
   */
  function replaceMarkdownLinksLinear(str, onLink) {
    if (!str || !str.includes('](')) return str;
    const out = [];
    let pos = 0;
    let lineStart = 0;
    let nextNl = str.indexOf('\n', 0);
    let lastOpenIdx = -1;
    let lastOpenScan = 0;

    while (pos < str.length) {
      const closeBracket = str.indexOf(']', pos);
      if (closeBracket === -1) {
        out.push(str.slice(pos));
        break;
      }

      while (nextNl !== -1 && nextNl < closeBracket) {
        lineStart = nextNl + 1;
        nextNl = str.indexOf('\n', lineStart);
        lastOpenIdx = -1;
      }

      let scanOpen = Math.max(pos, lineStart, lastOpenScan);
      while (scanOpen < closeBracket) {
        const foundOpen = str.indexOf('[', scanOpen);
        if (foundOpen === -1 || foundOpen >= closeBracket) {
          lastOpenScan = closeBracket;
          break;
        }
        lastOpenIdx = foundOpen;
        scanOpen = foundOpen + 1;
        lastOpenScan = scanOpen;
      }

      if (str[closeBracket + 1] !== '(') {
        out.push(str.slice(pos, closeBracket + 1));
        pos = closeBracket + 1;
        continue;
      }

      const openBracket = (lastOpenIdx >= pos && lastOpenIdx >= lineStart) ? lastOpenIdx : -1;
      if (openBracket === -1 || openBracket >= closeBracket - 1) {
        out.push(str.slice(pos, closeBracket + 1));
        pos = closeBracket + 1;
        continue;
      }

      const urlStart = closeBracket + 2;
      let scan = urlStart;
      let parenDepth = 0;
      let urlEnd = -1;
      let hitEofWithoutParen = false;

      while (scan < str.length) {
        const ch = str[scan];
        if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t') {
          break;
        }
        if (ch === '(') {
          parenDepth += 1;
          if (parenDepth > 2) {
            break;
          }
          scan += 1;
          continue;
        }
        if (ch === ')') {
          if (parenDepth === 0) {
            urlEnd = scan;
            break;
          }
          parenDepth -= 1;
          scan += 1;
          continue;
        }
        scan += 1;
      }

      if (scan === str.length && urlEnd === -1 && parenDepth === 0) {
        hitEofWithoutParen = true;
      }

      if (urlEnd > urlStart) {
        const label = str.slice(openBracket + 1, closeBracket);
        const url = str.slice(urlStart, urlEnd);
        if (openBracket > pos) {
          out.push(str.slice(pos, openBracket));
        }
        out.push(onLink(label, url));
        pos = urlEnd + 1;
        continue;
      }

      if (hitEofWithoutParen) {
        out.push(str.slice(pos));
        break;
      }

      out.push(str.slice(pos, closeBracket + 1));
      pos = closeBracket + 1;
    }

    return out.join('');
  }

  /**
   * Parser nativo de respaldo en caso de indisponibilidad temporal del CDN de Marked.js.
   * Fail-closed ante errores y seguro frente a inyección HTML.
   *
   * @param {string} text - Texto en formato Markdown.
   * @returns {string} HTML básico seguro.
   */
  function fallbackNativeParse(text) {
    if (!text || typeof text !== 'string') return '';
    try {
      const nonce = createNonce();
      const codeStore = [];
      const mask = (html) => {
        const idx = codeStore.length;
        codeStore.push(html);
        return `@@FB_${nonce}_${idx}@@`;
      };

      // 1. Enmascarar cercas de código (3+ backticks o tildes) y código inline antes de escapar
      const fbLines = text.replace(/\r\n?/g, '\n').split('\n');
      const fbOutLines = [];
      for (let li = 0; li < fbLines.length; li++) {
        const fMatch = fbLines[li].match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
        if (fMatch && (fMatch[1][0] !== '`' || !fMatch[2].includes('`'))) {
          const fChar = fMatch[1][0];
          const fLen = fMatch[1].length;
          const langToken = (fMatch[2].trim().split(/\s+/)[0] || '').match(/^[a-z0-9_+-]+/i);
          const lang = langToken ? langToken[0].toLowerCase() : '';
          const cls = lang ? `language-${escapeHtml(lang)}` : 'language-plaintext';
          const codeBody = [];
          li += 1;
          while (li < fbLines.length) {
            const closeM = fbLines[li].match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
            if (closeM && closeM[1][0] === fChar && closeM[1].length >= fLen) break;
            codeBody.push(fbLines[li]);
            li += 1;
          }
          fbOutLines.push(mask(`<pre class="${cls}"><code class="${cls}">${escapeHtml(codeBody.join('\n'))}</code></pre>`));
          continue;
        }
        fbOutLines.push(fbLines[li]);
      }

      let working = fbOutLines.join('\n').replace(/`([^`\n]+)`/g, (_, code) => {
        return mask(`<code>${escapeHtml(code)}</code>`);
      });

      // 2. Proteger referencias internas de notas al pie y <mark> de forma lineal antes de escapar HTML
      working = working.replace(
        /<sup class="footnote-ref"><a href="#fn-([a-zA-Z0-9_-]+)" id="(fnref-[a-zA-Z0-9_-]+)">(\d+)<\/a><\/sup>/g,
        (_, fnId, refId, order) => mask(
          `<sup class="footnote-ref"><a href="#fn-${escapeHtml(fnId)}" id="${escapeHtml(refId)}">${escapeHtml(order)}</a></sup>`
        )
      );

      const markTokens = [];
      working = replaceMarkTagsLinear(working, (inner) => {
        const idx = markTokens.length;
        markTokens.push(escapeHtml(inner));
        return `@@FBM_${nonce}_${idx}@@`;
      });

      // 3. Escapar HTML crudo del usuario
      let html = escapeHtml(working);

      // 4. Encabezados, separadores y citas/alertas (sobre &gt; ya escapado)
      html = html
        .replace(/^###### (.*)$/gim, '<h6>$1</h6>')
        .replace(/^##### (.*)$/gim, '<h5>$1</h5>')
        .replace(/^#### (.*)$/gim, '<h4>$1</h4>')
        .replace(/^### (.*)$/gim, '<h3>$1</h3>')
        .replace(/^## (.*)$/gim, '<h2>$1</h2>')
        .replace(/^# (.*)$/gim, '<h1>$1</h1>')
        .replace(/^---$/gim, '<hr>')
        .replace(/^&gt; \[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\n]*))?(?:\n&gt; (.*))?$/gim, (_, type, customTitle, content) => {
          const meta = ALERT_META[type.toUpperCase()] || ALERT_META.NOTE;
          const hasSecondLine = content !== undefined;
          const title = hasSecondLine ? ((customTitle || '').trim() || meta.title) : meta.title;
          const bodyText = hasSecondLine ? content : (customTitle || '').trim();
          return `<div class="markdown-alert ${meta.cls}"><div class="markdown-alert-title"><span>${title}</span></div>${bodyText ? `<div class="markdown-alert-content"><p>${bodyText}</p></div>` : ''}</div>`;
        })
        .replace(/^&gt; (.*)$/gim, '<blockquote class="markdown-blockquote"><p>$1</p></blockquote>');

      // 5. Listas simples
      html = html.replace(/(?:^- .*(?:\n|$))+/gm, (block) => {
        const items = block.trim().split('\n').map(l => `<li>${l.slice(2)}</li>`).join('');
        return `<ul>${items}</ul>\n`;
      });

      // 6. Enlaces seguros y formato inline (después de proteger código, O(N))
      html = replaceMarkdownLinksLinear(html, (label, url) => {
        const decodedUrl = url.replace(/&amp;/g, '&');
        const safeHref = sanitizeUrl(decodedUrl, { allowDataImage: false, fallback: '#' });
        const ext = /^https?:\/\//i.test(safeHref) ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a href="${escapeHtml(safeHref)}"${ext}>${label}</a>`;
      });

      html = html
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
        .replace(/\n/g, '<br>');

      // 7. Restaurar <mark> y bloques de código
      html = html
        .replace(new RegExp(`@@FBM_${nonce}_(\\d+)@@`, 'g'), (_, idx) => `<mark>${markTokens[Number(idx)] || ''}</mark>`)
        .replace(new RegExp(`@@FB_${nonce}_(\\d+)@@`, 'g'), (_, idx) => codeStore[Number(idx)] || '');

      return html;
    } catch {
      return escapeHtml(String(text || ''));
    }
  }

  /**
   * Asegura que tablas HTML crudas tengan wrapper `.table-responsive` sin duplicar el atributo `class`.
   * @param {string} html
   * @returns {string}
   */
  function ensureResponsiveTables(html) {
    if (!html || !html.includes('<table')) return html;

    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tables = Array.from(doc.body.querySelectorAll('table'));
        let changed = false;
        tables.forEach((tbl) => {
          tbl.classList.add('table', 'table-bordered', 'table-striped');
          if (!tbl.parentElement || !tbl.parentElement.classList.contains('table-responsive')) {
            const wrapper = doc.createElement('div');
            wrapper.className = 'table-responsive';
            tbl.parentNode.insertBefore(wrapper, tbl);
            wrapper.appendChild(tbl);
          }
          changed = true;
        });
        if (changed) {
          return doc.body.innerHTML;
        }
      } catch {
        // Fallback regex debajo si DOMParser falla
      }
    }

    return html.replace(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi, (full, attrs, inner) => {
      let updatedAttrs = attrs || '';
      if (/\bclass\s*=\s*(["'])(.*?)\1/i.test(updatedAttrs)) {
        updatedAttrs = updatedAttrs.replace(/\bclass\s*=\s*(["'])(.*?)\1/i, (_, q, cls) => {
          const set = new Set(cls.split(/\s+/).filter(Boolean));
          set.add('table');
          set.add('table-bordered');
          set.add('table-striped');
          return `class=${q}${Array.from(set).join(' ')}${q}`;
        });
      } else {
        updatedAttrs = ` class="table table-bordered table-striped"${updatedAttrs}`;
      }
      return `<div class="table-responsive"><table${updatedAttrs}>${inner}</table></div>`;
    });
  }

  /**
   * Compila el cuerpo de una definición de nota al pie (inline o multipárrafo) de forma segura.
   * @param {string} rawBody
   * @param {(s: string) => string} restoreCode
   * @param {boolean} [isMultiParagraph=false]
   * @returns {string}
   */
  function compileFootnoteInline(rawBody, restoreCode, isMultiParagraph = false) {
    if (!rawBody) return '';
    const { safeText, restoreMath } = protectMathDelimiters(rawBody, {
      skipMaskCode: true,
      restoreCode
    });
    const highlighted = processHighlights(safeText);
    const readyText = restoreCode(highlighted);

    let html = '';
    if (typeof marked !== 'undefined') {
      configureMarked();
      if (isMultiParagraph && typeof marked.parse === 'function') {
        html = marked.parse(readyText);
      } else if (!isMultiParagraph && typeof marked.parseInline === 'function') {
        html = marked.parseInline(readyText);
      } else if (typeof marked.parse === 'function') {
        html = marked.parse(readyText).replace(/^<p>([\s\S]*)<\/p>\s*$/i, '$1');
      } else {
        html = fallbackNativeParse(readyText);
      }
    } else if (isMultiParagraph) {
      html = readyText
        .split(/\n\s*\n/)
        .map((para) => `<p>${fallbackNativeParse(para.trim())}</p>`)
        .join('\n');
    } else {
      html = fallbackNativeParse(readyText);
    }

    html = restoreMath(html);
    return restoreCode(html);
  }

  /**
   * Transpila Markdown a HTML con soporte integral para Mermaid, Alertas GFM,
   * tablas responsivas, checklists, código y preservación estricta de LaTeX.
   *
   * @param {string} markdownText - Texto en sintaxis Markdown.
   * @returns {string} HTML renderizable.
   */
  function parseMarkdown(markdownText) {
    if (!markdownText || typeof markdownText !== 'string') return '';

    const hasMarked = typeof marked !== 'undefined';
    const hasPurify = !!(globalScope.DOMPurify && typeof globalScope.DOMPurify.sanitize === 'function');
    if (parseCache && parseCache.input === markdownText &&
        parseCache.hasMarked === hasMarked && parseCache.hasPurify === hasPurify) {
      return parseCache.output;
    }

    try {
      configureMarked();
      const normalizedInput = markdownText.replace(/\r\n?/g, '\n');

      // 1. Enmascarar bloques y spans de código antes de matemáticas, notas al pie y resaltado
      const { maskedText: codeMaskedText, restoreCode } = maskCodeBlocks(normalizedInput);

      // 2. Proteger expresiones matemáticas LaTeX antes de notas al pie (evita [^1] dentro de fórmulas)
      const { safeText: mathMaskedText, restoreMath } = protectMathDelimiters(codeMaskedText, {
        skipMaskCode: true,
        restoreCode
      });

      // 3. Extraer y compilar notas al pie en prosa
      const { text: textWithoutFootnotes, footnotesHtml: rawFootnotesHtml } = extractAndProcessFootnotes(
        mathMaskedText,
        (defText, isMultiParagraph) => compileFootnoteInline(defText, restoreCode, isMultiParagraph)
      );

      // 4. Procesar resaltado ==texto== en prosa
      const textWithHighlights = processHighlights(textWithoutFootnotes);

      // 5. Restaurar bloques de código antes de enviar a Marked.js / fallback
      const textForMarked = restoreCode(textWithHighlights);

      let rawHtml = '';
      if (typeof marked !== 'undefined') {
        rawHtml = (typeof marked.parse === 'function') ? marked.parse(textForMarked) : marked(textForMarked);
      } else {
        rawHtml = fallbackNativeParse(textForMarked);
      }

      // 6. Restaurar fórmulas matemáticas (escapando <, >, &, ", ') en el HTML resultante
      let finalHtml = restoreMath(rawHtml);

      // 7. Salvaguarda por si un bloque de código quedó en placeholders internos
      finalHtml = restoreCode(finalHtml);

      // 8. Asegurar wrapper responsivo en tablas HTML crudas sin duplicar class
      finalHtml = ensureResponsiveTables(finalHtml);

      // 9. Incorporar notas al pie restaurando matemáticas y código dentro de footnotesHtml
      if (rawFootnotesHtml) {
        const restoredFootnotes = restoreCode(restoreMath(rawFootnotesHtml));
        finalHtml += '\n' + restoredFootnotes;
      }

      // 10. Defensa en profundidad fail-closed con DOMPurify obligatorio
      finalHtml = sanitizeHtml(finalHtml, { requirePurify: true, fallbackText: markdownText });

      parseCache = { input: markdownText, hasMarked, hasPurify, output: finalHtml };
      return finalHtml;
    } catch (err) {
      console.error('[MarkdownEngine] Error controlado al parsear markdown:', err);
      return `<div class="alert alert-danger" style="margin:12px;padding:12px;border-radius:6px;">
        <strong>Error en renderizado Markdown:</strong> ${escapeHtml((err && err.message) || 'Sintaxis no compatible')}
      </div>`;
    }
  }

  /**
   * Genera código HTML limpio optimizado para copiar directamente en el editor de Moodle.
   * Sanitiza obligatoriamente (fail-closed), usa DOMParser para evitar ejecución XSS en el origen
   * y limpia controles interactivos y referencias SVG internas de la suite.
   *
   * @param {string} markdownText
   * @param {HTMLElement|null} [previewContainer=null]
   * @returns {string} Código HTML continuo semántico sin cajas ni controles artificiales.
   */
  function compileToMoodleHtml(markdownText, previewContainer = null) {
    if (typeof markdownText !== 'string' || !markdownText.trim()) return '';
    try {
      const appVersion = (globalScope.APP_CONFIG && globalScope.APP_CONFIG.CONFIG && globalScope.APP_CONFIG.CONFIG.VERSION) || '3.2.5';
      const compiledRaw = parseMarkdown(markdownText);

      // Política Fail-Closed: exigir DOMPurify antes de construir o exportar HTML
      const purify = globalScope.DOMPurify;
      if (!purify || typeof purify.sanitize !== 'function') {
        return `<!-- Generado con Suite Previsualizador Académico v${escapeHtml(appVersion)} (Exportación segura sin DOMPurify) -->\n<pre>${escapeHtml(markdownText)}</pre>`;
      }

      const safeHtml = sanitizeHtml(compiledRaw, { requirePurify: true, fallbackText: markdownText });

      if (typeof DOMParser === 'undefined' || typeof document === 'undefined') {
        return `<!-- Generado con Suite Previsualizador Académico v${escapeHtml(appVersion)} (Modo Markdown -> Moodle) -->\n${safeHtml.trim()}`;
      }

      const parser = new DOMParser();
      const doc = parser.parseFromString(safeHtml, 'text/html');
      const sourceContainer = previewContainer || document.getElementById('preview-inner');

      // Emparejar bloques Mermaid por su código (data-mermaid-code) en vez de índice posicional
      const renderedByCode = new Map();
      if (sourceContainer && typeof sourceContainer.querySelectorAll === 'function') {
        sourceContainer.querySelectorAll('.mermaid-block').forEach((renderedBlock) => {
          const encoded = renderedBlock.dataset ? (renderedBlock.dataset.mermaidCode || '') : (renderedBlock.getAttribute('data-mermaid-code') || '');
          const codeKey = safeDecodeURIComponent(encoded).trim();
          const svgEl = renderedBlock.querySelector('.mermaid-output svg');
          if (codeKey && svgEl && !renderedByCode.has(codeKey)) {
            renderedByCode.set(codeKey, svgEl);
          }
        });
      }

      const mermaidNonce = createNonce();
      const mermaidFragments = [];

      doc.body.querySelectorAll('.mermaid-block').forEach((tempBlock) => {
        const encoded = tempBlock.dataset ? (tempBlock.dataset.mermaidCode || '') : (tempBlock.getAttribute('data-mermaid-code') || '');
        const rawCode = encoded
          ? safeDecodeURIComponent(encoded)
          : (tempBlock.querySelector('.mermaid-raw') ? tempBlock.querySelector('.mermaid-raw').textContent : '');
        const codeKey = rawCode.trim();
        const svgEl = renderedByCode.get(codeKey) || null;

        if (svgEl) {
          const cleanSvgStr = purify.sanitize(svgEl.outerHTML, {
            USE_PROFILES: { svg: true, svgFilters: true },
            FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'form'],
            FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'ontoggle']
          });
          const svgDoc = parser.parseFromString(cleanSvgStr, 'text/html');
          const cleanSvg = svgDoc.body.querySelector('svg');
          if (cleanSvg) {
            cleanSvg.removeAttribute('id');
            // Depurar reglas peligrosas en <style> interno conservando los estilos propios del SVG
            cleanSvg.querySelectorAll('style').forEach((styleNode) => {
              const cssText = styleNode.textContent || '';
              styleNode.textContent = cssText
                .replace(/@import\b[^;]*;?/gi, '')
                .replace(/expression\s*\([^)]*\)/gi, '')
                .replace(/javascript\s*:/gi, '')
                .replace(/behavior\s*:/gi, '')
                .replace(/-moz-binding\s*:/gi, '');
            });
            cleanSvg.querySelectorAll('use').forEach((useNode) => {
              const href = useNode.getAttribute('href');
              const xlink = useNode.getAttribute('xlink:href');
              const isSafe = (v) => v === null || /^#[a-z0-9_-]+$/i.test(v);
              if (!isSafe(href) || !isSafe(xlink)) {
                useNode.remove();
              }
            });

            const diagramWrapper = doc.createElement('div');
            diagramWrapper.className = 'moodle-mermaid-diagram';
            diagramWrapper.setAttribute('style', 'text-align: center; margin: 1.5rem auto; max-width: 100%; overflow-x: auto;');
            diagramWrapper.appendChild(doc.importNode(cleanSvg, true));

            const fragIdx = mermaidFragments.length;
            mermaidFragments.push(diagramWrapper.outerHTML);
            tempBlock.replaceWith(doc.createTextNode(`@@MOODLE_MERMAID_${mermaidNonce}_${fragIdx}@@`));
            return;
          }
        }

        const fallbackPre = doc.createElement('pre');
        fallbackPre.className = 'mermaid';
        fallbackPre.textContent = codeKey;
        tempBlock.replaceWith(fallbackPre);
      });

      // Limpiar SIEMPRE controles interactivos, cabeceras UI de bloques y referencias SVG <use href="#icon-*"> internas
      doc.body.querySelectorAll('.btn-copy-code-block, .code-block-header, .mermaid-toolbar').forEach((el) => el.remove());
      doc.body.querySelectorAll('svg').forEach((svg) => {
        const useEl = svg.querySelector('use');
        if (useEl) {
          const href = useEl.getAttribute('href') || useEl.getAttribute('xlink:href') || '';
          if (href.startsWith('#icon-')) {
            svg.remove();
          }
        }
      });

      let finalExport = sanitizeHtml(doc.body.innerHTML, { requirePurify: true, fallbackText: markdownText });
      if (mermaidFragments.length > 0) {
        const mermaidRestoreRegex = new RegExp(`@@MOODLE_MERMAID_${mermaidNonce}_(\\d+)@@`, 'g');
        finalExport = finalExport.replace(mermaidRestoreRegex, (_, idx) => mermaidFragments[Number(idx)] || '');
      }

      return `<!-- Generado con Suite Previsualizador Académico v${escapeHtml(appVersion)} (Modo Markdown -> Moodle) -->\n${finalExport.trim()}`;
    } catch (err) {
      console.error('[MarkdownEngine] Error al exportar para Moodle:', err);
      return `<pre>${escapeHtml(markdownText)}</pre>`;
    }
  }

  /**
   * Envuelve código multilínea con una cerca de backticks mayor que cualquier secuencia interna.
   * @param {string} codeText
   * @param {string} lang
   * @returns {string}
   */
  function formatFencedCode(codeText, lang) {
    const clean = (codeText || '').replace(/^\n+|\n+$/g, '');
    const runs = clean.match(/`+/g) || [];
    const maxRun = runs.reduce((m, r) => Math.max(m, r.length), 0);
    const fence = '`'.repeat(Math.max(3, maxRun + 1));
    return `\n${fence}${lang}\n${clean}\n${fence}\n\n`;
  }

  /**
   * Envuelve código inline con delimitadores de backticks mayores a cualquier secuencia interna.
   * @param {string} codeText
   * @returns {string}
   */
  function formatInlineCode(codeText) {
    const text = codeText || '';
    const runs = text.match(/`+/g) || [];
    const maxRun = runs.reduce((m, r) => Math.max(m, r.length), 0);
    const delim = '`'.repeat(maxRun + 1);
    const needsPadding = text.startsWith('`') || text.endsWith('`');
    return needsPadding ? `${delim} ${text} ${delim}` : `${delim}${text}${delim}`;
  }

  /**
   * Envuelve texto con delimitadores de énfasis moviendo espacios exteriores fuera del marcador.
   * @param {string} inner
   * @param {string} marker
   * @returns {string}
   */
  function wrapEmphasis(inner, marker) {
    if (!inner || !inner.trim()) return inner || '';
    const leading = (inner.match(/^\s*/) || [''])[0];
    const trailing = (inner.match(/\s*$/) || [''])[0];
    return `${leading}${marker}${inner.trim()}${marker}${trailing}`;
  }

  /**
   * Codifica caracteres especiales en URLs para incrustación segura en destinos Markdown [texto](url).
   * @param {string} url
   * @returns {string}
   */
  function formatMarkdownUrl(url) {
    if (!url || typeof url !== 'string') return '';
    return url
      .replace(/[\r\n]+/g, '')
      .replace(/ /g, '%20')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29')
      .replace(/</g, '%3C')
      .replace(/>/g, '%3E')
      .replace(/"/g, '%22')
      .replace(/\\/g, '%5C');
  }

  /**
   * Convierte una cadena de código HTML a formato Markdown estándar (GFM),
   * preservando fórmulas matemáticas LaTeX, diagramas Mermaid, alertas, tablas y bloques de código.
   *
   * @param {string} htmlText - Código HTML de entrada.
   * @returns {string} Texto formateado en Markdown.
   */
  function htmlToMarkdown(htmlText) {
    if (!htmlText || typeof htmlText !== 'string') return '';
    if (typeof DOMParser === 'undefined') return htmlText;

    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlText, 'text/html');
      const body = doc.body;
      const ELEMENT_NODE = typeof Node !== 'undefined' ? Node.ELEMENT_NODE : 1;
      const TEXT_NODE = typeof Node !== 'undefined' ? Node.TEXT_NODE : 3;

      function nodeToMd(node, inPre = false) {
        if (!node) return '';

        if (node.nodeType === TEXT_NODE) {
          const val = node.nodeValue || '';
          if (inPre) return val;
          return val
            .replace(/[ \t]*\r?\n[ \t]*/g, ' ')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        }

        if (node.nodeType !== ELEMENT_NODE) {
          return '';
        }

        const tag = node.tagName.toLowerCase();
        const childContent = (preservePre = inPre) =>
          Array.from(node.childNodes).map((ch) => nodeToMd(ch, preservePre)).join('');

        // Omitir nodos no textuales o potencialmente peligrosos
        if (tag === 'script' || tag === 'style' || tag === 'noscript' ||
            tag === 'template' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
          return '';
        }

        // Alertas GFM
        if (node.classList.contains('markdown-alert')) {
          const type = ((node.dataset && node.dataset.alertType) || 'note').toUpperCase();
          const titleEl = node.querySelector('.markdown-alert-title span');
          const defaultTitle = (ALERT_META[type] || ALERT_META.NOTE).title;
          const customTitle = titleEl ? titleEl.textContent.trim() : '';
          const headerSuffix = customTitle && customTitle !== defaultTitle ? ` ${customTitle}` : '';
          const contentEl = node.querySelector('.markdown-alert-content');
          const contentText = contentEl
            ? Array.from(contentEl.childNodes).map((ch) => nodeToMd(ch, false)).join('').trim()
            : childContent(false).trim();
          const lines = contentText ? contentText.split('\n').map((l) => `> ${l}`).join('\n') : '>';
          return `\n> [!${type}]${headerSuffix}\n${lines}\n\n`;
        }

        // Diagramas Mermaid exportados para Moodle (.moodle-mermaid-diagram)
        if (node.classList.contains('moodle-mermaid-diagram')) {
          const encoded = node.dataset ? node.dataset.mermaidCode : node.getAttribute('data-mermaid-code');
          if (encoded) {
            return formatFencedCode(safeDecodeURIComponent(encoded), 'mermaid');
          }
          const rawEl = node.querySelector('.mermaid-raw, pre.mermaid');
          if (rawEl && rawEl.textContent.trim()) {
            return formatFencedCode(rawEl.textContent.trim(), 'mermaid');
          }
          const svgEl = node.querySelector('svg');
          if (svgEl) {
            const labels = [];
            const seen = new Set();
            const aria = svgEl.getAttribute('aria-label');
            if (aria && aria.trim()) {
              seen.add(aria.trim());
              labels.push(aria.trim());
            }
            svgEl.querySelectorAll('title, desc, text, .nodeLabel, .edgeLabel').forEach((el) => {
              if (el.closest('style, defs, script')) return;
              const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
              if (t && !seen.has(t)) {
                seen.add(t);
                labels.push(t);
              }
            });
            const summary = labels.join(' · ').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return summary ? `\n> **Diagrama Mermaid:** ${summary}\n\n` : '\n> **Diagrama Mermaid**\n\n';
          }
          return '\n> **Diagrama Mermaid**\n\n';
        }

        // Diagramas Mermaid del editor
        if (node.classList.contains('mermaid-block')) {
          const encoded = node.dataset ? node.dataset.mermaidCode : node.getAttribute('data-mermaid-code');
          const rawCode = encoded
            ? safeDecodeURIComponent(encoded)
            : (node.querySelector('.mermaid-raw') ? node.querySelector('.mermaid-raw').textContent.trim() : '');
          return formatFencedCode(rawCode, 'mermaid');
        }

        // Bloques de código con contenedor
        if (node.classList.contains('code-block-wrapper')) {
          const codeEl = node.querySelector('pre code');
          const codeText = codeEl ? codeEl.textContent : node.textContent;
          let lang = '';
          if (codeEl) {
            const match = (codeEl.className || '').match(/language-([a-z0-9_+-]+)/i);
            if (match && match[1] !== 'plaintext') lang = match[1];
          }
          return formatFencedCode(codeText, lang);
        }

        // Contenedores responsivos de tablas
        if (node.classList.contains('table-responsive')) {
          const tableEl = node.querySelector('table');
          return tableEl ? nodeToMd(tableEl, false) : childContent(false);
        }

        // Fórmulas KaTeX (evitar duplicar MathML + HTML visual)
        if (node.classList && (node.classList.contains('katex') || node.classList.contains('katex-display'))) {
          const annotation = node.querySelector('annotation[encoding="application/x-tex"]');
          if (annotation && annotation.textContent) {
            const tex = annotation.textContent.trim();
            const isDisplay = node.classList.contains('katex-display') ||
              (node.parentElement && node.parentElement.classList.contains('katex-display'));
            return isDisplay ? `\n\\[ ${tex} \\]\n\n` : `\\( ${tex} \\)`;
          }
          const htmlPart = node.querySelector('.katex-html');
          if (htmlPart) return htmlPart.textContent || '';
        }

        switch (tag) {
          case 'h1': return `\n# ${childContent().trim()}\n\n`;
          case 'h2': return `\n## ${childContent().trim()}\n\n`;
          case 'h3': return `\n### ${childContent().trim()}\n\n`;
          case 'h4': return `\n#### ${childContent().trim()}\n\n`;
          case 'h5': return `\n##### ${childContent().trim()}\n\n`;
          case 'h6': return `\n###### ${childContent().trim()}\n\n`;

          case 'p': {
            const inner = childContent().trim();
            return inner ? `\n${inner}\n\n` : '\n';
          }

          case 'strong':
          case 'b':
            return wrapEmphasis(childContent(), '**');

          case 'em':
          case 'i':
            return wrapEmphasis(childContent(), '*');

          case 'del':
          case 's':
            return wrapEmphasis(childContent(), '~~');

          case 'mark':
            return wrapEmphasis(childContent(), '==');

          case 'u':
            return `<u>${childContent()}</u>`;

          case 'br':
            return '\n';

          case 'hr':
            return '\n---\n\n';

          case 'input':
            return '';

          case 'img': {
            const rawAlt = node.getAttribute('alt') || '';
            const safeSrc = sanitizeUrl(node.getAttribute('src') || '', { allowDataImage: true, fallback: '' });
            if (!safeSrc) {
              return rawAlt
                .replace(/[ \t]*\r?\n[ \t]*/g, ' ')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .trim();
            }
            const alt = rawAlt.replace(/[\[\]]/g, '\\$&');
            const title = node.getAttribute('title');
            const cleanTitle = title ? title.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"') : '';
            const encodedSrc = formatMarkdownUrl(safeSrc);
            return cleanTitle ? `![${alt}](${encodedSrc} "${cleanTitle}")` : `![${alt}](${encodedSrc})`;
          }

          case 'pre': {
            const codeEl = node.querySelector('code');
            const codeText = codeEl ? codeEl.textContent : node.textContent;
            let lang = '';
            if (codeEl) {
              const match = (codeEl.className || '').match(/language-([a-z0-9_+-]+)/i);
              if (match && match[1] !== 'plaintext') lang = match[1];
            }
            return formatFencedCode(codeText, lang);
          }

          case 'code': {
            if (node.parentElement && node.parentElement.tagName.toLowerCase() === 'pre') {
              return node.textContent || '';
            }
            return formatInlineCode(node.textContent || '');
          }

          case 'a': {
            const safeHref = sanitizeUrl(node.getAttribute('href') || '#', { allowDataImage: false, fallback: '#' });
            const encodedHref = formatMarkdownUrl(safeHref);
            const text = childContent().trim().replace(/[\[\]]/g, '\\$&') || encodedHref;
            const title = node.getAttribute('title');
            const cleanTitle = title ? title.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"') : '';
            return cleanTitle ? `[${text}](${encodedHref} "${cleanTitle}")` : `[${text}](${encodedHref})`;
          }

          case 'blockquote': {
            const inner = childContent().trim();
            const lines = inner.split('\n').map((l) => `> ${l}`).join('\n');
            return `\n${lines}\n\n`;
          }

          case 'ul':
          case 'ol': {
            const isOrdered = tag === 'ol';
            let idx = isOrdered ? parseInt(node.getAttribute('start') || '1', 10) : 1;
            if (Number.isNaN(idx)) idx = 1;

            const items = Array.from(node.children)
              .filter((el) => el.tagName.toLowerCase() === 'li')
              .map((li) => {
                // Buscar checkbox solo en hijos directos o <p> / .task-list-text directos (sin capturar sublistas)
                let checkbox = null;
                const directChildren = Array.from(li.children);
                for (let ci = 0; ci < directChildren.length; ci++) {
                  const ch = directChildren[ci];
                  const cTag = ch.tagName.toLowerCase();
                  if (cTag === 'input' && (ch.getAttribute('type') || '').toLowerCase() === 'checkbox') {
                    checkbox = ch;
                    break;
                  }
                  if (cTag === 'p' || (ch.classList && ch.classList.contains('task-list-text'))) {
                    const directInPara = Array.from(ch.children).find(
                      (gc) => gc.tagName.toLowerCase() === 'input' && (gc.getAttribute('type') || '').toLowerCase() === 'checkbox'
                    );
                    if (directInPara) {
                      checkbox = directInPara;
                      break;
                    }
                  }
                }

                const checked = checkbox ? (checkbox.checked ? 'x' : ' ') : null;
                const currentNum = idx;
                const itemIndent = isOrdered ? ' '.repeat(String(currentNum).length + 2) : '  ';
                const childParts = [];

                Array.from(li.childNodes).forEach((child) => {
                  if (child === checkbox) return;
                  if (child.nodeType === ELEMENT_NODE &&
                      (child.tagName.toLowerCase() === 'ul' || child.tagName.toLowerCase() === 'ol')) {
                    const nestedMd = nodeToMd(child, false).trim();
                    if (nestedMd) {
                      childParts.push('\n' + nestedMd + '\n');
                    }
                  } else {
                    childParts.push(nodeToMd(child, false));
                  }
                });

                const prefix = checked !== null
                  ? (isOrdered ? `${idx++}. [${checked}]` : `- [${checked}]`)
                  : (isOrdered ? `${idx++}.` : '-');
                const bodyLines = childParts.join('').trim().split('\n');
                const formattedBody = bodyLines.map((l, lineIdx) => (lineIdx === 0 || !l ? l : `${itemIndent}${l}`)).join('\n');
                return `${prefix} ${formattedBody}`;
              })
              .join('\n');
            return `\n${items}\n\n`;
          }

          case 'table': {
            // Obtener solo filas directas (thead/tbody/tfoot/tr) sin capturar tablas anidadas
            const directRows = [];
            Array.from(node.children).forEach((child) => {
              const cTag = child.tagName.toLowerCase();
              if (cTag === 'tr') {
                directRows.push(child);
              } else if (cTag === 'thead' || cTag === 'tbody' || cTag === 'tfoot') {
                Array.from(child.children).forEach((grand) => {
                  if (grand.tagName.toLowerCase() === 'tr') directRows.push(grand);
                });
              }
            });

            if (directRows.length === 0) return '';

            const formatCell = (cell) => {
              const content = Array.from(cell.childNodes).map((ch) => nodeToMd(ch, false)).join('').trim();
              return content.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|');
            };

            const getRowCells = (row) => Array.from(row.children)
              .filter((c) => {
                const ct = c.tagName.toLowerCase();
                return ct === 'th' || ct === 'td';
              })
              .map(formatCell);

            const parsedRows = directRows.map(getRowCells).filter((r) => r.length > 0);
            if (parsedRows.length === 0) return '';

            const colCount = parsedRows.reduce((m, r) => Math.max(m, r.length), 0);
            const padRow = (r) => {
              const copy = r.slice();
              while (copy.length < colCount) copy.push('');
              return copy;
            };

            const headerCols = padRow(parsedRows[0]);
            let mdTable = `\n| ${headerCols.join(' | ')} |\n`;
            mdTable += `| ${headerCols.map(() => '---').join(' | ')} |\n`;

            for (let i = 1; i < parsedRows.length; i++) {
              const cols = padRow(parsedRows[i]);
              mdTable += `| ${cols.join(' | ')} |\n`;
            }
            return mdTable + '\n';
          }

          default:
            return childContent();
        }
      }

      const result = Array.from(body.childNodes).map((ch) => nodeToMd(ch, false)).join('');
      return result.replace(/\n{3,}/g, '\n\n').trim();
    } catch (e) {
      console.error('[MarkdownEngine] Error al convertir HTML a Markdown:', e);
      return htmlText;
    }
  }

  configureMarked();

  globalScope.MarkdownEngine = {
    parseMarkdown,
    compileToMoodleHtml,
    htmlToMarkdown,
    protectMathDelimiters,
    fallbackNativeParse
  };
})();
