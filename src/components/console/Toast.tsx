"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/Icon";
import type { Flash } from "@/lib/flash";

const TOAST_MS = 5000;

/** Shows ?toast=Message (success) or ?error=Message, then clears it from the URL; also a one-off `flash` left by an action. */
export default function Toast({ flash }: { flash?: Flash | null }) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const toast = sp.get("toast");
  const error = sp.get("error");
  const [msg, setMsg] = useState<{ text: string; kind: "ok" | "error" } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const armHide = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setMsg(null), TOAST_MS);
  };

  useEffect(() => () => { if (hideTimer.current) clearTimeout(hideTimer.current); }, []);

  useEffect(() => {
    if (!toast && !error) return;
    setMsg({ text: toast ?? error ?? "", kind: toast ? "ok" : "error" });
    armHide();
    const next = new URLSearchParams(sp.toString());
    next.delete("toast"); next.delete("error");
    router.replace(`${pathname}${next.toString() ? `?${next}` : ""}`, { scroll: false });
    // Clearing the query must not cancel the 5s hide: that used to leave the toast on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, error]);

  // A flash arrives with the refresh after a switch or reorder action. Show it once, then drop the cookie.
  useEffect(() => {
    if (!flash) return;
    document.cookie = "mn_flash=; Max-Age=0; path=/";
    setMsg({ text: flash.text, kind: flash.kind });
    armHide();
  }, [flash?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!msg) return null;
  return (
    <div role="status" className={`fixed left-1/2 top-4 z-[80] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-brand border bg-white px-4 py-3 text-sm shadow-lg ${msg.kind === "ok" ? "border-accent text-ink" : "border-red-600 text-red-700"}`}>
      <Icon name={msg.kind === "ok" ? "check" : "info"} size={16} className={msg.kind === "ok" ? "text-accent" : "text-red-600"} />
      {msg.text}
      <button type="button" onClick={() => { if (hideTimer.current) clearTimeout(hideTimer.current); setMsg(null); }} aria-label="Dismiss" className="-my-1 -mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-line hover:text-ink">
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}
