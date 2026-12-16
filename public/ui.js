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
      document.querySelectorAll('[data-pill-ready]').forEach(container => {
        const fullWidth = container.classList.contains('sidebar-group');
        syncNavPill(container, '[aria-current="page"], [aria-pressed="true"]', { fullWidth });
      });
    };
    window.addEventListener('resize', () => requestAnimationFrame(resyncAll), { passive: true });
    document.fonts?.ready?.then(() => requestAnimationFrame(resyncAll));
  }

  /* ------------------------------------------------------------------------
   * 1b. Sliding Navigation Pill (Sidebar, Settings nav, Platform filters)
   * ------------------------------------------------------------------------ */
  function syncNavPill(container, activeSelector = '[aria-current="page"], [aria-pressed="true"]', { fullWidth = false } = {}) {
    if (!container) return;
    const active = container.querySelector(`:scope > ${activeSelector}`);
    let pill = container.querySelector(':scope > .bui-nav-pill');
    if (!active || active.offsetWidth === 0 || active.offsetHeight === 0) {
      if (pill) pill.classList.remove('is-ready');
      container.removeAttribute('data-pill-ready');
      return;
    }
    const isNew = !pill;
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'bui-nav-pill';
      pill.setAttribute('aria-hidden', 'true');
      container.prepend(pill);
    }
    const brand = active.dataset.brand || '';
    if (brand) pill.dataset.brand = brand;
    else delete pill.dataset.brand;

    const applyGeometry = () => {
      pill.style.width = fullWidth ? '100%' : `${active.offsetWidth}px`;
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.transform = `translate(${fullWidth ? 0 : active.offsetLeft}px, ${active.offsetTop}px)`;
    };

    if (isNew || !pill.classList.contains('is-ready')) {
      pill.style.transition = 'none';
      applyGeometry();
      void pill.offsetWidth;
      pill.style.transition = '';
    } else {
      applyGeometry();
    }
    pill.classList.add('is-ready');
    container.setAttribute('data-pill-ready', '');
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
      ${duration > 0 ? `<span class="bui-toast-progress" aria-hidden="true"></span>` : ''}
    `;
    if (duration > 0) item.style.setProperty('--toast-duration', `${duration}ms`);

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
      item.classList.remove('is-paused');
      startedAt = Date.now();
      timer = setTimeout(dismiss, remaining);
    };

    const pause = () => {
      clearTimeout(timer);
      item.classList.add('is-paused');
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

  /* ------------------------------------------------------------------------
   * 3b. BoardUI Dropdown Select (progressive enhancement for .bui-select-shell)
   * ------------------------------------------------------------------------ */
  let openDropdown = null;
  let dropdownCounter = 0;

  function closeOpenDropdown({ restoreFocus = false, immediate = false } = {}) {
    if (!openDropdown) return;
    const active = openDropdown;
    openDropdown = null;
    active.shell.classList.remove('is-open');
    active.trigger.setAttribute('aria-expanded', 'false');
    active.trigger.removeAttribute('aria-activedescendant');
    active.popover.classList.remove('is-open');

    const popover = active.popover;
    const reduced = immediate || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) popover.remove();
    else setTimeout(() => { if (!popover.classList.contains('is-open')) popover.remove(); }, 200);

    if (restoreFocus && active.trigger.isConnected) {
      active.trigger.focus({ preventScroll: true });
    }
  }

  function positionDropdownPopover(shell, popover) {
    const rect = shell.getBoundingClientRect();
    const pad = 8;
    const gap = 6;
    const minW = Math.max(Math.round(rect.width), 168);
    const maxW = Math.min(Math.max(320, Math.round(rect.width)), window.innerWidth - pad * 2);
    popover.style.minWidth = `${Math.min(minW, maxW)}px`;
    popover.style.maxWidth = `${maxW}px`;

    const popRect = popover.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - pad - gap;
    const spaceAbove = rect.top - pad - gap;
    const openUp = spaceBelow < Math.min(220, popRect.height || 220) && spaceAbove > spaceBelow;

    const maxH = Math.max(120, Math.min(320, Math.floor((openUp ? spaceAbove : spaceBelow) - 4)));
    popover.style.maxHeight = `${maxH}px`;

    const measured = popover.getBoundingClientRect();
    const alignRight = rect.left + measured.width > window.innerWidth - pad;
    let left = alignRight ? rect.right - measured.width : rect.left;
    left = Math.max(pad, Math.min(window.innerWidth - measured.width - pad, left));

    let top = openUp ? rect.top - measured.height - gap : rect.bottom + gap;
    top = Math.max(pad, Math.min(window.innerHeight - measured.height - pad, top));

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.dataset.placement = openUp ? 'top' : 'bottom';
    popover.dataset.align = alignRight ? 'end' : 'start';
  }

  function initDropdowns(root = document) {
    if (!document.documentElement.dataset.buiDropdownDocInit) {
      document.documentElement.dataset.buiDropdownDocInit = '1';

      document.addEventListener('pointerdown', event => {
        if (!openDropdown) return;
        const target = event.target;
        if (openDropdown.shell.contains(target) || openDropdown.popover.contains(target)) return;
        closeOpenDropdown();
      });

      document.addEventListener('keydown', event => {
        if (!openDropdown) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          closeOpenDropdown({ restoreFocus: true });
        }
      }, true);

      window.addEventListener('resize', () => {
        if (openDropdown) positionDropdownPopover(openDropdown.shell, openDropdown.popover);
      }, { passive: true });

      window.addEventListener('scroll', event => {
        if (!openDropdown) return;
        if (openDropdown.popover.contains(event.target)) return;
        closeOpenDropdown();
      }, { passive: true, capture: true });
    }

    const selectProto = HTMLSelectElement.prototype;
    const valueDesc = Object.getOwnPropertyDescriptor(selectProto, 'value');
    const indexDesc = Object.getOwnPropertyDescriptor(selectProto, 'selectedIndex');
    const disabledDesc = Object.getOwnPropertyDescriptor(selectProto, 'disabled');

    root.querySelectorAll('.bui-select-shell > select.bui-select').forEach(select => {
      if (select.dataset.buiDropdownInit) {
        select._buiSyncDropdown?.();
        return;
      }
      select.dataset.buiDropdownInit = '1';
      const shell = select.parentElement;
      const listId = 'bui-dropdown-list-' + (++dropdownCounter);

      select.classList.add('bui-select-native');
      select.setAttribute('tabindex', '-1');
      select.setAttribute('aria-hidden', 'true');

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'bui-dropdown-trigger';
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-controls', listId);

      const valueEl = document.createElement('span');
      valueEl.className = 'bui-dropdown-value';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'bui-dropdown-badge';
      badgeEl.hidden = true;
      trigger.append(valueEl, badgeEl);
      select.after(trigger);

      function syncAccessibleName() {
        const ariaLabel = select.getAttribute('aria-label');
        const ariaLabelledBy = select.getAttribute('aria-labelledby');
        if (ariaLabel) {
          trigger.setAttribute('aria-label', ariaLabel);
          trigger.removeAttribute('aria-labelledby');
        } else if (ariaLabelledBy) {
          trigger.setAttribute('aria-labelledby', ariaLabelledBy);
          trigger.removeAttribute('aria-label');
        } else if (select.id) {
          const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
          if (label) {
            if (!label.id) label.id = 'bui-lbl-' + select.id;
            trigger.setAttribute('aria-labelledby', label.id);
          }
        }
      }

      function syncTrigger() {
        syncAccessibleName();
        const opt = select.selectedOptions?.[0] || select.options[select.selectedIndex] || select.options[0];
        const label = opt ? opt.textContent.trim() : '';
        const badge = opt?.dataset?.badge || '';
        valueEl.textContent = label;
        badgeEl.textContent = badge;
        badgeEl.hidden = !badge;
        trigger.disabled = select.disabled;
        shell.classList.toggle('is-disabled', select.disabled);
        if (openDropdown?.select === select && select.disabled) {
          closeOpenDropdown({ immediate: true });
        }
      }

      if (valueDesc?.set && valueDesc?.get) {
        Object.defineProperty(select, 'value', {
          configurable: true,
          get() { return valueDesc.get.call(this); },
          set(v) { valueDesc.set.call(this, v); syncTrigger(); },
        });
      }
      if (indexDesc?.set && indexDesc?.get) {
        Object.defineProperty(select, 'selectedIndex', {
          configurable: true,
          get() { return indexDesc.get.call(this); },
          set(v) { indexDesc.set.call(this, v); syncTrigger(); },
        });
      }
      if (disabledDesc?.set && disabledDesc?.get) {
        Object.defineProperty(select, 'disabled', {
          configurable: true,
          get() { return disabledDesc.get.call(this); },
          set(v) { disabledDesc.set.call(this, v); syncTrigger(); },
        });
      }

      select._buiSyncDropdown = syncTrigger;
      select.addEventListener('change', syncTrigger);

      const mo = new MutationObserver(() => {
        syncTrigger();
        if (openDropdown?.select === select) rebuildPopoverOptions(openDropdown);
      });
      mo.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected', 'label', 'data-badge', 'aria-label'] });

      let typeBuffer = '';
      let typeTimer = null;

      function setHighlighted(ctx, optEl, { scroll = true } = {}) {
        if (!optEl) return;
        ctx.optionButtons.forEach(btn => btn.classList.toggle('is-active', btn === optEl));
        ctx.activeOption = optEl;
        if (optEl.id) trigger.setAttribute('aria-activedescendant', optEl.id);
        if (scroll) optEl.scrollIntoView({ block: 'nearest' });
      }

      function commitOption(optEl) {
        if (!optEl || optEl.disabled) return;
        const nextVal = optEl.dataset.value;
        const changed = select.value !== nextVal;
        select.value = nextVal;
        closeOpenDropdown({ restoreFocus: true });
        if (changed) {
          select.dispatchEvent(new Event('input', { bubbles: true }));
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      function appendOptionNode(container, opt, ctx, idx) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bui-dropdown-option';
        btn.setAttribute('role', 'option');
        btn.id = `${listId}-opt-${idx}`;
        btn.dataset.value = opt.value;
        const isSelected = opt.selected || opt.value === select.value;
        btn.setAttribute('aria-selected', String(isSelected));
        btn.disabled = opt.disabled;

        const labelSpan = document.createElement('span');
        labelSpan.className = 'bui-dropdown-option-label';
        labelSpan.textContent = opt.textContent.trim();
        btn.append(labelSpan);

        if (opt.dataset?.badge) {
          const countSpan = document.createElement('span');
          countSpan.className = 'bui-dropdown-option-badge';
          countSpan.textContent = opt.dataset.badge;
          btn.append(countSpan);
        }

        const checkSpan = document.createElement('span');
        checkSpan.className = 'bui-dropdown-option-check';
        checkSpan.setAttribute('aria-hidden', 'true');
        checkSpan.innerHTML = iconSVG('Check', 'bui-icon-sm');
        btn.append(checkSpan);

        btn.addEventListener('pointerenter', () => {
          if (!btn.disabled) setHighlighted(ctx, btn, { scroll: false });
        });
        btn.addEventListener('click', event => {
          event.stopPropagation();
          commitOption(btn);
        });

        container.append(btn);
        if (!btn.disabled) ctx.optionButtons.push(btn);
        if (isSelected) ctx.selectedButton = btn;
      }

      function rebuildPopoverOptions(ctx) {
        ctx.popover.replaceChildren();
        ctx.optionButtons = [];
        ctx.selectedButton = null;
        let idx = 0;
        for (const child of select.children) {
          if (child.tagName === 'OPTGROUP') {
            const group = document.createElement('div');
            group.className = 'bui-dropdown-group';
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', child.label || '');
            const heading = document.createElement('div');
            heading.className = 'bui-dropdown-group-label';
            heading.textContent = child.label || '';
            group.append(heading);
            for (const opt of child.children) {
              if (opt.tagName === 'OPTION') appendOptionNode(group, opt, ctx, idx++);
            }
            ctx.popover.append(group);
          } else if (child.tagName === 'OPTION') {
            appendOptionNode(ctx.popover, child, ctx, idx++);
          }
        }
        const initial = ctx.selectedButton || ctx.optionButtons[0];
        if (initial) setHighlighted(ctx, initial, { scroll: true });
      }

      function open({ focusFirst = false, focusLast = false } = {}) {
        if (select.disabled || !select.options.length) return;
        closeOpenMenu();
        hideTooltip();
        if (openDropdown?.select === select) {
          closeOpenDropdown({ restoreFocus: true });
          return;
        }
        closeOpenDropdown({ immediate: true });

        const popover = document.createElement('div');
        popover.className = 'bui-dropdown-popover';
        popover.id = listId;
        popover.setAttribute('role', 'listbox');
        const label = trigger.getAttribute('aria-label');
        if (label) popover.setAttribute('aria-label', label);
        else if (trigger.getAttribute('aria-labelledby')) {
          popover.setAttribute('aria-labelledby', trigger.getAttribute('aria-labelledby'));
        }

        const ctx = { select, shell, trigger, popover, optionButtons: [], selectedButton: null, activeOption: null };
        openDropdown = ctx;
        rebuildPopoverOptions(ctx);
        document.body.appendChild(popover);
        positionDropdownPopover(shell, popover);

        shell.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');

        if (focusFirst && ctx.optionButtons.length) setHighlighted(ctx, ctx.optionButtons[0]);
        else if (focusLast && ctx.optionButtons.length) setHighlighted(ctx, ctx.optionButtons[ctx.optionButtons.length - 1]);
        else if (ctx.selectedButton) setHighlighted(ctx, ctx.selectedButton);

        requestAnimationFrame(() => {
          if (openDropdown !== ctx) return;
          popover.classList.add('is-open');
          (ctx.activeOption || ctx.selectedButton)?.scrollIntoView({ block: 'nearest' });
        });
      }

      function moveActive(delta) {
        if (!openDropdown || openDropdown.select !== select) return;
        const list = openDropdown.optionButtons;
        if (!list.length) return;
        const current = list.indexOf(openDropdown.activeOption);
        const next = current < 0
          ? (delta > 0 ? 0 : list.length - 1)
          : (current + delta + list.length) % list.length;
        setHighlighted(openDropdown, list[next]);
      }

      function handleTypeahead(char) {
        clearTimeout(typeTimer);
        typeBuffer += char.toLowerCase();
        typeTimer = setTimeout(() => { typeBuffer = ''; }, 500);
        if (openDropdown?.select === select) {
          const match = openDropdown.optionButtons.find(btn =>
            btn.querySelector('.bui-dropdown-option-label')?.textContent.trim().toLowerCase().startsWith(typeBuffer));
          if (match) setHighlighted(openDropdown, match);
        } else {
          const opts = [...select.options].filter(o => !o.disabled);
          const match = opts.find(o => o.textContent.trim().toLowerCase().startsWith(typeBuffer));
          if (match && select.value !== match.value) {
            select.value = match.value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
      }

      trigger.addEventListener('click', event => {
        event.stopPropagation();
        open();
      });

      shell.addEventListener('click', event => {
        if (event.target === trigger || trigger.contains(event.target)) return;
        if (select.disabled) return;
        trigger.focus({ preventScroll: true });
        open();
      });

      trigger.addEventListener('keydown', event => {
        if (select.disabled) return;
        const isOpen = openDropdown?.select === select;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          if (!isOpen) open();
          else moveActive(1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (!isOpen) open({ focusLast: true });
          else moveActive(-1);
        } else if (event.key === 'Home' && isOpen) {
          event.preventDefault();
          if (openDropdown.optionButtons.length) setHighlighted(openDropdown, openDropdown.optionButtons[0]);
        } else if (event.key === 'End' && isOpen) {
          event.preventDefault();
          if (openDropdown.optionButtons.length) setHighlighted(openDropdown, openDropdown.optionButtons[openDropdown.optionButtons.length - 1]);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (!isOpen) open();
          else if (openDropdown.activeOption) commitOption(openDropdown.activeOption);
        } else if (event.key === 'Tab' && isOpen) {
          closeOpenDropdown();
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          handleTypeahead(event.key);
        }
      });

      syncTrigger();
    });
  }

  function syncDropdown(select) {
    select?._buiSyncDropdown?.();
  }

  /* ------------------------------------------------------------------------
   * 6b. Smooth Accordion (<details> open & close height + blur motion)
   * ------------------------------------------------------------------------ */
  function initAccordions(root = document) {
    root.querySelectorAll('details[data-bui-accordion], details.lb-technical').forEach(details => {
      if (details.dataset.buiAccordionInit) return;
      details.dataset.buiAccordionInit = '1';
      const summary = details.querySelector(':scope > summary');
      const panel = summary?.nextElementSibling;
      if (!summary || !panel || typeof panel.animate !== 'function') return;

      let anim = null;
      let closing = false;

      summary.addEventListener('click', event => {
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        event.preventDefault();
        if (anim) {
          anim.cancel();
          anim = null;
        }
        const isOpen = details.open && !closing;
        if (!isOpen) {
          closing = false;
          details.open = true;
          const endHeight = panel.scrollHeight;
          const endStyles = getComputedStyle(panel);
          const padTop = endStyles.paddingTop;
          const padBottom = endStyles.paddingBottom;
          const marginTop = endStyles.marginTop;
          panel.style.overflow = 'hidden';
          anim = panel.animate([
            { height: '0px', opacity: 0, filter: 'blur(2px)', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px' },
            { height: `${endHeight}px`, opacity: 1, filter: 'blur(0px)', paddingTop: padTop, paddingBottom: padBottom, marginTop },
          ], { duration: 240, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
          anim.onfinish = () => { panel.style.overflow = ''; anim = null; };
          anim.oncancel = () => { panel.style.overflow = ''; };
        } else {
          closing = true;
          const startHeight = panel.offsetHeight;
          const styles = getComputedStyle(panel);
          panel.style.overflow = 'hidden';
          anim = panel.animate([
            { height: `${startHeight}px`, opacity: 1, filter: 'blur(0px)', paddingTop: styles.paddingTop, paddingBottom: styles.paddingBottom, marginTop: styles.marginTop },
            { height: '0px', opacity: 0, filter: 'blur(2px)', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px' },
          ], { duration: 190, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
          anim.onfinish = () => {
            details.open = false;
            closing = false;
            panel.style.overflow = '';
            anim = null;
          };
          anim.oncancel = () => {
            closing = false;
            panel.style.overflow = '';
          };
        }
      });
    });
  }

  function initAll(root = document) {
    initSegmentedControls(root);
    initSwitches(root);
    initSearchClears(root);
    initPasswordToggles(root);
    initMenus(root);
    initDropdowns(root);
    initAccordions(root);
    initTooltips();
  }

  window.StashUI = {
    iconSVG,
    initAll,
    initSegmentedControls,
    syncSegmentedThumb,
    syncNavPill,
    initSwitches,
    initSearchClears,
    initPasswordToggles,
    initMenus,
    closeOpenMenu,
    initDropdowns,
    syncDropdown,
    closeOpenDropdown,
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
