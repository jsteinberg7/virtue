const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'}]};
loadJournal(catalog,[{id:'a',date:'2026-12-08',title:'Outside',blocks:[paragraph('Synthetic text.')]}]);
const bar = el('journal-sidebar'), toggle = el('sidebar-toggle'), handle = el('sidebar-resizer');
const width = () => Math.round(bar.getBoundingClientRect().width);
const edits = () => virtueTest.messages.filter(m=>m.op==='sidebarLayout');
const key = (target,key,modifiers={})=>target.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...modifiers}));
const field = section('a').querySelector('.prose');
setSidebarLayout(null,false); field.focus();
const placement=()=> {
    const label=el('journal-switcher').getBoundingClientRect(), button=toggle.getBoundingClientRect();
    assert(bar.contains(toggle) && button.left>=label.right-1 && Math.abs((label.top+label.height/2)-(button.top+button.height/2))<2,
        'Hide sidebar is at the right of the journal selector on the same row');
    assert(toggle.dataset.tip==='Hide sidebar' && toggle.getAttribute('aria-keyshortcuts')===shortcutBinding('sidebar'),
        'The control shows its current shortcut on hover');
};
placement();
key(field,'\\',{metaKey:true});
assert(!width() && toggle.getAttribute('aria-expanded')==='false' && toggle.getClientRects().length &&
    edits().at(-1).collapsed && !edits().at(-1).width,'Command-backslash collapses the sidebar and leaves a visible reopen control');
assert(document.querySelector('main > header').firstElementChild===toggle && toggle.dataset.tip==='Show sidebar','The button moves to the leading edge of the editor when collapsed');
toggle.focus();
toggle.click();
assert(document.activeElement===toggle,'Keyboard focus follows the toggle when it returns to the sidebar');
placement();
assert(width()>0 && toggle.getAttribute('aria-label')==='Hide sidebar' && !edits().at(-1).collapsed,'One click reopens the sidebar');
if (matchMedia('(max-width:600px)').matches) {
    assert(!handle.getClientRects().length && width()===document.body.clientWidth,'Narrow view keeps a compact full-width index with no horizontal resizing handle');
    return 'Compact sidebar and toolbar toggle at narrow width';
}
assert(width()===220,'Desktop sidebar starts at the default width');
const list = el('index');
function checkScrollEdge() {
    const edge = bar.getBoundingClientRect().right - bar.clientLeft - 1;
    assert(Math.abs(list.getBoundingClientRect().right-edge)<=1,'Entry list scrollbar meets the sidebar divider');
    assert(handle.getBoundingClientRect().left>=edge-1,'The resize target leaves the scrollbar available to drag');
    assert(list.querySelector('button').getBoundingClientRect().right<=edge-10,'Entry rows keep their right inset');
}
checkScrollEdge();
const before = edits().length;
const rect = handle.getBoundingClientRect(), x = rect.left+rect.width/2, y = rect.top+80;
await virtueTest.mouse('down',x,y);
await virtueTest.mouse('drag',x+96,y);
assert(Math.abs(width()-316)<=1 && edits().length===before,'Native drag adjusts the sidebar live without writing each movement');
await virtueTest.mouse('up',x+96,y);
assert(edits().length===before+1 && Math.abs(edits().at(-1).width-316)<=1,'Releasing the divider saves one width preference');
checkScrollEdge();
handle.focus(); key(handle,'ArrowLeft'); await frames(2);
assert(width()===308 && handle.getAttribute('aria-valuenow')==='308','Keyboard resize updates width and accessibility value');
key(handle,'End'); await frames(2);
assert(width()===420 && edits().at(-1).width===420,'Width stays within its maximum');
el('reflection').hidden=false;
setMinimapEnabled(true); await frames(4);
assert(width()<=sidebarWidthLimit() && el('editor-region').clientWidth>=330 && el('stream').clientWidth>=235,
    'Docking chat and minimap preserves space for the editor');
el('reflection').hidden=true; setMinimapEnabled(false); await frames(4);
assert(width()===420,'Closing chat restores the preferred width');
setSidebarLayout(316,false); await frames(2);
const dragX = handle.getBoundingClientRect().left+4;
await virtueTest.mouse('down',dragX,y); await virtueTest.mouse('drag',40,y); await virtueTest.mouse('up',40,y);
assert(!width() && edits().at(-1).width===316 && edits().at(-1).collapsed,'Dragging to the left edge collapses and remembers the previous width');
command('sidebar'); assert(width()===316,'Reopen restores the last width');
setJournalFocus(true,false); await frames(2);
assert(!width() && !toggle.getClientRects().length,'Zen hides the sidebar and its toolbar control');
setJournalFocus(false,false); await frames(2);
assert(width()===316,'Leaving Zen restores the prior layout');
const persisted = edits().length;
setSidebarLayout(1024,false); setSidebarLayout(-3,true);
assert(width()===316 && edits().length===persisted,'Invalid settings cannot collapse the sidebar or persist extra events');
key(handle,'Enter');
assert(width()===220 && edits().at(-1).width===null,'Return restores the default width');
return 'Native drag, keyboard resize and collapse, reopening, stored layout, bounds, Zen, minimap and chat';
