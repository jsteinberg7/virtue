'use strict';

const chartNumber = new Intl.NumberFormat(undefined,{maximumSignificantDigits:5});
const chartColor = index => 'var(--chart-'+(index%6)+')';
function chartTick(value) {
    const magnitude=Math.abs(value);
    return magnitude>=1e7 || magnitude>0 && magnitude<.001 ? value.toExponential(2) : chartNumber.format(value);
}

function chartSvg(tag,attrs,text) {
    const element = document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,String(value));
    if (text !== undefined) element.textContent=text;
    return element;
}

function chartScale(numbers,includeZero) {
    let min=Infinity, max=-Infinity;
    for (const n of numbers) if (Number.isFinite(n)) { min=Math.min(min,n); max=Math.max(max,n); }
    if (min===Infinity) return null;
    if (includeZero || min===max) { min=Math.min(0,min); max=Math.max(0,max); }
    if (min===max) max=1;
    // Normalize first so subtracting a large negative minimum cannot overflow.
    const unit=Math.max(Math.abs(min),Math.abs(max)), low=min/unit, high=max/unit;
    return {fraction:n=>(n/unit-low)/(high-low), tick:t=>(low*(1-t)+high*t)*unit};
}

function chartSeriesName(series,index) {
    return typeof series.name==='string' && series.name ? series.name : 'Series '+(index+1);
}

function chartPointLabel(series,index) {
    return String(series.labels?.[index] ?? '') || String(index+1);
}

function chartDataTable(series,type) {
    const view=node('div');
    const table=node('table','chart-values');
    table.setAttribute('aria-label','Imported chart values');
    const scatter=series.some(s=>['scatter','bubble'].includes(s.chartType || type));
    const bubble=series.some(s=>(s.chartType || type)==='bubble');
    const headings=['Series','Category',...(scatter ? ['X'] : []),'Value',...(bubble ? ['Bubble size'] : [])];
    const header=table.createTHead().insertRow();
    for (const name of headings) {
        const th=node('th'); th.scope='col'; th.textContent=name; header.append(th);
    }
    const body=table.createTBody();
    const numeric=value=>Number.isFinite(value) ? String(value) : '—';
    const counts=series.map(s=>Math.max(s.values.length,s.labels.length,s.xValues.length,s.bubbleSizes.length));
    const total=counts.reduce((sum,n)=>sum+n,0), pageSize=100;
    const back=node('button'), next=node('button'), status=node('output');
    let page=0;
    function showPage() {
        body.replaceChildren();
        const first=page*pageSize, end=Math.min(first+pageSize,total);
        let offset=0;
        for (let j=0;j<series.length && offset<end;j++) {
            const s=series[j];
            for (let i=Math.max(0,first-offset);i<Math.min(counts[j],end-offset);i++) {
                const row=body.insertRow();
                const values=[chartSeriesName(s,j),chartPointLabel(s,i),...(scatter ? [numeric(s.xValues[i])] : []),
                    numeric(s.values[i]),...(bubble ? [numeric(s.bubbleSizes[i])] : [])];
                for (const value of values) row.insertCell().textContent=value;
            }
            offset+=counts[j];
        }
        status.textContent=(first+1)+'–'+end+' of '+total;
        back.disabled=!page; next.disabled=end===total;
    }
    view.append(table);
    if (total>pageSize) {
        const controls=node('div','chart-data-pages');
        back.type=next.type='button'; back.textContent='Previous'; next.textContent='Next';
        back.onclick=()=>{page--; showPage();}; next.onclick=()=>{page++; showPage();};
        controls.append(back,status,next); view.append(controls);
    }
    showPage();
    return view;
}

function chartLegend(items) {
    const list=node('ul','chart-legend');
    list.setAttribute('aria-label','Chart legend');
    for (const [i,label] of items.entries()) {
        const item=node('li');
        item.style.setProperty('--series-color',chartColor(i));
        item.textContent=label;
        list.append(item);
    }
    return list;
}

