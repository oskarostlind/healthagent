export const metadata = { title: "Healthagent", robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#0b0f14", color: "#e6edf3", margin: 0 }}>{children}</body>
    </html>
  );
}
