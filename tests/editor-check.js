loadJournal({journals:[{id:'personal',name:'Personal'}],currentId:'personal'},[{id:'test',title:'Demo',date:'2026-01-02',blocks:[{id:'sample',type:'text',text:'the coast walk'}]}]);
function body(){return document.querySelector('.prose')}
function selectWord(word,start=0,end=word.length){
    const f=body();f.focus();const walk=document.createTreeWalker(f,NodeFilter.SHOW_TEXT);
    while(walk.nextNode()){const n=walk.currentNode;const at=n.data.indexOf(word);if(at<0)continue;
        const r=document.createRange();r.setStart(n,at+start);r.setEnd(n,at+end);getSelection().removeAllRanges();getSelection().addRange(r);return}
    throw Error('Selection not found '+word)
}
const block=()=>entries[0].blocks[0];
function check(ok,msg){if(!ok)throw Error(msg+' :: '+JSON.stringify(block())+' :: '+body().innerHTML)}
selectWord('coast');check(virtueFormat('bold'),'bold command');check(virtueFormat('italic'),'italic command');
check(virtueLinkTarget().label==='coast','captured link label');check(virtueSetLink('https://example.com/journal'),'link');
check(block().runs?.some(r=>r.bold&&r.italic&&r.href&&r.text==='coast'),'styled runs');
const previous=JSON.stringify(entries);start(JSON.parse(previous));check(body().querySelector('a strong, strong a'),'reloaded link + bold');
selectWord('coast',2,2);insertMedia([{type:'image',src:'photos/coast.jpg',name:'Coast'}],null);
check(block().text==='the co' && entries[0].blocks[2].text==='ast walk','media split text');
check(block().runs.at(-1).href&&entries[0].blocks[2].runs[0].italic&&entries[0].blocks[2].runs[0].href,'split styles');
selectWord('co',1,1);check(virtueLinkTarget().label==='co','caret within link');check(virtueSetLink(''),'remove link');
check(!body().querySelector('a'),'link removed');
selectWord('the',0,0);pasteProse('hello https://example.org and more');
check(block().runs.some(r=>r.href==='https://example.org/'),'pasted URL');
check(!webLink('javascript:alert(1)')&&!webLink('https://user:pass@example.com'),'safe URL');
command('paragraphIndent');
assert(getComputedStyle(body()).textIndent === '0px','Indent preference off');
command('paragraphIndent');
assert(parseFloat(getComputedStyle(body()).textIndent)>0,'Indent preference on');
assert(virtueTest.messages.some(m=>m.op==='paragraphIndent' && m.enabled===true),'Persist indentation');
loadJournal({journals:[{id:'personal',name:'Personal'}],currentId:'personal'},[{
    id:'colors',date:'2026-01-04',title:'Deep sea',titleRuns:[{text:'Deep',highlightColor:'#000080'},{text:' sea'}],
    blocks:[{id:'notes',type:'text',text:'tide pool',runs:[{text:'tide',highlightColor:'#00ff00',bold:true},{text:' pool'}]}],
    bookmarks:[{id:'named',segments:[{fieldId:'notes',start:0,end:4,raw:'tide'}]}]
}]);
const titleField=section('colors').querySelector('[data-field="title"]');
const titleMark=titleField.querySelector('mark'), bodyMark=body().querySelector('mark');
assert(getComputedStyle(titleMark).backgroundColor==='rgb(0, 0, 128)' && getComputedStyle(titleMark).color==='rgb(255, 255, 255)',
    'Dark imported title highlight retains its color with legible text');
assert(getComputedStyle(bodyMark).backgroundColor==='rgb(0, 255, 0)' && getComputedStyle(bodyMark).color==='rgb(0, 0, 0)',
    'Light source highlight retains its color with legible text');
assert(renderedRun({text:'invalid',highlightColor:'url(https://example.org)'}).nodeType===Node.TEXT_NODE,
    'Invalid color is plain text');
titleField.focus();
getSelection().setBaseAndExtent(titleMark.firstChild,2,titleMark.firstChild,2);
document.execCommand('insertText',false,'e');
selectWord('tide',2,2); document.execCommand('insertText',false,'x');
flushJournalSave(true);
const saved=JSON.parse(virtueTest.messages.filter(m=>m.op==='save').at(-1).snapshot);
assert(saved[0].titleRuns.some(r=>r.text==='Deeep' && r.highlightColor==='#000080'),'Typing preserves title color in saved data');
assert(saved[0].blocks[0].runs.some(r=>r.text==='tixde' && r.highlightColor==='#00FF00' && r.bold),'Typing preserves body color and bold');
assert(saved[0].bookmarks.length===1 && saved[0].bookmarks[0].segments[0].raw==='tixde','Explicit bookmark tracks edits independently');
start(saved);
assert(body().querySelector('mark').textContent==='tixde' && section('colors').querySelector('h1 mark').textContent==='Deeep',
    'Both title and body highlights render again after reload');
return 'Paste, semantic formatting, source highlight colors, links, media splits, reload, and paragraph indentation.';
