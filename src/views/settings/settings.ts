import { html, render } from "lit-html";
import { settingsHeader, navRow } from "./ui";
import { isRemote } from "../../shared/transport";
import "./settings.css";

interface LegacyGlobals {
  navigateTo(name: string): Promise<void>;
}

function g(): LegacyGlobals {
  return window as unknown as LegacyGlobals;
}

export async function renderSettingsView(
  root: HTMLElement,
): Promise<() => void> {
  render(template(), root);
  return () => { /* nothing to tear down */ };
}

function template() {
  const nav = (name: string) => void g().navigateTo(name);
  // Usage meter, Claude's browser and Data & storage gate every control behind
  // !isRemote(), so on the phone their rows would open an empty page. Shortcuts
  // are keyboard bindings, which a phone has no use for. The phone reaches Settings from
  // Jarvis's ⋮ sheet and has no bottom bar here, so its header is a way back to Jarvis.
  const desktop = !isRemote();
  return html`
    <div class="view view-settings">
      ${settingsHeader("Settings", desktop ? { burger: true } : { backTo: "sessions" })}
      <div class="view-body">

        <div class="kit-section">
          <div class="kit-section-title">Look &amp; sound</div>
          ${navRow("Appearance", "ph-paint-brush", () => nav("settings-appearance"))}
          ${desktop ? navRow("Usage meter", "ph-gauge", () => nav("settings-usage-meter")) : ""}
          ${navRow("Notifications", "ph-bell", () => nav("settings-notifications"))}
          ${navRow("Voice & dictation", "ph-microphone", () => nav("settings-voice"))}
          ${desktop ? navRow("Spoken asks", "ph-speaker-high", () => nav("settings-speech")) : ""}
        </div>

        <div class="kit-section">
          <div class="kit-section-title">Chats</div>
          ${navRow("Chats", "ph-chats-circle", () => nav("settings-chat-defaults"))}
          ${navRow("Dashboard", "ph-squares-four", () => nav("settings-dashboard"))}
          ${navRow("Brain", "ph-brain", () => nav("settings-brain"))}
          ${navRow("Feed", "ph-stack", () => nav("settings-feed"))}
          ${desktop ? navRow("Modes", "ph-moon", () => nav("settings-modes")) : ""}
          ${navRow("Permissions", "ph-shield-check", () => nav("settings-permissions"))}
          ${desktop ? navRow("Claude's browser", "ph-browser", () => nav("settings-browser")) : ""}
        </div>

        <div class="kit-section">
          <div class="kit-section-title">Accounts</div>
          ${navRow("Accounts", "ph-user-circle", () => nav("settings-accounts"))}
          ${navRow("Models & effort", "ph-sliders-horizontal", () => nav("settings-models"))}
          ${desktop ? navRow("API keys", "ph-key", () => nav("settings-api-keys")) : ""}
          ${desktop ? navRow("Project groups", "ph-stack-simple", () => nav("settings-project-groups")) : ""}
          ${navRow("Remote access", "ph-device-mobile", () => nav("settings-remote-access"))}
        </div>

        <div class="kit-section">
          <div class="kit-section-title">System</div>
          ${desktop ? navRow("Power & startup", "ph-power", () => nav("settings-power")) : ""}
          ${navRow("Mail deep dives", "ph-envelope-open", () => nav("settings-triage"))}
          ${desktop ? navRow("Shortcuts", "ph-keyboard", () => nav("settings-shortcuts")) : ""}
          ${desktop ? navRow("Data & storage", "ph-database", () => nav("settings-data")) : ""}
          ${navRow("About & updates", "ph-info", () => nav("settings-about"))}
        </div>

      </div>
    </div>
  `;
}
