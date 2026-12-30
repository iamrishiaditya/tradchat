"use client";

import { useState } from "react";
import { X, LogOut, CheckCircle2 } from "lucide-react";
import type { UserProfile } from "@/lib/core/types";
import { apiFetch } from "@/lib/platform/api-client";

interface AccountModalProps {
  open: boolean;
  onClose: () => void;
  user: UserProfile | null;
  onUserChange: (u: UserProfile | null) => void;
}

export function AccountModal({ open, onClose, user, onUserChange }: AccountModalProps) {
  const [mode, setMode] = useState<"LOGIN" | "REGISTER">("REGISTER");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [handle, setHandle] = useState("");
  const [country, setCountry] = useState("IN");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    const res = await apiFetch<{ user: UserProfile }>(
      mode === "REGISTER" ? "/api/v1/auth/register" : "/api/v1/auth/login",
      {
        method: "POST",
        body: JSON.stringify(
          mode === "REGISTER" ? { email, password, handle, country } : { email, password }
        ),
      }
    );
    setBusy(false);
    if (!res.ok) {
      setErr(res.error.message);
      return;
    }
    onUserChange(res.data.user);
    setMsg(`Signed in as @${res.data.user.handle}.`);
    setPassword("");
  };

  const logout = async () => {
    await apiFetch("/api/v1/auth/logout", { method: "POST" });
    onUserChange(null);
    setMsg("Signed out.");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Account"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
            {user ? "Your Account" : "Sign in to TradChat"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {err && (
            <div className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>
          )}
          {msg && (
            <div className="mb-3 flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
              <CheckCircle2 className="h-4 w-4" /> {msg}
            </div>
          )}

          {user ? (
            <div className="space-y-4">
              <div>
                <div className="text-base font-semibold text-[var(--ink-primary)]">
                  @{user.handle}
                </div>
                <div className="text-xs text-[var(--ink-muted)]">{user.email}</div>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
                <span className="text-[var(--ink-secondary)]">Virtual cash</span>
                <span className="font-mono-num font-semibold text-emerald-700">
                  ${user.paperBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                </span>
              </div>
              <button
                type="button"
                onClick={logout}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <LogOut className="h-3.5 w-3.5" /> Sign out
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              <div className="grid grid-cols-2 rounded-xl bg-[var(--bg-subtle)] p-1 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setMode("REGISTER")}
                  className={`rounded-lg py-1.5 transition ${mode === "REGISTER" ? "bg-white text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
                >
                  Create account
                </button>
                <button
                  type="button"
                  onClick={() => setMode("LOGIN")}
                  className={`rounded-lg py-1.5 transition ${mode === "LOGIN" ? "bg-white text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
                >
                  Sign in
                </button>
              </div>

              {mode === "REGISTER" && (
                <div className="grid grid-cols-[1fr_84px] gap-2">
                  <input
                    required
                    type="text"
                    placeholder="Username"
                    value={handle}
                    onChange={(e) => setHandle(e.target.value)}
                    className="rounded-xl border border-[var(--border-strong)] px-3 py-2 text-xs outline-none focus:border-blue-500"
                  />
                  <select
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="rounded-xl border border-[var(--border-strong)] px-2 py-2 text-xs outline-none"
                  >
                    <option value="IN">IN</option>
                    <option value="US">US</option>
                    <option value="GB">GB</option>
                    <option value="DE">DE</option>
                    <option value="JP">JP</option>
                    <option value="KR">KR</option>
                    <option value="FR">FR</option>
                  </select>
                </div>
              )}

              <input
                required
                type="email"
                placeholder="Email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-strong)] px-3 py-2 text-xs outline-none focus:border-blue-500"
              />
              <input
                required
                type="password"
                minLength={mode === "REGISTER" ? 8 : 1}
                placeholder={mode === "REGISTER" ? "Password (min 8 chars)" : "Password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-strong)] px-3 py-2 text-xs outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-[var(--accent-blue)] py-2.5 text-xs font-semibold text-white transition hover:bg-[var(--accent-blue-hover)] disabled:opacity-50"
              >
                {busy ? "Please wait..." : mode === "REGISTER" ? "Sign up free" : "Sign in"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
