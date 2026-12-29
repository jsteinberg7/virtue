loadJournal({currentId:'fixture',journals:[{id:'fixture',name:'Fixture'}]},[
    {id:'example',title:'Example',date:'2026-12-01',blocks:[paragraph('Some sample words.')]}
]);
const snapshot = window.virtueSettingsSnapshot, set = window.setVirtueSetting;
const latest = op => virtueTest.messages.findLast(m => m.op === op);
const before = JSON.stringify(entries);
function invoke(id) {
    assert(shortcutDefinitions.has(id) && journalCommands.some(item => item.id === id),id+' is discoverable and assignable');
    command(id);
}

assert(snapshot().touchID === null && snapshot().localAgent === null && snapshot().automaticBackups === null,
    'Do not guess access or backup status before native callbacks');
setStorageProtection(true);
setTouchIDStatus({protected:true,enabled:true,available:false});
setAutoBackupStatus({enabled:true});
setLocalAgentStatus(false,'');
assert(snapshot().encrypted && snapshot().touchID && snapshot().automaticBackups && snapshot().localAgent === false,
    'Snapshot reports enabled preferences even when Touch ID is unavailable');

invoke('count-scope-journal');
invoke('page-count-on');
invoke('word-count-off');
command('palette');
commandQuery.value='wpm';
renderPicker();
const off = pickerItems.findIndex(item => item.id === 'wpm-off');
assert(off >= 0 && pickerItems.some(item => item.id === 'wpm-on'),'Palette finds both WPM actions');
runRow(off);
const saved = latest('countPreferences').preferences;
assert(saved.scope === 'journal' && saved.pages && !saved.words && !saved.wpm,'WPM preserves other count preferences');
assert(!el('count-wpm').checked && el('typing-speed').hidden && el('count-summary').textContent.startsWith('Journal · ≈'),
    'Footer reflects command changes');
openSettings();
el('settings-nav').querySelector('[data-category=writing]').click();
assert(el('settings-wpm').getClientRects().length && !el('settings-wpm').checked && el('settings-pages').checked && !el('settings-words').checked &&
    el('settings-count-scope').value === 'journal','Settings reflects command changes');
el('settings-wpm').click();
assert(snapshot().wpm && snapshot().pageCount && !snapshot().wordCount && snapshot().countScope === 'journal',
    'Settings uses the same preference state');
closeSettings();
invoke('wpm-on');
invoke('page-count-off');
invoke('word-count-on');
invoke('count-scope-entry');
assert(snapshot().wordCount && !snapshot().pageCount && snapshot().countScope === 'entry' && !el('typing-speed').hidden,
    'Independent count controls restore defaults');

invoke('photo-suggestions-off');
assert(!snapshot().photoSuggestions && !el('settings-photo-suggestions').checked && !latest('photoSuggestionsEnabled').enabled,
    'Photo suggestion opt-out persists');
invoke('photo-suggestions-on');
assert(snapshot().photoSuggestions && !latest('suggestEntryPhotos'),'Enabling suggestions does not fetch photos');
invoke('song-players-on');
assert(snapshot().songPlayers && latest('entrySongPlayers').enabled,'Song players preference persists');
invoke('appearance-dark');
invoke('timeline-newest');
assert(snapshot().appearance === 'dark' && snapshot().timelineOrder === 'newest','Appearance and timeline reflect commands');
for (const key of ['minimap','paragraphIndent']) {
    const value = !snapshot()[key];
    invoke(key);
    assert(set(key,value) === value && snapshot()[key] === value && latest(key).enabled === value,
        key+' supports explicit values without toggling twice');
}
assert(set('zoom',125) === 125 && latest('zoom').percent === 125 && latest('zoom').action === 'set','Requests an absolute zoom step');
setZoomPercent(125,true,true);
assert(snapshot().zoom === 125,'Snapshot reflects the applied zoom');

const messageCount = virtueTest.messages.length;
for (const [key,value] of [['wpm','false'],['countScope','all'],['zoom',99],['appearance','blue'],['timelineOrder','other'],
    ['automaticBackups',true],['localAgent',true],['touchID',false],['encrypted',false],['unknown',true]]) {
    let rejected = false;
    try { set(key,value); } catch { rejected = true; }
    assert(rejected,key+' rejects invalid or protected changes');
}
assert(virtueTest.messages.length === messageCount,'Rejected changes do not reach native code');
for (const id of ['touch-id-disable','automatic-backups-on','automatic-backups-off','local-agent-on','local-agent-off']) {
    invoke(id);
    const request = latest('sensitiveSetting');
    assert(request.id === id && request.journalId === journalId,id+' routes through native code for the current journal');
}
invoke('storage-change-password');
assert(latest('storageAction').action === 'changePassword','Protected library offers the native password dialog');
assert(JSON.stringify(entries) === before && !latest('save'),'Preference commands leave journal content alone');
return 'Shared preference state, direct commands, validation, and native routing';
