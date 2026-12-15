import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, Animated, Easing, Platform, Pressable, TextInput, View } from "react-native";
import { CompatArc } from "./Arc";
import { Button } from "./Button";
import { T } from "./Text";
import { ErrorState, Skeleton } from "./ui";
import { api } from "@/lib/api";
import type { AiLevel, AiReport, AiReportState } from "@/lib/types";
import { useTheme } from "@/theme/ThemeProvider";

/** Green / yellow / red for "compatible", "talk about it", "big difference". Yellow isn't in the theme, so it's fixed here. */
function useLevel() {
  const { c, dark } = useTheme();
  return (l: AiLevel) => l === "good" ? { fg: c.trust, bg: c.trustWash, label: "Compatible" }
    : l === "discuss" ? { fg: dark ? "#F2C14E" : "#9A6700", bg: dark ? "#3A2E10" : "#FFF3D6", label: "Worth discussing" }
    : { fg: c.alert, bg: c.alertWash, label: "Big difference" };
}

/** A soft beating heart while the report is written. */
function Beat() {
  const s = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(s, { toValue: 1.18, duration: 380, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== "web" }),
      Animated.timing(s, { toValue: 1, duration: 520, easing: Easing.in(Easing.quad), useNativeDriver: Platform.OS !== "web" }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [s]);
  return <Animated.Text accessibilityElementsHidden style={{ fontSize: 48, transform: [{ scale: s }] }}>❤️</Animated.Text>;
}

function Block({ emoji, title, children }: { emoji: string; title: string; children: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ backgroundColor: c.surface, borderRadius: 22, padding: 18, gap: 10, borderWidth: 1, borderColor: c.line }}>
      <T v="headline">{emoji}  {title}</T>
      {children}
    </View>
  );
}

const Line = ({ children, mark = "•", color }: { children: React.ReactNode; mark?: string; color?: string }) => (
  <View style={{ flexDirection: "row", gap: 8 }}><T style={color ? { color } : undefined}>{mark}</T><T style={{ flex: 1 }}>{children}</T></View>
);

