const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'}]};
loadJournal(catalog,[{id:'a',date:'2026-12-08',title:'An afternoon outside',blocks:[paragraph('A small patch of blue sky.')]},
    {id:'b',date:'2026-12-07',title:'Yesterday',blocks:[paragraph('An earlier afternoon.')]}]);
const styles = node => getComputedStyle(node);
function luminance(color) {
    const rgb = color.match(/[\d.]+/g).slice(0,3).map(n=>Number(n)/255);
    const linear = rgb.map(n=>n<=.04045 ? n/12.92 : ((n+.055)/1.055)**2.4);
    return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];
}
function contrast(a,b) {
    const high = Math.max(luminance(a),luminance(b)), low = Math.min(luminance(a),luminance(b));
    return (high+.05)/(low+.05);
}
const root = document.documentElement, article = section('a'), sidebar = document.querySelector('aside');
const selected = document.querySelector('#index button.active'), button = el('insert-menu-button');
async function check(system,override,expected) {
    await virtueTest.appearance(system);
    root.dataset.appearance=override;
    const writing = styles(document.body).backgroundColor, rail = styles(sidebar).backgroundColor;
    const text = contrast(styles(article.querySelector('.prose')).color,writing);
    const label = contrast(styles(sidebar.querySelector('small')).color,rail);
    const symbol = Math.min(contrast(styles(button).color,writing),contrast(styles(el('find')).color,writing));
    const menu = styles(el('insert-menu')).backgroundColor;
    assert(contrast(styles(el('attach')).color,menu)>=4.5 && contrast(styles(el('attach').querySelector('.icon')).color,menu)>=4.5,
        'The media label and icon remain legible in the Insert menu in '+override+' over '+system);
    const title = contrast(styles(article.querySelector('h1')).color,writing);
    assert(text>=7 && title>=7 && label>=4.5 && symbol>=4.5,'Body, titles, sidebar labels and icons stay legible in '+override+' over '+system);
    if (expected==='dark') {
        assert(luminance(rail)<luminance(writing) && luminance(writing)<luminance(menu),
            'Near-black navigation, charcoal writing surface and raised Insert menu');
        assert(text>14 && label>7 && symbol>8,'Dark mode keeps writing and secondary text clear at normal zoom');
        assert(contrast(styles(selected).backgroundColor,rail)>1.45 && styles(selected).boxShadow!=='none','Current sidebar entry has a distinct fill and outline');
        const accent = styles(el('count')).color;
        assert(contrast(accent,writing)>4.5,'The focus accent contrasts with the toolbar surface');
    } else assert(luminance(writing)>.9 && luminance(rail)<luminance(writing),'Light mode retains the white writing surface');
    return [text,label,symbol].map(n=>n.toFixed(1)).join('/');
}
const dark = await check('dark','system','dark'), light = await check('light','system','light');
await check('light','dark','dark'); await check('dark','light','light');
return 'Body/sidebar/icon contrast ratios: dark '+dark+', light '+light+'. System and explicit appearances verified.';
