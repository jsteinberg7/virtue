// Compare actual WebKit pixels with a nearby empty area. A space on each
// side of the sample keeps glyphs out of the caret's one-point column.
const catalog={currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const sample=async () => {
    await frames();
    const {x,y}=getSelection().getRangeAt(0).getBoundingClientRect();
    const color=dx=>virtueTest.dominantColor({x:Math.floor(x)+dx,y:Math.floor(y)+4,width:1,height:10});
    return (await color(0))!==(await color(-3));
};
for (const suffix of ['', '    ', '\n\n']) {
    loadJournal(catalog,[{id:'sample',date:'2026-01-01',title:'Example',blocks:[paragraph('Hello  '+suffix)]}]);
    await frames();
    const field=section(active).querySelector('.prose');
    field.focus();
    getSelection().collapse(...textPoint(field,7));
    await virtueTest.key(' ');
    assert(await sample(),'The foreground simulation paints a normal editing caret');
    enterJournalFocus();
    await virtueTest.key(' ');
    assert(!await sample(),'No caret pixels at the end of writing, including before '+JSON.stringify(suffix));
    exitJournalFocus();
}
return 'WebKit paints the normal caret and leaves a clear background at the Zen writing position';
