import type { ReactNode } from "react";
import { CONTACT_EMAIL, Page, muted } from "../ui";
import { CopyField, CopyPrompt } from "./CopyPrompt";

export const metadata = {
  title: "Kom igång – Healthagent",
  description: "Steg för steg: installera Healthagent, synka Apple Hälsa och koppla till Claude.",
};

const BASE = process.env.PUBLIC_BASE_URL ?? "https://healthagent-oskar-ostlinds-projects.vercel.app";
const TESTFLIGHT = process.env.NEXT_PUBLIC_TESTFLIGHT_URL;

const card = { background: "#121821", border: "1px solid #223041", borderRadius: 18, padding: "20px 20px 8px", margin: "16px 0" } as const;

function Step({ n, title, time, children }: { n: number; title: string; time: string; children: ReactNode }) {
  return (
    <section style={card} id={`steg-${n}`}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <span
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            background: "#ff5c6c",
            color: "#0b0f14",
            display: "grid",
            placeItems: "center",
            fontWeight: 700,
            flex: "none",
          }}
        >
          {n}
        </span>
        <h2 style={{ fontSize: 20, margin: 0, flex: 1 }}>{title}</h2>
        <span style={{ ...muted, fontSize: 13 }}>{time}</span>
      </div>
      <div style={muted}>{children}</div>
    </section>
  );
}

const PROMPTS = [
  "Hur har min sömn varit den här veckan jämfört med förra?",
  "Visa min löpvolym per vecka de senaste tre månaderna.",
  "Hur har vilopuls och HRV utvecklats sedan i somras?",
  "Sammanfatta gårdagen: steg, aktivitet, träning och sömn.",
  "Vilka dagar sov jag sämst i oktober, och tränade jag hårt dagen innan?",
  "Hur har mitt VO2max förändrats i år?",
];

export default function Guide() {
  return (
    <Page>
      <h1 style={{ fontSize: 32, lineHeight: 1.2, margin: "0 0 8px" }}>Kom igång med Healthagent</h1>
      <p style={muted}>
        Fem steg, ungefär tio minuter. Du behöver en iPhone (iOS 17 eller senare) och ett Claude-konto. Apple Watch rekommenderas
        för puls, HRV och sömn.
      </p>

      <Step n={1} title="Installera appen via TestFlight" time="2 min">
        <ol>
          <li>
            Installera <a href="https://apps.apple.com/app/testflight/id899247664" style={{ color: "#e6edf3" }}>TestFlight</a> från
            App Store (Apples app för betaversioner).
          </li>
          <li>
            {TESTFLIGHT ? (
              <>
                Öppna inbjudningslänken på din iPhone:{" "}
                <a href={TESTFLIGHT} style={{ color: "#e6edf3", fontWeight: 600 }}>
                  Installera Healthagent
                </a>
              </>
            ) : (
              <>Öppna inbjudningslänken du fått från Oskar på din iPhone.</>
            )}
          </li>
          <li>Tryck <strong>Acceptera</strong> och sedan <strong>Installera</strong>.</li>
        </ol>
      </Step>

      <Step n={2} title="Godkänn och logga in med Apple" time="1 min">
        <ol>
          <li>Öppna Healthagent och läs igenom vad som händer med din data.</li>
          <li>Kryssa i rutan för samtycke och tryck <strong>Logga in med Apple</strong>.</li>
          <li>Du kan välja "Dölj min e-post" – det fungerar lika bra.</li>
        </ol>
        <p>Inget lösenord, inget konto att skapa. Ditt Apple-ID är ditt konto.</p>
      </Step>

      <Step n={3} title="Ge åtkomst till Hälsa" time="2–3 min">
        <ol>
          <li>Tryck <strong>Ge åtkomst till Hälsa</strong>.</li>
          <li>
            Välj <strong>Slå på alla</strong> och sedan <strong>Tillåt</strong>. Ju fler kategorier, desto bättre svar i Claude.
          </li>
          <li>Appen hämtar nu ett års historik. Låt den vara öppen tills det står "Klart" (oftast under en minut).</li>
        </ol>
        <p>Därefter synkar appen själv när du öppnar den och i bakgrunden ungefär en gång i timmen.</p>
      </Step>

      <Step n={4} title="Lägg till connectorn i Claude" time="2 min">
        <p>Görs i Claude på webben (claude.ai) eller i Claude-appen på datorn. Mobilappen använder sedan samma koppling.</p>
        <ol>
          <li>
            Gå till <strong>Customize → Connectors</strong> och tryck <strong>+ Add</strong> → <strong>Add custom connector</strong>.
          </li>
          <li>
            Namn: <strong>Healthagent</strong>. URL:
            <div style={{ margin: "8px 0 4px" }}>
              <CopyField value={`${BASE}/api/mcp`} />
            </div>
          </li>
          <li>
            Låt inloggningsvalet vara som Claude föreslår och tryck <strong>Add</strong>.
          </li>
          <li>
            Tryck <strong>Connect</strong>. En sida från Healthagent visar vad Claude får läsa – tryck <strong>Logga in med Apple</strong>{" "}
            med <em>samma Apple-ID</em> som i appen.
          </li>
        </ol>
        <p>
          Claude Free kan ha en egen connector, betalplanerna fler. På Team/Enterprise behöver en administratör lägga till
          connectorn först.
        </p>
      </Step>

      <Step n={5} title="Fråga Claude" time="direkt">
        <p>
          Starta en ny chatt. Kontrollera under <strong>+ → Connectors</strong> att Healthagent är påslaget, och fråga sedan. Tryck för
          att kopiera:
        </p>
        <div style={{ display: "grid", gap: 8, margin: "8px 0 16px" }}>
          {PROMPTS.map((p) => (
            <CopyPrompt key={p} text={p} />
          ))}
        </div>
      </Step>

      <h2 style={{ fontSize: 22, marginTop: 40 }}>Om något inte fungerar</h2>
      <div style={muted}>
        <p>
          <strong>Claude säger att det inte finns någon data.</strong> Öppna appen och kontrollera "Senast synkad" och "På servern".
          Logga in i connectorn med samma Apple-ID som i appen (koppla från och anslut igen annars).
        </p>
        <p>
          <strong>Puls, sömn eller träning saknas.</strong> iPhone → Inställningar → Hälsa → Dataåtkomst och enheter → Healthagent →
          Slå på alla. Tryck sedan "Synka historik" i appen.
        </p>
        <p>
          <strong>Ingen synk i bakgrunden.</strong> iOS bestämmer när bakgrundssynk körs och läser inte Hälsa när telefonen är låst.
          Öppna appen en gång om dagen så är datan alltid färsk.
        </p>
        <p>
          <strong>"Add custom connector" saknas.</strong> Uppdatera Claude-appen, eller gör det på claude.ai. På jobbkonton (Team) måste
          en administratör tillåta det.
        </p>
        <p>
          <strong>Sluta dela.</strong> Ta bort connectorn i Claude. Vill du radera allt: Healthagent → Konto → Radera konto och all
          data.
        </p>
        <p>
          Hjälp: <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: "#e6edf3" }}>{CONTACT_EMAIL}</a> ·{" "}
          <a href="/integritet" style={{ color: "#e6edf3" }}>Integritetspolicy</a>
        </p>
      </div>
    </Page>
  );
}
