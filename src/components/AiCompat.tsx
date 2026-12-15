"use client";
import Link from "next/link";
import { useState } from "react";
import { CompatRing } from "./CompatRing";
import { Alert, Spinner } from "./ui";
import { api, useApi } from "@/lib/client";

type Level = "good" | "discuss" | "different";
type Report = {
  id: string; score: number; source: "AI" | "RULES"; createdAt: string;
  content: { band: string; bars: { key: string; label: string; value: number; level: Level }[]; why: string[]; common: string[];
    clarify: { text: string; level: Exclude<Level, "good"> }[]; communication: string; longTerm: string; questions: string[]; recommendation: string };
  questions: { id: string; question: string; answer: string }[];
};
type State = { firstName: string; available: boolean; remainingToday: number | null; premium: boolean; aiWritten: boolean; title: string; disclaimer: string; suggested: { key: string; text: string }[]; report: Report | null };

const LEVEL: Record<Level, { label: string; text: string; bg: string; bar: string }> = {
  good: { label: "Compatible", text: "text-sage", bg: "bg-sage-wash", bar: "bg-sage" },
  discuss: { label: "Worth discussing", text: "text-[#9A6700]", bg: "bg-[#FFF3D6]", bar: "bg-[#D99A1E]" },
  different: { label: "Big difference", text: "text-rose", bg: "bg-rose-wash", bar: "bg-rose" },
};
const scoreLevel = (s: number): Level => (s >= 75 ? "good" : s >= 40 ? "discuss" : "different");

/** "Check our compatibility ❤️" — shown on a profile only when the AI report is available for it. */
export function AiCompatButton({ id }: { id: string }) {
  const { data } = useApi<{ ai?: { available: boolean } }>(`/api/compatibility/${id}`);
  if (!data?.ai?.available) return null;
  return <Link href={`/compatibility/${id}`} className="btn-primary w-full justify-center">Check our compatibility ❤️</Link>;
}

function Section({ emoji, title, children }: { emoji: string; title: string; children: React.ReactNode }) {
  return <section className="panel space-y-3 p-5"><h2 className="text-lg font-bold">{emoji} {title}</h2>{children}</section>;
}

