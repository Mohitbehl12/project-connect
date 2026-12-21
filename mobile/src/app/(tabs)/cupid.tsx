import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View, type ScrollViewInstance } from "react-native";
import { Button } from "@/components/Button";
import { T } from "@/components/Text";
import { ErrorState, Screen, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { useTheme } from "@/theme/ThemeProvider";

type Idea = { text: string; why: string };
type Turn = { id: string; role: "USER" | "ASSISTANT"; text: string; ideas?: Idea[]; matchId?: string; source?: "AI" | "RULES"; createdAt: string };
type Quick = { task: string; label: string; needs?: "match" | "profile" | "text" };
type State = { enabled: boolean; aiWritten: boolean; premium: boolean; remainingToday: number; quick: Quick[]; matches: { id: string; name: string }[]; turns: Turn[] };

/** Cupid ✨ — the AI dating assistant. Suggestions only: the member copies or edits them; nothing is sent for them. */
export default function CupidTab() {
  const { c } = useTheme();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["assistant"], queryFn: () => api<State>("/api/assistant") });
  const [matchId, setMatchId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => { setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50); }, [q.data?.turns.length]);

  const send = async (task: string, body: { text?: string } = {}) => {
    setBusy(true); setErr(null); haptic.tick();
    try {
      const r = await api<{ turns: Turn[]; remainingToday: number }>("/api/assistant", { body: { task, matchId: matchId ?? undefined, ...body } });
      qc.setQueryData<State>(["assistant"], (old) => old && { ...old, turns: [...old.turns, ...r.turns], remainingToday: r.remainingToday });
      if (task === "ask" || task === "respectful") setText("");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const clear = () => {
    const go = async () => { await api("/api/assistant", { method: "DELETE" }).catch(() => {}); qc.setQueryData<State>(["assistant"], (old) => old && { ...old, turns: [] }); };
    if (Platform.OS === "web") { if (globalThis.confirm?.("Clear your conversation with Cupid?")) go(); return; }
    Alert.alert("Clear your conversation?", "Everything you and Cupid said is deleted.", [{ text: "Cancel", style: "cancel" }, { text: "Clear", style: "destructive", onPress: go }]);
  };
  const copy = async (s: string) => { await Clipboard.setStringAsync(s); setCopied(s); haptic.tick(); setTimeout(() => setCopied(null), 1500); };

  if (q.isLoading) return <Screen><Skeleton h={420} r={24} /></Screen>;
  if (q.error) return <Screen><ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /></Screen>;
  const s = q.data!;
  if (!s.enabled) return <Screen><ErrorState message="Cupid is resting right now. Please check back soon." /></Screen>;
  const chosen = s.matches.find((m) => m.id === matchId);

  return (
    <Screen pad={false} ambient="top">
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <T v="display" style={{ fontSize: 34, lineHeight: 40 }}>Cupid ✨</T>
            <T tone="muted">Your dating assistant. It only suggests; you choose what to send.</T>
          </View>
          {s.turns.length > 0 && <Button title="Clear" v="ghost" onPress={clear} />}
        </View>

        <View style={{ gap: 6, paddingBottom: 6 }}>
          <T v="caption" tone="muted" style={{ paddingHorizontal: 20 }}>Tailor ideas to a match</T>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 20 }}>
            {s.matches.length === 0 && <T tone="faint">No matches yet. Profile and first-date help still work.</T>}
            {s.matches.map((m) => (
              <Pressable key={m.id} accessibilityRole="button" accessibilityState={{ selected: m.id === matchId }} onPress={() => setMatchId(m.id === matchId ? null : m.id)}
                style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: m.id === matchId ? c.brand : c.surface, borderWidth: 1, borderColor: m.id === matchId ? c.brand : c.line }}>
                <T v="callout" tone={m.id === matchId ? "brandText" : "text"}>{m.name}</T>
              </Pressable>
            ))}
          </ScrollView>
        </View>

        <ScrollView ref={scroll} contentContainerStyle={{ padding: 20, gap: 14, paddingBottom: 24 }}>
          {s.turns.length === 0 && (
            <View style={{ backgroundColor: c.brandWash, borderRadius: 22, padding: 18, gap: 6 }}>
              <T v="headline">Hi! I'm Cupid 💘</T>
              <T>Ask me how to start a conversation, what to reply, how to improve your profile, or what to ask on a first date. Pick a match above and I'll tailor my ideas to them.</T>
            </View>
          )}
          {s.turns.map((t) => t.role === "USER" ? (
            <View key={t.id} style={{ alignSelf: "flex-end", maxWidth: "86%", backgroundColor: c.brand, borderRadius: 18, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 10 }}>
              <T tone="brandText">{t.text}</T>
            </View>
          ) : (
            <View key={t.id} style={{ alignSelf: "flex-start", maxWidth: "94%", gap: 8 }}>
              <View style={{ backgroundColor: c.surface, borderRadius: 18, borderBottomLeftRadius: 6, padding: 14, borderWidth: 1, borderColor: c.line }}><T>{t.text}</T></View>
              {(t.ideas ?? []).map((i) => (
                <View key={i.text} style={{ backgroundColor: c.raised, borderRadius: 16, padding: 12, gap: 8 }}>
                  <T>{i.text}</T>
                  {!!i.why && <T v="caption" tone="muted">{i.why}</T>}
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Pressable accessibilityRole="button" onPress={() => copy(i.text)} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: c.line }}>
                      <T v="caption">{copied === i.text ? "Copied ✓" : "Copy"}</T>
                    </Pressable>
                    {t.matchId && (
                      <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: "/chat/[id]", params: { id: t.matchId!, draft: i.text } })} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: c.brandWash }}>
                        <T v="caption" tone="brand">Use in chat (edit first)</T>
                      </Pressable>
                    )}
                  </View>
                </View>
              ))}
              {t.source === "AI" && <T v="caption" tone="faint">Written by AI · check before you send</T>}
            </View>
          ))}
          {busy && <T tone="muted" accessibilityLiveRegion="polite">Cupid is thinking…</T>}
          {err && <T tone="alert" accessibilityLiveRegion="polite">{err}</T>}
        </ScrollView>

        <View style={{ paddingHorizontal: 12, paddingBottom: 96, gap: 8 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 8 }}>
            {s.quick.map((qk) => {
              const blocked = (qk.needs === "match" && !chosen) || (qk.needs === "text" && text.trim().length < 2) || busy;
              return (
                <Pressable key={qk.task} accessibilityRole="button" disabled={blocked} onPress={() => send(qk.task, qk.needs === "text" ? { text: text.trim() } : {})}
                  accessibilityHint={qk.needs === "match" && !chosen ? "Choose a match first" : qk.needs === "text" ? "Uses the message you typed below" : undefined}
                  style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: c.brand, opacity: blocked ? 0.4 : 1 }}>
                  <T v="callout" tone="brand">{qk.label}{qk.needs === "match" && chosen ? ` (${chosen.name})` : ""}</T>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <TextInput value={text} onChangeText={setText} placeholder={s.aiWritten ? "Ask Cupid anything about dating" : "Ask Cupid, or type a message to soften"} placeholderTextColor={c.faint}
              accessibilityLabel="Your question for Cupid" maxLength={600} multiline
              style={{ flex: 1, maxHeight: 120, backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.line, paddingHorizontal: 14, paddingVertical: 12, color: c.text, fontSize: 16 }} />
            <Button title="Ask" onPress={() => send("ask", { text: text.trim() })} disabled={text.trim().length < 2 || busy} />
          </View>
          {s.aiWritten && <T v="caption" tone="faint" center>{s.premium ? "Unlimited AI answers with your plan" : `${s.remainingToday} AI answers left today · quick ideas are always free`}</T>}
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
