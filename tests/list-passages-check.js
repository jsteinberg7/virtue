const bullet = (text,bulletDepth=1)=>({...paragraph(text),bulletDepth});
const points = (blocks,count=2)=>journalListPassages({blocks},count);
const first = bullet('North\n• same item'), child = bullet('Trail',2), deep = bullet('Hill',3);
const second = bullet('South');
const native = [first,child,deep,second];
const branches = points([paragraph('Plan'),...native,paragraph('Done')]);
assert(branches.length===2 && branches[0].map(s=>s.fieldId).join() === [first.id,child.id,deep.id].join() &&
    branches[0][0].raw===first.text && branches[1][0].fieldId===second.id,
    'Native bullets include soft breaks and descendants without counting them as siblings');
const indented = native.map(block=>({...block,bulletDepth:block.bulletDepth+2}));
assert(JSON.stringify(points(indented))===JSON.stringify(branches),
    'Indenting the entire list preserves each point and its descendants');
assert(!points([...indented,bullet('West')]).length,
    'An initial deeper run is not a separate list when shallower bullets follow');
assert(!points([...native,paragraph('Next'),...indented]).length,
    'Two lists of the requested size remain ambiguous at different depths');

const pasted = paragraph('Plan 🌲\r\n1. North\r\n   - Trail 🥾\r\n2. South\r\nDone');
const numbered = points([pasted]);
assert(numbered.length===2 && numbered[0].length===1 && numbered[0][0].raw==='1. North\r\n   - Trail 🥾' &&
    numbered[1][0].raw==='2. South' && numbered.flat().every(s=>s.fieldId===pasted.id &&
        s.raw===pasted.text.slice(s.start,s.end)),
    'Pasted points keep exact UTF-16 offsets and a single segment per field in each passage');

const typed = [paragraph('• North'),paragraph('  Details\n  - Trail'),paragraph('• South')];
const items = points(typed);
assert(items.length===2 && items[0].length===2 && items[0][1].raw===typed[1].text &&
    items[1][0].fieldId===typed[2].id,'Manual bullets span blocks and preserve indented details');
assert(points([paragraph('1) North'),paragraph('2) South'),paragraph('3) East')],3).length===3,
    'Typed numbered lists can span paragraphs');
assert(points([paragraph('- North\n- South\n- East'),paragraph('Next'),...native])[0][0].fieldId===first.id,
    'Only one complete list matches the requested size');
assert(!points([...native,paragraph('Next'),pasted]).length,'Multiple matching lists are ambiguous');
assert(!points([paragraph('1. North\n3. East')]).length,'Skipped numbers do not match');
assert(!points([...native,bullet('East')]).length,'The beginning of a longer list does not match');
assert(!points([paragraph('- North'),{type:'media'},paragraph('- South')]).length,
    'Embedded objects separate lists');
assert(!points([{...pasted,quote:true},{...pasted,table:{id:'t',row:0,column:0}}]).length,
    'Quotes and table cells are excluded');
