const list=['Harbor','Home','Park'].map((title,i)=>({id:'e'+i,title,date:'2026-01-0'+(i+1),blocks:[paragraph('Fixture writing '+i)]}));
loadJournal({currentId:'one',journals:[{id:'one',name:'Fixture'}]},list);
select('e0'); openReflect(); reflectModels(['Fixture']);
const first=virtueTest.beginChatTurn('What changed?');
virtueTest.reply(first.id,'Would you like me to compare “Harbor” and “Home”?');
select('e2');
const follow=virtueTest.beginChatTurn('sure');
const ctx=JSON.parse(follow.context);
assert(ctx.conversationEntries?.map(e=>e.entryId).join(',')==='e0,e1' && !follow.context.includes('Fixture writing'),
    'An accepted comparison follows the previous offer across navigation, using references only');
virtueTest.reply(follow.id,'I compared “Harbor” and “Home”. Would you like me to turn on dark mode?');
const unrelated=virtueTest.beginChatTurn('yes');
assert(!JSON.parse(unrelated.context).conversationEntries,'Unrelated confirmations never pre-read writing');
virtueTest.reply(unrelated.id,'Shall I read “Home”?');
const decline=virtueTest.beginChatTurn('no');
assert(!JSON.parse(decline.context).conversationEntries,'Declining a read offers no entry');
return 'Conversation follows accepted sources, even after scrolling elsewhere';
