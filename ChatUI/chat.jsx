import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { AssistantRuntimeImpl, ExternalStoreRuntimeCore, MessageRepository } from '@assistant-ui/core/internal';
import {
    AssistantRuntimeProvider, ActionBarPrimitive, AuiIf, ComposerPrimitive, MessagePrimitive, ThreadPrimitive,
    useAuiState,
} from '@assistant-ui/react';
import './chat.css';
import grepWorker from './node_modules/.virtue-grep-worker.txt';

// File-backed WKWebViews cannot load a worker by relative path. Only the
// bundled code is executable. Patterns and text are sent as structured data.
let grepWorkerURL;
window.createJournalGrepWorker = () => {
    grepWorkerURL ??= URL.createObjectURL(new Blob([grepWorker],{type:'text/javascript'}));
    return new Worker(grepWorkerURL);
};

function convertMessage(row) {
    return { id: row.id, role: row.role, content: row.text, metadata: { custom: { row } } };
}

function Answer({ text }) {
    const ref = useRef(null);
    useLayoutEffect(() => {
        // The editor's formatter treats model markup as text and only builds safe elements.
        const body = window.chatAnswerBody(text);
        const contents = document.createDocumentFragment();
        while (body.firstChild) contents.append(body.firstChild);
        ref.current.replaceChildren(contents);
    }, [text]);
    return <div className="chat-answer" ref={ref} />;
}

function TurnText({ text }) {
    const formatted = useAuiState(state => state.message.metadata.custom.row.formatted);
    return formatted ? <Answer text={text} /> : <p>{text}</p>;
}

const textComponents = { Text: TurnText };

function CopyMessage({ role }) {
    const copied = useAuiState(state => state.message.isCopied);
    const label = copied ? 'Copied' : role === 'user' ? 'Copy your message' : 'Copy answer';
    return <ActionBarPrimitive.Root className="chat-message-actions">
        <ActionBarPrimitive.Copy aria-label={label} data-tip={label} copiedDuration={1600}>
            <Icon path={copied ? 'm4 10 4 4 8-8' : 'M7 5V3.5h8.5v10H13M4 6.5h8.5v10H4z'} />
        </ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>;
}

function Turn() {
    const row = useAuiState(state => state.message.metadata.custom.row);
    const ref = useRef(null);
    useLayoutEffect(() => {
        if (!row) return;
        ref.current.chatMessage = row.chatMessage;
    }, [row]);
    useLayoutEffect(() => {
        if (!row?.extras) return;
        // Receipts resolve journal passages lazily and own their selection/focus handlers.
        const extras = row.extras;
        ref.current.append(...extras);
        return () => extras.forEach(element => element.remove());
    }, [row?.extras]);
    if (!row) return null;
    return (
        <MessagePrimitive.Root ref={ref} data-role={row.role} data-phase={row.phase}
            className={row.phase ? 'reflect-turn reflect-wait' : 'reflect-turn'}>
            <small>{row.label}</small>
            <MessagePrimitive.Parts components={textComponents} />
            {row.chatMessage && row.text && !row.chatMessage.outcome && <CopyMessage role={row.role} />}
        </MessagePrimitive.Root>
    );
}

const turnComponents = { Message: Turn };

function Icon({ path, filled = false }) {
    return <svg viewBox="0 0 20 20" aria-hidden="true" className="icon">
        <path d={path} fill={filled ? 'currentColor' : 'none'} />
    </svg>;
}

const historyPageSize = 24;

function Thread({ running, firstVisible, showEarlier }) {
    const previousTop = useRef(0);
    function onScroll(event) {
        const viewport = event.currentTarget;
        const top = viewport.scrollTop;
        const movingUp = top < previousTop.current;
        previousTop.current = top;
        if (movingUp && top <= 32 && firstVisible) {
            // Let the SDK record this scroll position before it anchors the prepended messages.
            queueMicrotask(() => {
                if (viewport.scrollTop <= 32 && !document.activeElement?.matches('.chat-earlier')) showEarlier(false);
            });
        }
    }
    return (
        <div className="chat-thread">
            <ThreadPrimitive.Viewport className="reflect-log" role="log" aria-label="Conversation"
                aria-live="polite" aria-busy={running} scrollToBottomOnRunStart={false} onScroll={onScroll}>
                {firstVisible > 0 && <button type="button" className="chat-earlier" onClick={() => showEarlier(true)}>
                    Show earlier messages
                </button>}
                <ThreadPrimitive.Messages components={turnComponents} />
            </ThreadPrimitive.Viewport>
            <ThreadPrimitive.ScrollToBottom className="chat-scroll-latest" behavior="instant"
                aria-label="Scroll to latest message" data-tip="Scroll to latest message">
                <Icon path="M10 3.5v12m-5-5 5 5 5-5" />
            </ThreadPrimitive.ScrollToBottom>
        </div>
    );
}

function ContextPicker() {
    return <>
        <button type="button" id="chat-context-toggle" aria-label="Add context" aria-haspopup="dialog"
            aria-controls="chat-context-picker" aria-expanded="false" data-tip="Add context (@)">
            <Icon path="M10 3.5v13m-6.5-6.5h13" />
        </button>
        <div id="chat-context-picker" role="dialog" aria-label="Add context" hidden>
            <input id="chat-context-query" type="search" placeholder="Find context…" aria-label="Find context" autoComplete="off" spellCheck={false} />
            <button type="button" className="chat-add-entry" data-context-label="current entry"><span>Current entry</span><small /></button>
            <button type="button" className="chat-add-selection" data-context-label="selected writing highlighted text passage" title="Highlight text in an entry first"><span>Selected writing</span></button>
            <button type="button" className="chat-add-journal" data-context-label="whole journal all entries"><span>Whole journal</span></button>
            <button type="button" className="chat-add-saved" data-context-label="past saved chat conversation history"><span>Saved chat…</span></button>
            <div className="chat-pick-entries" /><p className="chat-pick-empty" hidden>No matches</p>
        </div>
    </>;
}

