"use client";

import { useState } from "react";

export function CopyPrompt({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      style={{
        display: "flex",
        justifyContent: "space-between",
        gap: 12,
        width: "100%",
        textAlign: "left",
        background: "#121821",
        color: "#e6edf3",
        border: "1px solid #223041",
        borderRadius: 12,
        padding: "12px 14px",
        font: "inherit",
        fontSize: 15,
        cursor: "pointer",
      }}
    >
      <span>{text}</span>
      <span style={{ color: copied ? "#4ade80" : "#9aa7b4", whiteSpace: "nowrap", fontSize: 13 }}>{copied ? "Kopierad" : "Kopiera"}</span>
    </button>
  );
}

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "stretch", flexWrap: "wrap" }}>
      <code
        style={{
          flex: "1 1 260px",
          background: "#0f141b",
          border: "1px solid #223041",
          borderRadius: 10,
          padding: "10px 12px",
          fontSize: 14,
          wordBreak: "break-all",
        }}
      >
        {value}
      </code>
      <button
        onClick={() => navigator.clipboard?.writeText(value).then(() => setCopied(true))}
        style={{ background: "#ff5c6c", color: "#0b0f14", border: 0, borderRadius: 10, padding: "10px 16px", fontWeight: 600, cursor: "pointer" }}
      >
        {copied ? "Kopierad ✓" : "Kopiera"}
      </button>
    </div>
  );
}
