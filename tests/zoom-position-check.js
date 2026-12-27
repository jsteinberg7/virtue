const stream=el('stream'), selection=getSelection();
const sample='We followed the gravel path past the old bridge and stopped at the river. ';
const records=Array.from({length:80},(_,i)=>({
    id:'visit-'+i, title:'River walk '+i, date:dateKey(new Date(2025,0,i+1)),
    blocks:[paragraph(sample.repeat(i===73 ? 120 : 8))]
}));
records[73].blocks.push({type:'media',id:'gallery',items:[{type:'image',src:'photos/coast.jpg',name:'Coast'}]});
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},records);
const photo=section('visit-73').querySelector('img');
await photo.decode();
await frames(3);

// Scroll back from the newest entry, leaving the insertion point offscreen.
const field=section('visit-73').querySelector('.prose');
field.scrollIntoView({block:'center'});
await frames(3);
const original=selection.focusNode, offset=selection.focusOffset;
assert(section('visit-79').contains(original) && section('visit-79').getBoundingClientRect().top>stream.getBoundingClientRect().bottom,
    'The opening caret is below the reading pane');

function textAt(fraction) {
    const view=stream.getBoundingClientRect();
    const range=document.caretRangeFromPoint(view.left+view.width/2,view.top+view.height*fraction);
    assert(range && field.contains(range.startContainer) && range.getBoundingClientRect().height,
        'The reading pane is inside a long wrapped paragraph');
    return range;
}
function position(target) {
    const view=stream.getBoundingClientRect(), box=target.getBoundingClientRect();
    return (box.top+box.height/2-view.top)/view.height;
}
const initialHeight=field.offsetHeight;
for (const percent of [125,150,175,100,80,100]) {
    const line=textAt(.5);
    await virtueTest.pageZoom(percent);
    if (percent===150) assert(field.offsetHeight>initialHeight*1.4,'Native page zoom substantially rewraps the paragraph');
    const drift=Math.abs(position(line)-.5)*stream.clientHeight;
    assert(drift<=parseFloat(getComputedStyle(field).lineHeight),
        'Reading line stays within one line of center at '+percent+'% (moved '+drift.toFixed(1)+'px)');
    assert(active==='visit-73' && selection.focusNode===original && selection.focusOffset===offset,
        'Zoom keeps the visible entry active and leaves the offscreen caret alone');
}

photo.scrollIntoView({block:'center'});
await frames(3);
for (const percent of [150,100]) {
    await virtueTest.pageZoom(percent);
    assert(Math.abs(position(photo)-.5)*stream.clientHeight<=5,'An inline photo stays centered at '+percent+'%');
}

field.scrollIntoView({block:'center'});
await frames(3);
const caret=textAt(.25), node=caret.startContainer, index=caret.startOffset;
field.focus({preventScroll:true});
selection.collapse(node,index);
for (const mode of ['journal','Zen']) {
    if (mode==='Zen') enterJournalFocus();
    await frames(3);
    const start=position(caret);
    for (const percent of [110,150,90,100]) {
        await virtueTest.pageZoom(percent);
        assert(document.activeElement===field && selection.isCollapsed && selection.focusNode===node && selection.focusOffset===index,
            'Zoom preserves the insertion point in '+mode+' at '+percent+'%');
        const drift=Math.abs(position(caret)-start)*stream.clientHeight;
        assert(drift<=5,'The visible caret keeps its relative position in '+mode+' at '+percent+'% (moved '+drift.toFixed(1)+'px)');
    }
}
return 'Zoom in, out and reset while reading and editing near the end of a long journal';
