import AppKit
import WebKit

extension App {
    // Runs the packaged composer, local model, and tool bridge against a disposable library.
    func testReflection() {
        precondition(testingReflection && UUID(uuidString:legacyRoot.lastPathComponent) != nil)
        let test = #"""
        const target = {id:'today',title:'At the creek',date:'2026-06-02',
            blocks:[paragraph('A lantern lit the creek. The lantern was bright.')]};
        const other = {id:'yesterday',title:'Lantern',date:'2026-06-01',
            blocks:[paragraph('I put the LANTERN away beside two lanterns.')]};
        loadJournal({journals:[{id:'personal',name:'Sample journal'}],currentId:'personal'},[target,other]);
        select(target.id);
        openReflect();
        const panel=document.querySelector('#reflection'), composer=panel.querySelector('form');
        const box=composer.querySelector('textarea'), picker=composer.querySelector('[aria-label="Chat model"]');
        async function wait(predicate,label,limit=240000) {
            const deadline=Date.now()+limit;
            while (!predicate() && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,50));
            if (!predicate()) throw Error('Timed out waiting for '+label);
        }
        await wait(()=>picker.value,'installed local models',12000);
        const installed=[...picker.options].map(option=>option.value);
        const small=installed.find(name=>name==='qwen3:0.6b'), apple=installed.find(name=>name==='Apple · On Device');
        const firstModel=small || apple || installed[0], secondModel=apple || firstModel;
        function choose(name) {
            if (picker.disabled) throw Error('The local model picker was disabled');
            picker.value=name;
            picker.dispatchEvent(new Event('change',{bubbles:true}));
            if (picker.value!==name) throw Error('Could not choose '+name);
        }
        // Observe the real SDK completion and tools. Forward every callback unchanged.
        const completions=[], calls=[];
        const finish=window.finishSDKJournalTurn, execute=window.runSDKJournalTool;
        window.finishSDKJournalTurn=(id,decision)=>{
            completions.push({id,decision});
            return finish(id,decision);
        };
        window.runSDKJournalTool=async(request,name,args)=>{
            const result=await execute(request,name,args);
            calls.push({name,args,result:JSON.parse(result),request});
            return result;
        };
        async function send(question,nextModel) {
            const before=sentChatMessages().length, completionOffset=completions.length, callOffset=calls.length;
            const submitted=picker.value;
            box.value=question;
            box.dispatchEvent(new Event('input',{bubbles:true}));
            composer.requestSubmit();
            if (nextModel) choose(nextModel);
            await wait(()=>sentChatMessages().length>=before+2,question);
            const pair=sentChatMessages().slice(before);
            if (pair.length!==2 || pair[0].text!==question || pair[1].role!=='assistant' ||
                pair[1].outcome || !pair[1].text?.trim() || pair[1].label!==submitted)
                throw Error('Expected one reply from '+submitted+' for '+question+'; got '+JSON.stringify(pair));
            const finished=completions.slice(completionOffset);
            if (finished.length!==1 || finished[0].decision.answer!==pair[1].text)
                throw Error('Expected one matching SDK answer for '+question);
            const turnCalls=calls.slice(callOffset);
            if (turnCalls.some(call=>call.request!==finished[0].id)) throw Error('Tool escaped its submitted turn');
            return {reply:pair[1],calls:turnCalls};
        }
        try {
            if (auditModel) {
                choose(auditModel);
                const headings=['Tidal Pool','Night Market','Borrowed Compass'];
                const dated=headings.map((title,i)=>({id:'suspect-'+i,title:'5/'+(i+1)+'/2021:',date:'2021-05-0'+(i+1),
                    blocks:[paragraph(title+':'),paragraph('The boats were back at the dock.')] }));
                loadJournal({journals:[{id:'personal',name:'Sample journal'}],currentId:'personal'},[target,...dated]);
                select(target.id); openReflect();
                panel.querySelector('.chat-new').click();
                await wait(()=>picker.value && !sentChatMessages().length,'empty follow-up chat',12000);
                choose(auditModel);
                const original=JSON.stringify(entries);
                if (legacyReceipt) {
                    const first=dated[0], originalQuestion='Check this journal for import formatting issues.';
                    const oldReply='I found three possible problems across four entries. One example is Tidal Pool on May 1.';
                    restoreChatHistoryRecord({scope:'chat',messages:[{role:'user',label:'You',text:originalQuestion},
                        {role:'assistant',label:auditModel,text:oldReply,tools:['inspect_formatting'],audit:{entries:4,findings:3},
                            references:[{entryId:first.id,title:first.title,date:first.date,blockId:first.blocks[0].id,excerpt:first.blocks[0].text}]}],
                        turns:[{role:'user',content:originalQuestion},{role:'assistant',content:oldReply}]});
                    const saved=sentChatMessages().at(-1);
                    if (saved.toolActivity?.length || saved.references?.length!==1 || saved.audit?.findings!==3)
                        throw Error('The fixture incorrectly restored a modern or incomplete tool receipt.');
                    const missing=headings.slice(1);
                    if (missing.some(heading=>JSON.stringify(sentChatMessages()).includes(heading)))
                        throw Error('The old transcript already contains the requested evidence.');
                    const more=await send('are there others like this?');
                    const evidence=JSON.stringify(more.calls.map(call=>call.result));
                    const report={model:auditModel,answer:more.reply.text,tools:more.calls.map(call=>call.name)};
                    if (!missing.every(heading=>evidence.includes(heading) && more.reply.text.toLowerCase().includes(heading.toLowerCase())))
                        throw Error('An old receipt needs fresh evidence for both additional headings: '+JSON.stringify(report));
                    if (JSON.stringify(entries)!==original) throw Error('Reading from a restored chat changed journal writing.');
                    return report;
                }
                const audit=await send('Scan my journal for possible formatting problems from importing it. Show me one example, including the actual title.');
                const more=await send('are there others?');
                const tools=await send('did you use any tools?');
                const summary=result=>({answer:result.reply.text,tools:result.calls.map(c=>c.name)});
                const report={model:auditModel,initial:summary(audit),followup:summary(more),identity:summary(tools)};
                const scans=audit.calls.filter(c=>c.name==='inspect_formatting');
                report.scans=scans.map(c=>({args:c.args,entries:c.result.entriesScanned,total:c.result.total,page:c.result.findings.length}));
                const mentions=(text,title)=>text.toLowerCase().includes(title.toLowerCase());
                const initial=dated.filter((e,i)=>[headings[i],e.title.slice(0,-1),e.date,e.id].some(value=>mentions(audit.reply.text,value)));
                const additional=dated.filter((e,i)=>!initial.includes(e) && mentions(more.reply.text,headings[i]));
                const failures=[];
                if (!scans.some(c=>c.result.entriesScanned===4 && c.result.total===3 &&
                    c.result.findings.some(f=>headings.includes(f.candidateTitle)))) failures.push('no complete formatting scan');
                if (initial.length!==1) failures.push('expected one source-grounded first example');
                if (additional.length!==dated.length-initial.length || !additional.length)
                    failures.push('the follow-up did not name the remaining source-grounded examples');
                if (!/inspect[_ -]formatting|formatting (inspection|audit|checker|check|analysis|scanner|tool)|tool.{0,45}(inspected|checked|scanned).{0,24}formatting/i.test(tools.reply.text))
                    failures.push('did not identify the formatting inspection tool');
                if (JSON.stringify(entries)!==original) failures.push('the read-only conversation changed journal entries');
                if (failures.length) throw Error(failures.join(', ')+' · '+JSON.stringify(report));
                return report;
            }
            choose(firstModel);
            const original=JSON.stringify(entries);
            const count=await send('How many times have I used the whole word “lantern” in this journal?',secondModel);
            const hits=count.calls.find(call=>['count_occurrences','search_journal'].includes(call.name) && call.result.total===4);
            if (!hits || !/\b(?:4|four)\b/i.test(count.reply.text)) throw Error('Expected an exact count of four from a real journal search: '+JSON.stringify(count));
            if (JSON.stringify(entries)!==original) throw Error('Counting modified journal writing');

            await send('hey');
            choose(firstModel);

            const line='Pack the blue compass.';
            const write=await send('Append this exact sentence to the open entry: '+line);
            if (!write.calls.some(call=>call.name==='append_to_entry' && call.args.entryId===target.id && call.args.text===line) ||
                target.blocks.length!==2 || target.blocks[1].text!==line ||
                other.blocks[0].text!=='I put the LANTERN away beside two lanterns.')
                throw Error('Requested edit did not reach the open entry: '+JSON.stringify(write));
            section(target.id).querySelector('.prose').focus();
            post({op:'shortcut',action:'invoke',id:'undo'});
            await wait(()=>target.blocks.length===1,'Undo',5000);
            post({op:'shortcut',action:'invoke',id:'redo'});
            await wait(()=>target.blocks.length===2 && target.blocks[1].text===line,'Redo',5000);
            // An example in the question cannot account for the different title in the fixture.
            const dated={id:'imported',title:'5/1/2021:',date:'2021-05-01',
                blocks:[paragraph('Harbor Walk:'),paragraph('The fishing boats were back at the dock.')]};
            loadJournal({journals:[{id:'personal',name:'Sample journal'}],currentId:'personal'},[other,dated]);
            select(other.id);
            openReflect();
            const priorChat=currentChatIdentity();
            panel.querySelector('.chat-new').click();
            await wait(()=>currentChatIdentity()!==priorChat && !sentChatMessages().length,'fresh audit chat',10000);
            await wait(()=>picker.value,'audit model',12000);
            choose(apple || firstModel);
            const beforeAudit=JSON.stringify(entries);
            const audit=await send("Check this import for formatting problems and give me examples to report. A heading such as 6/10/2022:\nRiver Trip: may have ended up in the body.")
            const inspected=audit.calls.find(call=>call.name==='inspect_formatting' && call.result.entriesScanned===2 &&
                call.result.findings.some(f=>f.entryId===dated.id && f.candidateTitle==='Harbor Walk'));
            if (!inspected || !/harbor walk/i.test(audit.reply.text)) throw Error('Expected a journal scan and its unprompted candidate in the answer: '+JSON.stringify(audit));
            const source=[...panel.querySelectorAll('.chat-found .chat-passage-jump')].find(button=>button.textContent.includes('Harbor Walk'));
            if (!source) throw Error('Missing a clickable source for the reported candidate');
            source.closest('details').open=true;
            source.click();
            if (active!==dated.id || document.activeElement?.dataset.field!==dated.blocks[0].id ||
                getSelection()?.toString()!==dated.blocks[0].text)
                throw Error('The audit citation did not select its original text');
            if (JSON.stringify(entries)!==beforeAudit) throw Error('Auditing or opening its source changed journal writing');
            return {countModel:firstModel,nextModel:secondModel,search:hits.name,sdkTurns:completions.length,auditModel:audit.reply.label,audited:inspected.result.entriesScanned};
        } finally {
            window.finishSDKJournalTurn=finish;
            window.runSDKJournalTool=execute;
        }
        """#
        let auditModel = ProcessInfo.processInfo.environment["VIRTUE_AUDIT_TEST_MODEL"]
        let legacyReceipt = ProcessInfo.processInfo.environment["VIRTUE_AUDIT_TEST_LEGACY"] == "1"
        web.callAsyncJavaScript(test, arguments:["auditModel":(auditModel as Any?) ?? NSNull(),"legacyReceipt":legacyReceipt], in:nil, in:.page) { result in
            switch result {
            case .success(let report):
                let scenario = auditModel == nil ? "chat, search, in-flight model selection, native Undo/Redo and a cited formatting audit"
                    : legacyReceipt ? "restored chat audit with fresh tool evidence" : "formatting audit follow-ups and tool recall"
                print("PASS packaged " + scenario, report as Any)
                exit(0)
            case .failure(let error):
                print("FAIL packaged model-led chat", error)
                exit(1)
            }
        }
    }
}
