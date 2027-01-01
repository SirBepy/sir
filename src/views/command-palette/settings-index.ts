// Every Settings page plus the single settings worth jumping straight to.
// Hand-kept because a subview only renders its rows when it is open, so there is
// nothing to scan ahead of time. tests/command-palette-settings-index.test.mjs
// fails when a `label` no longer appears in its page's source, which is how a
// renamed row gets caught instead of silently opening the page and flashing nothing.

/** The Settings root's section headings, in the order it shows them. */
export type SettingsGroup = "Look & sound" | "Chats" | "Accounts" | "System";

export interface SettingsPage {
  route: string;
  /** Heading the page sits under, on the Settings root and in the desktop page's sidebar. */
  group: SettingsGroup;
  title: string;
  icon: string;
  /** Folder under src/views/settings/subviews/ the drift test reads. */
  dir: string;
  /** Hidden on the phone, same split as settings.ts. */
  desktopOnly?: boolean;
  keywords?: string[];
}

export interface SettingEntry {
  route: string;
  /** Text of the row's label, as the page renders it (matched by prefix, case-insensitive). */
  label: string;
  keywords?: string[];
}

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  { route: "settings-appearance", group: "Look & sound", title: "Appearance", icon: "paint-brush", dir: "appearance", keywords: ["theme", "colors", "look"] },
  { route: "settings-usage-meter", group: "Look & sound", title: "Usage meter", icon: "gauge", dir: "usage-meter", desktopOnly: true, keywords: ["overlay", "taskbar", "limits"] },
  { route: "settings-notifications", group: "Look & sound", title: "Notifications", icon: "bell", dir: "notifications", keywords: ["sounds", "alerts"] },
  { route: "settings-voice", group: "Look & sound", title: "Voice & dictation", icon: "microphone", dir: "voice", keywords: ["mic", "speech"] },
  { route: "settings-speech", group: "Look & sound", title: "Spoken asks", icon: "speaker-high", dir: "speech", desktopOnly: true, keywords: ["voice", "read aloud", "tts", "speak", "reads my questions"] },
  { route: "settings-chat-defaults", group: "Chats", title: "Chats", icon: "chats-circle", dir: "chat-defaults", keywords: ["chat defaults", "compaction", "compact", "hide idle", "view", "detail"] },
  { route: "settings-dashboard", group: "Chats", title: "Dashboard", icon: "squares-four", dir: "dashboard", keywords: ["cards", "attachments", "ship", "todos"] },
  // PC only: the phone opens one "Only on the PC" notice.
  { route: "settings-brain", group: "Chats", title: "Brain", icon: "brain", dir: "brain", keywords: ["memory", "vault", "notes", "auto memory"] },
  { route: "settings-feed", group: "Chats", title: "Feed", icon: "stack", dir: "feed", keywords: ["cards", "history", "hide", "release", "pages"] },
  { route: "settings-modes", group: "Chats", title: "Modes", icon: "moon", dir: "modes", desktopOnly: true, keywords: ["sleep", "gaming", "away", "focus", "stamps", "schedule"] },
  { route: "settings-permissions", group: "Chats", title: "Permissions", icon: "shield-check", dir: "permissions", keywords: ["allow", "auto-accept"] },
  { route: "settings-browser", group: "Chats", title: "Claude's browser", icon: "browser", dir: "browser", desktopOnly: true },
  { route: "settings-accounts", group: "Accounts", title: "Accounts", icon: "user-circle", dir: "accounts", keywords: ["claude", "login", "subscription", "api credit", "kimi", "deepseek", "openrouter", "endpoint", "provider", "chatgpt", "codex", "google", "add account"] },
  // On the phone too, read-only there: the daemon refuses its settings writes, so the page disables its controls.
  { route: "settings-models", group: "Accounts", title: "Models & effort", icon: "sliders-horizontal", dir: "models-providers", keywords: ["model", "effort", "routing", "who does what", "payment group", "personal", "client", "fallback", "default model", "default effort", "new chat"] },
  { route: "settings-api-keys", group: "Accounts", title: "API keys", icon: "key", dir: "api-keys", desktopOnly: true, keywords: ["token", "shortcut", "linear", "figma", "trackers"] },
  { route: "settings-project-groups", group: "Accounts", title: "Project groups", icon: "stack-simple", dir: "project-groups", desktopOnly: true, keywords: ["repos", "multi-repo", "defaults", "inherit", "home repo", "zirtue"] },
  { route: "settings-remote-access", group: "Accounts", title: "Remote access", icon: "device-mobile", dir: "remote-access", keywords: ["phone", "pairing", "machines"] },
  { route: "settings-power", group: "System", title: "Power & startup", icon: "power", dir: "power", desktopOnly: true, keywords: ["sleep", "shutdown", "login"] },
  { route: "settings-triage", group: "System", title: "Mail deep dives", icon: "envelope-open", dir: "triage", keywords: ["rodge", "urgent", "mail", "draft"] },
  { route: "settings-shortcuts", group: "System", title: "Shortcuts", icon: "keyboard", dir: "shortcuts", desktopOnly: true, keywords: ["keybindings", "hotkeys"] },
  { route: "settings-data", group: "System", title: "Data & storage", icon: "database", dir: "data", desktopOnly: true, keywords: ["retention", "history"] },
  { route: "settings-about", group: "System", title: "About & updates", icon: "info", dir: "about", keywords: ["version", "update"] },
];

