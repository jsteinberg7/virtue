'use strict';
(() => {
    const tip = document.createElement('div');
    tip.id = 'shortcut-tip';
    tip.setAttribute('role', 'tooltip');
    tip.hidden = true;
    if (tip.showPopover) tip.popover = 'manual';
    let anchor = null;
    let timer;

    function dismiss() {
        clearTimeout(timer);
        if (!anchor) return;
        const descriptions = (anchor.getAttribute('aria-describedby') || '').split(/\s+/)
            .filter(id => id && id !== tip.id);
        if (descriptions.length) anchor.setAttribute('aria-describedby', descriptions.join(' '));
        else anchor.removeAttribute('aria-describedby');
        observer.disconnect();
        tip.hidePopover?.();
        tip.hidden = true;
        tip.remove();
        anchor = null;
    }

    function position() {
        if (!anchor) return;
        const box = anchor.getBoundingClientRect();
        if (!box.width || !box.height || !anchor.isConnected) { dismiss(); return; }
        const bounds = tip.getBoundingClientRect();
        const left = (box.left + box.right - bounds.width) / 2;
        const below = box.bottom + 6;
        const top = below + bounds.height <= innerHeight - 8 ? below : box.top - bounds.height - 6;
        tip.style.left = Math.round(Math.max(8, Math.min(left, innerWidth - bounds.width - 8))) + 'px';
        tip.style.top = Math.round(Math.max(8, Math.min(top, innerHeight - bounds.height - 8))) + 'px';
    }
    const observer = new ResizeObserver(position);
    function updateText(control) {
        tip.textContent = control.dataset.tip;
        const shortcuts = control.getAttribute('aria-keyshortcuts') || '';
        for (const shortcut of shortcuts.split(/\s+/).filter(Boolean)) {
            const cap = document.createElement('kbd');
            cap.textContent = shortcutLabel(shortcut);
            tip.append(cap);
        }
    }
    document.addEventListener('shortcut-bindings-changed', () => { if (anchor) { updateText(anchor); position(); } });
    function show(control) {
        dismiss();
        if (!control.isConnected || !control.dataset.tip || !control.getClientRects().length || control.disabled) return;
        anchor = control;
        tip.classList.toggle('info',control.hasAttribute('data-info'));
        updateText(control);
        const descriptions = control.getAttribute('aria-describedby');
        control.setAttribute('aria-describedby', [descriptions, tip.id].filter(Boolean).join(' '));
        (control.closest('dialog[open]') || document.body).append(tip);
        tip.hidden = false;
        tip.showPopover?.();
        position();
        observer.observe(control);
    }

    const controlOf = target => target instanceof Element ? target.closest('[data-tip]') : null;
    document.addEventListener('pointerover', event => {
        if (event.pointerType === 'touch') return;
        const control = controlOf(event.target);
        if (tip.contains(event.target) || (control && control === anchor)) { clearTimeout(timer); return; }
        if (!control || control.contains(event.relatedTarget)) return;
        dismiss();
        timer = setTimeout(() => show(control), 350);
    });
    document.addEventListener('pointerout', event => {
        const control = controlOf(event.target);
        if (!control && !tip.contains(event.target)) return;
        if (control?.contains(event.relatedTarget) || tip.contains(event.relatedTarget)) return;
        clearTimeout(timer);
        // Allow the pointer to cross the gap between the control and its tip.
        timer = setTimeout(dismiss, 160);
    });
    document.addEventListener('click', event => {
        const control = controlOf(event.target);
        if (control?.hasAttribute('data-info')) show(control);
    });
    document.addEventListener('focusin', event => {
        const control = controlOf(event.target);
        if (control?.matches(':focus-visible,[data-info]')) show(control);
        else dismiss();
    });
    document.addEventListener('focusout', dismiss);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); }, true);
    document.addEventListener('close', dismiss, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', position);
    window.addEventListener('blur', dismiss);
})();
