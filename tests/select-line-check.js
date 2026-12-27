const catalog={currentId:'personal',journals:[{id:'personal',name:'Synthetic'}]};
const first={...paragraph('One\ntwo lines'),runs:[{text:'One\n'},{text:'two',bold:true},{text:' lines'}]};
const bullet={...paragraph('Parent'),bulletDepth:1}, child={...paragraph('Child'),bulletDepth:2};
const last={...paragraph('Last'),quote:true};
const e={id:'one',title:'A title',date:'2026-01-01',blocks:[first,bullet,child,last]};
loadJournal(catalog,[e,{id:'two',title:'Other',date:'2026-01-02',blocks:[paragraph('Other entry')]}]);
const hosts=()=>[...section(e.id).querySelectorAll('[data-field]')];
function caret(host,index) {
    host.focus();
    getSelection().collapse(...textPoint(host,index));
}
function invoke(repeat=false,key='l') {
    const press=new KeyboardEvent('keydown',{bubbles:true,cancelable:true,metaKey:true,key,repeat});
    document.activeElement.dispatchEvent(press);
    return press.defaultPrevented;
}
const [title,p,parent,nested,quote]=hosts();
caret(title,2);
assert(invoke() && getSelection().toString()===e.title,'Title stays separate');
caret(p,1);
assert(invoke() && quoteContext()?.start===0 && quoteContext()?.end===4,'Select first line through newline');
invoke(true);
await frames();
assert(selectedPassage()?.last===bullet && selectedPassage()?.end===0 && selectedPassage()?.start===0,
    'Repeat extends across rich text to the following bullet boundary');
assert(passageText(selectedPassage())==='One\ntwo lines\n','Copy excludes the next unselected bullet');
invoke();
assert(selectedPassage()?.last===child && selectedPassage()?.end===0,'Next press includes parent bullet');
invoke();
assert(selectedPassage()?.last===last && selectedPassage()?.end===0,'Next press includes child bullet');
invoke();
invoke();
assert(selectedPassage()?.whole && !getSelection().toString().includes('Other entry'),'Stops at the entry boundary');
caret(nested,2);
command('select-line');
assert(selectedPassage()?.first===child && selectedPassage()?.last===last,'Menu invocation selects a nested list item');
await virtueTest.key('Backspace');
await frames();
assert(e.blocks.length===3 && e.blocks.at(-1).text==='Last' && e.blocks.at(-1).quote,'Deleting a line preserves the following quote');
await virtueTest.history('undo');
assert(e.blocks[2]===child && selectedPassage()?.first===child && selectedPassage()?.last===last,'Undo reselects line across fields');
caret(parent,2);
invoke();
assert(selectedPassage()?.last===child,'Parked undo fields are skipped');
setShortcutOverrides({'select-line':'Meta+Y'});
caret(p,6);
invoke();
assert(getSelection().isCollapsed,'Remapped line command ignores old binding');
invoke(false,'y');
assert(selectedPassage()?.start===4 && selectedPassage()?.last===bullet,'Remapped command operates on a formatted logical line');
openFind();
const query=document.activeElement;
query.value='test';
query.setSelectionRange(2,2);
invoke(false,'y');
assert(document.activeElement===query && query.selectionStart===2 && query.selectionEnd===2,'Other inputs stay untouched');
return 'Select line, repeat, rich text, bullet and title boundaries, deletion, undo, remapping and Find isolation.';
