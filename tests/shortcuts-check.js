loadJournal({currentId:'personal',journals:[{id:'personal',name:'Personal'}]},[
    {id:'fixture',title:'Shortcut sample',date:'2026-12-07',blocks:[{type:'text',id:'p',text:'A quiet afternoon.'}]}
]);
const editor = section(active).querySelector('.prose'), gear = el('open-settings');
function press(key, modifiers={}) {
    const event = new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...modifiers});
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
}
function shortcutMessages() { return virtueTest.messages.filter(message=>message.op==='shortcut'); }
function row(id) { return el('shortcut-list').querySelector('[data-action="' + id + '"]'); }
function edit(id, action) { row(id).querySelector('button[data-action="' + action + '"]').click(); }
function search(text) { shortcutSearch.value = text; shortcutSearch.dispatchEvent(new Event('input')); }
const ctrlP = {ctrlKey:true,code:'KeyP'}, cmd = {metaKey:true};

gear.click();
el('settings-query').value='keybindings'; el('settings-query').dispatchEvent(new Event('input'));
assert(el('settings-shortcuts').getClientRects().length,'Keyboard shortcuts is searchable in Settings');
el('settings-shortcuts').click();
assert(shortcutDialog.open && document.activeElement===shortcutSearch,'keyboard shortcut browser opens focused on search');
search('command palette'); assert(!row('palette').hidden && row('zoom-in').hidden,'search by command name');
const searchMutations=new MutationObserver(()=>{});
searchMutations.observe(el('shortcut-list'),{subtree:true,childList:true,attributes:true});
search('command palette');
assert(searchMutations.takeRecords().length===0,'Repeated filtering leaves matching controls and their bindings intact');
searchMutations.disconnect();
edit('palette','record');
shortcutRecordingResult('palette','Keyboard recording is unavailable.',false);
assert(!recordingShortcut && el('shortcut-message').textContent.includes('unavailable'),'failed capture releases the keyboard with feedback');
edit('palette','record');
assert(shortcutMessages().at(-1).action==='record' && shortcutMessages().at(-1).id==='palette','recorder specifies action');
assert(press('n',cmd) && entries.length===1,'recording does not create a new journal entry');
shortcutRecordingResult('palette','Already used by Find in entry.');
assert(el('shortcut-message').textContent.includes('Find in entry') && recordingShortcut==='palette','conflict is announced and can be retried');
setShortcutOverrides({palette:'Control+P',bold:'',reflect:'F6',settings:'Alt+Meta+,',find:'Control+F'});
shortcutRecordingResult('palette','');
assert(!recordingShortcut && row('palette').querySelector('.shortcut-binding').textContent==='⌃P','successful assignment updates the displayed chord');
search('command+'); assert(!row('new').hidden,'modifier names are searchable');
search('⌃P'); assert(!row('palette').hidden && row('new').hidden,'displayed shortcut can be searched');
search('bold'); assert(!row('bold').querySelector('[data-action="reset"]').hidden && row('bold').querySelector('[data-action="clear"]').hidden,'unassigned action can reset');
edit('bold','reset'); assert(shortcutMessages().at(-1).action==='reset' && shortcutMessages().at(-1).id==='bold','reset requests the action default');
search('command palette'); edit('palette','clear'); assert(shortcutMessages().at(-1).action==='clear','assigned key can be cleared');
edit('palette','record'); press('Escape');
assert(shortcutDialog.open && !recordingShortcut && shortcutMessages().at(-1).action==='cancel','escape cancels recording and keeps settings open');
edit('palette','record'); window.dispatchEvent(new Event('blur'));
assert(!recordingShortcut && shortcutMessages().at(-1).action==='cancel','losing the window cancels recording');
edit('palette','record'); document.querySelector('#shortcut-close').click(); await frames();
assert(!recordingShortcut && !shortcutDialog.open && settingsDialog.open,'closing shortcut settings cancels recording');
el('settings-shortcuts').focus(); press('f',cmd);
assert(document.activeElement!==settingsQuery,'released find binding does not focus settings search');
press('f',{ctrlKey:true}); assert(document.activeElement===settingsQuery,'reassigned find focuses settings search');
closeSettings(); editor.focus();
assert(press('p',cmd) && !commandDialog.open,'released palette shortcut is suppressed');
assert(press('p',ctrlP) && commandDialog.open,'new palette shortcut opens it');
commandQuery.value='open settings'; renderPicker();
assert(commandResults.querySelector('.palette-result kbd').textContent==='⌥⌘,','palette prints the effective shortcut');
current().title = 'Morning notes';
current().date = '2026-12-08';
commandQuery.value='MORNING Dec 8'; renderPicker();
assert(pickerItems.some(item=>item.entryId===active && item.keys==='Dec 8, 2026'),'palette search updates when an entry title or date changes');
commandQuery.value='Shortcut sample'; renderPicker();
assert(!pickerItems.some(item=>item.entryId===active),'old entry title is removed from palette search');
dismissPalette(); editor.focus(); await frames();
assert(gear.getAttribute('aria-keyshortcuts')==='Alt+Meta+,' && !el('formatBold').hasAttribute('aria-keyshortcuts'),'hover and accessibility hints reflect assigned and cleared bindings');
gear.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}));
await new Promise(resolve=>setTimeout(resolve,450));
assert(document.querySelector('#shortcut-tip kbd')?.textContent==='⌥⌘,','visible hover hint uses customized key');
setShortcutOverrides({palette:'Control+P',bold:'',reflect:'F6',settings:'Alt+Meta+I',save:'Shift+Meta+9',copy:'Control+K',quote:'', 'zoom-in':'Control+Plus'});
assert(document.querySelector('#shortcut-tip kbd')?.textContent==='⌥⌘I','visible hover updates after a binding change');
gear.dispatchEvent(new PointerEvent('pointerout',{bubbles:true}));
virtueTest.clearMessages();
assert(press('b',cmd) && !document.queryCommandState('bold'),'cleared bold cannot fall through to WebKit formatting');
press('k',{ctrlKey:true,code:'KeyK'}); assert(shortcutMessages().at(-1).id==='copy' && shortcutMessages().at(-1).action==='invoke','native edit action uses the same dispatch');
press('(',{metaKey:true,shiftKey:true,code:'Digit9'});
assert(virtueTest.messages.at(-1).op==='save','shifted digit uses unmodified key');
press('=',cmd);
assert(!virtueTest.messages.some(message=>message.op==='zoom'),'reassigning zoom releases its original equals alias');
press('+',{ctrlKey:true,code:'NumpadAdd'});
assert(virtueTest.messages.at(-1).op==='zoom' && virtueTest.messages.at(-1).action==='in','customized Plus zoom works');
setShortcutOverrides({});
assert(press('p',cmd) && commandDialog.open && gear.getAttribute('aria-keyshortcuts')==='Meta+,','restoring defaults restores dispatch and hints');
dismissPalette();
return 'keyboard settings, native recording handshake, collisions, clear/reset, focus loss, palette, hover, and remapped shortcuts';
