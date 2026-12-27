const journal=Array.from({length:3},(_,i)=>({
    id:'day'+i,title:'Walk '+i,date:'2026-12-07',blocks:[paragraph('A long path. '.repeat(150))]
}));
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},journal);
openReflect(); reflectModels(['Synthetic']);
const panel=el('reflection'), log=panel.querySelector('.reflect-log'), input=panel.querySelector('textarea');
const headers=[el('journal-switcher'),document.querySelector('main > header'),panel.querySelector('.reflect-head')];
await frames();
const tops=headers.map(node=>node.getBoundingClientRect().top);
const first=virtueTest.beginChatTurn('What stands out?');
finishSDKJournalTurn(first.id,{answer:'A long answer. '.repeat(400)});
await frames();
input.focus();
const next=virtueTest.beginChatTurn('Tell me more.');
streamSDKJournalAnswer(next.id,'Another thought.');
await frames();
assert(log.scrollHeight>log.clientHeight,'The transcript overflows its pane');
el('index-entry-day1').click();
await frames();
assert(el('stream').scrollTop>0,'Selecting another entry scrolls the editor');
assert(scrollY===0 && headers.every((node,i)=>node.getBoundingClientRect().top===tops[i]),
    'Selecting an entry during a chat follow-up keeps the switcher and both toolbars in place');
input.focus();
input.scrollIntoView({block:'nearest'});
await frames();
assert(document.scrollingElement.scrollHeight===innerHeight && scrollY===0,'Chat overflow stays inside the transcript');
return 'Chat follow-up, entry navigation and composer focus keep window headers visible.';
