import type { ReactNode } from "react";

export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "info@oskarostlind.se";

export function Page({ children }: { children: ReactNode }) {
  return (
    <main style={{ maxWidth: 680, margin: "0 auto", padding: "48px 16px 80px", lineHeight: 1.65 }}>
      <nav style={{ display: "flex", gap: 16, fontSize: 14, marginBottom: 32, flexWrap: "wrap" }}>
        <a href="/" style={{ color: "#e6edf3", fontWeight: 600, textDecoration: "none" }}>Healthagent</a>
        <a href="/kom-igang" style={{ color: "#9aa7b4" }}>Kom igång</a>
        <a href="/support" style={{ color: "#9aa7b4" }}>Support</a>
        <a href="/integritet" style={{ color: "#9aa7b4" }}>Integritet</a>
      </nav>
      {children}
    </main>
  );
}

export const muted = { color: "#9aa7b4" } as const;
