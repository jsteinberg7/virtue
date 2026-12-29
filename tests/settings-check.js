const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'}]};
loadJournal(catalog,[{id:'fixture',title:'Settings sample',date:'2026-12-07',blocks:[{type:'text',id:'p',text:'The afternoon was quiet.'}]}]);
const root = document.documentElement, gear = el('open-settings'), dialog = el('settings'), query = el('settings-query');
const field = section(active).querySelector('.prose'), date = section(active).querySelector('time');
const keys = (key,modifiers={}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...modifiers}));
const color = (element,prop) => getComputedStyle(element)[prop];
function isLight(element,prop) {
    const rgb = color(element,prop).match(/[\d.]+/g).slice(0,3).map(Number);
    return rgb[0]+rgb[1]+rgb[2] > 3*145;
}
function checkTheme(light) {
    assert(isLight(document.body,'backgroundColor') === light,'editor background');
    assert(isLight(date,'color') !== light,'entry date contrast');
    assert(isLight(el('insert-menu-button'),'color') !== light,'toolbar icon contrast');
    assert(isLight(el('insert-menu'),'backgroundColor') === light,'Insert menu background');
    assert(isLight(dialog,'backgroundColor') === light,'settings background');
    assert(isLight(dialog,'color') !== light,'settings text');
    assert(isLight(el('writing-times'),'backgroundColor') === light,'writing times dialog');
    assert(isLight(el('formatBar'),'color') !== light,'selection toolbar text');
    assert(isLight(el('bookmark-dialog'),'backgroundColor') === light,'bookmark dialog background');
    assert(isLight(el('bookmark-query'),'color') !== light,'bookmark search contrast');
    const apple = musicEmbed('https://music.apple.com/us/song/123');
    const spotify = musicEmbed('https://open.spotify.com/track/0000000000000000000000');
    assert(new URL(playerSource(apple)).searchParams.get('theme') === (light ? 'light' : 'dark'),'Apple player choice');
    assert(new URL(playerSource(spotify)).searchParams.has('theme') !== light,'Spotify dark player choice');
}
function search(value) { query.value=value; query.dispatchEvent(new Event('input')); }
function visibleRows() { return [...dialog.querySelectorAll('.settings-row')].filter(row=>row.getClientRects().length); }
function posted(op) { return virtueTest.messages.filter(message=>message.op===op).at(-1); }
const nav = el('settings-nav'), list = el('settings-list');
const category = name => nav.querySelector('button[data-category="'+name+'"]');
const controls = {
    general:['#settings-theme','#settings-zoom','#settings-timeline-order','#settings-shortcuts'],
    writing:['#settings-indent','#settings-minimap','#settings-words','#settings-pages','#settings-wpm','#settings-count-scope'],
    media:['#settings-entry-players','#settings-photo-suggestions'],
    privacy:['#settings-lock','#touch-id-row','#local-agent-enabled','#settings-phone-status'],
    backups:['#automatic-backup-row','[data-storage=backup]','[data-storage=restore]']
};
function checkCategory(name) {
    const current = nav.querySelectorAll('[aria-current=page]');
    assert(current.length===1 && current[0]===category(name) && current[0].getClientRects().length,name+' is selected');
    assert(el('settings-page-title').textContent===current[0].textContent.trim(),name+' title matches the selection');
    assert(!query.value && el('settings-empty').hidden,name+' opens without a search filter');
    for (const [group,selectors] of Object.entries(controls)) {
        const wrong = selectors.find(selector=>Boolean(dialog.querySelector(selector)?.getClientRects().length)!==(group===name));
        assert(!wrong,name+' visibility of '+(wrong || group));
    }
}
assert(gear.closest('aside footer') && gear.querySelector('svg') && !gear.textContent.trim(),'sidebar gear');
assert(!document.querySelector('aside .index-label'),'sidebar avoids duplicate journal heading');
gear.click(); assert(dialog.open && document.activeElement===query,'gear opens settings with search focused');
checkCategory('general');
category('general').focus(); keys('ArrowDown');
checkCategory('writing');
assert(document.activeElement===category('writing'),'Down moves focus with the selection');
keys('ArrowUp');
assert(document.activeElement===category('general'),'Up returns focus to General');
checkCategory('general');
category('media').click();
checkCategory('media');
query.focus(); search('minimap');
assert(!nav.querySelector('[aria-current=page]') && el('settings-page-title').textContent==='Search results',
    'Search results span all categories');
