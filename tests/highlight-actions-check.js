const catalog = {currentId:'home',journals:[{id:'home',name:'Home'},{id:'work',name:'Work'}]};
const text = 'The quiet harbor. Blue sea.';
const segment = {fieldId:'p',start:4,end:16,raw:'quiet harbor'};
const mark = {id:'highlight',segments:[{...segment}]};
const revisit = {id:'question',kind:'revisit',note:'What changed?',segments:[{...segment}]};
const entry = {id:'day',date:'2026-12-08',title:'Seaside',blocks:[{id:'p',type:'text',text,
    runs:[{text:'The quiet harbor. '},{text:'Blue',highlightColor:'#00FF00'},
        {text:' sea',italic:true,highlightColor:'#00FF00'},{text:'.'}]}],bookmarks:[mark,revisit]};
loadJournal(catalog,[entry]);
await frames();
const field = section('day').querySelector('.prose'), bar = el('highlight-actions');
const action = name => [...bar.querySelectorAll('button')].find(b=>b.textContent===name);
async function clickAt(i) {
    const range = new Range();
    range.setStart(...textPoint(field,i));
    range.setEnd(...textPoint(field,i+1));
    const box = range.getBoundingClientRect();
    const x = box.left+box.width/3, y = box.top+box.height/2;
    await virtueTest.mouse('down',x,y);
    await virtueTest.mouse('up',x,y);
}
const showSaved = el('formatShowSaved');
field.focus();
getSelection().setBaseAndExtent(...textPoint(field,0),...textPoint(field,3));
refreshFormatBar();
assert(!showSaved.getClientRects().length,'An unsaved selection has no Saved shortcut');
el('formatBookmarkPassage').click();
assert(showSaved.getClientRects().length && getSelection().toString()==='The' &&
    el('formatBookmarkPassage').getAttribute('aria-label')==='Remove highlight',
    'Saving immediately shows Saved while preserving the selection');
showSaved.click();
assert(bookmarkDialog.open && chosenBookmark===2,'The selection toolbar points to the new highlight');
closeBookmarks();
field.focus();
getSelection().setBaseAndExtent(...textPoint(field,0),...textPoint(field,3));
command('bookmark');
assert(!showSaved.getClientRects().length && entry.bookmarks.length===2,'The shortcut also refreshes Saved visibility');
await clickAt(6);
assert(!bar.hidden && bar.textContent.includes('What changed?') && action('Resolve') && action('Remove highlight'),
    'A single click offers actions for each saved passage under the pointer');
assert(document.activeElement===field && getSelection().isCollapsed,'The caret remains in the text');
await virtueTest.key('Escape');
assert(bar.hidden && !bar.textContent && entry.bookmarks.length===2,'Escape clears previews without removing either mark');
await clickAt(12);
const caret = getSelection().anchorOffset;
field.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
assert(bar.contains(document.activeElement),'Keyboard focus can enter the actions');
await virtueTest.key('Escape');
assert(bar.hidden && document.activeElement===field && getSelection().anchorOffset===caret,'Escape restores the caret');
await clickAt(1);
assert(bar.hidden,'Plain text has no highlight actions');
await clickAt(8);
action('Resolve').click();
assert(revisit.resolved && entry.bookmarks.length===2 && bar.hidden && document.activeElement===field,'Resolve affects only the revisit');
await clickAt(11);
action('Reopen').click();
assert(!revisit.resolved && !bar.textContent,'Reopen keeps the question');
await clickAt(13);
bar.querySelector('[aria-label*="What changed"] button').click();
assert(bookmarkDialog.open && shownBookmarks[chosenBookmark].bookmarkId==='question' && document.activeElement===bookmarkQuery,
    'Show in Saved chooses the exact overlapping revisit');
closeBookmarks();
await clickAt(6);
action('Remove highlight').click();
assert(entry.bookmarks.length===1 && entry.bookmarks[0]===revisit && field.textContent===text && document.activeElement===field,
    'Removing a highlight keeps the text, focus and overlapping revisit');
await clickAt(24);
assert(action('Save highlight') && entry.bookmarks.length===1,'Imported color alone is not saved by clicking');
const saveButton = action('Save highlight').getBoundingClientRect();
for (const type of ['down','up']) await virtueTest.mouse(type,saveButton.x+10,saveButton.y+10);
assert(!bar.hidden && action('Show in Saved') && document.activeElement===field,'Saving imported color shows its new status without moving focus');
assert(entry.bookmarks[1]?.segments[0].raw==='Blue sea' && field.querySelectorAll('mark').length===2,
    'Saving a color spans adjacent formatted runs and preserves the source');
await clickAt(19);
action('Unsave').click();
assert(entry.bookmarks.length===1 && field.querySelectorAll('mark').length===2,'Unsaving preserves the source color');
await clickAt(8);
await virtueTest.key('x');
assert(bar.hidden && field.textContent.length===text.length+1 && revisit.segments[0].raw.includes('x'),
    'Typing closes the panel and edits in place');
await clickAt(13);
loadJournal({...catalog,currentId:'work'},[]);
assert(bar.hidden && !bar.textContent,'Journal change clears the question and actions');
return 'Single-click highlight, overlapping revisit, Saved jump, imported color, typing and dismissal';