function pieChart(svg,series,type) {
    if (series.length!==1 || series[0].values.some(v=>Number.isFinite(v) && v<0)) return false;
    const values=series[0].values;
    let max=0;
    for (const value of values) if (Number.isFinite(value)) max=Math.max(max,value);
    if (!max) return false;
    const sum=values.reduce((n,v)=>n+(Number.isFinite(v) ? v/max : 0),0);
    const outer=94, inner=type==='doughnut' ? 48 : 0, radius=(outer+inner)/2;
    let start=0;
    values.forEach((value,i)=>{
        if (!(value>0 && Number.isFinite(value))) return;
        const share=(value/max)/sum;
        const arc=chartSvg('circle',{cx:280,cy:112,r:radius,fill:'none',stroke:chartColor(i),'stroke-width':outer-inner,
            pathLength:1,'stroke-dasharray':share+' '+(1-share),'stroke-dashoffset':-start,transform:'rotate(-90 280 112)'});
        arc.append(chartSvg('title',{},chartPointLabel(series[0],i)+': '+value));
        svg.append(arc); start+=share;
    });
    return true;
}

function cartesianChart(svg,series,type) {
    const horizontal=type==='bar', bars=horizontal || type==='column', scatter=type==='scatter';
    const values=[], xs=[];
    for (const s of series) s.values.forEach((value,i)=>{
        if (!Number.isFinite(value) || (scatter && !Number.isFinite(s.xValues?.[i]))) return;
        values.push(value);
        if (scatter) xs.push(s.xValues[i]);
    });
    const scale=chartScale(values,bars || type==='area'), xScale=scatter && chartScale(xs,false);
    if (!scale || scatter && !xScale) return false;
    const left=horizontal ? 94 : 64, right=534, top=15, bottom=186;
    const width=right-left, height=bottom-top;
    const xValue=n=>left+width*scale.fraction(n), yValue=n=>bottom-height*scale.fraction(n);
    for (let i=0;i<=4;i++) {
        const t=i/4, x=left+width*t, y=bottom-height*t;
        const line=horizontal ? {x1:x,x2:x,y1:top,y2:bottom} : {x1:left,x2:right,y1:y,y2:y};
        svg.append(chartSvg('line',{...line,class:'chart-grid'}));
        const label=horizontal ? {x,y:bottom+17,'text-anchor':'middle'} : {x:left-6,y:y+4,'text-anchor':'end'};
        svg.append(chartSvg('text',label,chartTick(scale.tick(t))));
        if (scatter) svg.append(chartSvg('text',{x,y:bottom+17,'text-anchor':'middle'},chartTick(xScale.tick(t))));
    }
    const count=series.reduce((largest,s)=>Math.max(largest,s.values.length),1);
    const category=(i,band,extent)=>band ? (i+.5)*extent/count : count===1 ? extent/2 : i*extent/(count-1);
    if (!scatter) {
        // Different per-series category sequences do not share an honest category axis.
        const labels=[];
        for (const s of series) for (let i=0;i<s.values.length;i++) {
            const label=s.labels?.[i];
            if (label===undefined || label===null || label==='') continue;
            if (labels[i]!==undefined && labels[i]!==String(label)) return false;
            labels[i]=String(label);
        }
        const step=Math.max(1,Math.ceil(count/(horizontal ? 8 : 6)));
        for (let i=0;i<count;i+=step) {
            const label=labels[i] ?? String(i+1);
            const pos=horizontal ? {x:left-6,y:top+category(i,true,height)+4,'text-anchor':'end'} :
                {x:left+category(i,bars,width),y:bottom+17,'text-anchor':'middle'};
            const text=chartSvg('text',pos,label.length>12 ? label.slice(0,11)+'…' : label);
            text.append(chartSvg('title',{},label)); svg.append(text);
        }
    }
    const zero=horizontal ? xValue(0) : yValue(0);
    if (bars || type==='area') svg.append(chartSvg('line',{...(horizontal ?
        {x1:zero,x2:zero,y1:top,y2:bottom} : {x1:left,x2:right,y1:zero,y2:zero}),class:'chart-baseline'}));
    series.forEach((s,j)=>{
        const color=chartColor(j), thickness=(horizontal ? height : width)*.8/count/series.length;
        let segment=[];
        function finishLine() {
            if (!segment.length) return;
            const points=segment.map(([x,y])=>x+','+y).join(' ');
            if (type==='area') svg.append(chartSvg('polygon',{points:segment[0][0]+','+zero+' '+points+' '+segment.at(-1)[0]+','+zero,fill:color,'fill-opacity':.22}));
            if (segment.length===1) svg.append(chartSvg('circle',{cx:segment[0][0],cy:segment[0][1],r:2.6,fill:color}));
            else svg.append(chartSvg('polyline',{points,fill:'none',stroke:color,'stroke-width':2.5}));
            segment=[];
        }
        for (let i=0;i<s.values.length;i++) {
            const v=s.values[i];
            if (!Number.isFinite(v)) { finishLine(); continue; }
            if (scatter) {
                if (Number.isFinite(s.xValues?.[i])) svg.append(chartSvg('circle',{cx:left+width*xScale.fraction(s.xValues[i]),cy:yValue(v),r:3.2,fill:color}));
            } else if (bars) {
                const offset=(j-series.length/2)*thickness;
                const box=horizontal ? {x:Math.min(zero,xValue(v)),y:top+category(i,true,height)+offset,width:Math.abs(xValue(v)-zero),height:thickness} :
                    {x:left+category(i,true,width)+offset,y:Math.min(zero,yValue(v)),width:thickness,height:Math.abs(yValue(v)-zero)};
                svg.append(chartSvg('rect',{...box,fill:color}));
            } else segment.push([left+category(i,false,width),yValue(v)]);
        }
        finishLine();
    });
    return true;
}

