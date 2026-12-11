/*
 * PDF Đạo Chích — safe bridge to the CIT/PDFium editing session.
 * No replacement PDF text rendering or graphical erasure is performed here.
 * The editor's source-built API is preferred; current CIT bundles are discovered
 * by URL rather than coupled to a Vite chunk hash.
 */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const activeEditor = () => $('#overlay .editor [contenteditable="true"]');
  const byId = id => document.getElementById(id);
  let busy = false;
  let syncing = false;
  let nativeModulePromise = null;
  let replayingSave = false;
  let trackedFontKey = '';
  let fontInspectionPending = '';
  let fontStatusCache = '';
  const composing = new WeakSet();


  function updateControls() {
    const active = !!activeEditor();
    for (const id of ['hvd-apply-now', 'hvd-cancel-now']) {
      const button = byId(id);
      if (button) {
        button.hidden = !active;
        button.disabled = busy;
      }
    }
    const save = byId('save');
    if (save) save.dataset.hvdNativeBusy = busy ? 'true' : 'false';
    const reflow = byId('hvd-text-auto-reflow');
    const control = byId('hvd-reflow-control');
    const api = window.__HVD_CIT_TEXT_API;
    if (control) control.hidden = typeof api?.setAutoReflow !== 'function';
    if (reflow && typeof api?.getAutoReflow === 'function')
      reflow.checked = Boolean(api.getAutoReflow());
    updateOriginalFontInfo(api);
  }

  function updateOriginalFontInfo(api) {
    const infoHost = byId('hvd-original-font-info');
    if (!infoHost) return;
    let info = null;
    try { info = api?.getFontInfo?.() || null; }
    catch (error) { console.warn('[PDF Dao Chich] inspect font:', error); }
    if (!info) {
      infoHost.hidden = true;
      trackedFontKey = '';
      return;
    }
    infoHost.hidden = false;
    const family = info.displayFamily || info.rawFamily || 'Không xác định';
    const label = infoHost.querySelector('.hvd-original-font-name');
    const detail = infoHost.querySelector('.hvd-original-font-detail');
    const status = infoHost.querySelector('.hvd-original-font-state');
    const title = infoHost.querySelector('.hvd-original-font-title');
    if (!label || !detail || !status || !title) return;
    title.textContent = 'Font gốc của vùng đang chọn';
    label.textContent = family;
    label.title = 'Tên trong PDF: ' + (info.rawFamily || family);
    const modes = [];
    if (info.bold) modes.push('đậm');
    if (info.italic) modes.push('nghiêng');
    detail.textContent = (Number.isFinite(info.size) ? info.size.toFixed(1) + ' pt' : '') +
      (modes.length ? ' · ' + modes.join(', ') : '') +
      (info.mixed ? ' · Đoạn có nhiều font; đặt con trỏ vào chữ để xem từng font' : '');
    const descriptions = {
      embedded: 'Đã nạp font từ dữ liệu PDF',
      local: 'Font phù hợp đã nạp từ thiết bị',
      loading: 'Đang thử nạp font nhúng gốc',
      unavailable: 'Không thể nạp font nhúng vào trình duyệt'
    };
    status.textContent = descriptions[info.source] || 'Chưa xác định tình trạng font';
    status.dataset.state = info.source || 'unknown';
    const hint = infoHost.querySelector('.hvd-original-font-hint');
    const caution = info.subset
      ? 'Font subset có thể chỉ chứa các ký tự cũ; chữ mới có thể cần font đầy đủ.'
      : 'Chỉ đổi font khi bạn chủ động chọn; trình sửa không tự đổi font gốc.';
    if (hint) hint.textContent = info.source === 'unavailable'
      ? 'Có thể cần cấp quyền phông chữ hệ thống hoặc cung cấp font được phép sử dụng. ' + caution
      : caution;
    const key = info.paraId + ':' + info.runIndex + ':' + info.rawFamily;
    if (info.source === 'loading' && typeof api?.ensureSelectedOriginalFont === 'function' &&
        fontInspectionPending !== key) {
      fontInspectionPending = key;
      Promise.resolve(api.ensureSelectedOriginalFont()).catch(error =>
        console.warn('[PDF Dao Chich] cannot load embedded font:', error)
      ).finally(() => scheduleSync());
    }
    if (key !== trackedFontKey) {
      trackedFontKey = key;
      window.__HVD_LAST_ORIGINAL_FONT = info;
    }
    fontStatusCache = info.source || '';
  }

  function scheduleSync() {
    if (syncing) return;
    syncing = true;
    requestAnimationFrame(() => {
      syncing = false;
      updateControls();
    });
  }

  function announce(message, error = false) {
    const status = byId('hvd-apply-state');
    if (!status) return;
    status.textContent = message;
    status.dataset.error = error ? 'true' : 'false';
    status.hidden = !message;
  }

  // Never depend on app-<hash>.js: Vite legitimately changes chunk hashes.
  function discoveredChunkUrls() {
    const urls = new Set();
    const add = raw => {
      try {
        const url = new URL(raw, document.baseURI);
        if (url.origin === location.origin && /\/assets\/app-[\w-]+\.js$/.test(url.pathname))
          urls.add(url.href);
      } catch {}
    };
    for (const resource of performance.getEntriesByType('resource')) add(resource.name);
    for (const tag of document.querySelectorAll('script[src],link[href]'))
      add(tag.src || tag.href);
    return [...urls];
  }

  async function resolveLegacyModule() {
    let urls = discoveredChunkUrls();
    if (!urls.length) {
      const entry = document.querySelector('script[type="module"][src*="edit-pdf-text-"]');
      if (entry?.src) {
        const response = await fetch(entry.src, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('Không tải được thành phần CIT hiện tại');
        const source = await response.text();
        const chunks = [...source.matchAll(/app-[\w-]+\.js/g)];
        urls = chunks.map(match => new URL('./' + match[0], entry.src).href);
      }
    }
    for (const url of [...new Set(urls)]) {
      try {
        const module = await import(url);
        if (typeof module.endEdit === 'function') return module;
      } catch (error) {
        console.warn('[PDF Dao Chich] Candidate editor module unavailable:', url, error);
      }
    }
    throw new Error('Không tìm được phiên sửa text PDFium đang sử dụng');
  }

  async function nativeApi() {
    // Reproducibly rebuilt CIT installs the stable API directly in app.js.
    const stable = window.__HVD_CIT_TEXT_API;
    if (stable && typeof stable.endEdit === 'function') return stable;
    nativeModulePromise ||= resolveLegacyModule().catch(error => {
      nativeModulePromise = null;
      throw error;
    });
    return nativeModulePromise;
  }

  async function finishEditing(commit) {
    if (busy) return false;
    const editor = activeEditor();
    if (!editor) return true;
    if (commit && composing.has(editor)) {
      announce('Hãy hoàn tất nhập dấu trước khi áp dụng hoặc xuất PDF.', true);
      return false;
    }
    busy = true;
    updateControls();
    try {
      // Cancel must not block on remote font requests. Commit must allow
      // outstanding document fonts to become available before text serialization.
      if (commit && document.fonts?.ready) {
        let timer;
        try {
          await Promise.race([
            document.fonts.ready,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(
                'Font chưa tải xong. Hãy thử lại hoặc nạp font từ máy.')), 15000);
            })
          ]);
        } finally { clearTimeout(timer); }
      }
      if (activeEditor() !== editor)
        throw new Error('Vùng nhập đã thay đổi; vui lòng thao tác lại');
      const api = await nativeApi();
      if (activeEditor() !== editor)
        throw new Error('Phiên sửa text đã thay đổi trong khi tải bộ biên tập');
      const result = await api.endEdit(commit);
      if (result === false || (result && typeof result === 'object' && result.ok === false))
        throw new Error(result?.message || 'Bộ biên tập PDFium từ chối ghi thay đổi');
      if (activeEditor() === editor)
        throw new Error('Phiên nhập chưa kết thúc; chưa thể xác nhận nội dung PDF');
      const confirmed = result === true || (result && typeof result === 'object' && result.ok === true);
      window.__HVD_TEXT_LAST_RESULT = { committed: !!commit, confirmed: !!confirmed };
      if (commit) {
        announce(confirmed
          ? 'Đã áp dụng vào nội dung PDF. Có thể kiểm tra và xuất.'
          : 'Đã kết thúc nhập; kiểm tra nội dung trên trang trước khi xuất.');
      } else {
        announce('Đã hủy vùng nhập đang mở.');
      }
      return true;
    } catch (error) {
      console.error('[PDF Dao Chich] Native edit failed:', error);
      window.__HVD_TEXT_LAST_RESULT = { committed: false, error: String(error?.message || error) };
      announce('Chưa áp dụng: ' + (error?.message || String(error)), true);
      return false;
    } finally {
      busy = false;
      scheduleSync();
    }
  }

  // Loading must never present an endless, inescapable spinner.
  // This does not cancel any native PDFium/WASM work; a page reload does.
  function installLoadRecovery() {
    const modal = byId('loader-modal');
    if (!modal || byId('hvd-load-recovery')) return;
    const panel = modal.querySelector('.rounded-lg') || modal.firstElementChild;
    if (!panel) return;
    const recovery = document.createElement('div');
    recovery.id = 'hvd-load-recovery';
    recovery.setAttribute('role', 'status');
    recovery.setAttribute('aria-live', 'polite');
    recovery.hidden = true;
    const title = document.createElement('strong');
    title.textContent = 'PDF đang mở lâu hơn dự kiến';
    const message = document.createElement('p');
    message.textContent = 'Bạn có thể đợi thêm hoặc khởi động lại trình chỉnh sửa. Tệp gốc trên máy không bị thay đổi.';
    const actions = document.createElement('div');
    actions.className = 'hvd-load-actions';
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Tải lại trình chỉnh sửa';
    reload.addEventListener('click', () => window.location.reload());
    const repair = document.createElement('a');
    repair.href = './repair-editor.html';
    repair.textContent = 'Khôi phục cache';
    actions.append(reload, repair);
    recovery.append(title, message, actions);
    panel.appendChild(recovery);

    let timer = null;
    let active = false;
    const visible = () => !modal.classList.contains('hidden') &&
      getComputedStyle(modal).display !== 'none';
    function sync() {
      const showing = visible();
      if (showing === active) return;
      active = showing;
      clearTimeout(timer);
      if (!showing) {
        recovery.hidden = true;
        return;
      }
      timer = setTimeout(() => {
        if (visible()) {
          recovery.hidden = false;
          console.warn('[PDF Dao Chich] PDF editor has not finished loading after 25s');
        }
      }, 25000);
    }
    new MutationObserver(sync).observe(modal, {attributes:true,
      attributeFilter:['class','style','hidden']});
    sync();
  }

  // The page navigator must pass through the same commit validation as Export.
  window.__HVD_COMMIT_BEFORE_PAGE_NAV = () => finishEditing(true);

  function init() {
    installLoadRecovery();
    const save = byId('save');
    const overlay = byId('overlay');
    if (!save || !overlay || byId('hvd-apply-now')) return;
    const apply = document.createElement('button');
    apply.id = 'hvd-apply-now';
    apply.className = 'btn hvd-native-apply';
    apply.type = 'button';
    apply.textContent = '✓ Áp dụng vào PDF';
    apply.title = 'Ghi nội dung vào PDF đang mở (Ctrl+Enter)';
    apply.hidden = true;
    const cancel = document.createElement('button');
    cancel.id = 'hvd-cancel-now';
    cancel.className = 'btn hvd-native-cancel';
    cancel.type = 'button';
    cancel.textContent = 'Hủy nhập';
    cancel.title = 'Hủy nội dung chưa áp dụng (Escape)';
    cancel.hidden = true;
    const status = document.createElement('span');
    status.id = 'hvd-apply-state';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    save.insertAdjacentElement('afterend', apply);
    apply.insertAdjacentElement('afterend', cancel);
    cancel.insertAdjacentElement('afterend', status);
    // Reflow is opt-in: moving text but not CAD table rules corrupts alignment.
    // Only show it when the pinned source-build exposes the native switch.
    const inspector = byId('inspector');
    if (inspector && !byId('hvd-reflow-control')) {
      const label = document.createElement('label');
      label.id = 'hvd-reflow-control';
      label.className = 'hvd-reflow-control';
      label.hidden = true;
      const checkbox = document.createElement('input');
      checkbox.id = 'hvd-text-auto-reflow';
      checkbox.type = 'checkbox';
      checkbox.checked = false;
      const caption = document.createElement('span');
      caption.textContent = 'Tự dồn đoạn bên dưới';
      label.appendChild(checkbox);
      label.appendChild(caption);
      inspector.appendChild(label);
      checkbox.addEventListener('change', () => {
        const api = window.__HVD_CIT_TEXT_API;
        if (typeof api?.setAutoReflow !== 'function') return;
        api.setAutoReflow(checkbox.checked);
        announce(checkbox.checked
          ? 'Đã bật dồn đoạn. Kiểm tra kỹ bảng và đường kẻ sau khi áp dụng.'
          : 'Đã tắt dồn đoạn: giữ nguyên vị trí các dòng lân cận.');
      });
    }
    const fontPanel = document.createElement('div');
    fontPanel.id = 'hvd-original-font-info';
    fontPanel.className = 'hvd-original-font-info';
    fontPanel.hidden = true;
    if (inspector) {
      const title = document.createElement('strong');
      title.className = 'hvd-original-font-title';
      const name = document.createElement('div');
      name.className = 'hvd-original-font-name';
      const detail = document.createElement('div');
      detail.className = 'hvd-original-font-detail';
      const state = document.createElement('div');
      state.className = 'hvd-original-font-state';
      state.setAttribute('role', 'status');
      const hint = document.createElement('p');
      hint.className = 'hvd-original-font-hint';
      const fontsButton = document.createElement('button');
      fontsButton.type = 'button';
      fontsButton.className = 'hvd-original-font-local';
      fontsButton.textContent = 'Nạp font từ máy (cần cấp quyền)';
      fontsButton.addEventListener('click', () => {
        const api = window.__HVD_CIT_TEXT_API;
        if (typeof api?.loadSelectedSystemFont === 'function') {
          // Call inside the user gesture so Chromium may request local-font permission.
          Promise.resolve(api.loadSelectedSystemFont())
            .then(() => scheduleSync())
            .catch(error => {
              console.warn('[PDF Dao Chich] local font access:', error);
              announce('Không thể nạp font hệ thống: ' + (error?.message || String(error)), true);
            });
        } else {
          const originalButton = byId('sysFonts');
          if (originalButton) originalButton.click();
          else announce('Trình duyệt không hỗ trợ truy cập font hệ thống.', true);
        }
      });
      fontPanel.append(title, name, detail, state, hint, fontsButton);
      inspector.prepend(fontPanel);
    }
    // Suppress native blur auto-commit until the desired action is explicit.
    for (const button of [apply, cancel, save]) {
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('pointerdown', event => {
        if (event.pointerType === 'mouse') event.preventDefault();
      });
    }
    apply.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      void finishEditing(true);
    });
    cancel.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      void finishEditing(false);
    });
    // Capture before vendor Save; failed edits must NOT proceed to export.
    save.addEventListener('click', event => {
      if (replayingSave) {
        replayingSave = false;
        return;
      }
      if (!activeEditor() && !busy) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void finishEditing(true).then(ok => {
        if (!ok) return;
        replayingSave = true;
        save.click();
        // Guard against engines that suppress a synthetic click entirely.
        replayingSave = false;
      });
    }, true);
    window.addEventListener('keydown', event => {
      if (!activeEditor() && !busy) return;
      if (event.isComposing || event.keyCode === 229 || composing.has(activeEditor())) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && (key === 'enter' || key === 's')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void finishEditing(true).then(ok => {
          if (ok && key === 's') save.click();
        });
      } else if (key === 'escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        void finishEditing(false);
      }
    }, true);
    overlay.addEventListener('compositionstart', event => {
      const editor = activeEditor();
      if (editor && (event.target === editor || editor.contains(event.target))) composing.add(editor);
    }, true);
    overlay.addEventListener('compositionend', () => {
      const editor = activeEditor();
      if (editor) composing.delete(editor);
    }, true);
    new MutationObserver(scheduleSync).observe(overlay, { childList: true, subtree: true });
    // CIT syncInspector supplies native values for the specific text run;
    // this status panel only observes it and never writes to fFamily.
    overlay.addEventListener('pointerup', scheduleSync);
    document.addEventListener('selectionchange', scheduleSync);
    document.addEventListener('keyup', scheduleSync);
    updateControls();
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
