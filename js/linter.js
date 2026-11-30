/**
 * Inspector heurístico de sintaxis crítica para entregas Moodle.
 * Escáner secuencial con contexto HTML/código, paridad de escapes LaTeX,
 * soporte de etiquetas multilínea y protección contra textos masivos.
 * @module linter
 * @version 3.2.5
 */
(() => {
  'use strict';

  const globalScope = typeof window !== 'undefined' ? window : globalThis;
  const MAX_SCAN_LINES = 25000;
  const MAX_SCAN_CHARS = 500000;
  const MIN_ERR_SNIPPET_LEN = 4;
  const TRACKED_TAGS = new Set(['table', 'pre', 'tr', 'td', 'th', 'div', 'a']);
  const VOID_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr'
  ]);
  const SVG_SELF_CLOSING_TAGS = new Set([
    'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse',
    'use', 'stop', 'animate', 'animatemotion', 'animatetransform', 'set',
    'fecolormatrix', 'fecomposite', 'feflood', 'fegaussianblur', 'femerge',
    'femergenode', 'feoffset'
  ]);
  const CLOSE_TAG_STICKY = /<\/([a-z][a-z0-9-]*)\s*>/iy;
  const OPEN_TAG_STICKY = /<([a-z][a-z0-9-]*)(?=\s|\/|>|$)/iy;
  const TAG_LABELS = {
    table: 'Etiqueta <table> sin cerrar (rompe la estructura de la página)',
    pre: 'Etiqueta <pre> sin cerrar (contagia formato de código)',
    tr: 'Etiqueta <tr> sin cerrar dentro de la tabla',
    td: 'Etiqueta <td> sin cerrar en celda de tabla',
    th: 'Etiqueta <th> sin cerrar en cabecera de tabla',
    div: 'Etiqueta <div> sin cerrar (desestructura bloques)',
    a: 'Etiqueta <a> sin cerrar (propaga enlace al resto del texto)'
  };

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
   * Busca el cierre válido de una fórmula inline `$ ... $` en la misma línea.
   * @param {string} line
   * @param {number} openIdx
   * @returns {number}
   */
  function findClosingInlineDollar(line, openIdx) {
    if (openIdx + 1 >= line.length || /\s/.test(line[openIdx + 1]) || line[openIdx + 1] === '$') {
      return -1;
    }
    let scan = openIdx + 1;
    while (scan < line.length) {
      const dollarIdx = line.indexOf('$', scan);
      if (dollarIdx === -1) return -1;
      if (isEscapedAt(line, dollarIdx)) {
        scan = dollarIdx + 1;
        continue;
      }
      if (line[dollarIdx + 1] === '$') {
        return -1;
      }
      if (dollarIdx === openIdx + 1 || /\s/.test(line[dollarIdx - 1])) {
        return -1;
      }
      const prefixSpan = line.slice(openIdx, dollarIdx + 1);
      if (/^\$\d+(?:[.,]\d+)?-\$$/.test(prefixSpan) && /^\d/.test(line.slice(dollarIdx + 1))) {
        return -1;
      }
      return dollarIdx;
    }
    return -1;
  }

  /**
   * Inspecciona errores críticos y advertencias de contexto en código Moodle.
   * @param {string} code
   * @param {HTMLElement|null} [previewEl=null]
   * @returns {{ error: { line: number, type: string, message: string } | null, warnings: string[] }}
   */
  function inspectDocument(code, previewEl = null) {
    const warnings = [];
    if (!code || typeof code !== 'string' || !code.trim()) {
      return { error: null, warnings };
    }

    try {
      const normalized = code.replace(/\r\n?/g, '\n');
      const lines = normalized.split('\n');
      let wasTruncated = lines.length > MAX_SCAN_LINES;
      const maxScanLines = Math.min(lines.length, MAX_SCAN_LINES);

      if (wasTruncated) {
        warnings.push(`Documento truncado en inspección (${MAX_SCAN_LINES} de ${lines.length} líneas)`);
      }

      const stacks = {
        table: [],
        pre: [],
        tr: [],
        td: [],
        th: [],
        div: [],
        a: []
      };
      const openDisplayMath = [];
      const openInlineMath = [];
      let openDollarDisplayLine = null;

      let orphanCloser = null;
      let aiResidual = null;

      // Estado multi-línea del escáner
      let inComment = false;
      let commentStartLine = null;
      let preDepth = 0;
      let codeDepth = 0;
      let inScript = false;
      let inStyle = false;
      let openTagState = null; // { tag: string, isClose: boolean, line: number, quote: string|null }
      let hasMathTokens = false;
      let scannedChars = 0;
      let effectiveScanLines = 0;
      const nonCodeLineFlags = new Array(maxScanLines).fill(false);

      for (let i = 0; i < maxScanLines; i++) {
        if (scannedChars >= MAX_SCAN_CHARS) {
          if (!wasTruncated) {
            wasTruncated = true;
            warnings.push(`Documento truncado en inspección (límite de ${MAX_SCAN_CHARS} caracteres)`);
          }
          break;
        }

        let line = lines[i];
        if (scannedChars + line.length > MAX_SCAN_CHARS) {
          line = line.slice(0, MAX_SCAN_CHARS - scannedChars);
          lines[i] = line;
          if (!wasTruncated) {
            wasTruncated = true;
            warnings.push(`Documento truncado en inspección (límite de ${MAX_SCAN_CHARS} caracteres)`);
          }
        }
        scannedChars += line.length + 1;
        effectiveScanLines = i + 1;

        const lineNum = i + 1;
        const inProtectedRaw = inComment || preDepth > 0 || codeDepth > 0 || inScript || inStyle;
        nonCodeLineFlags[i] = !inProtectedRaw;

        // 1. Residuos de bloques Markdown de IA fuera de comentarios/código/etiquetas abiertas
        if (!inProtectedRaw && !openTagState && !aiResidual) {
          if (/^[ \t]{0,3}(?:`{3,}|~{3,})/.test(line)) {
            aiResidual = {
              line: lineNum,
              type: 'Residuo IA',
              message: 'Bloque Markdown (``` / ~~~) no interpretado por Moodle'
            };
          }
        }

        // 2. Escaneo secuencial carácter por carácter para respetar orden intra-línea y contexto
        let j = 0;
        while (j < line.length) {
          if (inComment) {
            const closeIdx = line.indexOf('-->', j);
            if (closeIdx === -1) {
              j = line.length;
              break;
            }
            inComment = false;
            commentStartLine = null;
            if (preDepth === 0 && codeDepth === 0 && !inScript && !inStyle) {
              nonCodeLineFlags[i] = true;
            }
            j = closeIdx + 3;
            continue;
          }

          if (openTagState) {
            const ch = line[j];
            if (openTagState.quote) {
              if (ch === openTagState.quote) {
                openTagState.quote = null;
              }
              j += 1;
              continue;
            }
            if (ch === '"' || ch === "'") {
              openTagState.quote = ch;
              j += 1;
              continue;
            }
            if (ch === '>') {
              const tName = openTagState.tag;
              const startLine = openTagState.line;
              const isClose = openTagState.isClose;
              const isSelfClosing = j > 0 && line[j - 1] === '/' &&
                (VOID_TAGS.has(tName) || SVG_SELF_CLOSING_TAGS.has(tName));
              openTagState = null;

              if (isClose) {
                if (tName === 'pre') preDepth = Math.max(0, preDepth - 1);
                if (tName === 'code') codeDepth = Math.max(0, codeDepth - 1);
                if (tName === 'script') inScript = false;
                if (tName === 'style') inStyle = false;
                if (!inComment && preDepth === 0 && codeDepth === 0 && !inScript && !inStyle) {
                  nonCodeLineFlags[i] = true;
                }

                if (TRACKED_TAGS.has(tName)) {
                  const stack = stacks[tName];
                  if (stack.length > 0) {
                    stack.pop();
                  } else if (!orphanCloser) {
                    orphanCloser = {
                      line: lineNum,
                      type: 'HTML',
                      message: `Etiqueta </${tName}> de cierre huérfana (sin <${tName}> de apertura)`
                    };
                  }
                }
              } else if (!isSelfClosing) {
                const wasProtectedBeforeTag = inScript || inStyle || preDepth > 0 || codeDepth > 0;
                if (tName === 'pre') preDepth += 1;
                if (tName === 'code') codeDepth += 1;
                if (tName === 'script') inScript = true;
                if (tName === 'style') inStyle = true;

                if (TRACKED_TAGS.has(tName)) {
                  if (tName === 'pre') {
                    if (!inScript && !inStyle && codeDepth === 0) {
                      stacks.pre.push(startLine);
                    }
                  } else if (!wasProtectedBeforeTag) {
                    stacks[tName].push(startLine);
                  }
                }
              }

              j += 1;
              continue;
            }
            j += 1;
            continue;
          }

          const inActiveMath = openInlineMath.length > 0 || openDisplayMath.length > 0 || openDollarDisplayLine !== null;

          // Comentario HTML (incluye cierres abruptos HTML5 <!--> y <!--->)
          if (!inScript && !inStyle && preDepth === 0 && codeDepth === 0 && !inActiveMath && line.startsWith('<!--', j)) {
            if (line.startsWith('<!-->', j)) {
              j += 5;
              continue;
            }
            if (line.startsWith('<!--->', j)) {
              j += 6;
              continue;
            }
            inComment = true;
            commentStartLine = lineNum;
            j += 4;
            continue;
          }

          // Etiqueta HTML (apertura o cierre) solo fuera de expresiones LaTeX activas
          if (line[j] === '<' && !inActiveMath) {
            CLOSE_TAG_STICKY.lastIndex = j;
            const closeTagMatch = CLOSE_TAG_STICKY.exec(line);
            if (closeTagMatch) {
              const tName = closeTagMatch[1].toLowerCase();
              const insideCodeOrScript = (inScript && tName !== 'script') ||
                (inStyle && tName !== 'style') ||
                (preDepth > 0 && tName !== 'pre' && tName !== 'code') ||
                (codeDepth > 0 && tName !== 'code' && !(preDepth > 0 && tName === 'pre'));

              if (!insideCodeOrScript) {
                if (tName === 'pre') preDepth = Math.max(0, preDepth - 1);
                if (tName === 'code') codeDepth = Math.max(0, codeDepth - 1);
                if (tName === 'script') inScript = false;
                if (tName === 'style') inStyle = false;
                if (!inComment && preDepth === 0 && codeDepth === 0 && !inScript && !inStyle) {
                  nonCodeLineFlags[i] = true;
                }

                if (TRACKED_TAGS.has(tName)) {
                  const stack = stacks[tName];
                  if (stack.length > 0) {
                    stack.pop();
                  } else if (!orphanCloser) {
                    orphanCloser = {
                      line: lineNum,
                      type: 'HTML',
                      message: `Etiqueta </${tName}> de cierre huérfana (sin <${tName}> de apertura)`
                    };
                  }
                }
              }
              j += closeTagMatch[0].length;
              continue;
            }

            OPEN_TAG_STICKY.lastIndex = j;
            const openTagMatch = OPEN_TAG_STICKY.exec(line);
            if (openTagMatch) {
              const tName = openTagMatch[1].toLowerCase();
              const insideProtected = inScript || inStyle ||
                (preDepth > 0 && tName !== 'code' && tName !== 'pre') ||
                (codeDepth > 0 && tName !== 'code');
              if (!insideProtected) {
                openTagState = { tag: tName, isClose: false, line: lineNum, quote: null };
                j += openTagMatch[0].length;
                continue;
              }
            }
            j += 1;
            continue;
          }

          // Delimitadores LaTeX solo fuera de comentarios y código
          if (!inScript && !inStyle && preDepth === 0 && codeDepth === 0) {
            if (line[j] === '\\') {
              let bs = 0;
              while (j + bs < line.length && line[j + bs] === '\\') {
                bs += 1;
              }
              const nextChar = line[j + bs];
              if (bs % 2 === 1 && nextChar) {
                if (nextChar === '[') {
                  hasMathTokens = true;
                  openDisplayMath.push(lineNum);
                  j += bs + 1;
                  continue;
                }
                if (nextChar === ']') {
                  hasMathTokens = true;
                  if (openDisplayMath.length > 0) {
                    openDisplayMath.pop();
                  } else if (!orphanCloser) {
                    orphanCloser = {
                      line: lineNum,
                      type: 'LaTeX',
                      message: 'Delimitador de cierre \\] huérfano (sin fórmula \\[ de apertura)'
                    };
                  }
                  j += bs + 1;
                  continue;
                }
                if (nextChar === '(') {
                  hasMathTokens = true;
                  openInlineMath.push(lineNum);
                  j += bs + 1;
                  continue;
                }
                if (nextChar === ')') {
                  hasMathTokens = true;
                  if (openInlineMath.length > 0) {
                    openInlineMath.pop();
                  } else if (!orphanCloser) {
                    orphanCloser = {
                      line: lineNum,
                      type: 'LaTeX',
                      message: 'Delimitador de cierre \\) huérfano (sin fórmula \\( de apertura)'
                    };
                  }
                  j += bs + 1;
                  continue;
                }
                if (nextChar === '$') {
                  j += bs + 1;
                  continue;
                }
              }
              // Paridad par (ej. \\[1em] o \\(x)): avanzar solo las barras invertidas
              j += bs;
              continue;
            }

            if (line[j] === '$' && !isEscapedAt(line, j)) {
              if (line[j + 1] === '$') {
                hasMathTokens = true;
                if (openDollarDisplayLine === null) {
                  openDollarDisplayLine = lineNum;
                } else {
                  openDollarDisplayLine = null;
                }
                j += 2;
                continue;
              }
              if (!inActiveMath) {
                const inlineEnd = findClosingInlineDollar(line, j);
                if (inlineEnd !== -1) {
                  hasMathTokens = true;
                  j = inlineEnd + 1;
                  continue;
                }
              }
            }
          }

          j += 1;
        }
      }

      if (aiResidual) return { error: aiResidual, warnings };
      if (orphanCloser) return { error: orphanCloser, warnings };

      if (!wasTruncated) {
        if (inComment && commentStartLine !== null) {
          return {
            error: {
              line: commentStartLine,
              type: 'HTML',
              message: 'Comentario HTML <!-- sin cerrar (falta -->)'
            },
            warnings
          };
        }

        if (openTagState && TRACKED_TAGS.has(openTagState.tag)) {
          return {
            error: {
              line: openTagState.line,
              type: 'HTML',
              message: `Etiqueta <${openTagState.tag}> incompleta (falta '>' de cierre)`
            },
            warnings
          };
        }

        const tagPriority = ['table', 'pre', 'tr', 'td', 'th', 'div', 'a'];
        for (let k = 0; k < tagPriority.length; k++) {
          const tName = tagPriority[k];
          const stack = stacks[tName];
          if (stack.length > 0) {
            return {
              error: {
                line: stack[stack.length - 1],
                type: 'HTML',
                message: TAG_LABELS[tName]
              },
              warnings
            };
          }
        }

        if (openDisplayMath.length > 0) {
          return {
            error: {
              line: openDisplayMath[openDisplayMath.length - 1],
              type: 'LaTeX',
              message: 'Fórmula en bloque \\[ sin su cierre \\]'
            },
            warnings
          };
        }

        if (openInlineMath.length > 0) {
          return {
            error: {
              line: openInlineMath[openInlineMath.length - 1],
              type: 'LaTeX',
              message: 'Fórmula en línea \\( sin su cierre \\)'
            },
            warnings
          };
        }

        if (openDollarDisplayLine !== null) {
          return {
            error: {
              line: openDollarDisplayLine,
              type: 'LaTeX',
              message: 'Fórmula en bloque $$ sin su cierre $$'
            },
            warnings
          };
        }
      }

      // 4. Detección de fallos de compilación matemática (KaTeX / MathJax) en DOM
      const ELEMENT_NODE = typeof Node !== 'undefined' ? Node.ELEMENT_NODE : 1;
      if (previewEl && previewEl.nodeType === ELEMENT_NODE && typeof previewEl.querySelector === 'function') {
        try {
          const mathErrorNode = previewEl.querySelector('.katex-error, mjx-merror');
          if (mathErrorNode) {
            const rawErr = mathErrorNode.getAttribute('title') || mathErrorNode.textContent || '';
            const cleanErr = rawErr.replace(/^ParseError:\s*/i, '').replace(/^KaTeX parse error:\s*/i, '');
            let matchedLine = 1;

            const firstNonEmptyLine = (mathErrorNode.textContent || '')
              .split(/\r?\n/)
              .find((seg) => seg.trim().length > 0) || '';
            const errSnippet = firstNonEmptyLine.trim().slice(0, 20);

            let foundSpecific = false;
            if (errSnippet.length >= MIN_ERR_SNIPPET_LEN) {
              for (let i = 0; i < effectiveScanLines; i++) {
                if (nonCodeLineFlags[i] && lines[i].includes(errSnippet)) {
                  matchedLine = i + 1;
                  foundSpecific = true;
                  break;
                }
              }
            }
            if (!foundSpecific) {
              for (let i = 0; i < effectiveScanLines; i++) {
                if (nonCodeLineFlags[i] && /\\(?:\[|\()|\$\$|\\frac|\\sqrt|\\int|\\sum|\$(?!\s)[^$\n]+\$/.test(lines[i])) {
                  matchedLine = i + 1;
                  break;
                }
              }
            }

            return {
              error: {
                line: matchedLine,
                type: 'LaTeX',
                message: cleanErr ? `Sintaxis rota: ${cleanErr.slice(0, 120)}` : 'Error de sintaxis en fórmula matemática'
              },
              warnings
            };
          }

          // Advertir si hay fórmulas LaTeX pero el motor matemático CDN no cargó en el navegador
          if (hasMathTokens && typeof document !== 'undefined' &&
              typeof globalScope.renderMathInElement !== 'function' &&
              typeof globalScope.katex === 'undefined' &&
              typeof globalScope.MathJax === 'undefined' &&
              !previewEl.querySelector('.katex, mjx-container')) {
            const warnMsg = 'Motor matemático (KaTeX/MathJax) no disponible; validación LaTeX parcial.';
            warnings.push(warnMsg);
            if (typeof previewEl.setAttribute === 'function') {
              previewEl.setAttribute('data-math-engine-missing', 'true');
            }
            console.warn('[Linter]', warnMsg);
          } else if (typeof previewEl.removeAttribute === 'function') {
            previewEl.removeAttribute('data-math-engine-missing');
          }
        } catch (domErr) {
          console.warn('[Linter] Advertencia al inspeccionar nodos de error en DOM:', domErr);
        }
      }
    } catch (unexpectedErr) {
      console.error('[Linter] Error no crítico durante la inspección:', unexpectedErr);
      return { error: null, warnings };
    }

    return { error: null, warnings };
  }

  /**
   * Inspecciona errores críticos de sintaxis que alteran la entrega en Moodle.
   *
   * @param {string} code - Código fuente del editor.
   * @param {HTMLElement|null} previewEl - Contenedor de previsualización DOM.
   * @returns {{ line: number, type: string, message: string } | null}
   */
  function inspectCriticalErrors(code, previewEl) {
    return inspectDocument(code, previewEl).error;
  }

  globalScope.Linter = {
    inspectCriticalErrors,
    inspectDocument
  };
})();