function renderImportedChart(block) {
    const figure=node('figure','imported-chart');
    figure.dataset.block=block.id;
    const type=typeof block.chartType==='string' ? block.chartType : '';
    const caption=node('figcaption');
    caption.dataset.searchable='';
    caption.textContent=block.title || (type ? type[0].toUpperCase()+type.slice(1)+' chart' : 'Chart');
    figure.append(caption);
    const array=v=>Array.isArray(v) ? v : [];
    const series=array(block.series).filter(s=>s && Array.isArray(s.values)).map(s=>({...s,
        labels:array(s.labels), xValues:array(s.xValues), bubbleSizes:array(s.bubbleSizes)}));
    const data=node('details','chart-data'), summary=node('summary');
    summary.textContent='Chart data'; data.append(summary);
    function loadData() {
        if (!data.querySelector('table') && series.length) data.append(chartDataTable(series,type));
    }
    data.ontoggle=()=>{ if (data.open) loadData(); };
    function draw() {
        const plot=node('div','chart-plot');
        const svg=chartSvg('svg',{viewBox:'0 0 560 218',role:'img','aria-label':caption.textContent});
        const pie=type==='pie' || type==='doughnut';
        const ordinary=['line','area','bar','column','scatter'].includes(type);
        const stacked=s=>['stacked','percentStacked'].includes(s.grouping);
        const drawn=(pie && pieChart(svg,series,type)) ||
            (ordinary && !stacked(block) && !series.some(stacked) && cartesianChart(svg,series,type));
        if (drawn) {
            plot.append(svg);
            if (block.legend) plot.append(chartLegend(pie ? series[0].values.map((_,i)=>chartPointLabel(series[0],i)) : series.map(chartSeriesName)));
        } else if (series.some(s=>s.values.length || s.labels?.length || s.xValues?.length)) {
            data.open=true; loadData();
        } else plot.textContent='No chart values were included in the import.';
        return plot;
    }
    const src=attachmentSource(block.preview);
    if (src) {
        const image=node('img');
        const originalPage=Number.isSafeInteger(block.previewPage) && block.previewPage>0
            ? 'Original Pages page '+block.previewPage : '';
        image.alt=originalPage || caption.textContent;
        if (originalPage) {
            const label=node('span','chart-page-label');
            label.textContent=originalPage;
            caption.append(' · ',label);
        }
        image.onerror=()=>image.replaceWith(draw());
        image.src=src; figure.append(image);
    } else figure.append(draw());
    if (series.length) figure.append(data);
    return figure;
}
