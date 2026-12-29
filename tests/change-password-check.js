loadJournal({currentId:'test',journals:[{id:'test',name:'Fixture'}]},[{id:'a',title:'Fixture',date:'2026-12-08',blocks:[paragraph('Synthetic entry.')]}]);
const actions = () => virtueTest.messages.filter(m => m.op==='storageAction');
function paletteIndex() {
    command('palette');
    commandQuery.value='change password';
    renderPicker();
    return pickerItems.findIndex(item => item.id==='storage-change-password');
}

openSettings();
el('settings-nav').querySelector('[data-category=privacy]').click();
const change = el('settings-change-password');
assert(change.hidden && change.disabled && el('settings-lock').getClientRects().length &&
    el('settings-lock').dataset.storage==='protect','Only Set password is available before protection');
showSetting('change password');
assert(!el('settings-empty').hidden,'An unprotected library has no change password setting');
closeSettings();
assert(paletteIndex()===-1,'An unprotected library has no change password command');
dismissPalette();

setStorageProtection(true);
showSetting('lock library');
settingsQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(document.activeElement===el('settings-lock'),'Enter still focuses Lock library when searching for it');
showSetting('change password');
assert(change.getClientRects().length && change.closest('section').querySelector('h3').textContent==='Library',
    'Settings search finds Change password in Library');
settingsQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(document.activeElement===change,'Enter focuses Change password');
change.click();
assert(!settingsDialog.open && actions().length===1,'The setting closes Settings and opens the native prompt once');
const index = paletteIndex();
assert(index>=0,'The command palette finds Change password');
runRow(index);
assert(!commandDialog.open && actions().length===2,'The palette opens the native prompt once');
assert(actions().every(m=>m.action==='changePassword' && Object.keys(m).length===2),'Only the action reaches native code');
return 'Protected library password changes from Settings and the command palette';
