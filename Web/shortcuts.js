'use strict';

const shortcutDefinitions = new Map((window.virtueShortcutCatalog || []).map(action => [action.id,action]));
const shortcutDialog = el('shortcut-dialog'), shortcutSearch = el('shortcut-search');
const shortcutRows = new Map(), shortcutKeys = new Map();
const defaultBindings = new Set([...shortcutDefinitions.values()].map(action => action.binding).filter(Boolean));
const nativeShortcuts = new Set(['quit','closeWindow','undo','redo','cut','copy','paste','selectAll']);
let shortcutOverrides = {}, recordingShortcut = '', pendingShortcut = '';

function shortcutBinding(id) {
    return shortcutOverrides[id] ?? shortcutDefinitions.get(id)?.binding ?? '';
}

const shortcutSymbols = {Control:'⌃',Alt:'⌥',Shift:'⇧',Meta:'⌘',ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',
    ArrowRight:'→',Backspace:'⌫',Delete:'⌦',Enter:'Return',Plus:'+', '-':'−'};
function shortcutLabel(binding) {
    return binding.split('+').map(key => shortcutSymbols[key] || key).join('');
}

function refreshShortcutHints() {
    for (const control of document.querySelectorAll('[data-shortcut]')) {
        const binding = [control.dataset.localShortcut, shortcutBinding(control.dataset.shortcut)].filter(Boolean).join(' ');
        if (binding) control.setAttribute('aria-keyshortcuts',binding);
        else control.removeAttribute('aria-keyshortcuts');
    }
}

function setShortcutOverrides(overrides) {
    shortcutOverrides = {...overrides};
    shortcutKeys.clear();
    for (const id of shortcutDefinitions.keys()) {
        const binding = shortcutBinding(id);
        if (binding) shortcutKeys.set(binding,id);
    }
    if (shortcutBinding('zoom-in') === 'Meta+Plus') {
        for (const alias of ['Meta+=','Shift+Meta+=']) {
            if (!shortcutKeys.has(alias)) shortcutKeys.set(alias,'zoom-in');
        }
    }
    refreshShortcutHints();
    if (shortcutDialog.open) updateShortcutRows();
    if (commandDialog.open) renderPicker();
    document.dispatchEvent(new Event('shortcut-bindings-changed'));
}

function updateShortcutRows() {
    for (const [id,controls] of shortcutRows) {
        const label = shortcutDefinitions.get(id).label, binding = shortcutBinding(id);
        const display = shortcutLabel(binding), recording = id === recordingShortcut;
        controls.search = [label,binding.replaceAll('Meta','Command').replaceAll('Alt','Option'),binding,display].join(' ').toLowerCase();
        controls.bind.textContent = recording ? 'Cancel' : display || 'Set…';
        controls.bind.setAttribute('aria-pressed',String(recording));
        controls.bind.setAttribute('aria-label', recording ? 'Cancel recording for ' + label :
            'Change shortcut for ' + label + (binding ? ', ' + display : ', unassigned'));
        controls.clear.hidden = !binding || recording;
        controls.reset.hidden = !Object.hasOwn(shortcutOverrides,id) || recording;
    }
    filterShortcutRows();
}

function filterShortcutRows() {
    const words = shortcutSearch.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    let visible = false;
    for (const [id,controls] of shortcutRows) {
        const hidden = id !== recordingShortcut && !words.every(word => controls.search.includes(word));
        if (controls.row.hidden !== hidden) controls.row.hidden = hidden;
        visible ||= !hidden;
    }
    const empty = el('shortcut-empty');
    if (empty.hidden !== visible) empty.hidden = visible;
}

function cancelShortcutRecording() {
    if (!recordingShortcut) return;
    const id = recordingShortcut;
    recordingShortcut = '';
    pendingShortcut = '';
    post({op:'shortcut',action:'cancel',id});
    el('shortcut-message').textContent = '';
    updateShortcutRows();
}

function editShortcut(id, action) {
    const wasRecording = recordingShortcut === id;
    cancelShortcutRecording();
    if (wasRecording && action === 'record') return;
    pendingShortcut = id;
    el('shortcut-message').textContent = '';
    if (action === 'record') {
        recordingShortcut = id;
        el('shortcut-message').textContent = 'Press a shortcut. Escape cancels.';
        updateShortcutRows();
    }
    post({op:'shortcut',action,id});
}