export const SETTING_ENTRIES: readonly SettingEntry[] = [
  { route: "settings-appearance", label: "Animated background" },
  { route: "settings-appearance", label: "Sidebar animations" },
  { route: "settings-appearance", label: "Hide from screen capture", keywords: ["privacy", "screenshot"] },
  { route: "settings-usage-meter", label: "Colour numbers in overlay" },
  { route: "settings-usage-meter", label: "Colour numbers on Dashboard" },
  { route: "settings-notifications", label: "Mute all notifications" },
  { route: "settings-notifications", label: "Mute sounds" },
  { route: "settings-notifications", label: "Notify me when Claude is blocked", keywords: ["idle"] },
  { route: "settings-notifications", label: "Pause sounds during meetings" },
  { route: "settings-notifications", label: "Show chat name in notifications" },
  { route: "settings-notifications", label: "Output device", keywords: ["speaker"] },
  { route: "settings-voice", label: "Voice dictation" },
  { route: "settings-voice", label: "Push-to-talk" },
  { route: "settings-voice", label: "Microphone" },
  { route: "settings-chat-defaults", label: "Chat detail" },
  { route: "settings-chat-defaults", label: "Hide idle chats" },
  { route: "settings-chat-defaults", label: "Quick reply chips" },
  { route: "settings-chat-defaults", label: "Compact main chats automatically", keywords: ["compaction"] },
  { route: "settings-dashboard", label: "Chat-made cards" },
  { route: "settings-brain", label: "Brain replaces Auto Memory" },
  { route: "settings-remote-access", label: "Offload research and test subs", keywords: ["paired machine"] },
  { route: "settings-permissions", label: "Auto-allow permissions by default" },
  { route: "settings-permissions", label: "Chats an agent starts inherit auto-allow" },
  { route: "settings-permissions", label: "Jarvis workers auto-allow" },
  { route: "settings-models", label: "Every job", keywords: ["bulk", "all jobs", "set all"] },
  { route: "settings-models", label: "Models offered in the New chat picker", keywords: ["models list", "haiku", "sonnet", "opus", "picker"] },
  { route: "settings-browser", label: "Let chats use a browser" },
  { route: "settings-browser", label: "Chats start on", keywords: ["my browser"] },
  { route: "settings-browser", label: "Script tool" },
  { route: "settings-browser", label: "Default browser", keywords: ["profile", "my browsers", "brave", "chrome", "edge"] },
  { route: "settings-remote-access", label: "Enable remote access" },
  { route: "settings-remote-access", label: "Lock this app", keywords: ["password", "fingerprint"] },
  { route: "settings-remote-access", label: "Ask for fingerprint" },
  { route: "settings-power", label: "Launch at login", keywords: ["startup", "autostart"] },
  { route: "settings-power", label: "Sleep or shut down once chats are done", keywords: ["when done"] },
];
