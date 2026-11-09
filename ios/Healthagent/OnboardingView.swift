import SwiftUI
import AuthenticationServices

/// Första skärmen: förklaring, uttryckligt samtycke (App Store 5.1.2(i), GDPR art. 9) och Sign in with Apple.
struct OnboardingView: View {
    @EnvironmentObject var model: AppModel
    @State private var consent = Demo.screen == "onboarding"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(spacing: 12) {
                    Image(systemName: "waveform.path.ecg")
                        .font(.system(size: 30, weight: .semibold))
                        .foregroundStyle(.pink)
                    Text("Healthagent")
                        .font(.largeTitle.bold())
                }
                .padding(.top, 24)

                Text("Din hälsodata från iPhone och Apple Watch, direkt i Claude och ChatGPT.")
                    .font(.title3)
                    .foregroundStyle(.secondary)

                VStack(alignment: .leading, spacing: 14) {
                    Point(icon: "heart.text.square", title: "Läser från Apple Hälsa",
                          text: "Dagliga sammanställningar av aktivitet, puls, HRV, blodsyre, VO2max m.m., din sömn och dina träningspass med detaljer (puls, tempo och GPS-rutt under passet) – bara de kategorier du godkänner.")
                    Point(icon: "lock.icloud", title: "Lagras på ditt konto i EU",
                          text: "Datan skickas krypterat till Healthagents server (Frankfurt) och kopplas till ditt Apple-ID. Ingen reklam, ingen spårning.")
                    Point(icon: "sparkles", title: "Delas med din AI när du kopplar den",
                          text: "När du kopplar Healthagent i Claude eller ChatGPT kan den läsa datan i dina konversationer. Den skickas då till Anthropic (Claude) respektive OpenAI (ChatGPT).")
                    Point(icon: "trash", title: "Du bestämmer",
                          text: "Koppla från i Claude/ChatGPT eller radera kontot och all data i appen när du vill.")
                }

                Toggle(isOn: $consent) {
                    Text("Jag godkänner att min hälsodata lagras av Healthagent och att Claude (Anthropic) eller ChatGPT (OpenAI) får läsa den när jag själv kopplar Healthagent där.")
                        .font(.subheadline)
                }
                .toggleStyle(CheckboxStyle())

                HStack(spacing: 20) {
                    Link("Integritetspolicy", destination: Config.privacyURL)
                    Link("Så kommer du igång", destination: Config.guideURL)
                }
                .font(.subheadline)

                SignInWithAppleButton(.signIn) { request in
                    request.requestedScopes = [.email]
                } onCompletion: { result in
                    model.handleAppleSignIn(result)
                }
                .signInWithAppleButtonStyle(.white)
                .frame(height: 52)
                .disabled(!consent || model.isWorking)
                .opacity(consent ? 1 : 0.4)

                if model.isWorking { ProgressView().frame(maxWidth: .infinity) }
                if !model.status.isEmpty {
                    Text(model.status).font(.footnote).foregroundStyle(.red)
                }
            }
            .padding(24)
        }
    }
}

private struct Point: View {
    let icon: String
    let title: String
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(.title3)
                .foregroundStyle(.pink)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline)
                Text(text).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }
}

private struct CheckboxStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: configuration.isOn ? "checkmark.square.fill" : "square")
                    .font(.title3)
                    .foregroundStyle(configuration.isOn ? .pink : .secondary)
                configuration.label
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.leading)
            }
        }
        .buttonStyle(.plain)
    }
}
