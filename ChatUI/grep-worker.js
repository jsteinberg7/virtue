// One request per worker. Discard both the compiled pattern and the selected
// journal text by terminating this worker when the request finishes or stops.
import { RE2JS } from 're2js';

function search({entries,pattern,literal,caseSensitive,offset=0,limit=20,forModel}) {
    const flags = RE2JS.MULTILINE | (caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE);
    const query = RE2JS.compile(literal ? RE2JS.quote(pattern) : pattern,flags);
    if (query.programSize()>1024) return {error:'Pattern is too complex. Use a shorter expression.'};
    let total=0, matchedEntries=0, bytes=0;
    const matches=[], encoder=new TextEncoder();
    const budget=forModel ? 9500 : 1024*1024;
    function excerpt(text,start,end) {
        if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--;
        if (/[\uDC00-\uDFFF]/.test(text[end])) end++;
        return text.slice(start,end);
    }
    for (const entry of entries) {
        const prior=total;
        for (const {id,text,paragraph} of entry.fields) {
            const matcher=query.matcher(text);
            let lastEnd=-1;
            while (matcher.find()) {
                const start=matcher.start(), end=matcher.end();
                // Drop the extra empty match after a greedy nonempty match.
                // A bare ^ or $ still identifies a line, even a blank one.
                if (start===end && start===lastEnd) continue;
                lastEnd=end;
                if (total++<offset || matches.length>=limit || bytes>=budget) continue;
                const hit={entryId:entry.id,title:excerpt(entry.title,0,120),date:entry.date,
                    blockId:id,paragraph,offset:start,end,snippet:excerpt(text,Math.max(0,start-80),Math.min(end+80,start+240))};
                bytes+=encoder.encode(JSON.stringify(hit)).length+1;
                if (!matches.length || bytes<=budget) matches.push(hit);
            }
        }
        if (prior!==total) matchedEntries++;
    }
    return {total,matchedEntries,entriesScanned:entries.length,matches,
        nextOffset:offset+matches.length<total ? offset+matches.length : null};
}
self.onmessage = event => {
    try { self.postMessage(search(event.data)); }
    catch { self.postMessage({error:'Invalid RE2 pattern. Escape special characters or use literal mode.'}); }
};
