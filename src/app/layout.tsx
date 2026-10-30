export const metadata = {
  title: "Healthagent – Apple Hälsa till Claude och ChatGPT",
  description: "Koppla din hälso- och träningsdata från iPhone och Apple Watch till Claude och ChatGPT.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif", background: "#0b0f14", color: "#e6edf3", margin: 0 }}>
        {children}
      </body>
    </html>
  );
}