function shortcutRecordingResult(id, message, recording) {
    if (id !== recordingShortcut && id !== pendingShortcut) return;
    el('shortcut-message').textContent = message || '';
    if (!message || recording === false) {
        if (recordingShortcut === id) recordingShortcut = '';
        pendingShortcut = '';
    }
    updateShortcutRows();
}

function openKeyboardShortcuts() {
    if (!shortcutRows.size) {
        const list = el('shortcut-list');
        for (const {id,label} of shortcutDefinitions.values()) {
            const row = node('div','shortcut-row'), name = node('span');
            row.dataset.action = id;
            name.textContent = label;
            row.append(name);
            const controls = {row};
            for (const [action,key,caption] of [['record','bind',''],['clear','clear','Clear'],['reset','reset','Reset']]) {
                const button = node('button',action === 'record' ? 'shortcut-binding' : 'shortcut-adjust');
                button.type = 'button';
                button.dataset.action = action;
                button.textContent = caption;
                button.setAttribute('aria-label',caption + ' shortcut for ' + label);
                button.onclick = () => editShortcut(id,action);
                row.append(button);
                controls[key] = button;
            }
            shortcutRows.set(id,controls);
            list.append(row);
        }
    }
    if (!shortcutDialog.open) {
        shortcutSearch.value = '';
        el('shortcut-message').textContent = '';
        pendingShortcut = '';
        shortcutDialog.showModal();
        updateShortcutRows();
        el('shortcut-list').scrollTop = 0;
    }
    shortcutSearch.focus();
    shortcutSearch.select();
}

el('settings-shortcuts').onclick = openKeyboardShortcuts;
el('shortcut-close').onclick = () => shortcutDialog.close();
shortcutSearch.oninput = filterShortcutRows;
shortcutSearch.addEventListener('keydown', e => {
    if (!e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && ['Enter','ArrowDown'].includes(e.key)) {
        const first = shortcutDialog.querySelector('.shortcut-row:not([hidden]) .shortcut-binding');
        if (first) { e.preventDefault(); first.focus(); }
    }
});
shortcutDialog.addEventListener('close', () => { cancelShortcutRecording(); pendingShortcut = ''; });
shortcutDialog.addEventListener('cancel', event => {
    if (recordingShortcut) { event.preventDefault(); cancelShortcutRecording(); }
});
window.addEventListener('blur',cancelShortcutRecording);

const shortcutPunctuation = {Equal:'=',Minus:'-',Comma:',',Period:'.',Slash:'/',Backslash:'\\',
    BracketLeft:'[',BracketRight:']',Backquote:'`',Quote:"'",Semicolon:';'};
function shortcutForEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Control');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Meta');
    let key = e.key;
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F(?:[1-9]|1[0-9])$/.test(key)) return '';
    if (e.shiftKey || e.altKey || e.ctrlKey) {
        if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
        else if (/^Key[A-Z]$/.test(e.code) && !/^[a-z]$/i.test(key)) key = e.code.slice(3);
        else if (Object.hasOwn(shortcutPunctuation,e.code)) key = shortcutPunctuation[e.code];
        else if (key === '+' && !e.code && e.shiftKey) key = '=';
    }
    if (key === ' ') key = 'Space';
    if (key === '+') key = 'Plus';
    if (key === '−') key = '-';
    if (key.length === 1) key = key.toUpperCase();
    return [...mods,key].join('+');
}

document.addEventListener('keydown', e => {
    if (onboarding || e.isComposing || e.defaultPrevented) return;
    if (recordingShortcut) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') cancelShortcutRecording();
        return;
    }
    const binding = shortcutForEvent(e), id = shortcutKeys.get(binding);
    if (!id) {
        // Suppress a released shortcut such as Cmd+B before WebKit applies its built-in editing action.
        if (defaultBindings.has(binding)) { e.preventDefault(); e.stopPropagation(); }
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat && !['select-line','prev','next','zoom-in','zoom-out'].includes(id)) return;
    if (id === 'selectAll' && selectCurrentEntry()) return;
    if (nativeShortcuts.has(id)) post({op:'shortcut',action:'invoke',id});
    else command(id);
}, true);

setShortcutOverrides(window.virtueShortcutOverrides || {});
