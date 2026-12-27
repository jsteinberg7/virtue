const drawing = window.VirtueDrawing;
let png, closed = 0, attempts = 0;
const onClose = () => {
    assert(!drawing.isOpen() && !document.getElementById('drawing-dialog'),'Drawing sheet closes before journal insertion');
    closed++;
};
const onSave = async data => {
    if (!attempts++) throw Error('Synthetic failure');
    png = data;
};
assert(drawing.open({onSave,onClose}) && !drawing.open({onSave}), 'Only one drawing sheet can open');
const dialog = document.getElementById('drawing-dialog');
const canvas = dialog.querySelector('canvas');
const action = name => dialog.querySelector('[data-action="'+name+'"]');
const context = canvas.getContext('2d');
const middle = () => context.getImageData(canvas.width/2,canvas.height/2,1,1).data;
function point(type,x=.5,y=.5) {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent(type,{clientX:rect.left+x*rect.width,clientY:rect.top+y*rect.height,
        pointerId:5,button:0,bubbles:true}));
}
function key(shiftKey) {
    action('pen').dispatchEvent(new KeyboardEvent('keydown',{code:'KeyZ',key:'z',shiftKey,metaKey:true,bubbles:true,cancelable:true}));
}
assert(dialog.open && action('insert').disabled && action('undo').disabled,'Blank drawings cannot be saved');
point('pointerdown');
point('pointerup');
assert(middle()[3] && !action('insert').disabled,'A single tap produces a visible dot');
action('eraser').click();
point('pointerdown');
point('pointerup');
assert(!middle()[3] && action('insert').disabled,'Erasing every mark disables insertion');
key(false);
assert(middle()[3] && !action('insert').disabled,'Undo restores erased ink');
key(true);
assert(!middle()[3] && action('insert').disabled,'Redo restores an empty drawing');
dialog.querySelector('[aria-label="Blue"]').click();
point('pointerdown',.2);
point('pointermove',.5);
point('pointerup',.8);
assert(middle()[2]>middle()[0] && action('redo').disabled,'Selecting ink switches from eraser to pen');
action('clear').click();
assert(!middle()[3] && action('insert').disabled,'Clear removes all ink');
action('undo').click();
assert(middle()[3],'Clear can be undone');
action('cancel').click();
assert(dialog.open && action('insert').textContent==='Discard','Unsaved edits require deliberate discard');
action('cancel').click();
action('insert').click();
action('insert').click();
await frames();
assert(dialog.open && !action('insert').disabled && attempts===1 && middle()[3],'Failed inserts preserve work for retry, blocking duplicate submission');
action('insert').click();
await frames();
assert(png.startsWith('data:image/png;base64,') && closed===1 && !canvas.width,'Insert exports PNG and releases the backing store');
const bytes = Uint8Array.from(atob(png.split(',')[1]),c=>c.charCodeAt(0));
const image = await createImageBitmap(new Blob([bytes],{type:'image/png'}));
const sheet = document.createElement('canvas');
sheet.width = image.width;
sheet.height = image.height;
const output = sheet.getContext('2d');
output.drawImage(image,0,0);
assert(image.width===1728 && image.height===1080 && output.getImageData(0,0,1,1).data[3]===255,'Export has a solid background at two times canvas resolution');
image.close();
drawing.open({onSave,onClose});
assert(document.querySelector('#drawing-dialog [data-action="insert"]').disabled,'Each session starts blank');
const trusted = document.querySelector('#drawing-dialog canvas');
const pad = trusted.getBoundingClientRect();
const y = pad.top + pad.height/2;
await virtueTest.mouse('down',pad.left+12,y);
await virtueTest.mouse('drag',pad.right+7,y);
await virtueTest.mouse('up',pad.right+7,y);
await frames();
const button = document.querySelector('#drawing-dialog [data-action="insert"]');
assert(!button.disabled && trusted.getContext('2d').getImageData(854,514,20,50).data.some(Boolean),
    'Native dragging outside the drawing surface completes the captured stroke');
await virtueTest.pageZoom(200);
const resized = trusted.getBoundingClientRect();
assert(button.getBoundingClientRect().bottom <= innerHeight && Math.abs(resized.width/resized.height-1.6)<.02,
    'Zoom keeps the drawing proportional and insertion controls visible');
drawing.close();
assert(closed===2 && !drawing.isOpen(),'Teardown never saves or leaves a dialog open');
