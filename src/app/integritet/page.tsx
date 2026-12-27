import { CONTACT_EMAIL, Page, muted } from "../ui";

export const metadata = { title: "Integritetspolicy – Healthagent" };

const h2 = { fontSize: 19, marginTop: 32 } as const;

export default function Privacy() {
  return (
    <Page>
      <h1 style={{ fontSize: 30, margin: "0 0 4px" }}>Integritetspolicy</h1>
      <p style={muted}>Senast uppdaterad 9 november 2026 (detaljer och GPS-rutter per träningspass)</p>

      <h2 style={h2}>Kort version</h2>
      <ul style={muted}>
        <li>Healthagent läser den hälsodata du själv ger appen tillgång till och lagrar den på ditt konto, i EU.</li>
        <li>Datan används bara för att den AI-assistent du kopplar Healthagent till (Claude eller ChatGPT) ska kunna läsa den.</li>
        <li>Ingen reklam, ingen spårning, ingen försäljning av data, ingen delning utöver det som beskrivs här.</li>
        <li>Du kan radera ditt konto och all data när som helst direkt i appen.</li>
      </ul>

      <h2 style={h2}>Personuppgiftsansvarig</h2>
      <p style={muted}>
        Healthagent tillhandahålls av Oskar Östlind, Sverige. Kontakt: <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: "#e6edf3" }}>{CONTACT_EMAIL}</a>.
      </p>

      <h2 style={h2}>Vilken data vi behandlar</h2>
      <ul style={muted}>
        <li>
          <strong>Konto:</strong> en anonym identifierare från Sign in with Apple, och din e-postadress (eller Apples
          vidarebefordringsadress) om du väljer att dela den.
        </li>
        <li>
          <strong>Hälsodata från Apple Hälsa</strong>, endast de kategorier du godkänner: dagliga sammanställningar (t.ex. steg,
          distans, aktiva kalorier, träningsminuter, puls, vilopuls, hjärtfrekvensvariabilitet, blodsyre, andningsfrekvens, VO2max,
          vikt, löpdynamik), träningspass (typ, tid, längd, distans, kalorier, puls, höjdmeter, effekt, fart) och sömn per natt
          (sovtid och sömnstadier).
        </li>
        <li>
          <strong>Detaljer per träningspass</strong> (löpning, promenad, vandring, cykel och skidor): mätpunkter under passet för
          puls, distans, steg, fart, effekt och löpdynamik, passets händelser (pauser, varv, intervaller) och – om du godkänner
          rutter i Apple Hälsa – passets GPS-rutt (tid, position, höjd, fart och noggrannhet). Detaljerna används för att räkna fram
          km-tider, pulszoner och bästa tider. När en AI-assistent läser rutten klipps positionerna bort de första och sista 300
          meterna av varje pass, så att start- och målpunkt (ofta din bostad) inte lämnas ut.
        </li>
        <li>
          <strong>Teknisk data:</strong> tidpunkt för synkningar, iOS-version och appversion.
        </li>
      </ul>
      <p style={muted}>
        Vi hämtar ingen plats utanför dina träningspass, inga journaler och ingen annan data utöver ovan. Vill du inte dela
        GPS-rutter kan du stänga av &quot;Träningsrutter&quot; för Healthagent i Hälsa-appen (Delning → Appar). Healthagent skriver
        bara till Apple Hälsa när du själv slår ihop träningspass i appen: då sparas det ihopslagna passet (tid, distans,
        energi, puls och ev. rutt) som ett nytt pass. Det tas bort ur Hälsa om du delar upp passet igen.
      </p>

      <h2 style={h2}>Varför och med vilken rättslig grund</h2>
      <p style={muted}>
        Datan behandlas för att tillhandahålla tjänsten: lagra dina sammanställningar och göra dem läsbara för den AI-assistent
        (Claude eller ChatGPT) som du själv kopplar Healthagent till. Eftersom hälsodata är en särskild kategori av personuppgifter behandlas den
        med ditt uttryckliga samtycke (GDPR artikel 9.2 a), som du lämnar i appen innan något skickas och när du kopplar
        Healthagent i Claude eller ChatGPT. Du återkallar samtycket genom att koppla från i AI-tjänsten och/eller radera ditt konto i
        appen.
      </p>

      <h2 style={h2}>Vem som får tillgång till datan</h2>
      <ul style={muted}>
        <li>
          <strong>Claude (Anthropic):</strong> om du kopplar Healthagent i Claude skickas den efterfrågade datan till Anthropic när
          Claude använder Healthagents verktyg i dina konversationer. Anthropics villkor och integritetspolicy gäller för hur
          Anthropic hanterar den.
        </li>
        <li>
          <strong>ChatGPT (OpenAI):</strong> om du kopplar Healthagent i ChatGPT skickas den efterfrågade datan till OpenAI när
          ChatGPT använder Healthagents verktyg i dina konversationer. OpenAIs villkor och integritetspolicy gäller för hur OpenAI
          hanterar den.
        </li>
        <li>
          <strong>Underbiträden för drift:</strong> Vercel (hosting, körs i Frankfurt) och Neon (databas, Frankfurt). Data lagras
          inom EU. Leverantörerna är bundna av personuppgiftsbiträdesavtal och, där det krävs, EU:s standardavtalsklausuler.
        </li>
      </ul>
      <p style={muted}>
        Data från Apple Hälsa används aldrig för reklam, marknadsföring, profilering eller datautvinning och säljs eller delas
        aldrig med någon annan.
      </p>

      <h2 style={h2}>Hur länge datan sparas</h2>
      <p style={muted}>
        Tills du raderar ditt konto. Väljer du "Radera konto och all data" i appen tas kontot, all hälsodata och alla kopplingar
        bort omedelbart. Kopior i leverantörernas säkerhetskopior kan finnas kvar en kortare tid innan de skrivs över.
      </p>

      <h2 style={h2}>Säkerhet</h2>
      <p style={muted}>
        All trafik är krypterad (TLS). Inloggning sker med Apple – inga lösenord. Åtkomsttoken lagras endast som hashvärden och
        varje användare kommer bara åt sin egen data.
      </p>

      <h2 style={h2}>Dina rättigheter</h2>
      <p style={muted}>
        Du har rätt att få tillgång till, rätta, flytta och radera dina uppgifter, och att återkalla ditt samtycke. Kontakta oss på
        adressen ovan. Du kan också klaga hos Integritetsskyddsmyndigheten (IMY).
      </p>

      <h2 style={h2}>Inte medicinsk rådgivning</h2>
      <p style={muted}>Healthagent, Claude och ChatGPT ger inga medicinska råd. Kontakta vården vid frågor om din hälsa.</p>
    </Page>
  );
}
