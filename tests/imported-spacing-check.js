const journal = {currentId:'personal',journals:[{id:'personal',name:'Sample'}]};
const entry = {id:'spaced',title:'A day',date:'2026-12-01',
    blocks:['First line.','','','','Write here is a literal sentence.','','Last line.'].map(paragraph)};
loadJournal(journal,[entry]);
const fields = [...section('spaced').querySelectorAll('.prose')];
assert(fields.length === 7 && fields.filter(f=>!f.textContent).length===4,'Imported blank paragraphs preserve spacing');
assert(fields.every(f=>!getComputedStyle(f,'::before').content.includes('Write here')),'Blank paragraphs display no writing prompts');
assert(fields[4].textContent==='Write here is a literal sentence.','Genuine imported words are preserved');
const link = el('formatLink');
assert(link.querySelector('svg[aria-hidden="true"]') && !link.textContent.trim() &&
    link.getAttribute('aria-label')==='Add or edit link' && link.dataset.shortcut==='link','Chain icon retains the accessible link command and shortcut tooltip');
return 'Imported blank lines, original literal writing, accessible link icon.';
