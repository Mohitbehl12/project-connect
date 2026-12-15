"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AppShell, PageHeader } from "@/components/AppShell";
import { Alert, Spinner } from "@/components/ui";
import { api, useApi } from "@/lib/client";

type Idea = { text: string; why: string };
type Turn = { id: string; role: "USER" | "ASSISTANT"; text: string; ideas?: Idea[]; matchId?: string; source?: "AI" | "RULES" };
type State = { enabled: boolean; aiWritten: boolean; premium: boolean; remainingToday: number; quick: { task: string; label: string; needs?: string }[]; matches: { id: string; name: string }[]; turns: Turn[] };

/** Cupid ✨ — the AI dating assistant. Suggestions only: copy or open them in a chat to edit; nothing is sent for you. */
function Cupid() {
  const { data, loading, error, setData } = useApi<State>("/api/assistant");
  const [matchId, setMatchId] = useState<string>("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [data?.turns.length]);

  async function send(task: string, body: { text?: string } = {}) {
    setBusy(true); setErr("");
    try {
      const r = await api<{ turns: Turn[]; remainingToday: number }>("/api/assistant", { body: { task, matchId: matchId || undefined, ...body } });
      setData((old) => old && { ...old, turns: [...old.turns, ...r.turns], remainingToday: r.remainingToday });
      if (task === "ask" || task === "respectful") setText("");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  async function clear() {
    if (!confirm("Clear your conversation with Cupid? Everything is deleted.")) return;
    await api("/api/assistant", { method: "DELETE" }).catch(() => {});
    setData((old) => old && { ...old, turns: [] });
  }
  async function copy(s: string) { await navigator.clipboard?.writeText(s).catch(() => {}); setCopied(s); setTimeout(() => setCopied(""), 1500); }

  if (loading && !data) return <Spinner />;
  if (error) return <Alert tone="error">{error.message}</Alert>;
  if (!data) return null;
  if (!data.enabled) return <Alert>Cupid is resting right now. Please check back soon.</Alert>;
  const chosen = data.matches.find((m) => m.id === matchId);

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Cupid ✨" sub="Your dating assistant. It only suggests; you choose what to send."
        action={data.turns.length ? <button className="btn-ghost px-4 py-2 text-sm" onClick={clear}>Clear</button> : undefined} />
      <div className="space-y-4 px-4 pb-6 md:px-8">
        <div>
          <label htmlFor="match" className="label">Tailor ideas to a match</label>
          <select id="match" className="input max-w-sm" value={matchId} onChange={(e) => setMatchId(e.target.value)}>
            <option value="">{data.matches.length ? "No one in particular" : "No matches yet"}</option>
            {data.matches.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </div>

        <div className="space-y-3" aria-live="polite">
          {data.turns.length === 0 && (
            <div className="panel bg-berry-wash p-5"><p className="text-lg font-bold">Hi! I'm Cupid 💘</p>
              <p className="mt-1">Ask me how to start a conversation, what to reply, how to improve your profile, or what to ask on a first date. Choose a match and I'll tailor my ideas to them.</p></div>
          )}
          {data.turns.map((t) => t.role === "USER" ? (
            <p key={t.id} className="ml-auto w-fit max-w-[86%] rounded-2xl rounded-br-md bg-berry px-4 py-2.5 text-white">{t.text}</p>
          ) : (
            <div key={t.id} className="max-w-[94%] space-y-2">
              <p className="panel whitespace-pre-line rounded-2xl rounded-bl-md p-4">{t.text}</p>
              {(t.ideas ?? []).map((i) => (
                <div key={i.text} className="panel p-3">
                  <p>{i.text}</p>
                  {i.why && <p className="mt-1 text-xs text-ink-soft">{i.why}</p>}
                  <div className="mt-2 flex gap-2">
                    <button className="chip border border-mist" onClick={() => copy(i.text)}>{copied === i.text ? "Copied ✓" : "Copy"}</button>
                    {t.matchId && <Link className="chip bg-berry-wash text-berry" href={`/matches/${t.matchId}?draft=${encodeURIComponent(i.text)}`}>Use in chat (edit first)</Link>}
                  </div>
                </div>
              ))}
              {t.source === "AI" && <p className="text-xs text-ink-faint">Written by AI · check before you send</p>}
            </div>
          ))}
          {busy && <p className="text-ink-soft">Cupid is thinking…</p>}
          {err && <Alert tone="error">{err}</Alert>}
          <div ref={end} />
        </div>

        <div className="flex flex-wrap gap-2">
          {data.quick.map((q) => {
            const blocked = (q.needs === "match" && !chosen) || (q.needs === "text" && text.trim().length < 2) || busy;
            return <button key={q.task} disabled={blocked} title={q.needs === "match" && !chosen ? "Choose a match first" : q.needs === "text" ? "Uses the message you typed below" : undefined}
              className="chip border border-berry text-berry disabled:opacity-40" onClick={() => send(q.task, q.needs === "text" ? { text: text.trim() } : {})}>
              {q.label}{q.needs === "match" && chosen ? ` (${chosen.name})` : ""}</button>;
          })}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim().length > 1) send("ask", { text: text.trim() }); }}>
          <textarea className="input min-h-[48px] flex-1" rows={2} maxLength={600} aria-label="Your question for Cupid" value={text} onChange={(e) => setText(e.target.value)}
            placeholder={data.aiWritten ? "Ask Cupid anything about dating" : "Ask Cupid, or type a message to soften"} />
          <button className="btn-primary self-end" disabled={text.trim().length < 2 || busy}>Ask</button>
        </form>
        {data.aiWritten && <p className="text-center text-xs text-ink-faint">{data.premium ? "Unlimited AI answers with your plan" : `${data.remainingToday} AI answers left today · quick ideas are always free`}</p>}
      </div>
    </div>
  );
}

export default function Page() { return <AppShell><Cupid /></AppShell>; }
