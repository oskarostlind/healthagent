import { Page, muted } from "./ui";

export default function Home() {
  return (
    <Page>
      <h1 style={{ fontSize: 34, lineHeight: 1.2, margin: "0 0 12px" }}>Din hälsodata, direkt i Claude och ChatGPT.</h1>
      <p style={muted}>
        Healthagent är en brygga mellan Apple Hälsa på din iPhone och din AI-assistent. Appen synkar dina dagliga mått, träningspass
        och sömn till ditt eget konto, och Claude eller ChatGPT kan sedan svara på frågor som "hur har min vilopuls utvecklats?" eller "jämför mina
        löppass i oktober med september" – utan export, filer eller kopiering.
      </p>
      <p style={{ margin: "24px 0" }}>
        <a href="/kom-igang" style={{ background: "#ff5c6c", color: "#0b0f14", padding: "12px 20px", borderRadius: 12, fontWeight: 700, textDecoration: "none" }}>
          Kom igång – steg för steg
        </a>
      </p>
      <h2 style={{ fontSize: 20, marginTop: 32 }}>Så funkar det</h2>
      <ol style={muted}>
        <li>Installera Healthagent (TestFlight) och logga in med Apple.</li>
        <li>Ge appen läsbehörighet till Hälsa. Den hämtar ett års historik och synkar sedan automatiskt.</li>
        <li>Lägg till Healthagent i Claude (Customize → Connectors) eller ChatGPT (Developer mode → lägg till MCP-server) med adressen som visas i appen, och logga in med samma Apple-ID.</li>
      </ol>
      <p style={muted}>
        Läs mer i <a href="/support" style={{ color: "#e6edf3" }}>support</a> och <a href="/integritet" style={{ color: "#e6edf3" }}>integritetspolicyn</a>.
      </p>
    </Page>
  );
}
