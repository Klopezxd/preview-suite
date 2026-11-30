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
  const TRACKED_TAGS = new Set(['table', 'pre', 'tr', 'td', 'th', 'div', 'a']);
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
      const wasTruncated = lines.length > MAX_SCAN_LINES;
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
      let preDepth = 0;
      let codeDepth = 0;
      let inScript = false;
      let inStyle = false;
      let openTagState = null; // { tag: string, isClose: boolean, line: number, quote: string|null }
      let hasMathTokens = false;
      const nonCodeLineFlags = new Array(maxScanLines).fill(false);

      for (let i = 0; i < maxScanLines; i++) {
        const line = lines[i];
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
              const isSelfClosing = j > 0 && line[j - 1] === '/';
              const tName = openTagState.tag;
              const startLine = openTagState.line;
              const isClose = openTagState.isClose;
              openTagState = null;

              if (isClose) {
                if (tName === 'pre') preDepth = Math.max(0, preDepth - 1);
                if (tName === 'code') codeDepth = Math.max(0, codeDepth - 1);
                if (tName === 'script') inScript = false;
                if (tName === 'style') inStyle = false;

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
                if (tName === 'pre') preDepth += 1;
                if (tName === 'code') codeDepth += 1;
                if (tName === 'script') inScript = true;
                if (tName === 'style') inStyle = true;

                if (TRACKED_TAGS.has(tName) && !(preDepth > (tName === 'pre' ? 1 : 0) || codeDepth > (tName === 'code' ? 1 : 0))) {
                  stacks[tName].push(startLine);
                }
              }

              j += 1;
              continue;
            }
            j += 1;
            continue;
          }

          // Comentario HTML
          if (!inScript && !inStyle && preDepth === 0 && codeDepth === 0 && line.startsWith('<!--', j)) {
            inComment = true;
            j += 4;
            continue;
          }

          // Etiqueta HTML (apertura o cierre)
          if (line[j] === '<') {
            const closeTagMatch = line.slice(j).match(/^<\/([a-z][a-z0-9-]*)\s*>/i);
            if (closeTagMatch) {
              const tName = closeTagMatch[1].toLowerCase();
              const insideCodeOrScript = (inScript && tName !== 'script') ||
                (inStyle && tName !== 'style') ||
                (preDepth > 0 && tName !== 'pre' && tName !== 'code') ||
                (codeDepth > 0 && tName !== 'code' && tName !== 'pre');

              if (!insideCodeOrScript) {
                if (tName === 'pre') preDepth = Math.max(0, preDepth - 1);
                if (tName === 'code') codeDepth = Math.max(0, codeDepth - 1);
                if (tName === 'script') inScript = false;
                if (tName === 'style') inStyle = false;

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

            const openTagMatch = line.slice(j).match(/^<([a-z][a-z0-9-]*)(?=\s|\/|>|$)/i);
            if (openTagMatch) {
              const tName = openTagMatch[1].toLowerCase();
              const insideProtected = inScript || inStyle || (preDepth > 0 && tName !== 'code' && tName !== 'pre') || codeDepth > 0;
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
              }
              // Paridad par (ej. \\[1em] o \\(x)): avanzar solo las barras invertidas
              j += bs;
              continue;
            }

            if (line[j] === '$' && line[j + 1] === '$') {
              hasMathTokens = true;
              if (openDollarDisplayLine === null) {
                openDollarDisplayLine = lineNum;
              } else {
                openDollarDisplayLine = null;
              }
              j += 2;
              continue;
            }
          }

          j += 1;
        }
      }

      if (aiResidual) return { error: aiResidual, warnings };
      if (orphanCloser) return { error: orphanCloser, warnings };

      if (!wasTruncated) {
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
            if (errSnippet) {
              for (let i = 0; i < maxScanLines; i++) {
                if (nonCodeLineFlags[i] && lines[i].includes(errSnippet)) {
                  matchedLine = i + 1;
                  foundSpecific = true;
                  break;
                }
              }
            }
            if (!foundSpecific) {
              for (let i = 0; i < maxScanLines; i++) {
                if (nonCodeLineFlags[i] && /\\(?:\[|\()|\$\$|\\frac|\\sqrt|\\int|\\sum/.test(lines[i])) {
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
