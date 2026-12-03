import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../api/client';
import { ModalDialog } from './ModalDialog';

function FleetKnowledgeIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.48 8.7 8.7 0 0 1-3.5-.75L4 20l1.25-3.6A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01" strokeWidth="2.6" /></svg>;
}

function SendIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21 3-7.2 18-3.8-7.2L3 10.2 21 3Z" /><path d="m10 14 4-4" /></svg>;
}

function SparkleIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 1.35 4.15L17.5 8.5l-4.15 1.35L12 14l-1.35-4.15L6.5 8.5l4.15-1.35L12 3Z" /><path d="m19 14 .7 2.3L22 17l-2.3.7L19 20l-.7-2.3L16 17l2.3-.7L19 14Z" /><path d="m5 15 .55 1.45L7 17l-1.45.55L5 19l-.55-1.45L3 17l1.45-.55L5 15Z" /></svg>;
}

type FleetKnowledgeChatMessage = {
  id: string;
  role: 'assistant' | 'user';
  markdown: string;
  citations?: Array<{ tripId: string; tripRoutingId?: number; relevance: number }>;
  profileName?: string;
};

const FLEET_KNOWLEDGE_STARTERS = [
  'Which approved trips have high route risk?',
  'Summarize recurring driver-status concerns.',
  'Which customer subscriptions need attention?',
];

function fleetKnowledgeCitationLabel(citation: { tripId: string; tripRoutingId?: number }) {
  return Number.isSafeInteger(citation.tripRoutingId) && (citation.tripRoutingId ?? 0) > 0 ? `#${citation.tripRoutingId}` : citation.tripId;
}

