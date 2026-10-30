import { Page, muted } from "./ui";

export default function Home() {
  return (
    <Page>
      <h1 style={{ fontSize: 34, lineHeight: 1.2, margin: "0 0 12px" }}>Din hälsodata, direkt i Claude.</h1>
      <p style={muted}>
        Healthagent är en brygga mellan Apple Hälsa på din iPhone och Claude. Appen synkar dina dagliga mått, träningspass och
        sömn till ditt eget konto, och Claude kan sedan svara på frågor som "hur har min vilopuls utvecklats?" eller "jämför mina
        löppass i oktober med september" – utan export, filer eller kopiering.
      </p>
      <h2 style={{ fontSize: 20, marginTop: 32 }}>Så funkar det</h2>
      <ol style={muted}>
        <li>Installera Healthagent (TestFlight) och logga in med Apple.</li>
        <li>Ge appen läsbehörighet till Hälsa. Den hämtar ett års historik och synkar sedan automatiskt.</li>
        <li>I Claude: Inställningar → Connectors → Lägg till anpassad connector med adressen som visas i appen, och logga in med samma Apple-ID.</li>
      </ol>
      <p style={muted}>
        Läs mer i <a href="/support" style={{ color: "#e6edf3" }}>support</a> och <a href="/integritet" style={{ color: "#e6edf3" }}>integritetspolicyn</a>.
      </p>
    </Page>
  );
}
