const catalog={journals:[{id:'synthetic',name:'Charts'}],currentId:'synthetic'};
const chart=(id,chartType,series,extra={})=>({id,type:'chart',chartType,title:id,legend:true,series,...extra});
const series=(name,values,labels,extra={})=>({name,values,labels,...extra});
const repeated=['A','A','B','C','D'];
const line=chart('Trend','line',[series('Harbor',[2,3,null,-1,0],repeated)]);
const bars=chart('Changes','column',[series('Inlet',[-3,0,6],['First','Second','Third'])]);
const horizontal=chart('Horizontal','bar',bars.series);
const scatter=chart('Coordinates','scatter',[series('Sample',[2,null,4,1],[],{xValues:[100,9,10,50]})]);
const bubble=chart('Bubbles','bubble',[series('Channel',[2,3],['Near','Far'],{xValues:[5,10],bubbleSizes:[4,9]})]);
const pie=chart('Shares','doughnut',[series('Share',[5,5],['Repeat','Repeat'])]);
const stacked=chart('Stacked','column',bars.series,{grouping:'stacked'});
const preview=chart('Original preview','line',line.series,{preview:'photos/coast.jpg'});
const hostile=chart('Unsafe preview','line',line.series,{preview:'https://example.invalid/image.png'});
const none=chart('Empty','unknown',[]);
const entry={id:'charts',title:'Synthetic charts',date:'2026-08-09',blocks:[line,bars,horizontal,scatter,bubble,pie,stacked,preview,hostile,none,paragraph('Afterward.')]};
loadJournal(catalog,[entry]);
const figure=block=>section(entry.id).querySelector('[data-block="'+block.id+'"]');
const svg=block=>figure(block).querySelector('svg');
assert(svg(line).getAttribute('role')==='img' && svg(line).getAttribute('aria-label')==='Trend' &&
    svg(line).querySelectorAll('polyline').length===2,'Line chart exposes an accessible graphic and breaks across missing values');
const columnBars=[...svg(bars).querySelectorAll('rect')], zero=Number(svg(bars).querySelector('.chart-baseline').getAttribute('y1'));
const coord=(node,key)=>Number(node.getAttribute(key));
assert(columnBars.length===3 && coord(columnBars[0],'y')===zero && coord(columnBars[0],'height')>0 &&
    coord(columnBars[1],'height')===0 && coord(columnBars[2],'y')<zero,'Signed columns grow from zero and a real zero has zero height');
const hBars=[...svg(horizontal).querySelectorAll('rect')], hZero=coord(svg(horizontal).querySelector('.chart-baseline'),'x1');
assert(coord(hBars[0],'x')<hZero && coord(hBars[1],'width')===0 && coord(hBars[2],'x')===hZero,'Horizontal bars use an independent signed x axis');
const dots=[...svg(scatter).querySelectorAll('circle')];
assert(dots.length===3 && coord(dots[0],'cx')>coord(dots[2],'cx') && coord(dots[2],'cx')>coord(dots[1],'cx'),
    'Scatter respects numerical x positions and omits missing coordinates');
assert(svg(pie).querySelectorAll('circle').length===2 && [...figure(pie).querySelectorAll('li')].map(e=>e.textContent).join('|')==='Repeat|Repeat',
    'Doughnut and legend retain both slices when labels repeat');
const data=figure(line).querySelector('details');
data.open=true; await frames();
const rows=[...data.querySelector('tbody').rows];
assert(rows.map(row=>row.cells[1].textContent).join('|')==='A|A|B|C|D' && rows[2].cells[2].textContent==='—',
    'Accessible data preserves category order, duplicates, and the gap');
const bubbleRows=figure(bubble).querySelector('tbody').rows;
assert(figure(bubble).querySelector('details').open && [...bubbleRows[1].cells].map(c=>c.textContent).join('|')==='Channel|Far|10|3|9' &&
    !svg(stacked) && figure(stacked).querySelector('tbody').rows.length===3,'Other chart types and stacking preserve exact imported values in a visible data table');
assert(figure(preview).querySelector('img') && !svg(preview) && figure(preview).querySelector('details'),
    'An original local preview takes priority and keeps chart data available');
figure(preview).querySelector('img').dispatchEvent(new Event('error'));
assert(svg(preview) && !figure(preview).querySelector('img') && !figure(hostile).querySelector('img') && !!svg(hostile),
    'A missing original preview falls back to the plot, and external previews are never fetched');
assert(figure(none).textContent.includes('No chart values'),'A chart with no cache remains visible');
const tail=section(entry.id).querySelector('.prose'); tail.focus(); getSelection().collapse(tail,0);
document.execCommand('insertText',false,'Notes: ');
flushJournalSave(true);
const snapshot=JSON.parse(virtueTest.messages.filter(m=>m.op==='save').at(-1).snapshot);
loadJournal(catalog,snapshot);
assert(section(entry.id).querySelectorAll('figure.imported-chart').length===10 && JSON.stringify(current().blocks[0])===JSON.stringify(line) &&
    section(entry.id).querySelector('.prose').textContent==='Notes: Afterward.','Editing nearby prose and reopening preserves every chart and its data');
const longChart=chart('Long cache','radar',[series('First',Array.from({length:75},(_,i)=>i),[]),
    series('Second',Array.from({length:55},(_,i)=>100+i),[])]);
const longView=renderImportedChart(longChart);
const longRows=()=>longView.querySelector('tbody').rows;
assert(longRows().length===100 && longRows()[99].cells[2].textContent==='124','Large chart tables render one bounded page and retain series order');
longView.querySelector('.chart-data-pages button:last-child').click();
assert(longRows().length===30 && longRows()[0].cells[2].textContent==='125' && longRows()[29].cells[2].textContent==='154',
    'Paging shows the remaining values without omitting or repeating any rows');
return 'Local charts, original previews, missing values, signed axes, scatter x coordinates, ordered data tables and save/reopen.';