export default function FleetKnowledgeChatDialog({ onClose }: { onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const [evidence, setEvidence] = useState<{ tripId: string; tripRoutingId?: number; markdown?: string; loading: boolean; error?: string }>();
  const [messages, setMessages] = useState<FleetKnowledgeChatMessage[]>([{
    id: 'welcome', role: 'assistant', markdown: 'Hello — I’m **Fleet Knowledge**. Ask me about approved trip reports, exact trip routing details, route risk, driver readiness, or customer subscription impacts. I’ll answer only from stored FleetFlow evidence.',
  }]);
  const conversationEndRef = useRef<HTMLDivElement>(null);
  const evidenceRequest = useRef<AbortController>();
  const evidenceTrigger = useRef<HTMLButtonElement>();

  function closeEvidence() {
    evidenceRequest.current?.abort();
    evidenceRequest.current = undefined;
    setEvidence(undefined);
  }

  useEffect(() => () => evidenceRequest.current?.abort(), []);

  useEffect(() => { conversationEndRef.current?.scrollIntoView({ block: 'nearest' }); }, [asking, messages]);

  async function submitQuestion(rawQuestion: string) {
    const prompt = rawQuestion.trim();
    if (!prompt || asking) return;
    setMessages((current) => [...current, { id: `question-${Date.now()}`, role: 'user', markdown: prompt }]);
    setQuestion(''); setAsking(true); setError('');
    try {
      const response = await api.fleetKnowledgeChat(prompt);
      setMessages((current) => [...current, { id: `answer-${Date.now()}`, role: 'assistant', markdown: response.answer, citations: response.citations, profileName: response.profileName }]);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Fleet Knowledge could not answer that question.'); }
    finally { setAsking(false); }
  }

  function askQuestion(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitQuestion(question);
  }

  async function openEvidence(citation: { tripId: string; tripRoutingId?: number }, trigger: HTMLButtonElement) {
    evidenceTrigger.current = trigger;
    evidenceRequest.current?.abort();
    const request = new AbortController();
    evidenceRequest.current = request;
    setEvidence({ tripId: citation.tripId, tripRoutingId: citation.tripRoutingId, loading: true });
    try {
      const response = await api.tripSummaryByTripId(citation.tripId, request.signal);
      if (evidenceRequest.current !== request || request.signal.aborted) return;
      setEvidence({ tripId: response.tripId, tripRoutingId: response.tripRoutingId, markdown: response.markdown, loading: false });
    } catch (requestError) {
      if (evidenceRequest.current !== request || request.signal.aborted) return;
      setEvidence({ tripId: citation.tripId, tripRoutingId: citation.tripRoutingId, loading: false, error: requestError instanceof Error ? requestError.message : 'The saved trip Markdown could not be loaded.' });
    }
  }

  return <>
    <ModalDialog className="fleet-knowledge-backdrop" labelledBy="fleet-knowledge-chat-title" onClose={onClose}>
    <section className="workbench fleet-knowledge-chat-dialog">
      <header className="fleet-knowledge-chat-header">
        <div className="fleet-knowledge-chat-title"><span className="fleet-knowledge-avatar"><FleetKnowledgeIcon /></span><div><span className="eyebrow">FLEET KNOWLEDGE</span><h2 id="fleet-knowledge-chat-title">Fleet Knowledge Chat</h2><p><i /> Online · grounded in FleetFlow evidence</p></div></div>
        <button className="fleet-knowledge-close" type="button" onClick={onClose} aria-label="Close Fleet Knowledge Chat">×</button>
      </header>
      <div className="fleet-knowledge-context"><SparkleIcon /><span>Evidence-first answers from approved AI Agent Review summaries.</span><b>Vector search</b></div>
      <div className="fleet-knowledge-conversation" role="log" aria-live="polite" aria-label="Fleet Knowledge conversation">
        {messages.map((message) => <article className={`fleet-knowledge-message ${message.role}`} key={message.id}>
          {message.role === 'assistant' && <span className="fleet-knowledge-message-avatar"><FleetKnowledgeIcon /></span>}
          <div className="fleet-knowledge-message-content"><small>{message.role === 'assistant' ? 'Fleet Knowledge' : 'You'}</small><div className="markdown-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.markdown}</ReactMarkdown></div>{message.citations && message.citations.length > 0 && <footer><span>Evidence</span>{message.citations.map((citation) => <button className="fleet-knowledge-evidence-link" type="button" key={citation.tripId} onClick={(event) => void openEvidence(citation, event.currentTarget)} title={`Open saved Markdown for Trip ${fleetKnowledgeCitationLabel(citation)}`}>{fleetKnowledgeCitationLabel(citation)}<em>{Math.round(Math.max(0, citation.relevance) * 100)}%</em></button>)}<small>{message.profileName}</small></footer>}</div>
        </article>)}
        {asking && <article className="fleet-knowledge-message assistant" aria-label="Fleet Knowledge is searching"><span className="fleet-knowledge-message-avatar"><FleetKnowledgeIcon /></span><div className="fleet-knowledge-typing"><i /><i /><i /><span>Searching approved trip evidence…</span></div></article>}
        <div ref={conversationEndRef} />
      </div>
      {error && <div className="fleet-knowledge-chat-error" role="alert">{error}</div>}
      <div className="fleet-knowledge-starters"><span>Try asking</span>{FLEET_KNOWLEDGE_STARTERS.map((starter) => <button type="button" key={starter} onClick={() => void submitQuestion(starter)} disabled={asking}>{starter}</button>)}</div>
      <form className="fleet-knowledge-chat-form" onSubmit={askQuestion}>
        <label><span className="sr-only">Ask Fleet Knowledge</span><textarea value={question} onChange={(event) => setQuestion(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submitQuestion(question); } }} placeholder="Ask about a trip, risk, driver, or customer…" maxLength={1000} required /></label>
        <button className="fleet-knowledge-send" type="submit" disabled={asking || !question.trim()} aria-label="Send question"><SendIcon /></button>
      </form>
      <footer className="fleet-knowledge-chat-footer"><span><i /> Answers use approved trip evidence only</span><span>Enter to send · Shift + Enter for a new line</span></footer>
    </section>
    </ModalDialog>
    {evidence && <ModalDialog className="fleet-knowledge-evidence-backdrop" labelledBy="fleet-knowledge-evidence-title" returnFocus={evidenceTrigger.current} onClose={closeEvidence}><section className="workbench trip-summary-markdown-dialog fleet-knowledge-evidence-dialog" ><header className="workbench-header"><div><span className="eyebrow">FLEET KNOWLEDGE EVIDENCE</span><h2 id="fleet-knowledge-evidence-title">{evidence.tripRoutingId ? `Trip #${evidence.tripRoutingId}` : evidence.tripId}</h2><p>{evidence.tripRoutingId ? `Trip Routing #${evidence.tripRoutingId} · Saved approval Markdown` : 'Loading saved approval Markdown…'}</p></div><button className="close-button" type="button" onClick={closeEvidence} aria-label="Close evidence Markdown">×</button></header>{evidence.loading && <div className="trip-summary-format-status" role="status">✦ Loading the saved trip Markdown…</div>}{evidence.error && <div className="trip-summary-format-status error" role="alert">{evidence.error}</div>}{evidence.markdown && <div className="trip-summary-markdown-content markdown-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{evidence.markdown}</ReactMarkdown></div>}<footer className="workbench-actions"><button className="reject-action" type="button" onClick={closeEvidence}>Close</button></footer></section></ModalDialog>}
  </>;
}

