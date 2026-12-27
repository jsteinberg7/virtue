'use strict';

// Only a complete, uniquely sized list can identify the requested passages.
function journalListPassages(entry,count) {
    if (!Number.isSafeInteger(count) || count<1) return [];
    const matches = [];
    let items = [], kind, indent, valid = true;
    function finish() {
        if (valid && items.length===count) matches.push(items);
        items = [];
        kind = undefined;
        valid = true;
    }
    function append(block,start,end) {
        const item = items.at(-1);
        if (!item) return;
        // A reference may contain each field only once. Include the original
        // line breaks when a pasted item and its children share a paragraph.
        const previous = item.at(-1);
        if (previous?.fieldId===block.id) {
            previous.end = end;
            previous.raw = block.text.slice(previous.start,end);
        } else {
            item.push({fieldId:block.id,start,end,raw:block.text.slice(start,end)});
        }
    }
    for (const block of entry.blocks) {
        if (block.type!=='text' || block.quote || block.table) {
            finish();
            continue;
        }
        const depth = bulletDepth(block);
        if (depth) {
            if (kind!=='native') {
                finish();
                kind = 'native';
                indent = depth;
            }
            // A list can start indented. Only the shallowest level is top-level.
            if (depth<indent) {
                items = [];
                indent = depth;
            }
            if (depth===indent) items.push([]);
            if (!block.text.trim()) valid = false;
            else append(block,0,block.text.length);
            continue;
        }
        if (kind==='native') finish();
        for (const line of block.text.matchAll(/[^\r\n]+/g)) {
            const text = line[0], offset = text.search(/\S/);
            if (offset<0) continue;
            const end = line.index+text.length;
            if (kind && offset>indent) {
                append(block,line.index,end);
                continue;
            }
            const marker = /^(?:(\d+)[.)]|\((\d+)\)|[-*+•◦▪‣–—])(?:\s+|$)/.exec(text.slice(offset));
            if (!marker) {
                finish();
                continue;
            }
            const number = marker[1] || marker[2], style = number ? 'numbered' : 'bullet';
            if (kind!==style || offset!==indent || number==='1') finish();
            kind = style;
            indent = offset;
            if (offset+marker[0].length===text.length || number && Number(number)!==items.length+1) valid = false;
            items.push([]);
            append(block,line.index,end);
        }
    }
    finish();
    return matches.length===1 ? matches[0] : [];
}
