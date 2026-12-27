'use strict';

function formattingReviewReceipt(audit, onJump) {
    const owner = journalId;
    const details = node('details','chat-context-details chat-formatting-review');
    const summary = node('summary');
    const recorded = Number.isSafeInteger(audit?.entries) && Number.isSafeInteger(audit?.findings);
    summary.textContent = recorded
        ? 'Checked '+audit.entries+' '+(audit.entries===1 ? 'entry' : 'entries')+' · '+audit.findings+' possible formatting '+(audit.findings===1 ? 'issue' : 'issues')
        : 'Formatting check';
    details.append(summary);
    const kindNames = {date_title_body_heading:'Date-only titles',body_date_heading:'Headings in body text',empty_paragraph_run:'Empty paragraphs',oversized_title:'Long titles'};
    details.ontoggle = () => {
        if (!details.open) { details.querySelector('.chat-formatting-results')?.remove(); return; }
        if (owner!==journalId || details.children.length>1) return;
        const body = node('div','chat-formatting-results'), note = node('small'), filter = node('select');
        const links = node('div','chat-formatting-links'), navigation = node('div','chat-formatting-pages');
        const previous = node('button'), next = node('button'), position = node('span');
        const pageSize = 20;
        let offset = 0;
        if (Number.isSafeInteger(audit?.calls) && audit.calls>0) {
            const calls=node('small');
            calls.textContent='Model ran inspect_formatting '+(audit.calls===1 ? 'once' : audit.calls+' times');
            body.append(calls);
        }
        filter.setAttribute('aria-label','Filter formatting findings');
        for (const [value,label] of Object.entries({'':'All findings',...kindNames})) filter.add(new Option(label,value));
        previous.type = next.type = 'button';
        previous.textContent = 'Previous'; next.textContent = 'Next';
        position.setAttribute('role','status');
        navigation.append(previous,position,next);
        body.append(note,filter,links,navigation); details.append(body);
        function render() {
            if (owner!==journalId || !details.open || !details.isConnected) return;
            const args = {offset,limit:pageSize};
            if (filter.value) args.kind = filter.value;
            // Read only on demand. Reopening an old receipt always checks the current journal.
            const page = performVirtueTool('inspect_formatting',args);
            if (offset && offset>=page.total) { offset=Math.max(0,Math.floor((page.total-1)/pageSize)*pageSize); render(); return; }
            note.textContent = 'Current journal · '+page.journalTotal+' '+(page.journalTotal===1 ? 'finding' : 'findings');
            if (!recorded) note.textContent+=' · Original count unavailable';
            for (const option of filter.options) {
                if (option.value) option.textContent=kindNames[option.value]+' ('+page.countsByKind[option.value]+')';
            }
            const fragment=document.createDocumentFragment();
            for (const finding of page.findings) {
                const jump=node('button','chat-passage-jump'), label=node('small'), excerpt=node('span');
                const title=finding.kind==='oversized_title' ? null : finding.title || 'Untitled entry';
                jump.type='button'; label.textContent=[title,finding.date,kindNames[finding.kind]].filter(Boolean).join(' · ');
                excerpt.textContent=finding.excerpt; jump.append(label,excerpt);
                jump.title=finding.observed;
                jump.onclick=()=>{
                    if (journalId!==owner) return;
                    const text=finding.anchorText || finding.excerpt;
                    const passage={journalId:owner,entryId:finding.entryId,
                        segments:[{fieldId:finding.blockId,start:finding.start,end:finding.start+text.length,raw:text}]};
                    onJump(showChatPassage(passage,true));
                };
                fragment.append(jump);
            }
            links.replaceChildren(fragment);
            position.textContent=page.total ? (offset+1)+'–'+(offset+page.findings.length)+' of '+page.total : 'No findings';
            previous.disabled=offset===0; next.disabled=page.nextOffset===null;
            previous.hidden=next.hidden=page.total<=pageSize;
            next.onclick=()=>{ if (page.nextOffset!==null) { offset=page.nextOffset; render(); } };
        }
        previous.onclick=()=>{ offset=Math.max(0,offset-pageSize); render(); };
        filter.onchange=()=>{ offset=0; render(); };
        render();
    };
    return details;
}
