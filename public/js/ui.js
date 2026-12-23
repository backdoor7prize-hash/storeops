// Safe DOM helpers — NEVER use innerHTML with untrusted data

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'className') {
      node.className = value;
    } else if (key === 'text') {
      node.textContent = String(value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number'
      ? document.createTextNode(String(child))
      : child);
  }
  return node;
}

export function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_PATHS = {
  dashboard: ['M3 3h7v9H3z', 'M14 3h7v5h-7z', 'M14 12h7v9h-7z', 'M3 16h7v5H3z'],
  stores: ['M3 9l9-6 9 6v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z', 'M9 21V12h6v9'],
  inventory: ['M21 8l-9-5-9 5v8l9 5 9-5z', 'M3 8l9 5 9-5', 'M12 13v8'],
  expenses: ['M12 2v20', 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
  staff: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  audit: ['M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2', 'M9 3h6v4H9z', 'M9 12h6', 'M9 16h4'],
  account: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8'],
  close: ['M18 6L6 18', 'M6 6l12 12'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
  bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  tickets: ['M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z'],
  tasks: ['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
  myWork: ['M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2', 'M9 2h6v4H9z', 'M9 14l2 2 4-4'],
  more: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
};

export function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICON_PATHS[name] || ICON_PATHS.dashboard) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

export function showToast(message, variant = 'default') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const cls = variant === 'error' ? 'toast toast-error' : variant === 'ok' ? 'toast toast-ok' : 'toast';
  const toast = el('div', { className: cls, role: 'alert', text: message });
  root.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

let activeModalClose = null;

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) clearNode(root);
  if (activeModalClose) {
    const fn = activeModalClose;
    activeModalClose = null;
    fn();
  }
}

export function openModal({ title, body, footerButtons = [], onClose = null }) {
  closeModal();
  const root = document.getElementById('modal-root');
  if (!root) return;

  const onKey = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKey);
  activeModalClose = () => {
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  };

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    onClick: (e) => {
      if (e.target === backdrop) closeModal();
    },
  });

  const closeBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    'aria-label': 'Close dialog',
    onClick: closeModal,
  }, [icon('close')]);

  const sheet = el('div', { className: 'modal-sheet' }, [
    el('div', { className: 'modal-header' }, [
      el('h3', { text: title }),
      closeBtn,
    ]),
    el('div', { className: 'modal-body' }, [body]),
    footerButtons.length
      ? el('div', { className: 'modal-footer' }, footerButtons)
      : null,
  ]);

  backdrop.appendChild(sheet);
  root.appendChild(backdrop);
}

export function openConfirmModal({ title, message, confirmLabel = 'Confirm', danger = false, onConfirm }) {
  let busy = false;
  const errorBox = el('div', { className: 'callout callout-error', hidden: true });
  const body = el('div', { className: 'form-stack' }, [
    el('p', { style: 'margin:0;color:var(--ink-secondary);', text: message }),
    errorBox,
  ]);
  const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Cancel', onClick: closeModal });
  const okBtn = el('button', {
    type: 'button',
    className: danger ? 'btn btn-danger' : 'btn btn-primary',
    text: confirmLabel,
    onClick: async () => {
      if (busy) return;
      busy = true;
      okBtn.disabled = true;
      okBtn.textContent = 'Working...';
      errorBox.hidden = true;
      try {
        await onConfirm();
        closeModal();
      } catch (err) {
        errorBox.textContent = err?.friendlyMessage || err?.message || 'Action failed.';
        errorBox.hidden = false;
        okBtn.disabled = false;
        okBtn.textContent = confirmLabel;
        busy = false;
      }
    },
  });
  openModal({ title, body, footerButtons: [cancelBtn, okBtn] });
}

export function renderSkeleton(rows = 5) {
  return el(
    'div',
    { className: 'skeleton-stack', 'aria-label': 'Loading records' },
    Array.from({ length: rows }, () => el('div', { className: 'skeleton' }))
  );
}

export function renderEmptyState({ title, description, actionLabel = '', onAction = null }) {
  return el('div', { className: 'empty-state' }, [
    el('h4', { text: title }),
    el('p', { text: description }),
    actionLabel && onAction
      ? el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: actionLabel, onClick: onAction })
      : null,
  ]);
}

export function renderErrorState(message, onRetry = null) {
  return el('div', { className: 'panel-body' }, [
    el('div', { className: 'callout callout-error' }, [
      el('strong', { text: 'Unable to load records. ' }),
      el('span', { text: message }),
    ]),
    onRetry
      ? el('div', { style: 'margin-top:12px;' }, [
          el('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Try again', onClick: onRetry }),
        ])
      : null,
  ]);
}

export function renderPaginationBar({ total, page, pageSize, onPage }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);

  return el('div', { className: 'pagination' }, [
    el('span', { className: 'tabular', text: total === 0 ? '0 records' : `Showing ${start}–${end} of ${total}` }),
    el('div', { className: 'pagination-controls' }, [
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Previous',
        disabled: safePage <= 1,
        onClick: () => onPage(safePage - 1),
      }),
      el('span', { className: 'mono', text: `${safePage} / ${totalPages}` }),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Next',
        disabled: safePage >= totalPages,
        onClick: () => onPage(safePage + 1),
      }),
    ]),
  ]);
}
