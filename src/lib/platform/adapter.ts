/**
 * Cross-platform adapter layer decoupling UI code from Web vs Tauri v2
 * (Windows/macOS/Linux Desktop & Android/iOS Mobile).
 */

export type RuntimePlatform = "WEB" | "TAURI_DESKTOP" | "TAURI_MOBILE";

export function detectPlatform(): RuntimePlatform {
  if (typeof window === "undefined") return "WEB";
  const hasTauri = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
  if (!hasTauri) return "WEB";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("android") || ua.includes("iphone") || ua.includes("ipad")) {
    return "TAURI_MOBILE";
  }
  return "TAURI_DESKTOP";
}

export const platformStorage = {
  get(key: string): string | null {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(`tp:${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(`tp:${key}`, value);
    } catch {
      // Ignore quota / privacy mode errors
    }
  },
};

export async function triggerNativeAlert(title: string, body: string): Promise<void> {
  if (typeof window === "undefined") return;
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body });
  }
}

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  return "";
}
