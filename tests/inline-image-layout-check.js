const catalog = {currentId:'personal',journals:[{id:'personal',name:'Synthetic journal'}]};
const image = (name,src) => ({type:'image',name,src:'photos/'+src+'.jpg'});
const first = image('First photo','coast');
const linked = {...image('Linked photo','shore'),href:'https://example.org/memory'};
const records = [{id:'older',title:'Earlier entry',date:'2022-03-04',blocks:[
    {id:'body',type:'text',text:'Writing from an older journal.'},
    {id:'one',type:'media',items:[first]},
    {id:'two',type:'media',items:[first,linked]}
]}];
const saved = JSON.stringify(records);
loadJournal(catalog,JSON.parse(saved));
const article = section('older');
const views = [...article.querySelectorAll('figure img')];
await Promise.all(views.map(view => view.decode()));
await frames(2);
function checkGeometry() {
    const sizes = [];
    for (const view of views) {
        const gallery = view.closest('.gallery'), columns = gallery.children.length === 1 ? 1 : 2;
        const box = view.getBoundingClientRect(), bounds = gallery.getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(gallery).columnGap);
        const cellWidth = (bounds.width - (columns-1)*gap)/columns;
        const width = view.naturalWidth, height = view.naturalHeight;
        const idealWidth = Math.min(width,cellWidth,innerHeight*.78*width/height);
        assert(width>0 && height>0 && getComputedStyle(view).objectFit==='contain','A local image decodes and uses contain');
        assert(Math.abs(box.height-box.width*height/width)<2,'Image retains its complete intrinsic proportions');
        assert(box.width>=idealWidth-2 && box.width<=cellWidth+1 && box.height<=innerHeight*.78+2,
            'Image uses the available column and fits the viewport height');
        assert(box.left>=bounds.left-1 && box.right<=bounds.right+1,'Image fits the writing column');
        sizes.push(width+'×'+height+' → '+Math.round(box.width)+'×'+Math.round(box.height));
    }
    const a = views[1].getBoundingClientRect(), b = views[2].getBoundingClientRect();
    assert(Math.abs(a.top-b.top)<2 && b.left>=a.right,'Two-up images fit separate columns in the same row');
    return sizes.join(', ');
}
assert(views.length===3,'An older saved media block and a linked thumbnail render');
const sizes = checkGeometry();
const opens = () => virtueTest.messages.filter(message=>message.op==='openLink');
assert(opens().length===0,'Viewing an imported linked image sends no request');
views[2].scrollIntoView({block:'center'});
await frames(2);
const target = views[2].getBoundingClientRect();
await virtueTest.mouse('down',target.left+target.width/2,target.top+target.height/2);
await virtueTest.mouse('up',target.left+target.width/2,target.top+target.height/2);
assert(opens().length===1 && opens()[0].url===linked.href,'Clicking the image itself opens its saved link');
const trigger=views[1].closest('button');
trigger.click();
const dialog=el('photo-gallery'), imageArea=el('photo-gallery-image');
assert(dialog.open && imageArea.firstElementChild.getAttribute('src')===first.src && el('photo-gallery-count').textContent==='1 of 2',
    'An ordinary imported photo opens its group at the clicked image');
await virtueTest.key('ArrowRight'); await frames();
const full=imageArea.firstElementChild; await full.decode();
const box=full.getBoundingClientRect();
assert(full.getAttribute('src')===linked.src && Math.abs(box.height-box.width*full.naturalHeight/full.naturalWidth)<2 &&
    box.height<=imageArea.clientHeight+1 && box.width<=imageArea.clientWidth+1 && opens().length===1,
    'The keyboard displays the next whole photo within the gallery without following its associated hyperlink');
await virtueTest.key('Escape'); await frames();
assert(!dialog.open && document.activeElement===trigger,'Native Escape restores focus to the clicked inline photo');
assert(JSON.stringify(entries)===saved,'Displaying or opening a linked picture preserves the original journal data');
return 'Intrinsic → laid-out dimensions: '+sizes+'. Viewport '+innerWidth+'×'+innerHeight+'.';
