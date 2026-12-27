const sample = Array(35).fill('tide').join(' ');
const journal = Array.from({length:300}, (_,i) => ({
    id:'day-'+i, date:'2020-04-04', title:'Harbor',
    blocks:Array.from({length:24}, (_,j) => ({id:'p-'+j,type:'text',text:sample}))
}));
loadJournal({currentId:'Large', journals:['One','Two','Three','Large'].map(name => ({id:name,name}))},journal);
await frames();
const field = section(active).querySelector('.prose');
field.focus();
getSelection().collapse(field.firstChild,1);
await frames();
const scrollTop = el('stream').scrollTop;
const rect = journalSwitcher.getBoundingClientRect();
let start, elapsed;
journalSwitcher.addEventListener('click', () => { start = performance.now(); }, {once:true,capture:true});
window.addEventListener('click', () => {
    journalDialog.getBoundingClientRect();
    elapsed = performance.now() - start;
}, {once:true});
const x = rect.left + rect.width/2, y = rect.top + rect.height/2;
await virtueTest.mouse('down',x,y);
await virtueTest.mouse('up',x,y);
assert(journalDialog.open && !journalDialog.matches(':modal') && elapsed < 100,
    'The switcher lays out within 100 ms without making 7,200 editor fields inert');
assert(document.activeElement.dataset.id === 'Large','The current journal receives focus');
await virtueTest.key('ArrowDown');
await virtueTest.key('ArrowDown');
assert(document.activeElement === el('journal-manage'),'Arrow keys reach both footer actions');
function tab(shiftKey) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true,shiftKey}));
}
tab(false);
assert(document.activeElement.dataset.id === 'One','Tab wraps to the first journal');
tab(true);
assert(document.activeElement === el('journal-manage'),'Shift-Tab wraps to the last action');
el('journal-manage').click();
assert(document.activeElement === el('journal-management-back'),'Manage journals opens in the same picker');
await virtueTest.key('Escape');
assert(el('journal-management').hidden && document.activeElement.dataset.id === 'Large',
    'Escape from management returns to the current journal choice');
el('journal-create').click();
assert(document.activeElement === el('journal-import'),'New journal offers import and a blank journal');
await virtueTest.key('ArrowRight');
assert(document.activeElement === el('journal-blank'),'Arrow keys reach Start from scratch');
await virtueTest.key('\r');
assert(document.activeElement === el('journal-name'),'Start from scratch focuses the name field');
await virtueTest.key('Escape');
assert(document.activeElement === el('journal-blank'),'Escape returns to the method that opened the name field');
await virtueTest.key('Escape');
assert(journalDialog.open && document.activeElement.dataset.id === 'Large','Escape returns to the picker');
await virtueTest.key('Escape');
await frames();
assert(!journalDialog.open && document.activeElement === journalSwitcher,'Escape returns to the switcher');
field.focus();
command('journals');
const outsideX = innerWidth - 60, outsideY = innerHeight / 2;
assert(document.elementFromPoint(outsideX,outsideY) === journalDialog,'Outside clicks are shielded from the editor');
await virtueTest.mouse('down',outsideX,outsideY);
await virtueTest.mouse('up',outsideX,outsideY);
assert(!journalDialog.open && document.activeElement === field && Math.abs(el('stream').scrollTop - scrollTop) < 2,
    'Dismissing a keyboard-opened picker restores the editor without scrolling');
assert(!virtueTest.messages.some(m=>['switchJournal','newJournal'].includes(m.op)),
    'Opening or dismissing the picker leaves journals unchanged');
return '252,000 words, native switcher click to layout in ms: '+Math.round(elapsed);
