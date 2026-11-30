/**
 * Controlador principal de la aplicación (Academic Preview Suite).
 * Arquitectura endurecida frente a XSS, fallos de CDN, condiciones de carrera,
 * restricciones de almacenamiento y fugas de memoria.
 * @module app
 * @version 3.2.6
 */
(() => {
  'use strict';

  // --- 0. Carga segura de configuración global ---
  const rawAppConfig = window.APP_CONFIG && typeof window.APP_CONFIG === 'object' ? window.APP_CONFIG : null;
  if (!rawAppConfig) {
    console.error('[AcademicSuite] window.APP_CONFIG no está disponible; usando valores mínimos de respaldo.');
  }

  const CONFIG = (rawAppConfig && rawAppConfig.CONFIG && typeof rawAppConfig.CONFIG === 'object')
    ? rawAppConfig.CONFIG
    : {};
  const cfg = (key, fallback) => (CONFIG[key] !== undefined ? CONFIG[key] : fallback);
  const AUTO_CLOSE_MAP = (rawAppConfig && rawAppConfig.AUTO_CLOSE_MAP && typeof rawAppConfig.AUTO_CLOSE_MAP === 'object')
    ? rawAppConfig.AUTO_CLOSE_MAP
    : {};
  const CLOSING_DELIMITERS = (rawAppConfig && rawAppConfig.CLOSING_DELIMITERS instanceof Set)
    ? rawAppConfig.CLOSING_DELIMITERS
    : new Set(Object.values(AUTO_CLOSE_MAP));
  const DEFAULT_MOODLE_TEMPLATE = (rawAppConfig && typeof rawAppConfig.DEFAULT_MOODLE_TEMPLATE === 'string')
    ? rawAppConfig.DEFAULT_MOODLE_TEMPLATE
    : '';
  const DEFAULT_MARKDOWN_TEMPLATE = (rawAppConfig && typeof rawAppConfig.DEFAULT_MARKDOWN_TEMPLATE === 'string')
    ? rawAppConfig.DEFAULT_MARKDOWN_TEMPLATE
    : '';

  // --- 1. Capa Segura de Almacenamiento Local (SafeStorage) ---
  const SafeStorage = {
    get: (key, defaultValue = null) => {
      try {
        const item = localStorage.getItem(key);
        return item !== null ? item : defaultValue;
      } catch (e) {
        console.warn('[SafeStorage] Acceso a localStorage restringido:', e);
        return defaultValue;
      }
    },
    set: (key, value) => {
      try {
        localStorage.setItem(key, value);
        return true;
      } catch (e) {
        console.warn('[SafeStorage] No se pudo persistir en localStorage:', e);
        return false;
      }
    }
  };

  // --- 2. Estado Reactivo y Buffers de Memoria ---
  const state = {
    currentMode: 'moodle', // 'moodle' | 'markdown'
    isHubVisible: true,
    fontSize: cfg('DEFAULT_FONT_SIZE', 14),
    previewZoom: cfg('DEFAULT_PREVIEW_ZOOM', 100),
    isPreviewFullscreen: false,
    zoomPulseTimer: null,
    previewZoomPulseTimer: null,
    isDarkMode: false,
    debounceTimer: null,
    toastTimer: null,
    copyCodeTimer: null,
    katexPollTimer: null,
    currentError: null,
    isSecurityBlocked: false,
    isResizing: false,
    isInitialized: false,
    lastLineCount: null,
    lastErrorLine: null,
    activeModal: null, // { element, opener }
    purifyHooksConfigured: false,
    activeSanitizeContext: null,
    mermaidRenderToken: 0,
    lastMermaidTheme: null,
    mermaidLoadTimedOut: false,
    missingLibsAtBoot: { katex: false, prism: false, mermaid: false },

    buffers: {
      moodle: DEFAULT_MOODLE_TEMPLATE,
      markdown: DEFAULT_MARKDOWN_TEMPLATE
    },

    history: {
      moodle: { stack: [DEFAULT_MOODLE_TEMPLATE], index: 0, recordTimer: null, isUndoing: false },
      markdown: { stack: [DEFAULT_MARKDOWN_TEMPLATE], index: 0, recordTimer: null, isUndoing: false }
    }
  };

  const buttonFeedbackTimers = new WeakMap();
  const buttonZoomRafIds = new WeakMap();

  // --- 3. Caché de Referencias del DOM ---
  let DOM = {};

  function cacheDOMElements() {
    DOM = {
      // Pantalla Hub
      hubScreen: document.getElementById('hub-screen'),
      cardModeMoodle: document.getElementById('card-mode-moodle'),
      cardModeMarkdown: document.getElementById('card-mode-markdown'),

      // Espacio de trabajo y barra superior
      appWorkspace: document.getElementById('app'),
      topbar: document.querySelector('.topbar'),
      statusbar: document.querySelector('.statusbar'),
      mobileViewNav: document.getElementById('mobile-view-nav'),
      brandTitle: document.getElementById('brand-title'),
      brandIcon: document.getElementById('brand-icon'),
      brandIconSvg: document.getElementById('brand-icon-svg'),
      btnSwitchMode: document.getElementById('btn-switch-mode'),
      switchModeLabel: document.getElementById('switch-mode-label'),
      switchModeIcon: document.getElementById('switch-mode-icon'),

      // Editor y Lienzo
      editor: document.getElementById('editor'),
      lineNumbers: document.getElementById('line-numbers'),
      editorWrap: document.getElementById('editor-wrap'),
      previewInner: document.getElementById('preview-inner'),
      previewWrap: document.getElementById('preview-wrap'),
      emptyState: document.getElementById('empty-state'),

      // Barra de telemetría y estado
      statusPill: document.getElementById('status-pill'),
      statusTxt: document.getElementById('status-txt'),
      statusLive: document.getElementById('status-live'),
      charCount: document.getElementById('char-count'),
      lastUpdate: document.getElementById('last-update'),
      themeIcon: document.getElementById('theme-icon'),
      themeText: document.getElementById('theme-text'),

      // Paneles y divisor
      panels: document.getElementById('panels'),
      leftPanel: document.getElementById('left-panel'),
      rightPanel: document.getElementById('right-panel'),
      resizer: document.getElementById('resizer'),
      btnViewSplit: document.getElementById('btn-view-split'),
      btnViewEditor: document.getElementById('btn-view-editor'),
      btnViewPreview: document.getElementById('btn-view-preview'),

      // Retroalimentación y modales
      toast: document.getElementById('toast'),
      toastMsg: document.getElementById('toast-msg'),
      shortcutsModal: document.getElementById('shortcuts-modal'),
      modeSwitchModal: document.getElementById('mode-switch-modal'),
      modeSwitchTitle: document.getElementById('mode-switch-title'),
      btnOptTransform: document.getElementById('btn-opt-transform'),
      optTransformTitle: document.getElementById('opt-transform-title'),
      optTransformDesc: document.getElementById('opt-transform-desc'),
      btnOptClean: document.getElementById('btn-opt-clean'),
      btnCloseModeModal: document.getElementById('btn-close-mode-modal'),
      btnCancelModeModal: document.getElementById('btn-cancel-mode-modal'),
      rickrollModal: document.getElementById('rickroll-modal'),
      btnCloseRickroll: document.getElementById('btn-close-rickroll'),
      btnRickrollOk: document.getElementById('btn-rickroll-ok'),
      versionBadge: document.getElementById('version-badge'),
      antigravityBadge: document.getElementById('antigravity-badge'),
      fileInput: document.getElementById('file-input'),
      dropOverlay: document.getElementById('drop-overlay'),

      // Botonera de herramientas
      btnResetTemplate: document.getElementById('btn-reset-template'),
      btnClearEditor: document.getElementById('btn-clear-editor'),
      btnToggleTheme: document.getElementById('btn-toggle-theme'),
      btnOpenFile: document.getElementById('btn-open-file'),
      btnSaveFile: document.getElementById('btn-save-file'),
      btnPrint: document.getElementById('btn-print'),
      btnCopyCode: document.getElementById('btn-copy-code'),
      btnUndo: document.getElementById('btn-undo'),
      btnShowShortcuts: document.getElementById('btn-show-shortcuts'),
      btnCloseModal: document.getElementById('btn-close-modal'),

      // Controles y popovers de escala tipográfica y zoom
      btnFontReset: document.getElementById('btn-font-reset'),
      labelFontSize: document.getElementById('label-font-size'),
      editorZoomPopover: document.getElementById('editor-zoom-popover'),
      btnFontPopoverDec: document.getElementById('btn-font-popover-dec'),
      valFontPopover: document.getElementById('val-font-popover'),
      btnFontPopoverInc: document.getElementById('btn-font-popover-inc'),
      btnFontPopoverReset: document.getElementById('btn-font-popover-reset'),

      btnPreviewZoomReset: document.getElementById('btn-preview-zoom-reset'),
      labelPreviewZoom: document.getElementById('label-preview-zoom'),
      previewZoomPopover: document.getElementById('preview-zoom-popover'),
      btnPreviewPopoverDec: document.getElementById('btn-preview-popover-dec'),
      valPreviewPopover: document.getElementById('val-preview-popover'),
      btnPreviewPopoverInc: document.getElementById('btn-preview-popover-inc'),
      btnPreviewPopoverReset: document.getElementById('btn-preview-popover-reset'),
      btnToggleFullscreen: document.getElementById('btn-toggle-fullscreen-preview'),
      iconFullscreenState: document.getElementById('icon-fullscreen-state'),
      labelFullscreenPreview: document.getElementById('label-fullscreen-preview'),
      previewCard: document.getElementById('preview-card')
    };
  }

  // --- Utilidades generales ---

  function setContainerInteractive(el, isInteractive) {
    if (!el) return;
    if (isInteractive) {
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
    } else {
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
    }
  }

  function setSvgUseHref(svgEl, iconHref) {
    if (!svgEl) return;
    let useEl = svgEl.querySelector('use');
    if (!useEl) {
      useEl = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      svgEl.appendChild(useEl);
    }
    useEl.setAttribute('href', iconHref);
  }

  function safeDecodeURIComponent(encoded) {
    if (!encoded || typeof encoded !== 'string') return '';
    try {
      return decodeURIComponent(encoded);
    } catch (err) {
      console.warn('[Mermaid] Código URI malformado en data-mermaid-code:', err);
      return '';
    }
  }

  function extractMermaidCode(block) {
    if (!block) return '';
    if (block.dataset && block.dataset.mermaidCode) {
      return safeDecodeURIComponent(block.dataset.mermaidCode);
    }
    const rawEl = block.querySelector('.mermaid-raw');
    return rawEl ? rawEl.textContent : '';
  }

  function escapeHtml(str) {
    if (!str || typeof str !== 'string') return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function countTextMetrics(text) {
    if (!text) return { totalChars: 0, totalWords: 0, totalLines: 1 };
    const len = text.length;
    let totalLines = 1;
    let totalWords = 0;
    let inWord = false;

    for (let i = 0; i < len; i++) {
      const code = text.charCodeAt(i);
      if (code === 10) totalLines++;
      const isWhitespace =
        code <= 32 ||
        code === 160 ||
        code === 0xfeff ||
        (code >= 0x2000 && code <= 0x200b) ||
        code === 0x3000;
      if (isWhitespace) {
        inWord = false;
      } else if (!inWord) {
        inWord = true;
        totalWords++;
      }
    }

    return { totalChars: len, totalWords, totalLines };
  }

  function hasAnyOpenPopover() {
    return Boolean(
      (DOM.editorZoomPopover && DOM.editorZoomPopover.classList.contains('open')) ||
      (DOM.previewZoomPopover && DOM.previewZoomPopover.classList.contains('open'))
    );
  }

  function isWorkspaceBlocked() {
    return state.isHubVisible || Boolean(state.activeModal);
  }

  // --- 4. Gestión del Hub, Modales y Conmutación de Modos ---

  function getFocusableElements(container) {
    if (!container) return [];
    const selector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll(selector)).filter((el) => {
      return !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && el.offsetParent !== null;
    });
  }

  function openModal(modalEl, preferredFocusEl = null) {
    if (!modalEl) return;
    if (state.activeModal && state.activeModal.element === modalEl) return;

    closeAllZoomPopovers();
    if (state.activeModal) {
      closeActiveModal({ restoreFocus: false });
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.activeModal = { element: modalEl, opener };
    modalEl.classList.add('open');

    setContainerInteractive(DOM.appWorkspace, false);
    setContainerInteractive(DOM.hubScreen, false);

    const focusTarget = (preferredFocusEl && !preferredFocusEl.disabled)
      ? preferredFocusEl
      : (getFocusableElements(modalEl)[0] || modalEl);

    if (focusTarget === modalEl && !modalEl.hasAttribute('tabindex')) {
      modalEl.setAttribute('tabindex', '-1');
    }
    if (focusTarget && typeof focusTarget.focus === 'function') {
      focusTarget.focus();
    }
  }

  function closeActiveModal({ restoreFocus = true } = {}) {
    if (!state.activeModal) return;
    const { element, opener } = state.activeModal;
    state.activeModal = null;

    if (element) {
      element.classList.remove('open');
    }

    if (state.isHubVisible) {
      setContainerInteractive(DOM.hubScreen, true);
      setContainerInteractive(DOM.appWorkspace, false);
    } else {
      setContainerInteractive(DOM.hubScreen, false);
      setContainerInteractive(DOM.appWorkspace, true);
    }

    if (restoreFocus && opener && document.contains(opener) && typeof opener.focus === 'function') {
      opener.focus();
    }
  }

  function syncLineNumbersScroll() {
    if (DOM.lineNumbers && DOM.editor) {
      DOM.lineNumbers.scrollTop = DOM.editor.scrollTop;
    }
  }

  /**
   * Restablece el cursor y el desplazamiento al inicio del documento (línea 1, col 1).
   */
  function resetEditorScrollToTop({ resetSelection = true, resetPreview = true } = {}) {
    if (DOM.editor) {
      if (resetSelection && typeof DOM.editor.setSelectionRange === 'function') {
        try { DOM.editor.setSelectionRange(0, 0); } catch (_) {}
      }
      DOM.editor.scrollTop = 0;
      DOM.editor.scrollLeft = 0;
    }
    if (DOM.lineNumbers) {
      DOM.lineNumbers.scrollTop = 0;
    }
    if (resetPreview && DOM.previewWrap) {
      DOM.previewWrap.scrollTop = 0;
      DOM.previewWrap.scrollLeft = 0;
    }
  }

  function showHub() {
    if (state.isPreviewFullscreen) {
      togglePreviewFullscreen(false);
    }
    flushPendingHistory();
    closeActiveModal({ restoreFocus: false });
    closeAllZoomPopovers();
    clearTimeout(state.debounceTimer);
    clearPendingHistoryTimers();
    state.mermaidRenderToken++;
    state.isHubVisible = true;

    if (DOM.hubScreen) DOM.hubScreen.classList.remove('hidden');
    setContainerInteractive(DOM.hubScreen, true);
    setContainerInteractive(DOM.appWorkspace, false);

    if (window.location.hash) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }

  function selectMode(mode) {
    if (mode !== 'moodle' && mode !== 'markdown') mode = 'moodle';

    if (!state.isHubVisible && state.currentMode !== mode) {
      flushPendingHistory(state.history[state.currentMode]);
    }
    clearTimeout(state.debounceTimer);
    clearPendingHistoryTimers();
    state.mermaidRenderToken++;

    closeActiveModal({ restoreFocus: false });
    closeAllZoomPopovers();

    state.currentMode = mode;
    state.isHubVisible = false;
    state.currentError = null;
    updateLineNumbers(null);
    state.lastLineCount = null;
    state.lastErrorLine = null;

    if (DOM.hubScreen) DOM.hubScreen.classList.add('hidden');
    setContainerInteractive(DOM.hubScreen, false);
    setContainerInteractive(DOM.appWorkspace, true);

    updateModeUI();
    if (DOM.editor) {
      DOM.editor.value = state.buffers[mode] !== undefined ? state.buffers[mode] : '';
      resetEditorScrollToTop();
      try {
        DOM.editor.focus({ preventScroll: true });
      } catch (_) {
        DOM.editor.focus();
      }
      resetEditorScrollToTop({ resetSelection: false });
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => resetEditorScrollToTop({ resetSelection: false }));
      }
    }
    updateLineNumbers(null);
    syncLineNumbersScroll();
    renderPreview();
    updateUndoButtonState();

    if (window.location.hash !== `#${mode}`) {
      window.location.hash = mode;
    }
  }

  function openModeSwitchModal() {
    openModal(DOM.modeSwitchModal, DOM.btnOptTransform);
  }

  function closeModeSwitchModal() {
    if (state.activeModal && state.activeModal.element === DOM.modeSwitchModal) {
      closeActiveModal();
    }
  }

  function handleSmartModeSwitch() {
    const isMoodle = state.currentMode === 'moodle';
    const targetMode = isMoodle ? 'markdown' : 'moodle';
    const targetName = isMoodle ? 'Markdown' : 'Moodle (HTML)';
    const currentCode = DOM.editor ? DOM.editor.value.trim() : '';
    const defaultTemplate = (isMoodle ? DEFAULT_MOODLE_TEMPLATE : DEFAULT_MARKDOWN_TEMPLATE).trim();

    if (!currentCode || currentCode === defaultTemplate) {
      const cleanTpl = targetMode === 'moodle' ? DEFAULT_MOODLE_TEMPLATE : DEFAULT_MARKDOWN_TEMPLATE;
      if (state.buffers[targetMode] === undefined || state.buffers[targetMode] === cleanTpl) {
        resetModeBufferAndHistory(targetMode, cleanTpl);
      }
      selectMode(targetMode);
      showToast(`Modo cambiado a ${targetName}`);
      return;
    }

    if (DOM.modeSwitchTitle) {
      DOM.modeSwitchTitle.textContent = `Cambiar a Modo ${targetName}`;
    }
    if (DOM.optTransformTitle) {
      DOM.optTransformTitle.textContent = `✨ Transformar a ${targetName}`;
    }
    if (DOM.optTransformDesc) {
      DOM.optTransformDesc.textContent = isMoodle
        ? 'Convierte tu código HTML y fórmulas a Markdown para seguir editando.'
        : 'Compila tu Markdown y fórmulas a código HTML continuo para Moodle.';
    }

    openModeSwitchModal();
  }

  function executeTransform() {
    closeModeSwitchModal();
    const isMoodle = state.currentMode === 'moodle';
    const currentCode = DOM.editor ? DOM.editor.value : '';
    state.currentError = null;
    updateLineNumbers(null);

    if (isMoodle) {
      const converted = (window.MarkdownEngine && typeof window.MarkdownEngine.htmlToMarkdown === 'function')
        ? window.MarkdownEngine.htmlToMarkdown(currentCode)
        : currentCode;
      resetModeBufferAndHistory('markdown', converted);
      selectMode('markdown');
      showToast('Contenido transformado a Markdown');
    } else {
      const compiled = (window.MarkdownEngine && typeof window.MarkdownEngine.compileToMoodleHtml === 'function')
        ? window.MarkdownEngine.compileToMoodleHtml(currentCode, DOM.previewInner)
        : currentCode;
      resetModeBufferAndHistory('moodle', compiled);
      selectMode('moodle');
      showToast('Contenido transformado a Moodle HTML');
    }
  }

  function executeCleanSwitch() {
    closeModeSwitchModal();
    const isMoodle = state.currentMode === 'moodle';
    const targetMode = isMoodle ? 'markdown' : 'moodle';
    const targetName = isMoodle ? 'Markdown' : 'Moodle (HTML)';
    const cleanTpl = targetMode === 'moodle' ? DEFAULT_MOODLE_TEMPLATE : DEFAULT_MARKDOWN_TEMPLATE;

    state.currentError = null;
    updateLineNumbers(null);
    resetModeBufferAndHistory(targetMode, cleanTpl);
    selectMode(targetMode);
    showToast(`Modo cambiado a ${targetName} (lienzo limpio)`);
  }

  function setBrandTitleText(titleText) {
    if (!DOM.brandTitle) return;
    const explicitLabel = DOM.brandTitle.querySelector('.brand-title-text');
    if (explicitLabel) {
      explicitLabel.textContent = titleText;
      return;
    }
    if (!DOM.brandTitle.children || DOM.brandTitle.children.length === 0) {
      DOM.brandTitle.textContent = titleText;
      return;
    }
    const textNodes = Array.from(DOM.brandTitle.childNodes).filter(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0
    );
    if (textNodes.length > 0) {
      textNodes[textNodes.length - 1].textContent = ` ${titleText}`;
      return;
    }
    const labelEl = Array.from(DOM.brandTitle.children).find((el) => el.id !== 'brand-icon');
    if (labelEl) {
      labelEl.textContent = titleText;
    } else {
      DOM.brandTitle.appendChild(document.createTextNode(` ${titleText}`));
    }
  }

  function updateModeUI() {
    const isMoodle = state.currentMode === 'moodle';
    const titleText = isMoodle ? 'Previsualizador Moodle' : 'Previsualizador Markdown';

    setBrandTitleText(titleText);
    setSvgUseHref(DOM.brandIconSvg, isMoodle ? '#icon-school' : '#icon-markdown');

    if (DOM.btnSwitchMode) {
      const switchLabel = isMoodle ? 'Cambiar a Modo Markdown' : 'Cambiar a Modo Moodle';
      DOM.btnSwitchMode.title = switchLabel;
      DOM.btnSwitchMode.setAttribute('aria-label', switchLabel);
      DOM.btnSwitchMode.classList.toggle('switch-to-markdown', isMoodle);
      DOM.btnSwitchMode.classList.toggle('switch-to-moodle', !isMoodle);
    }

    if (DOM.switchModeLabel) {
      DOM.switchModeLabel.textContent = isMoodle ? 'Modo Markdown' : 'Modo Moodle';
    }

    setSvgUseHref(DOM.switchModeIcon, isMoodle ? '#icon-markdown' : '#icon-school');

    if (DOM.btnSaveFile) {
      DOM.btnSaveFile.title = isMoodle ? 'Descargar como archivo .html' : 'Descargar como archivo .md';
    }

    if (DOM.editor) {
      DOM.editor.placeholder = isMoodle
        ? 'Escribe o pega aquí tu código HTML con fórmulas LaTeX (\\( ... \\), \\[ ... \\])...'
        : 'Escribe aquí en formato Markdown con fórmulas LaTeX ($$ ... $$, \\( ... \\))...';
    }

    document.title = `${titleText} | Suite`;
  }

  // --- 5. Sistema de Historial (Undo / Redo) ---

  function getActiveHistory() {
    return state.history[state.currentMode];
  }

  function clearPendingHistoryTimers() {
    Object.values(state.history).forEach((entry) => {
      if (entry && entry.recordTimer) {
        clearTimeout(entry.recordTimer);
        entry.recordTimer = null;
      }
    });
  }

  function resetModeBufferAndHistory(mode, initialContent) {
    const existing = state.history[mode];
    if (existing && existing.recordTimer) {
      clearTimeout(existing.recordTimer);
      existing.recordTimer = null;
    }
    state.buffers[mode] = initialContent;
    state.history[mode] = {
      stack: [initialContent],
      index: 0,
      recordTimer: null,
      isUndoing: false
    };
  }

  function pushToHistoryStack(h, content) {
    if (!h) return;
    if (h.index >= 0 && h.stack[h.index] === content) return;

    h.stack = h.stack.slice(0, h.index + 1);
    h.stack.push(content);

    if (h.stack.length > cfg('HISTORY_LIMIT', 50)) {
      h.stack.shift();
    } else {
      h.index++;
    }
  }

  function flushPendingHistory(h = getActiveHistory()) {
    if (!h || !DOM.editor) return false;
    let flushed = false;
    if (h.recordTimer) {
      clearTimeout(h.recordTimer);
      h.recordTimer = null;
    }
    if (DOM.editor.value !== h.stack[h.index]) {
      pushToHistoryStack(h, DOM.editor.value);
      flushed = true;
    }
    return flushed;
  }

  function pushHistoryState(content, immediate = false) {
    const mode = state.currentMode;
    const h = state.history[mode];
    if (!h || h.isUndoing) return;

    const commit = () => {
      h.recordTimer = null;
      pushToHistoryStack(h, content);
      if (state.currentMode === mode) {
        updateUndoButtonState();
      }
    };

    clearTimeout(h.recordTimer);
    if (immediate) {
      commit();
    } else {
      h.recordTimer = setTimeout(commit, cfg('HISTORY_DEBOUNCE_MS', 300));
      if (state.currentMode === mode) {
        updateUndoButtonState();
      }
    }
  }

  function commitEditorChange(newValue, { immediate = false, renderNow = false } = {}) {
    if (!DOM.editor) return;
    if (DOM.editor.value !== newValue) {
      DOM.editor.value = newValue;
    }
    state.buffers[state.currentMode] = newValue;
    pushHistoryState(newValue, immediate);
    if (renderNow) {
      clearTimeout(state.debounceTimer);
      renderPreview();
    } else {
      schedulePreviewUpdate();
    }
  }

  function undoChange() {
    const h = getActiveHistory();
    if (!h || !DOM.editor) return;

    flushPendingHistory(h);

    if (h.index > 0) {
      h.isUndoing = true;
      h.index--;
      DOM.editor.value = h.stack[h.index];
      state.buffers[state.currentMode] = DOM.editor.value;
      syncLineNumbersScroll();
      schedulePreviewUpdate();
      showToast('Acción deshecha');
      h.isUndoing = false;
      updateUndoButtonState();
    } else {
      updateUndoButtonState();
      showToast('No hay más acciones para deshacer');
    }
  }

  function redoChange() {
    const h = getActiveHistory();
    if (!h || !DOM.editor) return;

    flushPendingHistory(h);

    if (h.index < h.stack.length - 1) {
      h.isUndoing = true;
      h.index++;
      DOM.editor.value = h.stack[h.index];
      state.buffers[state.currentMode] = DOM.editor.value;
      syncLineNumbersScroll();
      schedulePreviewUpdate();
      showToast('Acción rehecha');
      h.isUndoing = false;
      updateUndoButtonState();
    } else {
      updateUndoButtonState();
      showToast('No hay acciones para rehacer');
    }
  }

  function updateUndoButtonState() {
    const h = getActiveHistory();
    const hasPendingEdit = Boolean(h && DOM.editor && !state.isHubVisible && DOM.editor.value !== h.stack[h.index]);
    const canUndo = Boolean(h && (h.index > 0 || hasPendingEdit));

    if (DOM.btnUndo) {
      DOM.btnUndo.disabled = !canUndo;
      DOM.btnUndo.setAttribute('aria-disabled', canUndo ? 'false' : 'true');
      DOM.btnUndo.style.opacity = canUndo ? '1' : '0.45';
      DOM.btnUndo.style.pointerEvents = canUndo ? 'auto' : 'none';
    }
  }

  // --- 6. Sanitización Segura y Motor de Renderizado ---

  function configureDOMPurifyHooks() {
    if (state.purifyHooksConfigured) return;
    if (!window.DOMPurify || typeof window.DOMPurify.addHook !== 'function') return;

    window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (!node || !node.tagName) return;
      if (!state.activeSanitizeContext) return;
      const tag = node.tagName.toLowerCase();

      if (tag === 'use') {
        if (state.activeSanitizeContext !== 'markdown') {
          if (node.parentNode) node.parentNode.removeChild(node);
          return;
        }
        const href = node.getAttribute('href') || '';
        const xlinkHref = node.getAttribute('xlink:href') || '';
        const targetHref = href || xlinkHref;
        const isSafeInternalIcon = /^#icon-[a-z0-9-]+$/i.test(targetHref);
        const hasMismatchXlink = href && xlinkHref && href !== xlinkHref;
        if (!isSafeInternalIcon || hasMismatchXlink) {
          if (node.parentNode) node.parentNode.removeChild(node);
          return;
        }
      }

      if (node.hasAttribute('target')) {
        node.setAttribute('rel', 'noopener noreferrer');
      }

      if (state.activeSanitizeContext === 'moodle') {
        if (node.hasAttribute('data-mermaid-code')) node.removeAttribute('data-mermaid-code');
        if (node.hasAttribute('data-alert-type')) node.removeAttribute('data-alert-type');
      }
    });

    state.purifyHooksConfigured = true;
  }

  function isDOMPurifyAvailable() {
    return Boolean(window.DOMPurify && typeof window.DOMPurify.sanitize === 'function');
  }

  function sanitizePreviewHtml(rawHtml, mode) {
    if (!isDOMPurifyAvailable()) {
      return null;
    }
    configureDOMPurifyHooks();

    const isMarkdown = mode === 'markdown';
    const prevContext = state.activeSanitizeContext;
    state.activeSanitizeContext = isMarkdown ? 'markdown' : 'moodle';

    try {
      const purifyConfig = {
        USE_PROFILES: { html: true, svg: true, mathMl: true },
        ADD_ATTR: isMarkdown
          ? ['target', 'data-mermaid-code', 'data-alert-type', 'checked', 'disabled', 'start']
          : ['target', 'checked', 'disabled', 'start'],
        ADD_TAGS: isMarkdown ? ['use'] : []
      };
      if (!isMarkdown) {
        purifyConfig.FORBID_TAGS = [
          'style', 'form', 'input', 'textarea', 'select', 'option',
          'button', 'iframe', 'object', 'embed', 'base', 'meta', 'link'
        ];
      }
      return window.DOMPurify.sanitize(rawHtml, purifyConfig);
    } finally {
      state.activeSanitizeContext = prevContext;
    }
  }

  function sanitizeMermaidSvg(svgCode) {
    if (!isDOMPurifyAvailable()) {
      return null;
    }
    configureDOMPurifyHooks();

    const prevContext = state.activeSanitizeContext;
    state.activeSanitizeContext = 'mermaid';

    try {
      return window.DOMPurify.sanitize(svgCode, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'form']
      });
    } finally {
      state.activeSanitizeContext = prevContext;
    }
  }

  function renderFailClosedFallback(rawContent, reasonMsg) {
    if (!DOM.previewInner) return;
    DOM.previewInner.textContent = '';

    const banner = document.createElement('div');
    banner.className = 'mermaid-syntax-hint';
    const body = document.createElement('div');
    body.className = 'mermaid-hint-body';
    const title = document.createElement('strong');
    title.textContent = 'Vista previa HTML bloqueada por seguridad';
    const desc = document.createElement('span');
    desc.textContent = reasonMsg;
    body.appendChild(title);
    body.appendChild(desc);
    banner.appendChild(body);

    const pre = document.createElement('pre');
    pre.textContent = rawContent;

    DOM.previewInner.appendChild(banner);
    DOM.previewInner.appendChild(pre);
  }

  function cleanupMermaidDanglingNodes(uniqueId, outputEl) {
    const dangling = document.getElementById('d' + uniqueId);
    if (dangling) dangling.remove();
    const dangling2 = document.getElementById(uniqueId);
    if (dangling2 && dangling2.parentElement !== outputEl) dangling2.remove();
  }

  function showMermaidNotice(outputEl, title, message, icon = '⚙️') {
    if (!outputEl) return;
    outputEl.classList.add('has-error');
    outputEl.classList.remove('rendered');
    outputEl.innerHTML = `
      <div class="mermaid-syntax-hint">
        <span class="mermaid-hint-icon">${icon}</span>
        <div class="mermaid-hint-body">
          <strong>${escapeHtml(title)}</strong>
          <span>${escapeHtml(message)}</span>
        </div>
      </div>
    `;
  }

  function showMermaidUnavailableNotice() {
    if (!DOM.previewInner || state.currentMode !== 'markdown') return;
    DOM.previewInner.querySelectorAll('.mermaid-block').forEach((block) => {
      const outputEl = block.querySelector('.mermaid-output');
      if (!outputEl || outputEl.classList.contains('rendered')) return;
      const rawCode = extractMermaidCode(block);
      if (!rawCode || !rawCode.trim()) {
        showMermaidNotice(
          outputEl,
          'Diagrama Mermaid vacío',
          'Escribe sintaxis Mermaid válida para previsualizar el diagrama.'
        );
      } else {
        showMermaidNotice(
          outputEl,
          'Motor Mermaid no disponible',
          'No se pudo cargar Mermaid desde el CDN. Verifica tu conexión o bloqueadores de red.',
          '⚠️'
        );
      }
    });
  }

  async function renderMermaidDiagrams() {
    if (state.isSecurityBlocked || !isDOMPurifyAvailable()) return;
    if (state.currentMode !== 'markdown' || !DOM.previewInner) return;
    const blocks = DOM.previewInner.querySelectorAll('.mermaid-block');
    if (blocks.length === 0) return;

    if (!window.mermaid || typeof window.mermaid.render !== 'function') {
      state.missingLibsAtBoot.mermaid = true;
      if (state.mermaidLoadTimedOut || document.readyState === 'complete') {
        showMermaidUnavailableNotice();
      } else {
        blocks.forEach((block) => {
          const outputEl = block.querySelector('.mermaid-output');
          const rawCode = extractMermaidCode(block);
          if (outputEl && (!rawCode || !rawCode.trim())) {
            showMermaidNotice(
              outputEl,
              'Diagrama Mermaid vacío',
              'Escribe sintaxis Mermaid válida para previsualizar el diagrama.'
            );
          }
        });
      }
      return;
    }

    const isDark = state.isDarkMode || document.body.classList.contains('theme-dark');

    if (state.lastMermaidTheme !== isDark) {
      try {
        window.mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict',
          htmlLabels: false,
          fontFamily: 'Montserrat, system-ui, -apple-system, sans-serif',
          fontSize: 13,
          flowchart: {
            useMaxWidth: true,
            htmlLabels: false,
            padding: 18,
            curve: 'basis'
          },
          sequence: {
            useMaxWidth: true,
            boxMargin: 12,
            boxTextMargin: 6
          },
          themeVariables: isDark ? {
            darkMode: true,
            background: '#0A1628',
            primaryColor: '#00D4FF',
            primaryTextColor: '#FAFBFC',
            primaryBorderColor: '#00D4FF',
            lineColor: '#00FF87',
            secondaryColor: '#A855F7',
            tertiaryColor: '#050B1A',
            fontFamily: 'Montserrat, system-ui, -apple-system, sans-serif',
            fontSize: '13px'
          } : {
            fontFamily: 'Montserrat, system-ui, -apple-system, sans-serif',
            fontSize: '13px'
          }
        });
        state.lastMermaidTheme = isDark;
      } catch (initErr) {
        console.warn('[Mermaid] Error en inicialización:', initErr);
      }
    }

    const currentToken = ++state.mermaidRenderToken;

    for (let i = 0; i < blocks.length; i++) {
      if (currentToken !== state.mermaidRenderToken || state.currentMode !== 'markdown') return;

      const block = blocks[i];
      const outputEl = block.querySelector('.mermaid-output');
      const rawCode = extractMermaidCode(block);

      if (!outputEl) continue;
      if (!rawCode || !rawCode.trim()) {
        showMermaidNotice(
          outputEl,
          'Diagrama Mermaid vacío',
          'Escribe sintaxis Mermaid válida para previsualizar el diagrama.'
        );
        continue;
      }

      const uniqueId = `mermaid_diag_${Date.now()}_${i}_${Math.floor(Math.random() * 1000)}`;

      try {
        const renderResult = await window.mermaid.render(uniqueId, rawCode.trim());
        cleanupMermaidDanglingNodes(uniqueId, outputEl);

        if (currentToken !== state.mermaidRenderToken || state.currentMode !== 'markdown') return;

        const svgCode = typeof renderResult === 'string' ? renderResult : (renderResult && renderResult.svg ? renderResult.svg : '');
        const safeSvg = sanitizeMermaidSvg(svgCode);

        if (safeSvg === null) {
          outputEl.classList.add('has-error');
          outputEl.textContent = 'DOMPurify requerido para renderizar diagramas Mermaid de forma segura.';
          continue;
        }

        outputEl.innerHTML = safeSvg;
        outputEl.classList.remove('has-error');
        outputEl.classList.add('rendered');
      } catch (err) {
        cleanupMermaidDanglingNodes(uniqueId, outputEl);
        if (currentToken !== state.mermaidRenderToken || state.currentMode !== 'markdown') return;

        const firstLineErr = err && err.message ? err.message.split('\n')[0] : 'Error en sintaxis de diagrama';
        showMermaidNotice(
          outputEl,
          'Diagrama Mermaid en edición',
          `Esperando sintaxis completa (${firstLineErr})`
        );
      }
    }
  }

  function highlightCodeBlocks() {
    if (state.isSecurityBlocked || !isDOMPurifyAvailable()) return;
    if (!DOM.previewInner) return;
    if (!window.Prism) {
      state.missingLibsAtBoot.prism = true;
      return;
    }
    if (window.Prism.plugins && window.Prism.plugins.autoloader && !window.Prism.plugins.autoloader.languages_path) {
      window.Prism.plugins.autoloader.languages_path = cfg('PRISM_AUTOLOADER_URL', 'https://cdn.jsdelivr.net/npm/prismjs@1.29.0/components/');
    }
    try {
      window.Prism.highlightAllUnder(DOM.previewInner);
    } catch (prismErr) {
      console.warn('[Prism] Advertencia aislada en resaltado léxico:', prismErr);
    }
  }

  function renderMathExpressions() {
    if (state.isSecurityBlocked || !isDOMPurifyAvailable()) return;
    if (!DOM.previewInner) return;
    if (typeof window.renderMathInElement !== 'function') {
      state.missingLibsAtBoot.katex = true;
      return;
    }
    try {
      window.renderMathInElement(DOM.previewInner, {
        delimiters: [
          { left: '\\[', right: '\\]', display: true },
          { left: '\\(', right: '\\)', display: false },
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false }
        ],
        ignoredClasses: ['katex-ignore', 'mermaid', 'mermaid-output', 'mermaid-raw', 'mermaid-block'],
        throwOnError: false,
        errorColor: '#ef4444'
      });
    } catch (katexErr) {
      console.warn('[KaTeX] Advertencia aislada en compilación matemática:', katexErr);
    }
  }

  function updateLastUpdateTimestamp() {
    if (!DOM.lastUpdate) return;
    const now = new Date();
    DOM.lastUpdate.textContent = 'Actualizado ' + now.toLocaleTimeString('es', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function renderPreview() {
    if (!DOM.editor || !DOM.previewInner) return;

    try {
      const editorText = DOM.editor.value || '';
      const rawContent = editorText.trim();

      if (!rawContent) {
        state.mermaidRenderToken++;
        if (DOM.emptyState) DOM.emptyState.style.display = 'flex';
        DOM.previewInner.style.display = 'none';
        DOM.previewInner.textContent = '';
        state.isSecurityBlocked = !isDOMPurifyAvailable();
        if (state.isSecurityBlocked) {
          const secErr = {
            line: 1,
            type: 'Seguridad',
            message: 'Sanitizador DOMPurify no disponible: vista previa HTML bloqueada'
          };
          state.currentError = secErr;
          setRenderStatus('error', secErr);
          const metrics = countTextMetrics(editorText);
          updateLineNumbers(secErr.line, metrics.totalLines);
          updateContentStatistics(metrics);
        } else {
          state.currentError = null;
          setRenderStatus('ok');
          const metrics = countTextMetrics(editorText);
          updateLineNumbers(null, metrics.totalLines);
          updateContentStatistics(metrics);
        }
        if (DOM.lastUpdate) DOM.lastUpdate.textContent = '—';
        return;
      }

      if (DOM.emptyState) DOM.emptyState.style.display = 'none';
      DOM.previewInner.style.display = 'block';

      const rawHtml = state.currentMode === 'moodle'
        ? editorText
        : (window.MarkdownEngine && typeof window.MarkdownEngine.parseMarkdown === 'function'
          ? window.MarkdownEngine.parseMarkdown(editorText)
          : editorText);

      const safeHtml = sanitizePreviewHtml(rawHtml, state.currentMode);
      if (safeHtml === null) {
        state.mermaidRenderToken++;
        state.isSecurityBlocked = true;
        renderFailClosedFallback(
          editorText,
          'DOMPurify no está disponible (posible bloqueo de red o CDN). Se muestra texto plano para prevenir ejecución XSS.'
        );
        const secErr = {
          line: 1,
          type: 'Seguridad',
          message: 'Sanitizador DOMPurify no disponible: vista previa HTML bloqueada'
        };
        state.currentError = secErr;
        setRenderStatus('error', secErr);
        const metrics = countTextMetrics(editorText);
        updateLineNumbers(secErr.line, metrics.totalLines);
        updateContentStatistics(metrics);
        showToast('Advertencia: DOMPurify no cargó; HTML bloqueado por seguridad');
        return;
      }

      state.isSecurityBlocked = false;
      DOM.previewInner.innerHTML = safeHtml;

      highlightCodeBlocks();
      renderMathExpressions();

      if (state.currentMode === 'markdown') {
        renderMermaidDiagrams();
      } else {
        state.mermaidRenderToken++;
      }

      let err = null;
      if (state.currentMode === 'moodle' && window.Linter && typeof window.Linter.inspectCriticalErrors === 'function') {
        err = window.Linter.inspectCriticalErrors(editorText, DOM.previewInner);
      }
      state.currentError = err;

      if (err) {
        setRenderStatus('error', err);
      } else {
        setRenderStatus('ok');
      }

      const metrics = countTextMetrics(editorText);
      updateLineNumbers(err ? err.line : null, metrics.totalLines);
      updateContentStatistics(metrics);
      updateLastUpdateTimestamp();
    } catch (unexpectedRenderError) {
      console.error('[RenderPreview] Error crítico capturado:', unexpectedRenderError);
      setRenderStatus('error', {
        line: 1,
        type: 'Render',
        message: 'Error inesperado al renderizar el contenido'
      });
    }
  }

  function schedulePreviewUpdate() {
    setRenderStatus('updating');
    const text = DOM.editor ? DOM.editor.value : '';
    const metrics = countTextMetrics(text);
    updateLineNumbers(state.currentError ? state.currentError.line : null, metrics.totalLines);
    updateContentStatistics(metrics);
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(renderPreview, cfg('DEBOUNCE_DELAY_MS', 300));
  }

  function updateLineNumbers(errorLine = undefined, precomputedLines = null) {
    if (!DOM.editor || !DOM.lineNumbers) return;

    const effectiveErrorLine = errorLine === undefined
      ? (state.currentError ? state.currentError.line : null)
      : errorLine;

    const totalLines = typeof precomputedLines === 'number'
      ? precomputedLines
      : countTextMetrics(DOM.editor.value).totalLines;

    if (totalLines === state.lastLineCount && effectiveErrorLine === state.lastErrorLine) {
      return;
    }

    const container = DOM.lineNumbers;
    const prevErrorLine = state.lastErrorLine;

    if (prevErrorLine !== null && prevErrorLine >= 1 && prevErrorLine <= container.childElementCount) {
      const prevNode = container.children[prevErrorLine - 1];
      if (prevNode) prevNode.classList.remove('line-err');
    } else if (effectiveErrorLine === null && state.lastLineCount === null) {
      container.querySelectorAll('.line-err').forEach((node) => node.classList.remove('line-err'));
    }

    const currentCount = container.childElementCount;
    if (currentCount < totalLines) {
      const fragment = document.createDocumentFragment();
      for (let i = currentCount + 1; i <= totalLines; i++) {
        const div = document.createElement('div');
        div.textContent = String(i);
        fragment.appendChild(div);
      }
      container.appendChild(fragment);
    } else if (currentCount > totalLines) {
      while (container.childElementCount > totalLines && container.lastElementChild) {
        container.lastElementChild.remove();
      }
    }

    if (effectiveErrorLine !== null && effectiveErrorLine >= 1 && effectiveErrorLine <= totalLines) {
      const errNode = container.children[effectiveErrorLine - 1];
      if (errNode) errNode.classList.add('line-err');
    }

    state.lastLineCount = totalLines;
    state.lastErrorLine = effectiveErrorLine;
  }

  function updateContentStatistics(precomputedMetrics = null) {
    if (!DOM.editor || !DOM.charCount) return;

    const metrics = precomputedMetrics || countTextMetrics(DOM.editor.value || '');
    DOM.charCount.textContent =
      `${metrics.totalWords.toLocaleString()} palabras · ${metrics.totalChars.toLocaleString()} caracteres · ${metrics.totalLines.toLocaleString()} líneas`;
  }

  function setRenderStatus(status, errorInfo = null) {
    if (!DOM.statusPill || !DOM.statusTxt) return;

    const isError = status === 'error';
    DOM.statusPill.classList.remove('ok', 'updating', 'error');
    DOM.statusPill.classList.add(status);
    DOM.statusPill.disabled = !isError;

    let ariaLabel = 'Estado del renderizado: Listo';
    let liveAnnouncement = '';

    if (isError && errorInfo) {
      DOM.statusTxt.textContent = `⚠ ${errorInfo.type} L:${errorInfo.line}`;
      DOM.statusPill.title = `Clic para ir a la línea ${errorInfo.line}: ${errorInfo.message}`;
      ariaLabel = `Error de ${errorInfo.type} en línea ${errorInfo.line}: ${errorInfo.message}. Clic para ir a la línea.`;
      liveAnnouncement = `Error de ${errorInfo.type} en línea ${errorInfo.line}: ${errorInfo.message}`;
    } else if (isError) {
      DOM.statusTxt.textContent = '⚠ Error';
      DOM.statusPill.title = 'Error en el contenido';
      ariaLabel = 'Estado del renderizado: Error';
      liveAnnouncement = 'Error en el renderizado';
    } else if (status === 'updating') {
      DOM.statusTxt.textContent = 'Procesando...';
      DOM.statusPill.title = '';
      ariaLabel = 'Estado del renderizado: Procesando';
      liveAnnouncement = '';
    } else {
      DOM.statusTxt.textContent = 'Listo';
      DOM.statusPill.title = '';
      ariaLabel = 'Estado del renderizado: Listo';
      liveAnnouncement = 'Estado del renderizado: Listo';
    }

    DOM.statusPill.setAttribute('aria-label', ariaLabel);
    if (DOM.statusLive) {
      DOM.statusLive.textContent = liveAnnouncement;
    }
  }

  function jumpToLine(lineNumber) {
    if (!DOM.editor) return;

    const lines = DOM.editor.value.split('\n');
    if (lineNumber < 1 || lineNumber > lines.length) return;

    let charOffset = 0;
    for (let i = 0; i < lineNumber - 1; i++) {
      charOffset += lines[i].length + 1;
    }

    DOM.editor.focus();
    const lineLength = lines[lineNumber - 1] ? lines[lineNumber - 1].length : 0;
    DOM.editor.setSelectionRange(charOffset, charOffset + lineLength);

    const approxLineHeight = state.fontSize * 1.65;
    DOM.editor.scrollTop = Math.max(0, (lineNumber - 4) * approxLineHeight);
    syncLineNumbersScroll();

    if (state.currentError) {
      showToast(`Línea ${lineNumber}: ${state.currentError.message}`);
    }
  }

  function showToast(message) {
    if (!DOM.toast || !DOM.toastMsg) return;

    clearTimeout(state.toastTimer);
    DOM.toastMsg.textContent = message;
    DOM.toast.classList.add('show');
    state.toastTimer = setTimeout(() => {
      if (DOM.toast) DOM.toast.classList.remove('show');
    }, cfg('TOAST_DURATION_MS', 2400));
  }

  // --- 7. Operaciones de Edición, Zoom, Exportación y Archivos ---

  function pulseZoomButton(btnEl, timerKey) {
    if (!btnEl) return;
    clearTimeout(state[timerKey]);
    const prevRafId = buttonZoomRafIds.get(btnEl);
    if (prevRafId) {
      cancelAnimationFrame(prevRafId);
      buttonZoomRafIds.delete(btnEl);
    }
    btnEl.classList.remove('zoom-active');
    const rafId = requestAnimationFrame(() => {
      buttonZoomRafIds.delete(btnEl);
      if (!btnEl) return;
      btnEl.classList.add('zoom-active');
      state[timerKey] = setTimeout(() => {
        if (btnEl) btnEl.classList.remove('zoom-active');
      }, cfg('ZOOM_PULSE_MS', 350));
    });
    buttonZoomRafIds.set(btnEl, rafId);
  }

  function applyEditorFontSize(targetSize, { pulse = true } = {}) {
    state.fontSize = Math.min(Math.max(targetSize, cfg('FONT_SIZE_MIN', 10)), cfg('FONT_SIZE_MAX', 26));
    const sizePx = `${state.fontSize}px`;

    if (DOM.editor) DOM.editor.style.fontSize = sizePx;
    if (DOM.lineNumbers) DOM.lineNumbers.style.fontSize = sizePx;
    if (DOM.labelFontSize) DOM.labelFontSize.textContent = sizePx;
    if (DOM.valFontPopover) DOM.valFontPopover.textContent = sizePx;

    if (DOM.btnFontReset) {
      DOM.btnFontReset.title = `Tamaño de fuente: ${sizePx} (Ctrl + Rueda para ajustar, clic para restablecer)`;
      if (pulse) pulseZoomButton(DOM.btnFontReset, 'zoomPulseTimer');
    }
    updateLineNumbers();
  }

  function applyPreviewZoom(targetZoom, { pulse = true } = {}) {
    const min = cfg('PREVIEW_ZOOM_MIN', 50);
    const max = cfg('PREVIEW_ZOOM_MAX', 200);
    state.previewZoom = Math.min(Math.max(targetZoom, min), max);
    const zoomLabel = `${state.previewZoom}%`;

    if (DOM.previewCard) {
      DOM.previewCard.style.zoom = '';
    }
    if (DOM.previewInner) {
      const scaledFontPx = (cfg('PREVIEW_BASE_FONT_PX', 15) * state.previewZoom) / 100;
      DOM.previewInner.style.setProperty('--preview-font-size', `${scaledFontPx}px`);
    }
    if (DOM.labelPreviewZoom) DOM.labelPreviewZoom.textContent = zoomLabel;
    if (DOM.valPreviewPopover) DOM.valPreviewPopover.textContent = zoomLabel;

    if (DOM.btnPreviewZoomReset) {
      DOM.btnPreviewZoomReset.title = `Zoom: ${zoomLabel} (Ctrl + Rueda para ajustar, clic para restablecer)`;
      if (pulse) pulseZoomButton(DOM.btnPreviewZoomReset, 'previewZoomPulseTimer');
    }
  }

  function changeFontSize(delta) {
    applyEditorFontSize(state.fontSize + delta);
  }

  function changePreviewZoom(delta) {
    applyPreviewZoom(state.previewZoom + (delta * cfg('PREVIEW_ZOOM_STEP', 10)));
  }

  function resetEditorFont() {
    applyEditorFontSize(cfg('DEFAULT_FONT_SIZE', 14));
  }

  function resetPreviewZoom() {
    applyPreviewZoom(cfg('DEFAULT_PREVIEW_ZOOM', 100));
  }

  function resetZoom() {
    resetEditorFont();
    resetPreviewZoom();
  }

  function applyTheme(isDark, { persist = true } = {}) {
    state.isDarkMode = Boolean(isDark);
    document.body.classList.toggle('theme-dark', state.isDarkMode);
    if (DOM.previewWrap) DOM.previewWrap.classList.remove('theme-dark');

    if (DOM.btnToggleTheme) {
      DOM.btnToggleTheme.setAttribute('aria-pressed', state.isDarkMode ? 'true' : 'false');
    }
    setSvgUseHref(DOM.themeIcon, state.isDarkMode ? '#icon-moon' : '#icon-sun');
    if (DOM.themeText) {
      DOM.themeText.textContent = state.isDarkMode ? 'Oscuro' : 'Claro';
    }

    if (persist) {
      SafeStorage.set(cfg('THEME_STORAGE_KEY', 'suite_preview_theme'), state.isDarkMode ? 'dark' : 'light');
    }

    if (state.currentMode === 'markdown') {
      renderMermaidDiagrams();
    }
  }

  function toggleTheme() {
    applyTheme(!state.isDarkMode);
  }

  async function copyTextSafely(text, successMsg) {
    if (!text) {
      showToast('No hay contenido para copiar');
      return false;
    }

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const dummyTextarea = document.createElement('textarea');
        dummyTextarea.value = text;
        dummyTextarea.style.position = 'fixed';
        dummyTextarea.style.left = '-9999px';
        dummyTextarea.style.top = '0';
        document.body.appendChild(dummyTextarea);
        dummyTextarea.focus();
        dummyTextarea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(dummyTextarea);
        if (!copied) {
          throw new Error('document.execCommand("copy") devolvió false');
        }
      }
      showToast(successMsg);
      return true;
    } catch (err) {
      console.warn('[Clipboard] Fallo al copiar texto:', err);
      showToast('No se pudo acceder al portapapeles');
      return false;
    }
  }

  function flashButtonLabel(btn, activeLabel, defaultLabel, activeClass = '') {
    if (!btn) return;
    const prevTimer = buttonFeedbackTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);

    if (activeClass) btn.classList.add(activeClass);
    const label = btn.querySelector('span');
    if (label) label.textContent = activeLabel;

    const copyFeedbackMs = cfg('COPY_FEEDBACK_MS', 1800);
    const timer = setTimeout(() => {
      buttonFeedbackTimers.delete(btn);
      if (activeClass) btn.classList.remove(activeClass);
      if (label) label.textContent = defaultLabel;
    }, copyFeedbackMs);
    buttonFeedbackTimers.set(btn, timer);
  }

  async function copyCodeToClipboard() {
    if (!DOM.editor) return;
    const content = DOM.editor.value;
    if (!content) {
      showToast('No hay contenido para copiar');
      return;
    }

    const ok = await copyTextSafely(content, 'Código copiado al portapapeles');
    if (!ok || !DOM.btnCopyCode) return;

    clearTimeout(state.copyCodeTimer);
    const svgEl = DOM.btnCopyCode.querySelector('svg');
    const labelEl = DOM.btnCopyCode.querySelector('.btn-label');

    setSvgUseHref(svgEl, '#icon-check');
    if (labelEl) labelEl.textContent = '¡Copiado!';

    state.copyCodeTimer = setTimeout(() => {
      state.copyCodeTimer = null;
      if (!DOM.btnCopyCode) return;
      setSvgUseHref(DOM.btnCopyCode.querySelector('svg'), '#icon-copy');
      const restoredLabel = DOM.btnCopyCode.querySelector('.btn-label');
      if (restoredLabel) restoredLabel.textContent = 'Copiar';
    }, cfg('COPY_FEEDBACK_MS', 1800));
  }

  function restoreDefaultTemplate() {
    if (!DOM.editor) return;

    const defaultText = state.currentMode === 'moodle' ? DEFAULT_MOODLE_TEMPLATE : DEFAULT_MARKDOWN_TEMPLATE;
    const hasModifications = DOM.editor.value && DOM.editor.value !== defaultText;

    if (hasModifications) {
      const confirmed = confirm(
        '¿Deseas restablecer la plantilla inicial?\n\n' +
        'Se reemplazará el texto actual del editor por la plantilla de ejemplo de este modo.'
      );
      if (!confirmed) return;
    }

    pushHistoryState(DOM.editor.value, true);
    commitEditorChange(defaultText, { immediate: true });
    resetEditorScrollToTop();
    showToast('Plantilla restablecida');
  }

  function clearEditorContent() {
    if (!DOM.editor || !DOM.editor.value) return;

    pushHistoryState(DOM.editor.value, true);
    commitEditorChange('', { immediate: true });
    showToast('Editor limpio (Ctrl + Z para deshacer)');
  }

  function downloadCurrentFile() {
    if (!DOM.editor) return;

    const isMoodle = state.currentMode === 'moodle';
    const filename = isMoodle ? 'codigo_moodle.html' : 'documento.md';
    const mimeType = isMoodle ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';

    try {
      const blob = new Blob([DOM.editor.value || ''], { type: mimeType });
      const objectUrl = URL.createObjectURL(blob);
      const downloadAnchor = document.createElement('a');

      downloadAnchor.href = objectUrl;
      downloadAnchor.download = filename;
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      document.body.removeChild(downloadAnchor);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

      showToast(`Archivo ${filename} descargado`);
    } catch (err) {
      console.error('[Download] Error al generar la descarga:', err);
      showToast('Error al descargar el archivo');
    }
  }

  function getFileExtension(filename) {
    if (!filename || typeof filename !== 'string') return '';
    const dotIdx = filename.lastIndexOf('.');
    if (dotIdx <= 0 || dotIdx === filename.length - 1) return '';
    return filename.slice(dotIdx).toLowerCase();
  }

  function loadFileContent(file) {
    if (!file) return;

    const maxFileSizeBytes = cfg('MAX_FILE_SIZE_BYTES', 5 * 1024 * 1024);
    if (file.size > maxFileSizeBytes) {
      showToast(`El archivo supera el límite de seguridad (${maxFileSizeBytes / (1024 * 1024)} MB)`);
      return;
    }

    const allowedExtensions = cfg('ALLOWED_EXTENSIONS', ['.html', '.htm', '.md', '.markdown', '.txt']);
    const extension = getFileExtension(file.name);
    if (!extension || !allowedExtensions.includes(extension)) {
      const label = extension || 'sin extensión';
      showToast(`Formato "${label}" no compatible. Usa archivos de texto (${allowedExtensions.join(', ')})`);
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event && event.target ? event.target.result : null;
      if (typeof content !== 'string' || !DOM.editor) {
        showToast('Error de lectura: contenido de archivo inválido');
        return;
      }

      const isMdFile = extension === '.md' || extension === '.markdown';
      const isHtmlFile = extension === '.html' || extension === '.htm';
      const targetMode = isMdFile ? 'markdown' : (isHtmlFile ? 'moodle' : state.currentMode);

      if (targetMode !== state.currentMode) {
        resetModeBufferAndHistory(targetMode, content);
        selectMode(targetMode);
      } else {
        pushHistoryState(DOM.editor.value, true);
        commitEditorChange(content, { immediate: true, renderNow: true });
      }

      showToast(`Archivo "${file.name}" cargado con éxito`);
    };
    reader.onerror = () => {
      showToast('Error de lectura al cargar el archivo');
    };
    reader.onabort = () => {
      showToast('Carga de archivo cancelada');
    };
    reader.readAsText(file);
  }

  // --- 8. Modales y Easter Egg ---

  function openShortcutsModal() {
    openModal(DOM.shortcutsModal, DOM.btnCloseModal);
  }

  function closeShortcutsModal() {
    if (state.activeModal && state.activeModal.element === DOM.shortcutsModal) {
      closeActiveModal();
    }
  }

  function closeRickrollModal() {
    if (state.activeModal && state.activeModal.element === DOM.rickrollModal) {
      closeActiveModal();
    }
  }

  function isMobileOrTablet() {
    const tabletBreakpoint = cfg('TABLET_BREAKPOINT_PX', 1024);
    return window.matchMedia(`(max-width: ${tabletBreakpoint}px)`).matches ||
      ('ontouchstart' in window && window.innerWidth <= tabletBreakpoint);
  }

  function closeAllZoomPopovers({ restoreTriggerFocus = false } = {}) {
    const editorWasOpen = DOM.editorZoomPopover && DOM.editorZoomPopover.classList.contains('open');
    const previewWasOpen = DOM.previewZoomPopover && DOM.previewZoomPopover.classList.contains('open');

    if (DOM.editorZoomPopover) DOM.editorZoomPopover.classList.remove('open');
    if (DOM.previewZoomPopover) DOM.previewZoomPopover.classList.remove('open');
    if (DOM.btnFontReset) DOM.btnFontReset.setAttribute('aria-expanded', 'false');
    if (DOM.btnPreviewZoomReset) DOM.btnPreviewZoomReset.setAttribute('aria-expanded', 'false');

    if (restoreTriggerFocus) {
      if (editorWasOpen && DOM.btnFontReset) DOM.btnFontReset.focus();
      else if (previewWasOpen && DOM.btnPreviewZoomReset) DOM.btnPreviewZoomReset.focus();
    }
  }

  function setupGlobalModalAndKeyboardEvents() {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && state.activeModal) {
        const focusables = getFocusableElements(state.activeModal.element);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || !state.activeModal.element.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !state.activeModal.element.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (e.key === 'Escape') {
        if (hasAnyOpenPopover()) {
          e.preventDefault();
          closeAllZoomPopovers({ restoreTriggerFocus: true });
        } else if (state.activeModal) {
          e.preventDefault();
          closeActiveModal();
        } else if (state.isPreviewFullscreen) {
          e.preventDefault();
          togglePreviewFullscreen(false);
        }
      }
    });
  }

  function setupRickrollEasterEgg() {
    let waitingForReturn = false;
    let hasLeftTab = false;
    let popupCheckTimer = null;

    const cleanupReturnListeners = () => {
      clearTimeout(popupCheckTimer);
      popupCheckTimer = null;
      window.removeEventListener('blur', onWindowLeave);
      window.removeEventListener('focus', onUserReturn);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };

    const onWindowLeave = () => {
      hasLeftTab = true;
    };

    const onUserReturn = () => {
      if (!waitingForReturn || !hasLeftTab) return;
      waitingForReturn = false;
      hasLeftTab = false;
      cleanupReturnListeners();

      if (DOM.rickrollModal) {
        openModal(DOM.rickrollModal, DOM.btnRickrollOk);
      }
      showToast('🎵 ¡Has sido Rickrolleado! 🕺');
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hasLeftTab = true;
      } else if (document.visibilityState === 'visible') {
        onUserReturn();
      }
    };

    const triggerRickroll = () => {
      cleanupReturnListeners();
      let popupRef = null;
      try {
        popupRef = window.open('surprise.html', '_blank', 'noopener,noreferrer');
      } catch (err) {
        console.warn('[Rickroll] Error al intentar abrir sorpresa:', err);
      }

      waitingForReturn = true;
      hasLeftTab = false;
      window.addEventListener('blur', onWindowLeave);
      window.addEventListener('focus', onUserReturn);
      document.addEventListener('visibilitychange', onVisibilityChange);

      popupCheckTimer = setTimeout(() => {
        const stillFocused = !document.hasFocus || document.hasFocus();
        if (waitingForReturn && !hasLeftTab && document.visibilityState !== 'hidden' && stillFocused) {
          waitingForReturn = false;
          cleanupReturnListeners();
          if (popupRef === null) {
            showToast('Activa las ventanas emergentes para abrir la sorpresa 🎵');
          }
        }
      }, 800);
    };

    const bindInteractiveBadge = (el) => {
      if (!el) return;
      el.addEventListener('click', triggerRickroll);
      if (el.tagName !== 'BUTTON') {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerRickroll();
          }
        });
      }
    };

    bindInteractiveBadge(DOM.versionBadge);
    bindInteractiveBadge(DOM.antigravityBadge);

    if (DOM.btnCloseRickroll) {
      DOM.btnCloseRickroll.addEventListener('click', closeRickrollModal);
    }
    if (DOM.btnRickrollOk) {
      DOM.btnRickrollOk.addEventListener('click', closeRickrollModal);
    }
    if (DOM.rickrollModal) {
      DOM.rickrollModal.addEventListener('click', (e) => {
        if (e.target === DOM.rickrollModal) closeRickrollModal();
      });
    }
  }

  // --- 9. Registro Seguro de Eventos ---

  function bindModeTrigger(el, mode) {
    if (!el) return;
    el.addEventListener('click', () => {
      selectMode(mode);
    });
    if (el.tagName !== 'BUTTON') {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectMode(mode);
        }
      });
    }
  }

  function setupHubEvents() {
    bindModeTrigger(DOM.cardModeMoodle, 'moodle');
    bindModeTrigger(DOM.cardModeMarkdown, 'markdown');

    const brandTargets = [];
    if (DOM.brandTitle) brandTargets.push(DOM.brandTitle);
    if (DOM.brandIcon && (!DOM.brandTitle || !DOM.brandTitle.contains(DOM.brandIcon))) {
      brandTargets.push(DOM.brandIcon);
    }

    brandTargets.forEach((el) => {
      el.addEventListener('click', showHub);
      if (el.tagName !== 'BUTTON') {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            showHub();
          }
        });
      }
    });

    if (DOM.btnSwitchMode) DOM.btnSwitchMode.addEventListener('click', handleSmartModeSwitch);

    if (DOM.btnOptTransform) DOM.btnOptTransform.addEventListener('click', executeTransform);
    if (DOM.btnOptClean) DOM.btnOptClean.addEventListener('click', executeCleanSwitch);
    if (DOM.btnCloseModeModal) DOM.btnCloseModeModal.addEventListener('click', closeModeSwitchModal);
    if (DOM.btnCancelModeModal) DOM.btnCancelModeModal.addEventListener('click', closeModeSwitchModal);
    if (DOM.modeSwitchModal) {
      DOM.modeSwitchModal.addEventListener('click', (e) => {
        if (e.target === DOM.modeSwitchModal) closeModeSwitchModal();
      });
    }
  }

  function bindZoomPopoverTrigger(triggerBtn, popoverEl, resetFn, toastText) {
    if (!triggerBtn) return;
    triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!isMobileOrTablet()) {
        resetFn();
        showToast(toastText);
        return;
      }
      const wasOpen = Boolean(popoverEl && popoverEl.classList.contains('open'));
      closeAllZoomPopovers();
      if (!wasOpen && popoverEl) {
        popoverEl.classList.add('open');
        triggerBtn.setAttribute('aria-expanded', 'true');
      }
    });
  }

  function setupToolbarEvents() {
    if (DOM.btnResetTemplate) DOM.btnResetTemplate.addEventListener('click', restoreDefaultTemplate);
    if (DOM.btnClearEditor) DOM.btnClearEditor.addEventListener('click', clearEditorContent);
    if (DOM.btnToggleTheme) DOM.btnToggleTheme.addEventListener('click', toggleTheme);
    if (DOM.btnCopyCode) DOM.btnCopyCode.addEventListener('click', copyCodeToClipboard);
    if (DOM.btnUndo) DOM.btnUndo.addEventListener('click', undoChange);
    if (DOM.btnSaveFile) DOM.btnSaveFile.addEventListener('click', downloadCurrentFile);
    if (DOM.btnPrint) DOM.btnPrint.addEventListener('click', () => window.print());
    if (DOM.btnShowShortcuts) DOM.btnShowShortcuts.addEventListener('click', openShortcutsModal);
    if (DOM.btnCloseModal) DOM.btnCloseModal.addEventListener('click', closeShortcutsModal);
    if (DOM.btnToggleFullscreen) DOM.btnToggleFullscreen.addEventListener('click', () => togglePreviewFullscreen());

    bindZoomPopoverTrigger(
      DOM.btnFontReset,
      DOM.editorZoomPopover,
      resetEditorFont,
      `Tamaño de fuente restablecido a ${cfg('DEFAULT_FONT_SIZE', 14)}px`
    );
    bindZoomPopoverTrigger(
      DOM.btnPreviewZoomReset,
      DOM.previewZoomPopover,
      resetPreviewZoom,
      `Zoom de vista previa restablecido a ${cfg('DEFAULT_PREVIEW_ZOOM', 100)}%`
    );

    if (DOM.btnFontPopoverDec) DOM.btnFontPopoverDec.addEventListener('click', (e) => { e.stopPropagation(); changeFontSize(-1); });
    if (DOM.btnFontPopoverInc) DOM.btnFontPopoverInc.addEventListener('click', (e) => { e.stopPropagation(); changeFontSize(1); });
    if (DOM.btnFontPopoverReset) DOM.btnFontPopoverReset.addEventListener('click', (e) => { e.stopPropagation(); resetEditorFont(); closeAllZoomPopovers(); });

    if (DOM.btnPreviewPopoverDec) DOM.btnPreviewPopoverDec.addEventListener('click', (e) => { e.stopPropagation(); changePreviewZoom(-1); });
    if (DOM.btnPreviewPopoverInc) DOM.btnPreviewPopoverInc.addEventListener('click', (e) => { e.stopPropagation(); changePreviewZoom(1); });
    if (DOM.btnPreviewPopoverReset) DOM.btnPreviewPopoverReset.addEventListener('click', (e) => { e.stopPropagation(); resetPreviewZoom(); closeAllZoomPopovers(); });

    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.zoom-ctrl-wrapper')) {
        closeAllZoomPopovers();
      }
    });

    if (DOM.btnOpenFile && DOM.fileInput) {
      DOM.btnOpenFile.addEventListener('click', () => {
        DOM.fileInput.value = '';
        DOM.fileInput.accept = cfg('ALLOWED_EXTENSIONS', ['.html', '.htm', '.md', '.markdown', '.txt']).join(',');
        DOM.fileInput.click();
      });

      DOM.fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
          loadFileContent(e.target.files[0]);
        }
      });
    }

    if (DOM.shortcutsModal) {
      DOM.shortcutsModal.addEventListener('click', (e) => {
        if (e.target === DOM.shortcutsModal) closeShortcutsModal();
      });
    }

    if (DOM.statusPill) {
      DOM.statusPill.addEventListener('click', () => {
        if (state.currentError) jumpToLine(state.currentError.line);
      });
      if (DOM.statusPill.tagName !== 'BUTTON') {
        DOM.statusPill.addEventListener('keydown', (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && state.currentError) {
            e.preventDefault();
            jumpToLine(state.currentError.line);
          }
        });
      }
    }

    if (DOM.previewInner) {
      DOM.previewInner.addEventListener('click', handlePreviewDelegatedClick);
    }

    if (DOM.btnViewSplit) DOM.btnViewSplit.addEventListener('click', () => setMobileView('split'));
    if (DOM.btnViewEditor) DOM.btnViewEditor.addEventListener('click', () => setMobileView('editor'));
    if (DOM.btnViewPreview) DOM.btnViewPreview.addEventListener('click', () => setMobileView('preview'));
  }

  async function handlePreviewDelegatedClick(e) {
    const copyCodeBtn = e.target.closest('.btn-copy-code-block');
    if (copyCodeBtn) {
      const wrapper = copyCodeBtn.closest('.code-block-wrapper');
      const codeEl = wrapper ? wrapper.querySelector('pre code') : null;
      if (codeEl) {
        const ok = await copyTextSafely(codeEl.textContent, 'Código copiado al portapapeles');
        if (ok) {
          flashButtonLabel(copyCodeBtn, '¡Copiado!', 'Copiar', 'copied');
        }
      }
      return;
    }

    const copyMermaidBtn = e.target.closest('.btn-copy-mermaid-source');
    if (copyMermaidBtn) {
      const block = copyMermaidBtn.closest('.mermaid-block');
      const rawCode = extractMermaidCode(block);
      if (rawCode) {
        const ok = await copyTextSafely(rawCode, 'Sintaxis Mermaid copiada al portapapeles');
        if (ok) flashButtonLabel(copyMermaidBtn, '¡Copiado!', 'Copiar');
      }
      return;
    }

    const copySvgBtn = e.target.closest('.btn-copy-mermaid-svg');
    if (copySvgBtn) {
      const block = copySvgBtn.closest('.mermaid-block');
      const svgEl = block ? block.querySelector('.mermaid-output svg') : null;
      if (svgEl) {
        const ok = await copyTextSafely(svgEl.outerHTML, 'SVG del diagrama copiado al portapapeles');
        if (ok) flashButtonLabel(copySvgBtn, '¡Copiado!', 'SVG');
      } else {
        showToast('El diagrama aún no ha sido renderizado');
      }
    }
  }

  function updateMobileViewButtons(activeView) {
    if (DOM.btnViewSplit) {
      const active = activeView === 'split';
      DOM.btnViewSplit.classList.toggle('active', active);
      DOM.btnViewSplit.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (DOM.btnViewEditor) {
      const active = activeView === 'editor';
      DOM.btnViewEditor.classList.toggle('active', active);
      DOM.btnViewEditor.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (DOM.btnViewPreview) {
      const active = activeView === 'preview';
      DOM.btnViewPreview.classList.toggle('active', active);
      DOM.btnViewPreview.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function setMobileView(view) {
    if (!DOM.panels) return;
    DOM.panels.classList.remove('view-mode-split', 'view-mode-editor', 'view-mode-preview');
    updateMobileViewButtons(view);

    if (view === 'editor') {
      DOM.panels.classList.add('view-mode-editor');
      if (DOM.editor) DOM.editor.focus();
    } else if (view === 'preview') {
      DOM.panels.classList.add('view-mode-preview');
      clearTimeout(state.debounceTimer);
      renderPreview();
    } else {
      DOM.panels.classList.add('view-mode-split');
      updateLineNumbers();
      syncLineNumbersScroll();
    }
  }

  function handleTabIndentation(e) {
    e.preventDefault();
    const start = DOM.editor.selectionStart;
    const end = DOM.editor.selectionEnd;
    const value = DOM.editor.value;
    const hasTrailingNewline = end > start && value[end - 1] === '\n';
    const effectiveEnd = hasTrailingNewline ? end - 1 : end;
    const isMultiLine = value.slice(start, effectiveEnd).includes('\n') || hasTrailingNewline;

    if (e.shiftKey || isMultiLine) {
      const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', effectiveEnd);
      if (lineEnd === -1) lineEnd = value.length;

      const block = value.slice(lineStart, lineEnd);
      const lines = block.split('\n');

      let deltaStart = 0;
      let deltaEnd = 0;

      if (e.shiftKey) {
        const modifiedLines = lines.map((l, idx) => {
          let removed = 0;
          if (l.startsWith('  ')) {
            removed = 2;
            l = l.slice(2);
          } else if (l.startsWith(' ')) {
            removed = 1;
            l = l.slice(1);
          }
          if (idx === 0) deltaStart = -removed;
          deltaEnd -= removed;
          return l;
        });
        const newBlock = modifiedLines.join('\n');
        const nextValue = value.slice(0, lineStart) + newBlock + value.slice(lineEnd);
        commitEditorChange(nextValue);
        DOM.editor.selectionStart = Math.max(lineStart, start + deltaStart);
        DOM.editor.selectionEnd = Math.max(DOM.editor.selectionStart, end + deltaEnd);
      } else {
        const modifiedLines = lines.map((l, idx) => {
          if (idx === 0) deltaStart = 2;
          deltaEnd += 2;
          return '  ' + l;
        });
        const newBlock = modifiedLines.join('\n');
        const nextValue = value.slice(0, lineStart) + newBlock + value.slice(lineEnd);
        commitEditorChange(nextValue);
        DOM.editor.selectionStart = start + deltaStart;
        DOM.editor.selectionEnd = end + deltaEnd;
      }
      return;
    }

    const nextValue = value.slice(0, start) + '  ' + value.slice(end);
    commitEditorChange(nextValue);
    DOM.editor.selectionStart = DOM.editor.selectionEnd = start + 2;
  }

  function handleEditorShortcuts(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
    const keyLower = e.key.toLowerCase();

    if (keyLower === 'z' && !e.shiftKey) {
      e.preventDefault();
      undoChange();
      return true;
    }
    if ((keyLower === 'y' && !e.shiftKey) || (keyLower === 'z' && e.shiftKey)) {
      e.preventDefault();
      redoChange();
      return true;
    }
    if (keyLower === 'c' && e.shiftKey) {
      e.preventDefault();
      copyCodeToClipboard();
      return true;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(state.debounceTimer);
      renderPreview();
      return true;
    }
    if (keyLower === 's' && !e.shiftKey) {
      e.preventDefault();
      downloadCurrentFile();
      return true;
    }
    return false;
  }

  function handleDelimiterEditing(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === 'Backspace') {
      const start = DOM.editor.selectionStart;
      const end = DOM.editor.selectionEnd;
      if (start === end && start > 0) {
        const prevChar = DOM.editor.value[start - 1];
        const nextChar = DOM.editor.value[start];
        if (AUTO_CLOSE_MAP[prevChar] === nextChar) {
          e.preventDefault();
          const nextValue = DOM.editor.value.slice(0, start - 1) + DOM.editor.value.slice(start + 1);
          commitEditorChange(nextValue);
          DOM.editor.selectionStart = DOM.editor.selectionEnd = start - 1;
        }
      }
      return;
    }

    if (CLOSING_DELIMITERS && CLOSING_DELIMITERS.has(e.key)) {
      const start = DOM.editor.selectionStart;
      const end = DOM.editor.selectionEnd;
      if (start === end && DOM.editor.value[start] === e.key) {
        e.preventDefault();
        DOM.editor.selectionStart = DOM.editor.selectionEnd = start + 1;
        return;
      }
    }

    if (AUTO_CLOSE_MAP[e.key]) {
      const start = DOM.editor.selectionStart;
      const end = DOM.editor.selectionEnd;

      if (start !== end) {
        e.preventDefault();
        const selectedText = DOM.editor.value.slice(start, end);
        const wrapped = e.key + selectedText + AUTO_CLOSE_MAP[e.key];
        const nextValue = DOM.editor.value.slice(0, start) + wrapped + DOM.editor.value.slice(end);
        commitEditorChange(nextValue);
        DOM.editor.selectionStart = start + 1;
        DOM.editor.selectionEnd = end + 1;
        return;
      }

      if ((e.key === "'" || e.key === '"') && start > 0 && /[a-zA-Z0-9áéíóúñÁÉÍÓÚÑ_]/.test(DOM.editor.value[start - 1])) {
        return;
      }

      const nextChar = DOM.editor.value[start];
      const shouldAutoClose = nextChar === undefined || /[\s\n\r,.;:!?)\]}>]/.test(nextChar);
      if (shouldAutoClose) {
        e.preventDefault();
        const closeChar = AUTO_CLOSE_MAP[e.key];
        const nextValue = DOM.editor.value.slice(0, start) + e.key + closeChar + DOM.editor.value.slice(start);
        commitEditorChange(nextValue);
        DOM.editor.selectionStart = DOM.editor.selectionEnd = start + 1;
      }
    }
  }

  function setupEditorEvents() {
    if (!DOM.editor) return;

    DOM.editor.addEventListener('input', () => {
      commitEditorChange(DOM.editor.value);
    });

    DOM.editor.addEventListener('scroll', syncLineNumbersScroll);

    DOM.editor.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        handleTabIndentation(e);
        return;
      }
      if (handleEditorShortcuts(e)) {
        return;
      }
      handleDelimiterEditing(e);
    });
  }

  function setupDragAndDropEvents() {
    if (!DOM.editorWrap || !DOM.dropOverlay) return;

    const eventHasFiles = (e) => {
      return Boolean(e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files'));
    };

    DOM.editorWrap.addEventListener('dragover', (e) => {
      if (!eventHasFiles(e)) return;
      e.preventDefault();
      DOM.dropOverlay.classList.add('active');
    });

    DOM.editorWrap.addEventListener('dragleave', (e) => {
      if (!DOM.editorWrap.contains(e.relatedTarget)) {
        DOM.dropOverlay.classList.remove('active');
      }
    });

    DOM.editorWrap.addEventListener('drop', (e) => {
      if (!eventHasFiles(e)) return;
      e.preventDefault();
      DOM.dropOverlay.classList.remove('active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        loadFileContent(e.dataTransfer.files[0]);
      }
    });

    // Evitar navegación accidental si se suelta un archivo fuera del editor
    document.addEventListener('dragover', (e) => {
      if (!DOM.editorWrap.contains(e.target) && eventHasFiles(e)) {
        e.preventDefault();
      }
    });

    document.addEventListener('drop', (e) => {
      if (!DOM.editorWrap.contains(e.target) && eventHasFiles(e)) {
        e.preventDefault();
        DOM.dropOverlay.classList.remove('active');
      }
    });
  }

  function setupResizerEvents() {
    if (!DOM.resizer || !DOM.panels) return;

    const isVerticalStack = () => window.innerWidth <= cfg('MOBILE_BREAKPOINT_PX', 768);
    let dragAnimationFrame = null;
    let pendingCoords = null;
    let cachedRect = null;
    let cachedTotalSize = 0;
    let wasMobileBreakpoint = isVerticalStack();

    const syncResizerAriaOrientation = () => {
      if (!DOM.resizer) return;
      DOM.resizer.setAttribute('aria-orientation', isVerticalStack() ? 'horizontal' : 'vertical');
    };

    const getResizerThickness = (isVert) => {
      const measured = isVert ? DOM.resizer.offsetHeight : DOM.resizer.offsetWidth;
      if (measured > 0) return measured;
      return isVert ? cfg('RESIZER_FALLBACK_HEIGHT_PX', 12) : cfg('RESIZER_FALLBACK_WIDTH_PX', 7);
    };

    const updateCachedMetrics = () => {
      const isVert = isVerticalStack();
      cachedRect = DOM.panels.getBoundingClientRect();
      const thickness = getResizerThickness(isVert);
      cachedTotalSize = (isVert ? cachedRect.height : cachedRect.width) - thickness;
      return cachedTotalSize > 0;
    };

    const applySplitRatio = (percentage, isVert) => {
      const clamped = Math.min(Math.max(percentage, cfg('RESIZE_MIN_RATIO', 0.15)), cfg('RESIZE_MAX_RATIO', 0.85));
      const pctStr = `${(clamped * 100).toFixed(2)}%`;

      if (DOM.leftPanel) {
        DOM.leftPanel.style.flex = `0 0 ${pctStr}`;
        if (!isVert) {
          DOM.leftPanel.style.width = pctStr;
          DOM.leftPanel.style.height = '';
        } else {
          DOM.leftPanel.style.height = pctStr;
          DOM.leftPanel.style.width = '';
        }
      }
      if (DOM.rightPanel) DOM.rightPanel.style.flex = '1';
      DOM.resizer.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
    };

    const resetSplitInlineStyles = () => {
      if (DOM.leftPanel) {
        DOM.leftPanel.style.flex = '';
        DOM.leftPanel.style.width = '';
        DOM.leftPanel.style.height = '';
      }
      if (DOM.rightPanel) DOM.rightPanel.style.flex = '';
      DOM.resizer.setAttribute('aria-valuenow', '50');
    };

    const performResizeFrame = () => {
      dragAnimationFrame = null;
      if (!state.isResizing || !pendingCoords || !cachedRect || cachedTotalSize <= 0) return;
      const isVert = isVerticalStack();
      const offset = isVert
        ? (pendingCoords.y - cachedRect.top)
        : (pendingCoords.x - cachedRect.left);
      applySplitRatio(offset / cachedTotalSize, isVert);
    };

    const scheduleResizeFrame = (clientX, clientY) => {
      if (!state.isResizing) return;
      pendingCoords = { x: clientX, y: clientY };
      if (!dragAnimationFrame) {
        dragAnimationFrame = requestAnimationFrame(performResizeFrame);
      }
    };

    const onMouseMove = (e) => scheduleResizeFrame(e.clientX, e.clientY);
    const onTouchMove = (e) => {
      if (!state.isResizing) return;
      if (e.touches && e.touches.length > 0) {
        if (e.cancelable) e.preventDefault();
        scheduleResizeFrame(e.touches[0].clientX, e.touches[0].clientY);
      }
    };

    const stopResize = () => {
      if (!state.isResizing) return;
      state.isResizing = false;
      pendingCoords = null;
      if (dragAnimationFrame) {
        cancelAnimationFrame(dragAnimationFrame);
        dragAnimationFrame = null;
      }
      DOM.resizer.classList.remove('dragging');
      document.body.style.userSelect = '';
      document.body.style.cursor = '';

      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', stopResize);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', stopResize);
      document.removeEventListener('touchcancel', stopResize);
      window.removeEventListener('blur', stopResize);
    };

    const startResize = () => {
      if (state.isResizing) return;
      const isVert = isVerticalStack();
      if (!updateCachedMetrics()) return;

      state.isResizing = true;
      DOM.resizer.classList.add('dragging');
      document.body.style.userSelect = 'none';
      document.body.style.cursor = isVert ? 'row-resize' : 'col-resize';

      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', stopResize);
      document.addEventListener('touchmove', onTouchMove, { passive: false });
      document.addEventListener('touchend', stopResize);
      document.addEventListener('touchcancel', stopResize);
      window.addEventListener('blur', stopResize);
    };

    DOM.resizer.addEventListener('mousedown', startResize);
    DOM.resizer.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length > 0) startResize();
    }, { passive: true });

    DOM.resizer.addEventListener('keydown', (e) => {
      if (!DOM.leftPanel || !DOM.rightPanel) return;
      const containerRect = DOM.panels.getBoundingClientRect();
      const isVert = isVerticalStack();
      const thickness = getResizerThickness(isVert);
      const totalSize = (isVert ? containerRect.height : containerRect.width) - thickness;
      if (totalSize <= 0) return;

      const currentSize = isVert ? DOM.leftPanel.offsetHeight : DOM.leftPanel.offsetWidth;
      let percentage = currentSize / totalSize;
      const stepRatio = cfg('RESIZE_STEP_RATIO', 0.04);

      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        percentage -= stepRatio;
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        percentage += stepRatio;
      } else if (e.key === 'Home') {
        e.preventDefault();
        percentage = 0.50;
      } else {
        return;
      }

      applySplitRatio(percentage, isVert);
    });

    syncResizerAriaOrientation();

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (state.isResizing) {
        updateCachedMetrics();
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const isNowMobile = isVerticalStack();
        syncResizerAriaOrientation();

        if (state.isResizing) {
          updateCachedMetrics();
        }

        if (isNowMobile !== wasMobileBreakpoint) {
          resetSplitInlineStyles();
          wasMobileBreakpoint = isNowMobile;
        }

        if (!isNowMobile && DOM.panels) {
          DOM.panels.classList.remove('view-mode-editor', 'view-mode-preview');
          DOM.panels.classList.add('view-mode-split');
          updateMobileViewButtons('split');
        }
        if (window.innerWidth > cfg('TABLET_BREAKPOINT_PX', 1024)) {
          closeAllZoomPopovers();
        }
      }, cfg('RESIZE_DEBOUNCE_MS', 100));
    });
  }

  // --- 10. Control Ergonómico de Zoom y Escala ---

  function setupZoomEvents() {
    let wheelAccumulator = 0;
    let wheelResetTimer = null;

    const isLeftPanelTarget = (el) => Boolean(el && (el === DOM.editor || (DOM.leftPanel && DOM.leftPanel.contains(el))));
    const isRightPanelTarget = (el) => Boolean(el && DOM.rightPanel && DOM.rightPanel.contains(el));

    window.addEventListener('wheel', (e) => {
      if (isWorkspaceBlocked()) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault();
        wheelAccumulator += e.deltaY;
        clearTimeout(wheelResetTimer);
        wheelResetTimer = setTimeout(() => { wheelAccumulator = 0; }, cfg('WHEEL_RESET_MS', 180));

        if (Math.abs(wheelAccumulator) >= cfg('WHEEL_THRESHOLD', 36)) {
          const delta = wheelAccumulator < 0 ? 1 : -1;
          wheelAccumulator = 0;

          if (isRightPanelTarget(e.target)) {
            changePreviewZoom(delta);
          } else if (isLeftPanelTarget(e.target)) {
            changeFontSize(delta);
          } else if (e.clientX > window.innerWidth / 2) {
            changePreviewZoom(delta);
          } else {
            changeFontSize(delta);
          }
        }
      }
    }, { passive: false });

    let pinchStartDist = null;
    let pinchDeltaAccumulator = 0;

    const calcTouchDistance = (touches) => Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY
    );

    const handlePinchStart = (e) => {
      if (isWorkspaceBlocked()) return;
      if (e.touches && e.touches.length === 2) {
        pinchStartDist = calcTouchDistance(e.touches);
        pinchDeltaAccumulator = 0;
      }
    };

    const handlePinchMove = (e, isPreview) => {
      if (isWorkspaceBlocked()) return;
      if (e.touches && e.touches.length === 2 && pinchStartDist !== null) {
        if (e.cancelable) e.preventDefault();
        const currentDist = calcTouchDistance(e.touches);
        pinchDeltaAccumulator += (currentDist - pinchStartDist);
        pinchStartDist = currentDist;

        if (Math.abs(pinchDeltaAccumulator) >= cfg('PINCH_THRESHOLD', 20)) {
          const delta = pinchDeltaAccumulator > 0 ? 1 : -1;
          pinchDeltaAccumulator = 0;
          if (isPreview) changePreviewZoom(delta);
          else changeFontSize(delta);
        }
      }
    };

    const handlePinchEnd = () => {
      pinchStartDist = null;
      pinchDeltaAccumulator = 0;
    };

    const bindPinchEvents = (panel, isPreview) => {
      if (!panel) return;
      panel.addEventListener('touchstart', handlePinchStart, { passive: true });
      panel.addEventListener('touchmove', (e) => handlePinchMove(e, isPreview), { passive: false });
      panel.addEventListener('touchend', handlePinchEnd, { passive: true });
      panel.addEventListener('touchcancel', handlePinchEnd, { passive: true });
    };

    bindPinchEvents(DOM.leftPanel, false);
    bindPinchEvents(DOM.rightPanel, true);

    window.addEventListener('keydown', (e) => {
      if (isWorkspaceBlocked()) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;

      const activeEl = document.activeElement;
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
        e.preventDefault();
        if (isLeftPanelTarget(activeEl)) changeFontSize(1);
        else changePreviewZoom(1);
      } else if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        if (isLeftPanelTarget(activeEl)) changeFontSize(-1);
        else changePreviewZoom(-1);
      } else if ((e.key === '0' || e.code === 'Numpad0') && !e.shiftKey) {
        e.preventDefault();
        if (isLeftPanelTarget(activeEl)) resetEditorFont();
        else if (isRightPanelTarget(activeEl)) resetPreviewZoom();
        else resetZoom();
      } else if (e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        togglePreviewFullscreen();
      }
    });
  }

  // --- 10.1 Modo Pantalla Completa en Ventana (Zen Reading Focus) ---

  function togglePreviewFullscreen(forceState = null) {
    const nextState = forceState !== null ? Boolean(forceState) : !state.isPreviewFullscreen;
    if (state.isPreviewFullscreen === nextState) return;
    state.isPreviewFullscreen = nextState;

    if (DOM.rightPanel) {
      DOM.rightPanel.classList.toggle('preview-fullscreen', state.isPreviewFullscreen);
    }
    document.body.classList.toggle('preview-fullscreen-active', state.isPreviewFullscreen);

    [DOM.leftPanel, DOM.resizer, DOM.topbar, DOM.statusbar, DOM.mobileViewNav].forEach((el) => {
      setContainerInteractive(el, !state.isPreviewFullscreen);
    });

    if (state.isPreviewFullscreen && DOM.btnToggleFullscreen) {
      const active = document.activeElement;
      if (!active || (DOM.rightPanel && !DOM.rightPanel.contains(active))) {
        DOM.btnToggleFullscreen.focus();
      }
    }

    if (DOM.btnToggleFullscreen) {
      DOM.btnToggleFullscreen.classList.toggle('is-active', state.isPreviewFullscreen);
      DOM.btnToggleFullscreen.setAttribute('aria-pressed', state.isPreviewFullscreen ? 'true' : 'false');
      DOM.btnToggleFullscreen.title = state.isPreviewFullscreen
        ? 'Restablecer vista dividida (Ctrl + Shift + F / Esc)'
        : 'Pantalla completa en ventana (Ctrl + Shift + F / Esc)';
      DOM.btnToggleFullscreen.setAttribute('aria-label', state.isPreviewFullscreen
        ? 'Salir de pantalla completa'
        : 'Pantalla completa en ventana');
    }

    setSvgUseHref(DOM.iconFullscreenState, state.isPreviewFullscreen ? '#icon-minimize' : '#icon-maximize');

    if (DOM.labelFullscreenPreview) {
      DOM.labelFullscreenPreview.textContent = state.isPreviewFullscreen ? 'Restaurar' : 'Maximizar';
    }

    if (state.currentMode === 'markdown') {
      renderMermaidDiagrams();
    }

    showToast(state.isPreviewFullscreen
      ? 'Pantalla completa activada (Esc para salir)'
      : 'Vista dividida restablecida'
    );
  }

  // --- 11. Inicialización y Ciclo de Vida ---

  function refreshMoodleLintAfterLateMath() {
    if (state.isSecurityBlocked || !isDOMPurifyAvailable()) return;
    if (state.currentMode !== 'moodle' || !DOM.editor || !DOM.previewInner) return;
    if (window.Linter && typeof window.Linter.inspectCriticalErrors === 'function') {
      const err = window.Linter.inspectCriticalErrors(DOM.editor.value || '', DOM.previewInner);
      state.currentError = err;
      setRenderStatus(err ? 'error' : 'ok', err);
      updateLineNumbers(err ? err.line : null);
    }
  }

  function pollDeferredKatexIfNeeded() {
    if (typeof window.renderMathInElement === 'function') return;
    state.missingLibsAtBoot.katex = true;

    let attempts = 0;
    const maxAttempts = cfg('CDN_POLL_MAX_ATTEMPTS', 100);
    const pollInterval = cfg('CDN_POLL_INTERVAL_MS', 25);

    state.katexPollTimer = setInterval(() => {
      attempts++;
      const katexReady = typeof window.renderMathInElement === 'function';
      if (katexReady && !state.isSecurityBlocked && isDOMPurifyAvailable()) {
        clearInterval(state.katexPollTimer);
        state.katexPollTimer = null;
        state.missingLibsAtBoot.katex = false;
        if (!state.isHubVisible) {
          renderMathExpressions();
          refreshMoodleLintAfterLateMath();
        }
      } else if (attempts >= maxAttempts) {
        clearInterval(state.katexPollTimer);
        state.katexPollTimer = null;
        if (!window.mermaid || typeof window.mermaid.render !== 'function') {
          state.mermaidLoadTimedOut = true;
          showMermaidUnavailableNotice();
        }
      }
    }, pollInterval);
  }

  function reconcileLateExternalLibs() {
    if (!isDOMPurifyAvailable()) {
      state.isSecurityBlocked = true;
      return;
    }

    if (state.isSecurityBlocked) {
      state.isSecurityBlocked = false;
      if (!state.isHubVisible) {
        renderPreview();
      }
      return;
    }

    if (!window.mermaid || typeof window.mermaid.render !== 'function') {
      state.mermaidLoadTimedOut = true;
    }

    if (state.isHubVisible) return;

    if (state.missingLibsAtBoot.katex && typeof window.renderMathInElement === 'function') {
      state.missingLibsAtBoot.katex = false;
      renderMathExpressions();
      refreshMoodleLintAfterLateMath();
    }
    if (state.missingLibsAtBoot.prism && window.Prism) {
      state.missingLibsAtBoot.prism = false;
      highlightCodeBlocks();
    }
    if (state.missingLibsAtBoot.mermaid && state.currentMode === 'markdown') {
      if (window.mermaid && typeof window.mermaid.render === 'function') {
        state.missingLibsAtBoot.mermaid = false;
        state.mermaidLoadTimedOut = false;
        renderMermaidDiagrams();
      } else {
        state.mermaidLoadTimedOut = true;
        showMermaidUnavailableNotice();
      }
    }
  }

  function initApp() {
    if (state.isInitialized) return;
    state.isInitialized = true;

    cacheDOMElements();
    setupHubEvents();
    setupToolbarEvents();
    setupEditorEvents();
    setupDragAndDropEvents();
    setupResizerEvents();
    setupZoomEvents();
    setupGlobalModalAndKeyboardEvents();
    setupRickrollEasterEgg();

    const savedTheme = SafeStorage.get(cfg('THEME_STORAGE_KEY', 'suite_preview_theme'));
    applyTheme(savedTheme === 'dark', { persist: false });

    if (DOM.editor) {
      DOM.editor.value = state.buffers[state.currentMode] || '';
      resetEditorScrollToTop();
    }
    applyEditorFontSize(state.fontSize, { pulse: false });
    applyPreviewZoom(state.previewZoom, { pulse: false });

    const version = cfg('VERSION', '');
    if (version) {
      document.querySelectorAll('.version-badge, .modal-footer-version').forEach((el) => {
        el.textContent = `v${version}`;
        el.title = `v${version}`;
      });
    }

    updateLineNumbers(null);
    updateContentStatistics();
    updateUndoButtonState();
    updateMobileViewButtons('split');

    const hash = window.location.hash.toLowerCase();
    if (hash === '#moodle' || hash === '#markdown') {
      selectMode(hash === '#markdown' ? 'markdown' : 'moodle');
    } else {
      showHub();
      updateModeUI();
      renderPreview();
    }

    window.addEventListener('hashchange', () => {
      const currentHash = window.location.hash.toLowerCase();
      if (currentHash === '#moodle') {
        if (state.currentMode !== 'moodle' || state.isHubVisible) selectMode('moodle');
      } else if (currentHash === '#markdown') {
        if (state.currentMode !== 'markdown' || state.isHubVisible) selectMode('markdown');
      } else if (!currentHash && !state.isHubVisible) {
        showHub();
      }
    });

    pollDeferredKatexIfNeeded();
    if (document.readyState === 'complete') {
      reconcileLateExternalLibs();
    } else {
      window.addEventListener('load', reconcileLateExternalLibs, { once: true });
    }
  }

  window.addEventListener('error', (event) => {
    console.warn('[AcademicSuite] Error no crítico capturado en ventana:', event.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    console.warn('[AcademicSuite] Promesa rechazada no controlada:', event.reason);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp, { once: true });
  } else {
    initApp();
  }
})();
