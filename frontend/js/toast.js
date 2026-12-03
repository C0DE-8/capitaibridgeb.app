(function (window, document) {
  let region;

  function getRegion() {
    if (region) return region;

    region = document.createElement('div');
    region.className = 'cb-toast-region';
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', 'Notifications');
    document.body.appendChild(region);
    return region;
  }

  function showToast(message, type = 'error') {
    const toast = document.createElement('div');
    const isSuccess = type === 'success';
    toast.className = `cb-toast ${isSuccess ? 'cb-toast-success' : 'cb-toast-error'}`;
    toast.setAttribute('role', isSuccess ? 'status' : 'alert');

    const text = document.createElement('span');
    text.className = 'cb-toast-message';
    text.textContent = String(message ?? '');

    const closeButton = document.createElement('button');
    closeButton.className = 'cb-toast-close';
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', 'Dismiss notification');
    closeButton.textContent = '\u00d7';
    closeButton.addEventListener('click', () => toast.remove());

    toast.append(text, closeButton);
    getRegion().appendChild(toast);
    window.requestAnimationFrame(() => toast.classList.add('cb-toast-visible'));

    window.setTimeout(() => {
      toast.classList.remove('cb-toast-visible');
      window.setTimeout(() => toast.remove(), 200);
    }, 5000);
  }

  const style = document.createElement('style');
  style.textContent = `
    .cb-toast-region {
      position: fixed;
      z-index: 9999;
      right: max(1rem, env(safe-area-inset-right));
      bottom: max(1rem, env(safe-area-inset-bottom));
      display: flex;
      width: min(24rem, calc(100vw - 2rem));
      flex-direction: column;
      gap: 0.75rem;
      pointer-events: none;
    }
    .cb-toast {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 1rem;
      border: 1px solid;
      border-left-width: 4px;
      border-radius: 0.75rem;
      padding: 1rem;
      box-shadow: 0 10px 25px rgb(15 23 42 / 18%);
      opacity: 0;
      transform: translateY(0.5rem);
      transition: opacity 200ms ease, transform 200ms ease;
      pointer-events: auto;
    }
    .cb-toast-visible {
      opacity: 1;
      transform: translateY(0);
    }
    .cb-toast-error {
      border-color: #fecaca;
      border-left-color: #dc2626;
      background: #fef2f2;
      color: #991b1b;
    }
    .cb-toast-success {
      border-color: #bbf7d0;
      border-left-color: #16a34a;
      background: #f0fdf4;
      color: #166534;
    }
    .cb-toast-message {
      flex: 1;
      font-size: 0.875rem;
      line-height: 1.4;
    }
    .cb-toast-close {
      margin: -0.25rem -0.25rem 0 0;
      border: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font-size: 1.25rem;
      line-height: 1;
    }
    @media (prefers-reduced-motion: reduce) {
      .cb-toast {
        transition: none;
      }
    }
  `;
  document.head.appendChild(style);
  window.showToast = showToast;
})(window, document);
