'use strict';

const journalSidebar = el('journal-sidebar'), sidebarResizer = el('sidebar-resizer'), sidebarToggle = el('sidebar-toggle');
let sidebarWidth = null, sidebarCollapsed = false;

function sidebarWidthLimit() {
    const chat = el('reflection');
    const docked = !chat.hidden && getComputedStyle(chat).position !== 'absolute';
    const available = document.body.clientWidth - (docked ? chat.offsetWidth : 0) - 340;
    return Math.max(160,Math.min(420,available));
}

function updateSidebarGeometry() {
    const limit = sidebarWidthLimit();
    journalSidebar.style.setProperty('--sidebar-max',limit+'px');
    sidebarResizer.setAttribute('aria-valuemax',limit);
    const width = Math.round(journalSidebar.getBoundingClientRect().width);
    if (width && sidebarResizer.getClientRects().length) {
        sidebarResizer.setAttribute('aria-valuenow',width);
        sidebarResizer.setAttribute('aria-valuetext',width+' pixels wide');
    }
}

function setSidebarLayout(width,collapsed) {
    if (typeof collapsed !== 'boolean' || width !== null && (!Number.isInteger(width) || width<160 || width>420)) return;
    const focused = document.activeElement;
    const focusInside = journalSidebar.contains(focused);
    const reopening = sidebarCollapsed && !collapsed;
    sidebarWidth = width;
    sidebarCollapsed = collapsed;
    if (width === null) journalSidebar.style.removeProperty('--sidebar-width');
    else journalSidebar.style.setProperty('--sidebar-width',width+'px');
    const header = document.querySelector('main > header'), heading = el('sidebar-heading');
    if (collapsed && sidebarToggle.parentElement !== header) header.prepend(sidebarToggle);
    else if (!collapsed && sidebarToggle.parentElement !== heading) heading.append(sidebarToggle);
    document.body.classList.toggle('sidebar-collapsed',collapsed);
    const label = collapsed ? 'Show sidebar' : 'Hide sidebar';
    sidebarToggle.dataset.tip = label;
    sidebarToggle.setAttribute('aria-label',label);
    sidebarToggle.setAttribute('aria-expanded',String(!collapsed));
    updateSidebarGeometry();
    if (reopening) revealIndexRow();
    if (focused === sidebarToggle || focusInside && collapsed) sidebarToggle.focus({preventScroll:true});
}

function commitSidebar(width,collapsed) {
    const changed = sidebarWidth !== width || sidebarCollapsed !== collapsed;
    setSidebarLayout(width,collapsed);
    if (changed) post({op:'sidebarLayout',width,collapsed});
}
function toggleSidebar() { commitSidebar(sidebarWidth,!sidebarCollapsed); }
sidebarToggle.onmousedown = event => { if (event.button===0 && document.activeElement?.isContentEditable) event.preventDefault(); };
sidebarToggle.onclick = toggleSidebar;

bindPanelDivider(sidebarResizer, journalSidebar, {
    direction:1, min:160, max:sidebarWidthLimit, collapseAt:90,
    preview:width => journalSidebar.style.setProperty('--sidebar-width',width+'px'),
    commit:width => commitSidebar(width,false),
    restore:() => setSidebarLayout(sidebarWidth,sidebarCollapsed),
    collapse:() => commitSidebar(sidebarWidth,true)
});
const sidebarGeometry = new ResizeObserver(updateSidebarGeometry);
for (const target of [document.body,journalSidebar,el('reflection')]) sidebarGeometry.observe(target);
