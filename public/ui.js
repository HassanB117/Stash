(function () {
  'use strict';

  const FOCUSABLE = [
    'a[href]',
    'button:not(:disabled)',
    'input:not(:disabled):not([type="hidden"])',
    'select:not(:disabled)',
    'textarea:not(:disabled)',
    'summary',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');

  function iconSVG(name, sizeClass = '') {
    const cls = sizeClass ? `bui-icon ${sizeClass}` : 'bui-icon';
    return `<svg class="${cls}" aria-hidden="true"><use href="/assets/library-icons.svg#${name}"></use></svg>`;
  }

  function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[ch]);
  }

  function getFocusable(container) {
    return [...container.querySelectorAll(FOCUSABLE)].filter(el => {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      return el.getClientRects().length > 0;
    });
  }

  /* ------------------------------------------------------------------------
   * 1. Segmented Control (animated BoardUI sliding thumb)
   * ------------------------------------------------------------------------ */
  function syncSegmentedThumb(group) {
    const selected = group.querySelector('.bui-segmented-item[aria-pressed="true"], .bui-segmented-item[aria-checked="true"]');
    let thumb = group.querySelector(':scope > .bui-segmented-thumb');
    if (!selected || selected.offsetWidth === 0 || selected.offsetHeight === 0) {
      if (thumb) thumb.hidden = true;
      group.removeAttribute('data-thumb-ready');
      return;
    }
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'bui-segmented-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      group.prepend(thumb);
    }
    thumb.hidden = false;
    thumb.style.width = `${selected.offsetWidth}px`;
    thumb.style.height = `${selected.offsetHeight}px`;
    thumb.style.transform = `translate(${selected.offsetLeft}px, ${selected.offsetTop}px)`;
    group.setAttribute('data-thumb-ready', '');
  }

  let segmentedGlobalBound = false;
  function bindSegmentedGlobalSync() {
    if (segmentedGlobalBound) return;
    segmentedGlobalBound = true;
    const resyncAll = () => {
      document.querySelectorAll('.bui-segmented').forEach(syncSegmentedThumb);
    };
    window.addEventListener('resize', () => requestAnimationFrame(resyncAll), { passive: true });
    document.fonts?.ready?.then(() => requestAnimationFrame(resyncAll));
  }

  function initSegmentedControls(root = document) {
    bindSegmentedGlobalSync();
    root.querySelectorAll('.bui-segmented').forEach(group => {
      if (group.dataset.buiSegmentedInit) {
        syncSegmentedThumb(group);
        return;
      }
      group.dataset.buiSegmentedInit = '1';

      const selectItem = item => {
        const items = [...group.querySelectorAll('.bui-segmented-item')];
        const useChecked = item.hasAttribute('aria-checked');
        const attr = useChecked ? 'aria-checked' : 'aria-pressed';
        items.forEach(btn => btn.setAttribute(attr, String(btn === item)));
        syncSegmentedThumb(group);
        group.dispatchEvent(new CustomEvent('bui:change', {
          bubbles: true,
          detail: { value: item.dataset.value ?? item.textContent.trim(), item },
        }));
      };

      group.addEventListener('click', event => {
        const item = event.target.closest('.bui-segmented-item');
        if (!item || item.disabled || !group.contains(item)) return;
        selectItem(item);
      });

      group.addEventListener('keydown', event => {
        const items = [...group.querySelectorAll('.bui-segmented-item:not(:disabled)')];
        const index = items.indexOf(document.activeElement);
        if (index === -1) return;
        let next = -1;
        if (event.key === 'ArrowRight') next = (index + 1) % items.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        if (next >= 0) {
          event.preventDefault();
          items[next].focus();
          selectItem(items[next]);
        }
      });

      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => syncSegmentedThumb(group));
        ro.observe(group);
        group.querySelectorAll('.bui-segmented-item').forEach(item => ro.observe(item));
      }
      if (typeof MutationObserver !== 'undefined') {
        const mo = new MutationObserver(() => syncSegmentedThumb(group));
        mo.observe(group, { attributes: true, subtree: true, attributeFilter: ['aria-pressed', 'aria-checked'] });
      }
      requestAnimationFrame(() => syncSegmentedThumb(group));
    });
  }

  /* ------------------------------------------------------------------------
   * 2. Switches, Search Clear & Password Visibility Toggles
   * ------------------------------------------------------------------------ */
  function initSwitches(root = document) {
    root.querySelectorAll('.bui-switch[role="switch"]').forEach(sw => {
      if (sw.dataset.buiSwitchInit) return;
      sw.dataset.buiSwitchInit = '1';
      sw.addEventListener('click', () => {
        if (sw.disabled) return;
        const checked = sw.getAttribute('aria-checked') !== 'true';
        sw.setAttribute('aria-checked', String(checked));
        sw.dispatchEvent(new CustomEvent('bui:change', { bubbles: true, detail: { checked } }));
      });
    });
  }

  function initSearchClears(root = document) {
    root.querySelectorAll('.bui-input-clear').forEach(btn => {
      if (btn.dataset.buiClearInit) return;
      btn.dataset.buiClearInit = '1';
      btn.addEventListener('click', () => {
        const input = btn.closest('.bui-input-shell')?.querySelector('.bui-input');
        if (!input || input.disabled) return;
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
    });
  }

  function initPasswordToggles(root = document) {
    root.querySelectorAll('[data-password-toggle]').forEach(btn => {
      if (btn.dataset.buiPwInit) return;
      btn.dataset.buiPwInit = '1';
      btn.addEventListener('click', () => {
        const input = btn.closest('.bui-input-shell')?.querySelector('input');
        if (!input) return;
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
        btn.setAttribute('aria-pressed', String(!showing));
        const use = btn.querySelector('use');
        if (use) use.setAttribute('href', `/assets/library-icons.svg#${showing ? 'Eye' : 'EyeOff'}`);
      });
    });
  }

  /* ------------------------------------------------------------------------
   * 3. Dropdown Menus
   * ------------------------------------------------------------------------ */
  let openMenuState = null;

  function closeOpenMenu(restoreFocus = false) {
    if (!openMenuState) return;
    const { trigger, menu } = openMenuState;
    menu.classList.remove('is-open');
    menu.setAttribute('aria-hidden', 'true');
    trigger.setAttribute('aria-expanded', 'false');
    openMenuState = null;
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function initMenus(root = document) {
    root.querySelectorAll('[data-menu-trigger]').forEach(trigger => {
      if (trigger.dataset.buiMenuInit) return;
      trigger.dataset.buiMenuInit = '1';
      const menuId = trigger.getAttribute('aria-controls');
      const menu = menuId ? document.getElementById(menuId) : trigger.parentElement?.querySelector('.bui-menu');
      if (!menu) return;

      menu.setAttribute('aria-hidden', 'true');

      const open = (focusFirst = false) => {
        if (openMenuState && openMenuState.menu !== menu) closeOpenMenu(false);
        menu.classList.add('is-open');
        menu.setAttribute('aria-hidden', 'false');
        trigger.setAttribute('aria-expanded', 'true');
        openMenuState = { trigger, menu };
        if (focusFirst) {
          const items = [...menu.querySelectorAll('.bui-menu-item:not(:disabled)')];
          items[0]?.focus();
        }
      };

      trigger.addEventListener('click', event => {
        event.stopPropagation();
        if (openMenuState?.menu === menu) closeOpenMenu(false);
        else open(false);
      });

      trigger.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open(true);
        }
      });

      menu.addEventListener('keydown', event => {
        const items = [...menu.querySelectorAll('.bui-menu-item:not(:disabled)')];
        const index = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          closeOpenMenu(true);
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          items[(index + 1) % items.length]?.focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          items[(index - 1 + items.length) % items.length]?.focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          items[0]?.focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          items[items.length - 1]?.focus();
        } else if (event.key === 'Tab') {
          closeOpenMenu(false);
        }
      });

      menu.addEventListener('click', event => {
        const item = event.target.closest('.bui-menu-item');
        if (item && !item.disabled) closeOpenMenu(true);
      });
    });

    if (!document.documentElement.dataset.buiMenuDocInit) {
      document.documentElement.dataset.buiMenuDocInit = '1';
      document.addEventListener('click', event => {
        if (!openMenuState) return;
        if (!openMenuState.menu.contains(event.target) && !openMenuState.trigger.contains(event.target)) {
          closeOpenMenu(false);
        }
      });
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && openMenuState) {
          event.preventDefault();
          closeOpenMenu(true);
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
   * 4. Modal Dialogs, Drawers & Destructive Confirm Dialog
   * ------------------------------------------------------------------------ */
  const overlayStack = [];

  function openOverlay(overlay, { focusTarget = null, returnFocus = null } = {}) {
    if (!overlay) return;
    if (!overlay.classList.contains('is-open')) {
      overlay._buiReturnFocus = returnFocus || document.activeElement;
      overlayStack.push(overlay);
    }
    overlay.hidden = false;
    overlay.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => overlay.classList.add('is-open'));

    requestAnimationFrame(() => {
      const target = focusTarget || getFocusable(overlay)[0];
      target?.focus({ preventScroll: true });
    });
  }

  function closeOverlay(overlay, { restoreFocus = true } = {}) {
    if (!overlay || !overlay.classList.contains('is-open')) return;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    const idx = overlayStack.lastIndexOf(overlay);
    if (idx !== -1) overlayStack.splice(idx, 1);

    const finalize = () => {
      if (!overlay.classList.contains('is-open')) overlay.hidden = true;
    };
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) finalize();
    else setTimeout(finalize, 310);

    if (restoreFocus) {
      const target = overlay._buiReturnFocus;
      if (target && document.contains(target) && typeof target.focus === 'function') {
        target.focus({ preventScroll: true });
      }
    }
  }

  if (!document.documentElement.dataset.buiOverlayDocInit) {
    document.documentElement.dataset.buiOverlayDocInit = '1';

    document.addEventListener('keydown', event => {
      const top = overlayStack[overlayStack.length - 1];
      if (!top) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        if (top._buiOnDismiss) top._buiOnDismiss();
        else closeOverlay(top);
        return;
      }

      if (event.key === 'Tab') {
        const focusables = getFocusable(top);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && (document.activeElement === first || !top.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !top.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    });

    document.addEventListener('click', event => {
      const top = overlayStack[overlayStack.length - 1];
      if (!top || event.target !== top) return;
      const isAlert = top.querySelector('[role="alertdialog"]');
      if (isAlert) return; // BoardUI AlertDialog never dismisses on backdrop click
      if (top._buiOnDismiss) top._buiOnDismiss();
      else closeOverlay(top);
    });
  }

  function confirmDialog({
    title = 'Are you sure?',
    description = '',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    danger = true,
  } = {}) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'bui-modal-overlay';
      overlay.hidden = true;
      const titleId = 'bui-confirm-title-' + Math.random().toString(36).slice(2, 8);
      const descId = 'bui-confirm-desc-' + Math.random().toString(36).slice(2, 8);

      overlay.innerHTML = `
        <div class="bui-modal bui-modal-sm" role="alertdialog" aria-modal="true" aria-labelledby="${titleId}" ${description ? `aria-describedby="${descId}"` : ''}>
          <div class="bui-modal-header">
            <div class="bui-modal-heading-group">
              <span class="bui-modal-icon ${danger ? 'bui-modal-icon-danger' : ''}">${iconSVG(danger ? 'TriangleAlert' : 'Info', 'bui-icon-md')}</span>
              <div>
                <h2 class="bui-modal-title" id="${titleId}">${escapeText(title)}</h2>
                ${description ? `<p class="bui-modal-desc" id="${descId}">${escapeText(description)}</p>` : ''}
              </div>
            </div>
          </div>
          <div class="bui-modal-footer">
            <button type="button" class="bui-btn bui-btn-secondary bui-btn-sm" data-confirm-cancel><span class="bui-btn-label">${escapeText(cancelLabel)}</span></button>
            <button type="button" class="bui-btn ${danger ? 'bui-btn-danger' : 'bui-btn-primary'} bui-btn-sm" data-confirm-ok><span class="bui-btn-label">${escapeText(confirmLabel)}</span></button>
          </div>
        </div>
      `;

      const finish = value => {
        closeOverlay(overlay);
        setTimeout(() => overlay.remove(), 330);
        resolve(value);
      };

      overlay._buiOnDismiss = () => finish(false);
      overlay.querySelector('[data-confirm-cancel]').addEventListener('click', () => finish(false));
      overlay.querySelector('[data-confirm-ok]').addEventListener('click', () => finish(true));

      document.body.appendChild(overlay);
      // BoardUI AlertDialog places initial focus on Cancel for safety
      openOverlay(overlay, { focusTarget: overlay.querySelector('[data-confirm-cancel]') });
    });
  }

  /* ------------------------------------------------------------------------
   * 5. Tooltips (BoardUI caret + placement + hover/focus)
   * ------------------------------------------------------------------------ */
  const CARETS = {
    top: { w: 12, h: 7, d: 'M0 0 L6 6 L12 0' },
    bottom: { w: 12, h: 7, d: 'M0 7 L6 1 L12 7' },
    left: { w: 7, h: 12, d: 'M0 0 L6 6 L0 12' },
    right: { w: 7, h: 12, d: 'M7 0 L1 6 L7 12' },
  };

  let tooltipEl = null;
  let tooltipTimer = null;
  let tooltipTrigger = null;

  function ensureTooltip() {
    if (tooltipEl) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'bui-tooltip';
    tooltipEl.id = 'bui-active-tooltip';
    tooltipEl.setAttribute('role', 'tooltip');
    tooltipEl.hidden = true;
    tooltipEl.innerHTML = '<span class="bui-tooltip-text"></span><svg class="bui-tooltip-caret" aria-hidden="true"><path/></svg>';
    document.body.appendChild(tooltipEl);
    return tooltipEl;
  }

  function hideTooltip() {
    clearTimeout(tooltipTimer);
    if (tooltipTrigger) {
      tooltipTrigger.removeAttribute('aria-describedby');
      tooltipTrigger = null;
    }
    if (!tooltipEl) return;
    tooltipEl.classList.remove('is-visible');
    tooltipEl.hidden = true;
  }

  function showTooltip(trigger) {
    if (matchMedia('(pointer: coarse)').matches) return;
    const text = trigger.getAttribute('data-tooltip');
    if (!text) return;
    const tip = ensureTooltip();
    const preferred = trigger.getAttribute('data-tooltip-placement') || 'top';

    tip.querySelector('.bui-tooltip-text').textContent = text;
    tip.hidden = false;
    tip.classList.remove('is-visible');

    const rect = trigger.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const gap = 10;
    const pad = 8;

    let side = preferred;
    if (side === 'top' && rect.top - tipRect.height - gap < pad) side = 'bottom';
    else if (side === 'bottom' && rect.bottom + tipRect.height + gap > window.innerHeight - pad) side = 'top';
    else if (side === 'right' && rect.right + tipRect.width + gap > window.innerWidth - pad) side = 'left';
    else if (side === 'left' && rect.left - tipRect.width - gap < pad) side = 'right';

    let left = 0;
    let top = 0;
    if (side === 'top' || side === 'bottom') {
      left = rect.left + (rect.width - tipRect.width) / 2;
      left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));
      top = side === 'top' ? rect.top - tipRect.height - gap : rect.bottom + gap;
    } else {
      top = rect.top + (rect.height - tipRect.height) / 2;
      top = Math.max(pad, Math.min(window.innerHeight - tipRect.height - pad, top));
      left = side === 'right' ? rect.right + gap : rect.left - tipRect.width - gap;
    }

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;

    const caretSpec = CARETS[side];
    const caret = tip.querySelector('.bui-tooltip-caret');
    caret.setAttribute('width', caretSpec.w);
    caret.setAttribute('height', caretSpec.h);
    caret.setAttribute('viewBox', `0 0 ${caretSpec.w} ${caretSpec.h}`);
    caret.querySelector('path').setAttribute('d', caretSpec.d);
    caret.style.left = caret.style.right = caret.style.top = caret.style.bottom = '';
    if (side === 'top') {
      caret.style.top = 'calc(100% - 1px)';
      caret.style.left = `${Math.max(10, Math.min(tipRect.width - 22, rect.left + rect.width / 2 - left - 6))}px`;
    } else if (side === 'bottom') {
      caret.style.bottom = 'calc(100% - 1px)';
      caret.style.left = `${Math.max(10, Math.min(tipRect.width - 22, rect.left + rect.width / 2 - left - 6))}px`;
    } else if (side === 'right') {
      caret.style.right = 'calc(100% - 1px)';
      caret.style.top = `${Math.max(8, Math.min(tipRect.height - 20, rect.top + rect.height / 2 - top - 6))}px`;
    } else {
      caret.style.left = 'calc(100% - 1px)';
      caret.style.top = `${Math.max(8, Math.min(tipRect.height - 20, rect.top + rect.height / 2 - top - 6))}px`;
    }

    tooltipTrigger = trigger;
    trigger.setAttribute('aria-describedby', tip.id);
    requestAnimationFrame(() => tip.classList.add('is-visible'));
  }

  function initTooltips() {
    if (document.documentElement.dataset.buiTooltipInit) return;
    document.documentElement.dataset.buiTooltipInit = '1';

    document.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      const trigger = event.target?.closest?.('[data-tooltip]');
      if (!trigger) return;
      clearTimeout(tooltipTimer);
      tooltipTimer = setTimeout(() => showTooltip(trigger), 240);
    }, true);

    document.addEventListener('pointerleave', event => {
      const trigger = event.target?.closest?.('[data-tooltip]');
      if (trigger && trigger === tooltipTrigger) hideTooltip();
      else if (trigger) clearTimeout(tooltipTimer);
    }, true);

    document.addEventListener('focusin', event => {
      const trigger = event.target?.closest?.('[data-tooltip]');
      if (trigger) showTooltip(trigger);
    });

    document.addEventListener('focusout', event => {
      const trigger = event.target?.closest?.('[data-tooltip]');
      if (trigger && trigger === tooltipTrigger) hideTooltip();
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && tooltipTrigger) hideTooltip();
    });

    window.addEventListener('scroll', hideTooltip, { passive: true, capture: true });
  }

  /* ------------------------------------------------------------------------
   * 6. Toast Notifications (live region + hover/focus pause)
   * ------------------------------------------------------------------------ */
  let toastRegion = null;

  function ensureToastRegion() {
    if (toastRegion && document.contains(toastRegion)) return toastRegion;
    toastRegion = document.createElement('div');
    toastRegion.className = 'bui-toast-region';
    toastRegion.setAttribute('role', 'region');
    toastRegion.setAttribute('aria-label', 'Notifications');
    toastRegion.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastRegion);
    return toastRegion;
  }

  function toast({ title, description = '', variant = 'neutral', duration = 4200 } = {}) {
    const region = ensureToastRegion();
    const icons = {
      success: 'CheckCircle2',
      warning: 'TriangleAlert',
      danger: 'AlertCircle',
      info: 'Info',
      neutral: 'Info',
    };
    const item = document.createElement('div');
    item.className = 'bui-toast';
    item.dataset.variant = variant;
    item.setAttribute('role', variant === 'danger' ? 'alert' : 'status');
    item.innerHTML = `
      <span class="bui-toast-icon">${iconSVG(icons[variant] || 'Info', 'bui-icon-md')}</span>
      <div class="bui-toast-body">
        <div class="bui-toast-title">${escapeText(title)}</div>
        ${description ? `<div class="bui-toast-desc">${escapeText(description)}</div>` : ''}
      </div>
      <button type="button" class="bui-btn bui-btn-ghost bui-btn-xs bui-btn-icon" aria-label="Dismiss notification">${iconSVG('X', 'bui-icon-xs')}</button>
    `;

    let timer = null;
    let remaining = duration;
    let startedAt = Date.now();

    const dismiss = () => {
      clearTimeout(timer);
      item.classList.remove('is-open');
      setTimeout(() => item.remove(), 220);
    };

    const schedule = () => {
      if (remaining <= 0) return;
      startedAt = Date.now();
      timer = setTimeout(dismiss, remaining);
    };

    const pause = () => {
      clearTimeout(timer);
      remaining = Math.max(400, remaining - (Date.now() - startedAt));
    };

    item.addEventListener('mouseenter', pause);
    item.addEventListener('mouseleave', schedule);
    item.addEventListener('focusin', pause);
    item.addEventListener('focusout', schedule);
    item.querySelector('button').addEventListener('click', dismiss);

    region.appendChild(item);
    requestAnimationFrame(() => item.classList.add('is-open'));
    schedule();
    return dismiss;
  }

  function initAll(root = document) {
    initSegmentedControls(root);
    initSwitches(root);
    initSearchClears(root);
    initPasswordToggles(root);
    initMenus(root);
    initTooltips();
  }

  window.StashUI = {
    iconSVG,
    initAll,
    initSegmentedControls,
    syncSegmentedThumb,
    initSwitches,
    initSearchClears,
    initPasswordToggles,
    initMenus,
    closeOpenMenu,
    openModal: openOverlay,
    closeModal: closeOverlay,
    openDrawer: openOverlay,
    closeDrawer: closeOverlay,
    confirmDialog,
    initTooltips,
    hideTooltip,
    toast,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initAll(document));
  } else {
    initAll(document);
  }
})();