export function AiCompatReport({ id }: { id: string }) {
  const { data, loading, error, reload } = useApi<State>(`/api/compatibility/${id}/report`);
  const [busy, setBusy] = useState<"make" | "ask" | "delete" | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const run = async (kind: "make" | "ask" | "delete", fn: () => Promise<unknown>) => {
    setBusy(kind); setErr("");
    try { await fn(); await reload(); if (kind === "ask") setQ(""); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const make = () => run("make", () => api(`/api/compatibility/${id}/report`, { method: "POST" }));
  const ask = (body: { preset?: string; question?: string }) => run("ask", () => api(`/api/compatibility/${id}/ask`, { body }));
  const remove = () => { if (confirm("Delete this report and your questions? This can't be undone.")) run("delete", () => api(`/api/compatibility/${id}/report`, { method: "DELETE" })); };

  if (loading && !data) return <Spinner />;
  if (error) return <Alert tone="error">{error.message}</Alert>;
  if (!data) return null;
  if (!data.available && !data.report) return <Alert>The compatibility report isn't available for this profile.</Alert>;
  const left = data.remainingToday;
  const allowance = data.premium ? "Unlimited with your plan" : left === null ? "" : `${left} free check${left === 1 ? "" : "s"} left today · unlimited with Premium`;
  const r = data.report;

  if (busy === "make") return (
    <div className="panel flex flex-col items-center gap-3 p-10 text-center" aria-live="polite">
      <span className="animate-pulse text-5xl" aria-hidden>❤️</span>
      <p className="text-lg font-bold">Looking at both profiles…</p><p className="text-sm text-ink-soft">This takes a few seconds.</p>
    </div>
  );

  if (!r) return (
    <div className="panel space-y-4 bg-berry-wash p-6">
      <p className="text-sm font-semibold text-berry">✨ AI-powered</p>
      <h1 className="text-3xl font-extrabold">{data.title}</h1>
      <p className="text-ink-soft">A private report on what you share with {data.firstName}, where you differ, and what to ask before you go further. Only you can see it.</p>
      {err && <Alert tone="error">{err}</Alert>}
      <button className="btn-primary w-full justify-center" onClick={make} disabled={!data.premium && left === 0}>Check our compatibility ❤️</button>
      {allowance && <p className="text-center text-sm text-ink-soft">{allowance}</p>}
      {!data.premium && left === 0 && <Link href="/plans" className="btn-ghost w-full justify-center">See Premium</Link>}
    </div>
  );

  const c = r.content, L = LEVEL[scoreLevel(r.score)];
  const asked = new Set(r.questions.map((x) => x.question));
  return (
    <div className="space-y-4">
      <div className="panel flex flex-col items-center gap-3 bg-berry-wash p-6 text-center">
        <p className="text-sm font-semibold text-berry">✨ AI-powered · Your match</p>
        <h1 className="text-3xl font-extrabold">{data.title}</h1>
        <CompatRing score={r.score} size={140} />
        <span className={`rounded-pill px-4 py-1 text-sm font-semibold ${L.bg} ${L.text}`}>{c.band}</span>
        <p className="text-sm text-ink-soft">{data.disclaimer}</p>
      </div>

      <Section emoji="📊" title="Compatibility breakdown">
        {c.bars.map((b) => (
          <div key={b.key} aria-label={`${b.label}, ${b.value} percent, ${LEVEL[b.level].label}`}>
            <div className="flex justify-between text-sm"><span>{b.label}</span><span className={`font-semibold ${LEVEL[b.level].text}`}>{b.value}%</span></div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-mist"><div className={`h-2 rounded-full ${LEVEL[b.level].bar}`} style={{ width: `${b.value}%` }} /></div>
          </div>
        ))}
        <div className="flex flex-wrap gap-4 pt-1 text-xs text-ink-soft">
          {(["good", "discuss", "different"] as const).map((l) => <span key={l} className="flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-full ${LEVEL[l].bar}`} />{LEVEL[l].label}</span>)}
        </div>
      </Section>
      <Section emoji="❤️" title={`Why ${data.firstName} could be right for you`}><ul className="space-y-1">{c.why.map((x) => <li key={x} className="flex gap-2"><span className="text-sage" aria-hidden>✓</span>{x}</li>)}</ul></Section>
      <Section emoji="💚" title="Things you have in common"><ul className="list-disc space-y-1 pl-5">{c.common.map((x) => <li key={x}>{x}</li>)}</ul></Section>
      {c.clarify.length > 0 && (
        <Section emoji="⚠️" title="Areas to clarify">
          {c.clarify.map((x) => <div key={x.text} className={`rounded-xl p-3 ${LEVEL[x.level].bg}`}><p className={`text-xs font-semibold ${LEVEL[x.level].text}`}>{LEVEL[x.level].label}</p><p>{x.text}</p></div>)}
        </Section>
      )}
      <Section emoji="💬" title="Communication"><p>{c.communication}</p></Section>
      <Section emoji="💍" title="Long-term potential"><p>{c.longTerm}</p></Section>
      <Section emoji="🤔" title={`Questions to ask ${data.firstName}`}><ul className="list-disc space-y-1 pl-5">{c.questions.map((x) => <li key={x}>{x}</li>)}</ul></Section>
      <Section emoji="⭐" title="Our recommendation"><p>{c.recommendation}</p></Section>

      <Section emoji="🗨️" title="Ask a follow-up question">
        {r.questions.map((x) => (
          <div key={x.id} className="space-y-2">
            <p className="ml-auto w-fit max-w-[88%] rounded-2xl bg-berry px-3 py-2 text-white">{x.question}</p>
            <p className="w-fit max-w-[92%] rounded-2xl bg-paper px-3 py-2">{x.answer}</p>
          </div>
        ))}
        {busy === "ask" && <p className="text-ink-soft" aria-live="polite">Thinking…</p>}
        <div className="flex flex-wrap gap-2">
          {data.suggested.filter((x) => !asked.has(x.text)).map((x) => (
            <button key={x.key} disabled={!!busy} className="chip border border-berry text-berry" onClick={() => ask({ preset: x.key })}>{x.text}</button>
          ))}
        </div>
        {data.aiWritten && (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length > 1) ask({ question: q.trim() }); }}>
            <input className="input flex-1" maxLength={300} placeholder="Ask your own question" aria-label="Your question" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn-primary" disabled={q.trim().length < 2 || !!busy}>Ask</button>
          </form>
        )}
        {!data.premium && allowance && <p className="text-xs text-ink-soft">{allowance}</p>}
      </Section>

      {err && <Alert tone="error">{err}</Alert>}
      <p className="text-center text-xs text-ink-faint">{r.source === "AI" ? "Written by AI" : "Written from your answers"} · {new Date(r.createdAt).toLocaleDateString()} · Only you can see this report.</p>
      <div className="flex gap-3">
        <button className="btn-ghost flex-1 justify-center" disabled={!!busy || (!data.premium && left === 0)} onClick={make}>Refresh report</button>
        <button className="btn-ghost flex-1 justify-center text-rose" disabled={!!busy} onClick={remove}>Delete report</button>
      </div>
    </div>
  );
}