export function AiCompatSection({ id, firstName }: { id: string; firstName: string }) {
  const { c } = useTheme();
  const level = useLevel();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["ai-compat", id], queryFn: () => api<AiReportState>(`/api/compatibility/${id}/report`) });
  const [busy, setBusy] = useState<"make" | "ask" | "delete" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState("");

  const setReport = (report: AiReport | null, remainingToday?: number | null) =>
    qc.setQueryData<AiReportState>(["ai-compat", id], (old) => old && { ...old, report, ...(remainingToday !== undefined ? { remainingToday } : {}) });

  const make = async () => {
    setBusy("make"); setErr(null);
    try { const r = await api<{ report: AiReport; remainingToday: number | null }>(`/api/compatibility/${id}/report`, { method: "POST" }); setReport(r.report, r.remainingToday); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const ask = async (body: { preset?: string; question?: string }) => {
    setBusy("ask"); setErr(null);
    try { const r = await api<{ report: AiReport; remainingToday: number | null }>(`/api/compatibility/${id}/ask`, { body }); setReport(r.report, r.remainingToday); setText(""); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const remove = () => {
    const go = async () => {
      setBusy("delete");
      try { await api(`/api/compatibility/${id}/report`, { method: "DELETE" }); setReport(null); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
    };
    if (Platform.OS === "web") { if (globalThis.confirm?.("Delete this report? This can't be undone.")) go(); return; }
    Alert.alert("Delete this report?", "It will be removed for good, with your questions.", [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: go }]);
  };

  if (q.isLoading) return <Skeleton h={180} r={24} />;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const s = q.data!;
  if (!s.available && !s.report) return null;
  const r = s.report;
  const left = s.remainingToday;
  const allowance = s.premium ? "Unlimited with your plan" : left === null ? "" : `${left} free check${left === 1 ? "" : "s"} left today`;

  if (busy === "make") return (
    <View accessibilityLiveRegion="polite" style={{ alignItems: "center", gap: 12, paddingVertical: 32, backgroundColor: c.brandWash, borderRadius: 24 }}>
      <Beat />
      <T v="headline" center>Looking at both profiles…</T>
      <T v="caption" tone="muted" center>This takes a few seconds.</T>
    </View>
  );

  if (!r) return (
    <View style={{ backgroundColor: c.brandWash, borderRadius: 24, padding: 20, gap: 12 }}>
      <T v="caption" tone="brand">✨ AI-powered</T>
      <T v="title">{s.title}</T>
      <T tone="muted">A private report on what you share with {firstName}, where you differ, and what to ask before you go further. Only you can see it.</T>
      {err && <T tone="alert" accessibilityLiveRegion="polite">{err}</T>}
      <Button title="Check our compatibility ❤️" size="lg" full onPress={make} disabled={!s.available || (left !== null && left <= 0 && !s.premium)} />
      {!!allowance && <T v="caption" tone="muted" center>{allowance}{!s.premium ? " · unlimited with Premium" : ""}</T>}
      {!s.premium && left === 0 && <Button title="See Premium" v="outline" full onPress={() => router.push("/premium")} />}
    </View>
  );

  const ct = r.content;
  const asked = new Set(r.questions.map((x) => x.question));
  return (
    <View style={{ gap: 14 }}>
      <View style={{ backgroundColor: c.brandWash, borderRadius: 24, padding: 20, gap: 14, alignItems: "center" }}>
        <T v="caption" tone="brand">✨ AI-powered · Your match</T>
        <T v="title" center>{s.title}</T>
        <CompatArc score={r.score} size={150} caption="out of 100" />
        <View style={{ backgroundColor: level(ct.bars.length && r.score >= 75 ? "good" : r.score >= 40 ? "discuss" : "different").bg, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 6 }}>
          <T v="callout" style={{ color: level(r.score >= 75 ? "good" : r.score >= 40 ? "discuss" : "different").fg }}>{ct.band}</T>
        </View>
        <T v="caption" tone="muted" center>{s.disclaimer}</T>
      </View>

      <Block emoji="📊" title="Compatibility breakdown">
        {ct.bars.map((b) => {
          const L = level(b.level);
          return (
            <View key={b.key} style={{ gap: 6 }} accessible accessibilityLabel={`${b.label}, ${b.value} percent, ${L.label}`}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <T v="callout">{b.label}</T><T v="callout" style={{ color: L.fg }}>{b.value}%</T>
              </View>
              <View style={{ height: 8, borderRadius: 4, backgroundColor: c.raised, overflow: "hidden" }}>
                <View style={{ width: `${b.value}%`, height: 8, borderRadius: 4, backgroundColor: L.fg }} />
              </View>
            </View>
          );
        })}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 4 }}>
          {(["good", "discuss", "different"] as const).map((l) => (
            <View key={l} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: level(l).fg }} /><T v="caption" tone="muted">{level(l).label}</T>
            </View>
          ))}
        </View>
      </Block>

      <Block emoji="❤️" title={`Why ${firstName} could be right for you`}>{ct.why.map((x) => <Line key={x} mark="✓" color={c.trust}>{x}</Line>)}</Block>
      <Block emoji="💚" title="Things you have in common">{ct.common.map((x) => <Line key={x}>{x}</Line>)}</Block>
      {ct.clarify.length > 0 && (
        <Block emoji="⚠️" title="Areas to clarify">
          {ct.clarify.map((x) => {
            const L = level(x.level);
            return (
              <View key={x.text} style={{ backgroundColor: L.bg, borderRadius: 14, padding: 12, gap: 2 }}>
                <T v="caption" style={{ color: L.fg }}>{L.label}</T><T>{x.text}</T>
              </View>
            );
          })}
        </Block>
      )}
      <Block emoji="💬" title="Communication"><T>{ct.communication}</T></Block>
      <Block emoji="💍" title="Long-term potential"><T>{ct.longTerm}</T></Block>
      <Block emoji="🤔" title={`Questions to ask ${firstName}`}>{ct.questions.map((x) => <Line key={x} mark="?">{x}</Line>)}</Block>
      <Block emoji="⭐" title="Our recommendation"><T>{ct.recommendation}</T></Block>

      <Block emoji="🗨️" title="Ask a follow-up question">
        {r.questions.map((x) => (
          <View key={x.id} style={{ gap: 6 }}>
            <View style={{ alignSelf: "flex-end", backgroundColor: c.brand, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, maxWidth: "88%" }}><T tone="brandText">{x.question}</T></View>
            <View style={{ alignSelf: "flex-start", backgroundColor: c.raised, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, maxWidth: "92%" }}><T>{x.answer}</T></View>
          </View>
        ))}
        {busy === "ask" && <T tone="muted" accessibilityLiveRegion="polite">Thinking…</T>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {s.suggested.filter((x) => !asked.has(x.text)).map((x) => (
            <Pressable key={x.key} accessibilityRole="button" disabled={!!busy} onPress={() => ask({ preset: x.key })}
              style={{ borderWidth: 1, borderColor: c.brand, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, opacity: busy ? 0.5 : 1 }}>
              <T v="callout" tone="brand">{x.text}</T>
            </Pressable>
          ))}
        </View>
        {s.aiWritten && (
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <TextInput value={text} onChangeText={setText} placeholder="Ask your own question" placeholderTextColor={c.faint} maxLength={300}
              accessibilityLabel="Your question" returnKeyType="send" onSubmitEditing={() => text.trim().length > 1 && ask({ question: text.trim() })}
              style={{ flex: 1, backgroundColor: c.raised, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, color: c.text, fontSize: 16 }} />
            <Button title="Ask" onPress={() => ask({ question: text.trim() })} disabled={text.trim().length < 2 || !!busy} />
          </View>
        )}
        {!s.premium && left !== null && <T v="caption" tone="muted">{allowance}</T>}
      </Block>

      {err && <T tone="alert" accessibilityLiveRegion="polite">{err}</T>}
      <T v="caption" tone="faint" center>{r.source === "AI" ? "Written by AI" : "Written from your answers"} · {new Date(r.createdAt).toLocaleDateString()} · Only you can see this report.</T>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button title="Refresh report" v="outline" style={{ flex: 1 }} disabled={!!busy || !s.available || (!s.premium && left === 0)} onPress={make} />
        <Button title="Delete report" v="ghost" style={{ flex: 1 }} loading={busy === "delete"} disabled={!!busy} onPress={remove} />
      </View>
    </View>
  );
}
