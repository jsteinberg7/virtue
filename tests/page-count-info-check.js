loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},
    [{id:'one',date:'2026-02-01',title:'Sample',blocks:[paragraph('word '.repeat(250))]}]);
openCountSettings();
await frames();
const info=el('page-count-info'), pages=el('count-pages'), tip='250 words per page, including titles and text. Media is excluded.';
assert(pages.closest('label').textContent.trim()==='Estimated page count' &&
    pages.closest('label').getBoundingClientRect().height<=30,'Full page-count label fits on one line');
assert(info.getClientRects().length && !countSettings.textContent.includes(tip) && !el('shortcut-tip'),
    'Page estimate explanation starts behind the info icon');
virtueTest.clearMessages();
info.click();
const help=el('shortcut-tip'), rect=help.getBoundingClientRect();
assert(help.textContent===tip && help.getAttribute('role')==='tooltip' && info.getAttribute('aria-describedby')===help.id &&
    rect.width<=240 && rect.right<=innerWidth && rect.bottom<=innerHeight,'Click reveals a compact, accessible explanation');
assert(!pages.checked && countSettings.open && !virtueTest.messages.some(m=>m.op==='countPreferences'),
    'Requesting information does not change the count settings');
info.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
assert(!el('shortcut-tip') && !info.hasAttribute('aria-describedby'),'Escape clears the tooltip and its association');
openCountSettings();
await frames();
info.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}));
await new Promise(resolve=>setTimeout(resolve,450));
assert(el('shortcut-tip')?.textContent===tip,'The same help is available on hover');
info.dispatchEvent(new PointerEvent('pointerout',{bubbles:true}));
await new Promise(resolve=>setTimeout(resolve,220));
assert(!el('shortcut-tip'),'Moving the mouse away dismisses help');
info.focus();
assert(el('shortcut-tip')?.textContent===tip,'Keyboard focus reveals the same help');
pages.focus();
pages.click();
assert(!el('shortcut-tip') && el('count-summary').textContent.includes('≈2 pages'),'The estimate includes the title and the checkbox still works');
return 'Accessible page-count help without changing preferences';