keys('ArrowDown');
assert(document.activeElement===el('settings-minimap') && visibleRows().length===1,'Search reaches a Writing control from Media');
query.focus(); search('');
checkCategory('media');
search('unmatched-setting'); category('privacy').click();
checkCategory('privacy');
setTouchIDStatus({protected:false,enabled:false,available:true});
assert(el('settings-lock').getClientRects().length && !el('touch-id-action').getClientRects().length &&
    !el('settings-phone').getClientRects().length,'One password setup action covers both dependent settings');
category('backups').click();
checkCategory('backups');
await virtueTest.pageZoom(200);
category('backups').focus(); keys('ArrowLeft');
assert(document.activeElement===category('privacy'),'Left moves between categories in the compact layout');
for (const name of Object.keys(controls)) {
    category(name).click();
    const box = dialog.getBoundingClientRect();
    assert(box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight &&
        category(name).getClientRects().length && query.getClientRects().length && list.clientHeight>0 &&
        list.scrollWidth<=list.clientWidth+1 && dialog.scrollWidth<=dialog.clientWidth+1,
        name+' fits the window at maximum zoom without horizontal clipping');
}
await virtueTest.pageZoom(100);
category('general').click(); query.focus();
assert(el('settings-theme').querySelector(':checked').value==='system','fresh preference follows system');
for (const scheme of ['light','dark']) {
    await virtueTest.appearance(scheme);
    checkTheme(scheme==='light');
}
for (const scheme of ['light','dark']) {
    // Virtue applies a persisted choice to both NSApp and the document on load.
    // An opposite host appearance here verifies the in-page override independently.
    await virtueTest.appearance(scheme==='light'?'dark':'light');
    root.dataset.appearance=scheme; refreshSettings(); checkTheme(scheme==='light');
    assert(el('settings-theme').querySelector(':checked').value===scheme,'saved choice reflected in controls');
}
search('dark mode'); assert(visibleRows().length===1 && !el('settings-theme').closest('.settings-row').hidden,'theme search');
el('settings-theme').querySelector('[value=light]').click(); assert(posted('appearance').choice==='light','selection reaches native preferences');
search('font size');
assert(visibleRows().length===1 && !el('settings-zoom').closest('.settings-row').hidden,'font size finds Zoom');
assert(el('zoom-reset').textContent==='100%','zoom starts at actual size');
const zoomActions = () => virtueTest.messages.filter(message=>message.op==='zoom').map(message=>message.action);
el('zoom-in').click();
assert(zoomActions().join()==='in' && el('zoom-reset').textContent==='100%','zoom button requests the native change');
setZoomPercent(125,true,true);
assert(el('zoom-reset').textContent==='125%' && el('zoom-reset').getAttribute('aria-label').includes('125%'),'native scale appears in Settings');
keys('-',{metaKey:true}); keys('+',{metaKey:true,shiftKey:true}); keys('0',{metaKey:true});
assert(zoomActions().join()==='in,out,in,reset' && dialog.open,'all zoom shortcuts work while searching Settings');
setZoomPercent(200,true,false);
el('zoom-in').click(); keys('=',{metaKey:true});
assert(el('zoom-in').disabled && zoomActions().length===4,'maximum zoom is enforced for button and shortcut');
setZoomPercent(75,false,true);
el('zoom-out').click(); keys('-',{metaKey:true});
assert(el('zoom-out').disabled && zoomActions().length===4,'minimum zoom is enforced for button and shortcut');
keys('Enter'); assert(document.activeElement===el('zoom-reset'),'search can focus an enabled zoom control at the minimum');
el('zoom-reset').click();
assert(zoomActions().length===5 && posted('zoom').action==='reset','percentage resets to actual size');
setZoomPercent(100,true,true);
search('unmatched-setting'); assert(!el('settings-empty').hidden && !visibleRows().length,'empty search state');
search('page count'); assert(el('settings-pages').getClientRects().length && visibleRows().every(row=>row.textContent.toLowerCase().includes('page')),'counts search');
el('settings-pages').click(); assert(posted('countPreferences').preferences.pages===true && el('count-pages').checked,'settings and footer counts agree');
search('indent'); el('settings-indent').click(); assert(posted('paragraphIndent').enabled===false && root.classList.contains('flush-paragraphs'),'indent control');
search('sort by date');
const order = el('settings-timeline-order'), beforeOrder = JSON.stringify(entries);
assert(visibleRows().length===1 && !order.closest('.settings-row').hidden && order.value==='oldest','date sort finds the default chronological order');
const beforeOrderMessages = virtueTest.messages.length;
order.value='newest'; order.dispatchEvent(new Event('change',{bubbles:true}));
assert(getTimelineOrder()==='newest' && posted('timelineOrder').order==='newest' && active==='fixture','changing order updates the view and native preference');
assert(JSON.stringify(entries)===beforeOrder && !virtueTest.messages.slice(beforeOrderMessages).some(message=>message.op==='save'),'sorting leaves journal content and saves alone');
search('overview'); el('settings-minimap').click(); assert(posted('minimap').enabled && !el('minimap').hidden,'minimap control');
const before=entries.length; command('new'); assert(entries.length===before && dialog.open,'modal prevents background edits');
command('find'); assert(document.activeElement===query && el('searchBar').hidden,'find while in settings focuses settings search');
search('backup'); const restore=dialog.querySelector('[data-storage=restore]'); assert(restore.getClientRects().length,'restore discoverable by backup search');
restore.click(); assert(!dialog.open && posted('storageAction').action==='restore','settings opens native restore');
field.focus(); getSelection().setBaseAndExtent(field.firstChild,4,field.firstChild,13);
keys(',',{metaKey:true}); assert(dialog.open,'command-comma');
keys('Escape'); assert(!dialog.open && document.activeElement===field && getSelection().toString()==='afternoon','escape restores text selection');
openSettings(); category('privacy').click();
assert(el('settings-lock').dataset.storage==='protect','unprotected library offers password');
setStorageProtection(true); refreshSettings(); assert(el('settings-lock').dataset.storage==='lock','encrypted library offers lock');
el('settings-lock').click(); assert(posted('storageAction').action==='lock','lock routes to native');
command('palette'); commandQuery.value='dark mode'; renderPicker(); assert(pickerItems.some(item=>item.id==='appearance-dark'),'palette finds dark mode');
commandQuery.value='timeline order'; renderPicker();
assert(['timeline-oldest','timeline-newest'].every(id=>pickerItems.some(item=>item.id===id)),'timeline order choices in palette');
commandQuery.value='lock library'; renderPicker(); assert(pickerItems.some(item=>item.id==='storage-lock') && !pickerItems.some(item=>item.id==='storage-protect'),'palette offers current protection action');
dismissPalette(); command('findEntry'); assert(searchScope==='entry','entry-only search is still available');
keys('f',{metaKey:true}); assert(!el('searchBar').hidden && searchScope==='journal','command-F opens journal search even after an entry search');
closeFind(); keys('F',{metaKey:true,shiftKey:true}); assert(!el('searchBar').hidden && searchScope==='journal','journal search shortcut remains available');
command('palette'); commandQuery.value='zoom'; renderPicker();
assert(['zoom-in','zoom-out','zoom-reset'].every(id=>pickerItems.some(item=>item.id===id)),'palette lists all zoom actions');
runRow(pickerItems.findIndex(item=>item.id==='zoom-out'));
assert(!commandDialog.open && posted('zoom').action==='out','palette zoom routes to the native preference');
const sortCommands = performVirtueTool('list_commands',{query:'timeline'}).commands;
assert(sortCommands.length===2 && sortCommands.every(item=>item.available),'timeline order available to CLI and chat');
performVirtueTool('run_command',{id:'timeline-oldest'});
assert(getTimelineOrder()==='oldest' && posted('timelineOrder').order==='oldest','timeline command routes through the same preference');
setJournalFocus(true,false); field.focus();
const zoomCount = zoomActions().length, textBefore = field.textContent;
keys('=',{metaKey:true}); keys('0',{metaKey:true}); keys('='); keys('+',{metaKey:true,altKey:true});
assert(zoomActions().length===zoomCount+2 && zoomActions().slice(-2).join()==='in,reset' &&
    field.textContent===textBefore && journalIsFocused(),'Zen zoom preserves writing and ignores plain or modified typing');
setJournalFocus(false,false);
return 'Settings categories, keyboard navigation, search, compact layout, themes, bounded zoom, shortcuts and palette actions';
