import { CONTACT_EMAIL, Page, muted } from "../ui";

export const metadata = { title: "Support – Healthagent" };

const h2 = { fontSize: 19, marginTop: 32 } as const;

export default function Support() {
  return (
    <Page>
      <h1 style={{ fontSize: 30, margin: "0 0 12px" }}>Support</h1>

      <p style={muted}>
        Ny användare? Följ <a href="/kom-igang" style={{ color: "#e6edf3" }}>guiden Kom igång</a> steg för steg.
      </p>
      <h2 style={h2}>Kom igång</h2>
      <ol style={muted}>
        <li>Öppna Healthagent, läs igenom och godkänn hur datan används, och logga in med Apple.</li>
        <li>Tryck "Ge åtkomst till Hälsa" och välj de kategorier du vill dela ("Slå på alla" ger bäst svar).</li>
        <li>Appen hämtar ett års historik. Därefter synkar den när du öppnar den och i bakgrunden ungefär en gång i timmen.</li>
      </ol>

      <h2 style={h2}>Koppla till Claude eller ChatGPT</h2>
      <p style={muted}>Steg för båda finns i <a href="/kom-igang#steg-4" style={{ color: "#e6edf3" }}>guiden</a>. Kort för Claude:</p>
      <ol style={muted}>
        <li>I Claude (webb eller datorappen): Customize → Connectors → + Add → Add custom connector.</li>
        <li>Namn: Healthagent. URL: adressen som visas i appen under "Koppla till Claude".</li>
        <li>Tryck "Connect" och logga in med samma Apple-ID som i appen.</li>
        <li>Fråga t.ex. "hur har min sömn varit den här veckan?" eller "visa min löpvolym per vecka i höstas".</li>
      </ol>

      <h2 style={h2}>Vanliga frågor</h2>
      <p style={muted}>
        <strong>Claude/ChatGPT ser ingen data.</strong> Kontrollera i appen att senaste synk lyckats och att du loggade in med
        samma Apple-ID i kopplingen som i appen.
      </p>
      <p style={muted}>
        <strong>Vissa mått saknas.</strong> Öppna Inställningar → Hälsa → Dataåtkomst och enheter → Healthagent och slå på fler
        kategorier, synka sedan historik igen i appen.
      </p>
      <p style={muted}>
        <strong>Koppla från eller radera.</strong> Ta bort kopplingen i Claude eller ChatGPT för att stoppa åtkomsten. Radera konto och all data
        under Konto i appen.
      </p>

      <h2 style={h2}>Kontakt</h2>
      <p style={muted}>
        <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: "#e6edf3" }}>{CONTACT_EMAIL}</a>
      </p>
    </Page>
  );
}
