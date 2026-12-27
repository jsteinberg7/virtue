'use strict';

window.openReferencePicker = function(onChoose, excludedEntryID) {
    if (document.querySelector('dialog[open]')) return false;
    const editor = document.activeElement.isContentEditable ? document.activeElement :
        section(excludedEntryID ?? active)?.querySelector('.prose, h1');
    const selection = getSelection();
    const savedRange = editor === document.activeElement && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    const source = entries;
    const normalize = text => text.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
    const month = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long'});
    const choices = orderedTimelineEntries(emptyJournalDraft ? [] : entries,'newest')
        .filter(entry => entry.id !== excludedEntryID)
        .map(entry => {
            const {label,keys,search} = pickerLabel(entry);
            const day = new Date(entry.date+'T12:00:00Z');
            const aliases = Number.isFinite(day.getTime()) ?
                month.format(day)+' '+(day.getUTCMonth()+1)+'/'+day.getUTCDate()+'/'+day.getUTCFullYear() : '';
            return {entry,label,date:keys,search:normalize(search+' '+aliases)};
        });

    const dialog = node('dialog');
    dialog.id = 'reference-picker';
    dialog.setAttribute('aria-label','Reference an entry');
    dialog.setAttribute('aria-modal','true');
    dialog.innerHTML = `
        <div class="palette-input">
            <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.75"/><path d="m13 13 4 4"/></svg>
            <input id="reference-query" type="text" role="combobox" aria-controls="reference-results"
                aria-expanded="true" aria-autocomplete="list" aria-label="Find an entry by title or date"
                placeholder="Find an entry by title or date…" autocomplete="off" autocorrect="off"
                autocapitalize="none" spellcheck="false" autofocus>
            <button type="button" aria-label="Close" aria-keyshortcuts="Escape">esc</button>
        </div>
        <div id="reference-results" role="listbox" aria-label="Entries"></div>
        <div class="palette-hint"><kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Insert reference</div>`;
    const query = dialog.querySelector('input'), cancel = dialog.querySelector('button');
    const results = dialog.querySelector('#reference-results');
    let matches, index;

    function finish(choice) {
        if (!dialog.open) return;
        dialog.close();
        dialog.remove();
        if (entries !== source) return;
        if (editor?.isConnected) editor.focus({preventScroll:true});
        if (savedRange?.commonAncestorContainer.isConnected) {
            selection.removeAllRanges();
            selection.addRange(savedRange);
        }
        if (choice && entries.includes(choice.entry)) onChoose(choice.entry);
    }

    function highlight(next, scroll = false) {
        if (!matches.length) return;
        results.children[index]?.setAttribute('aria-selected','false');
        index = (next + matches.length) % matches.length;
        if (index >= results.childElementCount) appendBatch(index);
        const row = results.children[index];
        row.setAttribute('aria-selected','true');
        query.setAttribute('aria-activedescendant',row.id);
        if (scroll) row.scrollIntoView({block:'nearest'});
    }

    function appendBatch(through = results.childElementCount) {
        const fragment = document.createDocumentFragment();
        const end = Math.min(matches.length,through+50);
        for (let i = results.childElementCount; i < end; i++) {
            const choice = matches[i];
            const row = node('div','palette-result');
            row.id = 'reference-result-'+i;
            row.setAttribute('role','option');
            row.setAttribute('aria-selected','false');
            row.setAttribute('aria-posinset',i+1);
            row.setAttribute('aria-setsize',matches.length);
            const label = node('span'), date = node('kbd');
            label.textContent = choice.label;
            date.textContent = choice.date;
            row.append(label,date);
            row.onmousemove = () => { if (index !== i) highlight(i); };
            row.onclick = () => finish(choice);
            fragment.append(row);
        }
        results.append(fragment);
    }

    function render() {
        const terms = normalize(query.value).trim().split(/\s+/);
        matches = choices.filter(choice => terms.every(term => choice.search.includes(term)));
        results.replaceChildren();
        results.scrollTop = 0;
        if (matches.length) {
            highlight(0);
        } else {
            query.removeAttribute('aria-activedescendant');
            const empty = node('div','palette-empty');
            empty.setAttribute('role','status');
            empty.textContent = choices.length ? 'No matching entries' : 'No other entries in this journal';
            results.append(empty);
        }
    }

    results.onscroll = () => {
        if (results.childElementCount < matches.length &&
            results.scrollHeight-results.scrollTop-results.clientHeight < 140) appendBatch();
    };
    query.oninput = render;
    cancel.onclick = () => finish();
    dialog.onmousedown = event => {
        if (event.target !== query && event.target !== results) event.preventDefault();
    };
    dialog.onclick = event => { if (event.target === dialog) finish(); };
    dialog.onkeydown = event => {
        if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        switch (event.key) {
            case 'Escape': finish(); break;
            case 'Tab': (event.target === query ? cancel : query).focus(); break;
            case 'ArrowUp': highlight(index - 1,true); break;
            case 'ArrowDown': highlight(index + 1,true); break;
            case 'Enter':
                if (event.target !== query) return;
                if (matches.length) finish(matches[index]);
                break;
            default: return;
        }
        event.preventDefault();
        event.stopPropagation();
    };
    render();
    document.body.append(dialog);
    // Match the journal switcher. Making every editor field inert stalls large journals.
    dialog.show();
    return true;
};