function Chat({ runtime, running, canSend, firstVisible, showEarlier }) {
    function submit(event) {
        event.preventDefault();
        if (running) {
            runtime.thread.cancelRun();
        } else if (canSend) {
            const composer = runtime.thread.composer;
            composer.setText(event.currentTarget.elements.input.value);
            composer.send();
        }
    }
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <ThreadPrimitive.Root className="chat-thread-root">
                <AuiIf condition={state => state.thread.isEmpty}>
                    <h2 className="chat-welcome">What’s on your mind?</h2>
                </AuiIf>
                <Thread running={running} firstVisible={firstVisible} showEarlier={showEarlier} />
                <p className="reflect-guidance" role="status" hidden />
                <ComposerPrimitive.Root onSubmit={submit}>
                    <div className="chat-source-list" aria-label="Attached context" />
                    <ComposerPrimitive.Input render={<textarea rows={1} />} aria-label="Message" placeholder="Message Virtue…"
                        autoFocus={false} cancelOnEscape={false} addAttachmentOnPaste={false} />
                    <ContextPicker />
                    <label className="sr-model" data-tip="Choose model">
                        <select aria-label="Chat model" />
                        <Icon path="m6.5 8 3.5 3.5L13.5 8" />
                    </label>
                    <div className="reflect-controls">
                        <ComposerPrimitive.Send hidden={running} disabled={!canSend} aria-label="Send message"
                            data-tip="Send message" aria-keyshortcuts="Enter">
                            <Icon path="M10 16V4m-5 5 5-5 5 5" />
                        </ComposerPrimitive.Send>
                        <ComposerPrimitive.Cancel hidden={!running} aria-label="Stop response" data-tip="Stop response">
                            <Icon path="M6 6h8v8H6z" filled />
                        </ComposerPrimitive.Cancel>
                    </div>
                </ComposerPrimitive.Root>
            </ThreadPrimitive.Root>
        </AssistantRuntimeProvider>
    );
}

window.mountVirtueChat = (host, { onSend, onCancel }) => {
    const root = createRoot(host);
    let rows = [], running = false, canSend = false, draftRevision = 0, firstVisible = 0;
    function onNew(message) {
        const text = message.content[0]?.text;
        if (!text) return;
        const revision = draftRevision;
        onSend(text.trim());
        // Keep the original draft when the journal rejects a request (e.g. a stale selection).
        if (revision === draftRevision) setDraft(text);
    }
    // The native bridge publishes and reads back in the same event. Drive the external
    // store directly so its update commits together with the composer and viewport.
    let repository = new MessageRepository();
    const adapter = () => ({
        // This runtime drives the transcript view. Virtue retains the complete conversation for storage and agent recall.
        messages: rows.slice(firstVisible), isRunning: running, convertMessage, onNew, onCancel,
        unstable_messageRepositoryInstance: repository,
    });
    const core = new ExternalStoreRuntimeCore(adapter());
    const runtime = new AssistantRuntimeImpl(core);
    const paint = () => root.render(<Chat runtime={runtime} running={running} canSend={canSend}
        firstVisible={firstVisible} showEarlier={showEarlier} />);
    function showEarlier(fromButton) {
        if (!firstVisible) return;
        const viewport = host.querySelector('.reflect-log');
        firstVisible = Math.max(0, firstVisible - historyPageSize);
        repository = new MessageRepository();
        flushSync(() => { core.setAdapter(adapter()); paint(); });
        if (fromButton) {
            const first = viewport.querySelector('.reflect-turn');
            first.tabIndex = -1;
            first.focus({preventScroll:true});
            viewport.scrollTop += first.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        }
    }
    function setDraft(value) {
        draftRevision++;
        flushSync(() => runtime.thread.composer.setText(value));
    }
    flushSync(paint);
    const input = host.querySelector('textarea');
    // The context picker and editor may edit the field using a native input event.
    input.addEventListener('input', () => runtime.thread.composer.setText(input.value));
    return {
        setDraft,
        update(nextRows, nextRunning) {
            if (nextRows[0]?.id !== rows[0]?.id) {
                if (rows.length) repository = new MessageRepository();
                firstVisible = Math.max(0, nextRows.length - historyPageSize);
            } else if (nextRows.length > rows.length && nextRows.length - firstVisible > historyPageSize * 3) {
                const viewport = host.querySelector('.reflect-log');
                if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 16 &&
                    !viewport.contains(document.activeElement) && !viewport.contains(window.getSelection()?.anchorNode)) {
                    firstVisible = nextRows.length - historyPageSize;
                    repository = new MessageRepository();
                }
            }
            rows = nextRows;
            running = nextRunning;
            flushSync(() => {
                core.setAdapter(adapter());
                paint();
            });
        },
        setCanSend(value) {
            if (value === canSend) return;
            canSend = value;
            flushSync(paint);
        },
        scrollToBottom() {
            const viewport = host.querySelector('.reflect-log');
            viewport.scrollTop = viewport.scrollHeight;
        },
    };
};
