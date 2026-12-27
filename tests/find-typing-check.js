const text = Array(20).fill('tide red fox ran up one new hill all day').join(' ');
const data = Array.from({length:250}, (_,i) => ({id:'e'+i, title:'Day '+i, date:'2026-12-08',
    blocks:Array.from({length:5},()=>paragraph(text))}));
const catalog = {currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
loadJournal(catalog,data);
await frames(2);
const input=el('query'), results=el('searchResults');
async function type(ch) {
    const start=performance.now();
    const done=new Promise(resolve=>window.addEventListener('input',event=>{
        assert(event.isTrusted,'Typing goes through the native text field');
        results.getBoundingClientRect();
        resolve(Math.round(performance.now()-start));
    },{once:true}));
    await virtueTest.key(ch); return await done;
}
const times={};
for (const scope of ['entry','journal']) {
    input.value='';
    openFind(scope);
    times[scope]=[];
    for (const char of 'tide') times[scope].push(await type(char));
    assert(el('count').textContent==='1 of '+(scope==='entry'?100:25000),'Exact '+scope+' count');
    if (scope==='journal') {
        assert(results.querySelectorAll('.result-line').length===40,'The first result page stays bounded');
        const visible=CSS.highlights.get('hits');
        assert(visible.size>0 && visible.size<1000,'A large journal paints visible hits without allocating a range per match');
        await virtueTest.key('\r');
        assert(el('count').textContent==='2 of 25000','Return steps to the second exact match');
        await virtueTest.key('Escape');
        assert(getSelection().toString()==='tide','Escape/close selects the exact text');
        goToMatch(1);
        assert(el('count').textContent==='3 of 25000','Find next resumes at the selected occurrence after Close');
        step(-3);
        assert(el('count').textContent==='25000 of 25000' && active==='e249','Backward wrap reaches the last entry');
        await frames(2);
        assert(CSS.highlights.get('current').values().next().value.toString()==='tide','Far result has the exact visible selection');
        section('e120').scrollIntoView({block:'start'});
        el('stream').dispatchEvent(new Event('scroll'));
        await frames(2);
        assert(Array.from(CSS.highlights.get('hits')).some(r=>section('e120').contains(r.startContainer)),
            'Highlighting follows manual scrolling through the middle of the journal');
    }
    closeFind();
}
const long=Array(25000).fill('tide red fox ran up one new hill all day').join(' ');
loadJournal(catalog,[{id:'large',title:'Reflection',date:'2026-12-08',blocks:[paragraph(long)]}]);
await frames(2);
openFind('entry');
times.singleParagraph=await type('e');
assert(el('count').textContent==='1 of 100002' && CSS.highlights.get('hits').size<1500,
    'In a single full-length entry all 100,002 matches count and visible highlights stay bounded');
step(-1);
assert(el('count').textContent==='100002 of 100002' && CSS.highlights.get('current').values().next().value.toString()==='e',
    'Backward wrap selects the final character inside a very long paragraph');
const rich={id:'rich',title:'Cross-run',date:'2026-12-08',blocks:[
    {id:'body',type:'text',text:'FÍSH fÍsh. ab',runs:[{text:'FÍ',bold:true},{text:'SH fÍsh. ab'}]}]};
loadJournal(catalog,[rich]);
assert(input.value==='' && el('searchBar').hidden && !CSS.highlights.has('hits'),'Switching journals clears Find text and private snippets');
openFind('entry');
const search=value=>{input.value=value; input.dispatchEvent(new Event('input'));};
search('físh');
assert(el('count').textContent==='1 of 2','Case-insensitive literal search across rich text runs');
const currentSelection=()=>CSS.highlights.get('current').values().next().value;
assert(currentSelection().toString()==='FÍSH' && currentSelection().startContainer!==currentSelection().endContainer,
    'A rich-text hit paints a single cross-node range');
search('.');
assert(el('count').textContent==='1 of 1' && currentSelection().toString()==='.', 'Punctuation remains literal');
const field=section('rich').querySelector('.prose');
field.lastChild.textContent='SH. ab';
search('físh');
assert(el('count').textContent==='1 of 1','Synchronous search sees pending DOM mutations');
closeFind();
command('find');
assert(!el('searchBar').hidden && !results.hidden,'Cmd+F shows journal results');
field.focus();
getSelection().collapse(field.lastChild,2);
await virtueTest.key('Escape');
assert(el('searchBar').hidden && results.hidden && !CSS.highlights.has('hits') && !CSS.highlights.has('current'),
    'Escape closes journal Find even after focus moves into the editor');
assert(document.activeElement===field && getSelection().isCollapsed && getSelection().focusOffset===2,
    'Closing Find from the editor preserves the writing position');
enterJournalFocus();
command('findEntry');
command('settings');
await virtueTest.key('Escape');
assert(!el('settings').open && !el('searchBar').hidden && journalIsFocused(),
    'Escape closes the foreground dialog first');
field.focus();
await virtueTest.key('Escape');
assert(el('searchBar').hidden && journalIsFocused(),'Escape closes entry Find before exiting Zen');
await virtueTest.key('Escape');
assert(!journalIsFocused(),'The next Escape still exits Zen');
return '250,000 words, 25,000 matches, native key to layout (ms) '+JSON.stringify(times);
