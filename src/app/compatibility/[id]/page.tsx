"use client";
import { use } from "react";
import { AppShell } from "@/components/AppShell";
import { AiCompatReport } from "@/components/AiCompat";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <AppShell><div className="mx-auto max-w-2xl px-4 py-6 md:px-8"><AiCompatReport id={id} /></div></AppShell>;
}
