// The in-app "What's new" content, one entry per release, newest first.
//
// To add a release: append an entry at the TOP of ENTRIES whose `version`
// equals the version being shipped (the same string the app reports, no "v"),
// drop its pictures in ./img/<version>/ and import them below. A release with
// no entry is simply not announced on the empty screen: the panel auto-opens
// only when the entry's version equals the version the app just updated to
// (views/sessions/whats-new/whats-new-state.ts). How to pick the items and
// capture the pictures: docs/architecture/release-shape.md (What's new section).
//
// Keep it visual: a title of a few words, ONE short caption in plain words,
// and a real screenshot. No release-note prose, no internals. A card is a theme,
// not a commit: group related changes into one card and list them in `details`
// (one plain sentence each), which is what opens when the card is clicked.
//
// A card with a picture is drawn as a preview tile in the top section; a card with
// no picture is a quiet row in the section below, with no placeholder tile. The
// split reads only `image`, so a change nobody can see in the UI (a fix, a
// "not there yet" list) is simply a card without one.

import usageCard from "./img/0.2.192/usage-card.png";
import phoneTabs from "./img/0.2.191/phone-tabs.png";
import phoneSettings from "./img/0.2.191/phone-settings.png";
import subDashboard from "./img/0.2.191/sub-dashboard.png";
import feedPermissionSecret from "./img/0.2.190/feed-permission-secret.png";
import hashProjectPicker from "./img/0.2.190/hash-project-picker.png";
import projectPageCards from "./img/0.2.189/project-page-cards.png";
import previewProjectPicker from "./img/0.2.189/preview-project-picker.png";
import feedAnswerInPlace from "./img/0.2.189/feed-answer-in-place.png";
import ctrlOProjectPicker from "./img/0.2.189/ctrl-o-project-picker.png";
import subBackPill from "./img/0.2.189/sub-back-pill.png";
import phoneVoiceNote from "./img/0.2.189/phone-voice-note.png";
import projectsCardAllProjects from "./img/0.2.188/projects-card-all-projects.png";
import projectPageDashboard from "./img/0.2.188/project-page-dashboard.png";
import phoneFeedProjectIcons from "./img/0.2.188/phone-feed-project-icons.png";
import feedDraftInPlace from "./img/0.2.188/feed-draft-in-place.png";
import finishedProjectNextSteps from "./img/0.2.188/finished-project-next-steps.png";
import newChatNoPlainSwitch from "./img/0.2.188/new-chat-no-plain-switch.png";
import jarvisBoxNoBar from "./img/0.2.188/jarvis-box-no-bar.png";
import projectPage from "./img/0.2.187/project-page.png";
import subsUnderProject from "./img/0.2.187/subs-under-project.png";
import questionCardHead from "./img/0.2.187/question-card-head.png";
import phoneMenuSettings from "./img/0.2.187/phone-menu-settings.png";
import projectsCardMenu from "./img/0.2.186/projects-card-menu.png";
import jarvisFeedProjects from "./img/0.2.186/jarvis-feed-projects.png";
import newChatToJarvis from "./img/0.2.186/new-chat-to-jarvis.png";
import allowRules from "./img/0.2.186/allow-rules.png";
import jarvisHome from "./img/0.2.185/jarvis-home.png";
import needsYouLoading from "./img/0.2.184/needs-you-loading.png";
import settingsPage from "./img/0.2.184/settings-page.png";
import brainDigest from "./img/0.2.183/brain-digest.png";
import chatgptLimits from "./img/0.2.183/chatgpt-limits.png";
import googleCoreChat from "./img/0.2.182/google-core-chat.png";
import everyJobStrip from "./img/0.2.182/every-job-strip.png";
import questionCopySound from "./img/0.2.182/question-copy-sound.png";
import missedQuestionDismiss from "./img/0.2.181/missed-question-dismiss.png";
import jarvisScreen from "./img/0.2.181/jarvis-screen.png";
import modePopup from "./img/0.2.180/mode-popup.png";
import spokenAsksVoices from "./img/0.2.180/spoken-asks-voices.png";
import mailDeepDives from "./img/0.2.179/mail-deep-dives.png";
import optionBadges from "./img/0.2.179/option-badges.png";
import feedKindIcons from "./img/0.2.178/feed-kind-icons.png";
import stopShowingCards from "./img/0.2.178/stop-showing-cards.png";
import limitsTray from "./img/0.2.177/limits-tray.png";
import geminiLimits from "./img/0.2.177/gemini-limits.png";
import googleAccount from "./img/0.2.176/google-account.png";
import draftNoteTabs from "./img/0.2.176/draft-note-tabs.png";
import draftClosed from "./img/0.2.175/draft-closed.png";
import planOneList from "./img/0.2.174/plan-one-list.png";
import sendAfterCheck from "./img/0.2.174/send-after-check.png";
import previewFileMenu from "./img/0.2.174/preview-file-menu.png";
import narrowQuestion from "./img/0.2.174/narrow-question.png";
import feedReplyClose from "./img/0.2.172/feed-reply-close.png";
import historyCalmer from "./img/0.2.172/history-calmer.png";
import dropdownShot from "./img/0.2.172/dropdown.png";
import statusTip from "./img/0.2.172/status-tip.png";
import feedCards from "./img/0.2.171/feed-cards.png";
import feedChart from "./img/0.2.171/feed-chart.png";
import feedMenu from "./img/0.2.171/feed-menu.png";
import feedPinned from "./img/0.2.171/feed-pinned.png";
import feedHistoryFilter from "./img/0.2.171/feed-history-filter.png";
import statusIcon from "./img/0.2.171/status-icon.png";
import chatSheet from "./img/0.2.171/chat-sheet.png";
import phoneNoStrip from "./img/0.2.171/phone-no-strip.png";
import sleepCountdown from "./img/0.2.170/sleep-countdown.png";
import questionTop from "./img/0.2.170/question-top.png";
import chatsByProject from "./img/0.2.170/chats-by-project.png";
import previewAnswer from "./img/0.2.170/preview-answer.png";
import browserProfiles from "./img/0.2.170/browser-profiles.png";
import feedRecap from "./img/0.2.169/feed-recap.png";
import replySlide from "./img/0.2.169/reply-slide.png";
import phoneSheetBar from "./img/0.2.169/phone-sheet-bar.png";
import modelEffort from "./img/0.2.169/model-effort.png";
import plainChat from "./img/0.2.169/plain-chat.png";
import subsByThemselves from "./img/0.2.169/subs-by-themselves.png";
import planWaits from "./img/0.2.169/plan-waits.png";
import phoneQuestion from "./img/0.2.169/phone-question.png";
import putAwayAsks from "./img/0.2.169/put-away-asks.png";
import phonePages from "./img/0.2.168/phone-pages.png";
import feedResolved from "./img/0.2.168/feed-resolved.png";
import turnIntoMain from "./img/0.2.168/turn-into-main.png";
import chatByName from "./img/0.2.168/chat-by-name.png";
import phoneRetry from "./img/0.2.168/phone-retry.png";
import planOpensDone from "./img/0.2.168/plan-opens-done.png";
import draftLearn from "./img/0.2.168/draft-learn.png";
import offloadSwitch from "./img/0.2.168/offload-switch.png";
import planCard from "./img/0.2.167/plan-card.png";
import messageBox from "./img/0.2.167/message-box.png";
import planLineMenu from "./img/0.2.167/plan-line-menu.png";
import copyImage from "./img/0.2.167/copy-image.png";
import feedRail from "./img/0.2.166/feed-rail.png";
import projectGroup from "./img/0.2.166/project-group.png";
import questionPreview from "./img/0.2.166/question-preview.png";
import feedRows from "./img/0.2.165/feed-rows.png";
import feedContext from "./img/0.2.165/feed-context.png";
import feedReply from "./img/0.2.165/feed-reply.png";
import planFold from "./img/0.2.163/plan-fold.png";
import doneMore from "./img/0.2.163/done-more.png";
import ownTabs from "./img/0.2.162/own-and-adopted-tabs.png";
import blockedOnJoe from "./img/0.2.162/blocked-on-joe.png";
import planOneLine from "./img/0.2.162/plan-one-line.png";
import missedQuestion from "./img/0.2.162/missed-question.png";
import cardsFullscreen from "./img/0.2.162/cards-fullscreen.png";
import accountsModels from "./img/0.2.161/accounts-models.png";
import providerUsage from "./img/0.2.161/provider-usage.png";
import whoDoesWhat from "./img/0.2.161/who-does-what.png";
import doneLongTitle from "./img/0.2.161/done-long-title.png";
import phoneFirstOpen from "./img/0.2.160/phone-first-open.png";
import planAlways from "./img/0.2.160/plan-always.png";
import doneOpen from "./img/0.2.160/done-open.png";
import planFeatures from "./img/0.2.159/plan-features.png";
import doneCard159 from "./img/0.2.159/done-card.png";
import noProjectMain from "./img/0.2.159/no-project-main.png";
import putAwayClosed from "./img/0.2.159/put-away-closed.png";
import dictation from "./img/0.2.159/dictation.png";
import modelsProviders from "./img/0.2.159/models-providers.png";
import paymentGroup from "./img/0.2.159/payment-group.png";
import usagePercentOnly from "./img/0.2.159/usage-percent-only.png";
import privateAskOff from "./img/0.2.159/private-ask-off.png";
import runPlan from "./img/0.2.158/run-plan.png";
import continuePlan from "./img/0.2.158/continue-plan.png";
import turnIntoProject from "./img/0.2.158/turn-into-project.png";
import subTabs from "./img/0.2.158/sub-tabs.png";
import attachmentsCard from "./img/0.2.158/attachments-card.png";
import idleHidden from "./img/0.2.158/idle-hidden.png";
import waitingOnYou from "./img/0.2.158/waiting-on-you.png";
import notesCard from "./img/0.2.158/notes-card.png";
import chipsWhole from "./img/0.2.158/chips-whole.png";
import lightboxGallery from "./img/0.2.157/lightbox-gallery.png";
import questionKeepsPlace from "./img/0.2.157/question-keeps-place.png";
import queuedSubs from "./img/0.2.157/queued-subs.png";
import headBadge from "./img/0.2.157/head-badge.png";
import secretCard from "./img/0.2.157/secret-card.png";
import doneCard from "./img/0.2.157/done-card.png";
import attachmentsTabs from "./img/0.2.157/attachments-tabs.png";
import accountPicker from "./img/0.2.154/account-picker.png";
import missedItems from "./img/0.2.154/missed-items.png";
import orderedQuestion from "./img/0.2.153/ordered-question.png";
import resultCard from "./img/0.2.152/result-card.png";

export interface ChangelogItem {
  /** Phosphor icon class, e.g. "ph-users". */
  icon: string;
  title: string;
  caption: string;
  /** Bundled picture URL (a vite asset import) of the real UI. A card with a
   *  detail list may go without one. */
  image?: string;
  /** Alt text for the picture. */
  alt?: string;
  /** The individual changes inside a card. A card that has them opens this list
   *  when clicked; one that does not opens its picture fullscreen. A change is a
   *  plain sentence, or an object whose `more` and `image` show when it is opened. */
  details?: ChangelogDetail[];
}

export type ChangelogDetail = string | {
  /** The change in one plain sentence. */
  text: string;
  /** A few more words, shown when the change is opened. */
  more?: string;
  /** Bundled picture URL of the real UI, shown when the change is opened. */
  image?: string;
  alt?: string;
};

export interface ChangelogEntry {
  /** App version without the leading "v", e.g. "0.2.154". */
  version: string;
  /** ISO date of the release. */
  date: string;
  items: ChangelogItem[];
}

export const ENTRIES: ChangelogEntry[] = [
  {
    version: "0.2.192",
    date: "2027-01-01",
    items: [
      {
        icon: "ph-gauge",
        title: "Usage card shows real figures",
        caption: "Jarvis's Usage card is one card per account again, with a ring per limit and when it resets.",
        image: usageCard,
        alt: "The Usage card with a personal and a work account, each showing a 5h and a 7d ring with percent used, safe pace, time to reset and its clock",
        details: [
          "Each ring shows the percent used and, under it, the safe pace for this point in the window.",
          "Under each ring: the time left until the limit resets, and the clock time it resets at.",
          "Hover, focus or tap any part of a card to see what it means.",
        ],
      },
    ],
  },
  {
    version: "0.2.191",
    date: "2027-01-01",
    items: [
      {
        icon: "ph-device-mobile",
        title: "Phone chats have tabs",
        caption: "Every main chat on the phone is Dashboard, Feed and Progress, with no bar at the bottom.",
        image: phoneTabs,
        alt: "A phone chat header with Dashboard, Feed and Progress tabs, Feed selected with a count of 1, above a Feed card",
        details: [
          "Swipe or tap between the three tabs.",
          "The bottom bar and the usage dials in the header are gone.",
          "The Android app opens on a loading screen that says how long connecting usually takes.",
        ],
      },
      {
        icon: "ph-sliders-horizontal",
        title: "Change settings from the phone",
        caption: "Theme, default model and effort and more now change right from the phone.",
        image: phoneSettings,
        alt: "The phone's Appearance page with the list of themes, Void selected",
        details: [
          "Models & effort on the phone lets you pick a job's model and effort; its account stays a PC choice.",
          "Sounds, notifications, chat view and the dashboard's cards can be set from the phone too.",
          "A setting the phone cannot change says it is only on the PC.",
        ],
      },
      {
        icon: "ph-squares-four",
        title: "A sub has its own dashboard",
        caption: "Opening a sub shows its brief, the files it changed and the checks it ran.",
        image: subDashboard,
        alt: "A sub's dashboard with its Brief, Plan, Changes with +6 and -0 over 2 files, and Checks with one failed and one passed",
        details: [
          "Changes lists each file with its added and removed lines.",
          "Checks shows each test, typecheck or build the sub ran, newest first, failed or passed.",
          "On the phone a sub opens on its Progress tab, beside its Feed.",
        ],
      },
      {
        icon: "ph-camera",
        title: "Phone fixes",
        caption: "Take a photo opens the camera, and wide card pictures scroll sideways by touch.",
        details: [
          "Take a photo on the phone opens the camera instead of the file picker.",
          "A question card's picture row that is wider than the screen scrolls left and right with a finger.",
        ],
      },
      {
        icon: "ph-broom",
        title: "Less clutter",
        caption: "Old screens nobody used are gone, so Chats is where the app opens.",
        details: [
          "The old Dashboard screen, the token tracker and the Skills list are removed.",
          "Your own todos panel and its dashboard card are removed; project todos stay.",
          "The Autopilot picks card is removed.",
          "Gaming mode is switched from Modes, the mode popup and the tray, no longer from Power & startup.",
        ],
      },
    ],
  },
  {
    version: "0.2.190",
    date: "2027-01-01",
    items: [
      {
        icon: "ph-shield-check",
        title: "Allow and secrets from the Feed",
        caption: "Another project's permission card and its secret request answer right in Jarvis's Feed.",
        image: feedPermissionSecret,
        alt: "Jarvis's Feed with another project's secret request, a masked field with Save and Cancel, and its Bash permission with Allow and Deny",
        details: [
          "A permission shows its tool and whole input with Allow and Deny, and waits a moment so you can undo it.",
          "A tool only you may allow, or an input too long to show whole, keeps Reply instead.",
          "A secret request is a masked field with Save and Cancel on the PC; the phone says to enter it on the PC.",
          "Jarvis stops redrawing every 15 seconds while a question waits.",
        ],
      },
      {
        icon: "ph-hash",
        title: "# names a project",
        caption: "Typing # in Jarvis's box lists your projects, and a pick writes #name.",
        image: hashProjectPicker,
        alt: "Jarvis's message box with a # typed and a list of three projects with their faces above it",
        details: [
          "@ stays on files.",
          "Jarvis and a project's main chat see each other's decisions about that project.",
        ],
      },
      {
        icon: "ph-paper-plane-tilt",
        title: "Jarvis hands your message on",
        caption: "Name a project in Jarvis and it passes your message word for word to that project's main chat.",
        details: [
          "Only what you typed is handed on, once per message, and only to a project you named.",
          "The project's main chat must be open and idle.",
        ],
      },
      {
        icon: "ph-note-pencil",
        title: "Jarvis's notes need your Approve",
        caption: "Jarvis adds a note to its memory at once, but changing or removing one asks you first.",
        details: [
          "A skipped card keeps the note as it was.",
          "Jarvis can no longer edit its notes file directly.",
          "You can ask Jarvis to hide or show a card on a project's page.",
        ],
      },
      {
        icon: "ph-signpost",
        title: "Route chats to Google or ChatGPT",
        caption: "A routing rule can put main chats and new chats on a Google or ChatGPT account, not only helpers.",
        details: [
          "Such a chat runs on that account's own default model and an effort it offers.",
          "If the account has no usable model, the chat says so instead of starting on the wrong one.",
          "The push gate stays on Claude.",
        ],
      },
      {
        icon: "ph-user-circle-minus",
        title: "Characters are gone",
        caption: "Per-chat characters, their sounds, voices and avatars, and their settings pages are removed.",
        details: [
          "Pin to sidemenu is gone from the chat menu too.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Fixes",
        caption: "Keep-awake, helper wake-ups and leftover cleanup.",
        details: [
          "The PC stays awake again when the helper that held it awake ended on its own.",
          "A main chat is no longer woken for a helper that already reported and is waiting for it.",
          "Leftover helper folders and copy files from a stopped run are cleaned up at start.",
          "An answered card shows clean option labels after a reload.",
          "A moved window snaps only on a flick, the same rule everywhere.",
        ],
      },
    ],
  },
  {
    version: "0.2.189",
    date: "2026-12-30",
    items: [
      {
        icon: "ph-squares-four",
        title: "Project page has its cards back",
        caption: "A project's page shows its todos chart, previews, ship rows, chat-made cards, and what is due, next up and running.",
        image: projectPageCards,
        alt: "A project's page with its Next up list, the Todos chart and the Previews tiles in the right column",
        details: [
          "The Todos chart sits under the Plan card again.",
          "Previews shows up to four live miniatures of the pages the project's chats pushed, and a tile opens the preview.",
          "Ship lists the project's push and release rows.",
          "Cards the project's chats made sit under Ship and refresh themselves while the page is open.",
          "Due and Next up sit under the Plan card, and Running lists the dev servers with their ports.",
          "Each card can be switched off in Settings, under the dashboard sections, and the Project stats menu row is gone.",
          "A project's page shows only that project's question cards, while Jarvis's home still shows every chat's.",
        ],
      },
      {
        icon: "ph-browsers",
        title: "Previews from every project",
        caption: "Jarvis's Preview panel lists every project's pages, and its header picks the project, the page and the version.",
        image: previewProjectPicker,
        alt: "The Preview panel's header with the project's face, the page name and the version, and its project picker open on three projects",
        details: [
          "The picker asks for the project first, then lists that project's pages.",
          "The header's project face, page name and version are three buttons in one font.",
          "The header buttons tint under the pointer instead of showing a small arrow.",
        ],
      },
      {
        icon: "ph-chat-circle-dots",
        title: "Answer other projects in the Feed",
        caption: "Another project's question card answers right in Jarvis's Feed, with its options as buttons.",
        image: feedAnswerInPlace,
        alt: "A question from another project on Jarvis's Feed with its project's icon and its options as buttons",
        details: [
          "A pick waits a moment so you can undo it, then goes out as the card's answer.",
          "A fired reminder from another project has Done and Snooze right on the Feed.",
          "Jarvis's answers about a project wear that project's icon.",
          "A draft one of Jarvis's helpers wrote in another project reaches the Feed, joined with its finish note.",
          "Needs you holds only what waits on you: a finished helper or a report is never a Needs you row.",
        ],
      },
      {
        icon: "ph-magnifying-glass",
        title: "Ctrl+O opens a project",
        caption: "Ctrl+O opens the project picker from any screen and lands in that project's main chat.",
        image: ctrlOProjectPicker,
        alt: "The Pick project window with a search box and two projects listed under it",
        details: [
          "A project with no main chat gets a new one.",
        ],
      },
      {
        icon: "ph-arrow-bend-up-left",
        title: "Back to the project",
        caption: "A helper chat's back button is the arrow and its project's face in one pill.",
        image: subBackPill,
        alt: "A helper chat's header with a pill holding a back arrow and its project's face",
        details: [
          "Back stays one step: from a helper to its project, then from the project to Jarvis.",
        ],
      },
      {
        icon: "ph-microphone",
        title: "Voice note from Jarvis on the phone",
        caption: "The Android app's Jarvis header starts with a Record a voice note button.",
        image: phoneVoiceNote,
        alt: "The phone's Jarvis screen with a Record a voice note button at the start of its header",
        details: [
          "A note started from the tile or the notification shows there too.",
          "A phone notification held back because you were at the PC is sent once you have been away for 3 minutes, unless you answered meanwhile.",
          "The phone's More page on Jarvis keeps only Auto-accept.",
          "The usage dials keep their last numbers when a read fails instead of going empty.",
        ],
      },
      {
        icon: "ph-sliders-horizontal",
        title: "Switch model without a restart",
        caption: "Picking a model or effort on a running chat switches it in place.",
        details: [
          "The chat keeps going on the new pick, with no restart.",
        ],
      },
      {
        icon: "ph-stop-circle",
        title: "Stop always stops",
        caption: "A Stop the chat does not answer is forced after 20 seconds, and background agents keep running.",
        details: [
          "The chat restarts and picks up from its history, with a quiet line saying so.",
        ],
      },
      {
        icon: "ph-film-strip",
        title: "Videos play in the app",
        caption: "A local video opens in an in-app player, on the PC and the phone.",
        details: [
          "A file chip, a question card or a pushed page that names a video plays it in place.",
        ],
      },
      {
        icon: "ph-moon",
        title: "PC stays awake while chats work",
        caption: "The PC does not idle-sleep while a chat works or a schedule or reminder is due within five minutes.",
        details: [
          "A long job no longer stalls because the PC went to sleep partway through.",
        ],
      },
      {
        icon: "ph-list-checks",
        title: "Projects card fixes",
        caption: "One row per project, and a project whose waiting chat is put away keeps its red question count.",
        details: [
          "A project with a second main chat no longer draws two rows.",
          "An open Plan panel on the Projects card redraws live, and a +N fold lists its chats.",
          "A project's done count and its Plan panel's done list cover the past 48 hours, not only today.",
        ],
      },
    ],
  },
  {
    version: "0.2.188",
    date: "2026-12-29",
    items: [
      {
        icon: "ph-folder-open",
        title: "Reopen any project",
        caption: "All projects on the Projects card opens a project's page, so a closed project is one click away.",
        image: projectsCardAllProjects,
        alt: "The Projects card with its All projects button at the top right and a row for each project",
        details: [
          "All projects opens the project's page instead of starting a new chat draft.",
          "The page's Open main chat button reopens a closed or put-away project, on the PC and on the phone.",
          "Ctrl+O opens the main chat of the project on screen, and starts one when it has none.",
          "Ctrl+N no longer has a default key.",
        ],
      },
      {
        icon: "ph-rows",
        title: "Project page is Jarvis's dashboard",
        caption: "The page shows the project's Feed, its running and queued work, and a message box for it.",
        image: projectPageDashboard,
        alt: "A project's page with its name at the top, its Feed cards on the left, the running and queued work on the right and a message box that says Tell Jarvis what to do in the project",
        details: [
          "The page holds only that project's Feed cards, its running and queued work, the Plan card and the message box.",
          "Project settings moved into the menu in the page's head.",
          "The old stats page is still there, under Project stats.",
        ],
      },
      {
        icon: "ph-device-mobile",
        title: "Phone Feed shows every project",
        caption: "The phone's Jarvis Feed lists every project's cards, each with its project's icon.",
        image: phoneFeedProjectIcons,
        alt: "The phone's Jarvis Feed with three yes or no questions, each led by a small icon of the project that asks",
        details: [
          "The phone now shows every project's questions, permissions and secrets, like the PC does.",
          "A Feed card wears its project's icon in its title line.",
          "Going back to Jarvis from a project page is instant, and keeps your place.",
        ],
      },
      {
        icon: "ph-paper-plane-tilt",
        title: "Copy drafts from the Feed",
        caption: "A project's draft opens right in Jarvis's Feed, where you can read it and copy it.",
        image: feedDraftInPlace,
        alt: "A Reply to Airion draft open on Jarvis's Feed, with the wording in a box and a Copy button under it",
        details: [
          "You no longer need to open the project to get at its draft.",
          "Edits, Send and Copy on the card work on the draft where the project's chat wrote it.",
        ],
      },
      {
        icon: "ph-check-circle",
        title: "A finished project tells you",
        caption: "When a project finishes everything queued, it posts one message with what got done and next steps to tap.",
        image: finishedProjectNextSteps,
        alt: "A project's chat with a message saying everything queued is done, and three reply buttons under it: Start the release, Review the open drafts and Plan the phone round",
        details: [
          "The message says what got done, and the next steps come as reply chips.",
          "A project's chat is put away only after 6 quiet hours with its Feed cleared, where it used to be 10 minutes.",
        ],
      },
      {
        icon: "ph-tree-structure",
        title: "Every project chat goes through Jarvis",
        caption: "A project's new chat box has no Plain chat instead switch any more.",
        image: newChatNoPlainSwitch,
        alt: "A project's new chat box with the line Goes to Jarvis, for alpha above the message field and no switch beside it",
        details: [
          "A chat in a project is always one of Jarvis's helpers, so the line just says where it goes.",
          "Jarvis can no longer start a plain chat for a project.",
        ],
      },
      {
        icon: "ph-chat-text",
        title: "Jarvis's box has no bar",
        caption: "The Jarvis chat draws nothing under its message box.",
        image: jarvisBoxNoBar,
        alt: "Jarvis's screen with the Feed, the Usage and Projects cards and a message box at the bottom with nothing under it",
        details: [
          "The account, model, context and session bar is gone from the Jarvis chat, on the PC and the phone.",
        ],
      },
      {
        icon: "ph-at",
        title: "Name a project with @",
        caption: "Type @ in Jarvis's message box to pick a project, and the message goes out tagged with it.",
        details: [
          "The list shows each project with its face and narrows as you type, on the PC and the phone.",
          "A pick writes @name in the box, and Jarvis starts the work in that project.",
        ],
      },
      {
        icon: "ph-question",
        title: "Answer any project's question on Jarvis",
        caption: "A question, permission or secret card of any project chat shows on the Jarvis window and is answered there.",
        details: [
          "The answer still goes to the chat that asked.",
          "Reply on a Feed card brings its card up.",
        ],
      },
      {
        icon: "ph-circle",
        title: "Chat header icon without a ring",
        caption: "The icon's own colour is the status: red when it waits on you, yellow while it works, green when done.",
        details: [
          "The ring around the chat header's icon is gone, and a soft glow takes its place.",
        ],
      },
      {
        icon: "ph-hourglass",
        title: "Queued means waiting",
        caption: "The Projects card only counts work that is really waiting to start.",
        details: [
          "A stopped, paused or usage-limited helper is no longer drawn or counted as queued.",
          "A helper that sat unfinished and idle for 6 hours wakes its main chat once, then you get the usual Sub stopped card.",
        ],
      },
    ],
  },
  {
    version: "0.2.187",
    date: "2026-12-29",
    items: [
      {
        icon: "ph-folder-open",
        title: "Projects open their page",
        caption: "Going into a project from Jarvis shows the project's page, with its chats and a New main chat button.",
        image: projectPage,
        alt: "A project's page with its chats listed and the + New chat and + New main chat buttons along the bottom",
        details: [
          "Open on the Projects card, its menu, the phone's project line and a Feed face all show the project's page, not one of its chats.",
          "Ctrl+N on a project page or in a project chat starts a new main chat of that project, never Jarvis.",
          "The project page has a + New main chat button.",
        ],
      },
      {
        icon: "ph-tree-structure",
        title: "Jarvis's helpers sit in their project",
        caption: "A chat Jarvis starts is listed under the project it works in, not under Jarvis.",
        image: subsUnderProject,
        alt: "The Projects card with a project's panel open, listing the two chats Jarvis has running in it",
        details: [
          "Each chat Jarvis starts shows on the row of the project it runs in.",
          "A project's page counts those chats as live chats.",
        ],
      },
      {
        icon: "ph-question",
        title: "Question cards say who asks",
        caption: "A question card leads with the asking chat's project icon and a short title of its own.",
        image: questionCardHead,
        alt: "A question card whose head shows a project icon with a small chat type mark beside the title Which layout for the page",
        details: [
          "The card's head is the project's icon, big, with the kind of chat that is asking on its corner.",
          "Next to it is a short title for the question, or the chat's name without the project's name.",
          "The chips name the project the chat works in.",
        ],
      },
      {
        icon: "ph-dots-three-vertical",
        title: "Phone menu holds Settings",
        caption: "On the phone, Settings is the last row of a chat's three-dots menu.",
        image: phoneMenuSettings,
        alt: "The phone's chat menu open, with Hide chat, Project dashboard, More, Close session and Settings rows",
        details: [
          "Settings left the bottom bar and is now the last row of the chat's menu.",
          "The recorder button is gone from the bottom bar.",
          "The menu lists only what fits the chat you are in.",
        ],
      },
      {
        icon: "ph-arrow-u-up-left",
        title: "Going back is instant",
        caption: "Jarvis stays loaded behind other screens, so returning to it is immediate.",
        details: [
          "The Jarvis screen stays loaded while another chat or a project page is open, so going back is instant and keeps your place.",
          "The chat header's round icon matches the icon the project lists give that chat, a check once it has finished.",
        ],
      },
    ],
  },
  {
    version: "0.2.186",
    date: "2026-12-28",
    items: [
      {
        icon: "ph-kanban",
        title: "Projects card, tidier",
        caption: "Right-click a project for its actions, and read what every count means.",
        image: projectsCardMenu,
        alt: "The Projects card with a right-click menu open on a project and its Open in list showing VS Code, Terminal and Explorer",
        details: [
          "Right-click a project row for Open project, New chat, Project settings, Open in (VS Code, Terminal, Explorer) and Copy path.",
          "The column icons over the counts are gone; hover a count to read what it counts.",
          "The All projects label is a button that opens the project picker.",
          "A project group's row adds up every repo's todos, and its panels list each repo's todos, tagged with the repo.",
          "The git chip is grey arrows with their counts, and every project face is one tile of the same size.",
          "A project's screen lists the open chats Jarvis counts as running there.",
          "Every chat of a group's home repo shows the whole group's todos in its Backlog.",
        ],
      },
      {
        icon: "ph-newspaper",
        title: "Every project in Jarvis's Feed",
        caption: "Jarvis's Feed shows each project's cards again, led by that project's face.",
        image: jarvisFeedProjects,
        alt: "Jarvis's Feed: question and report cards, each led by the face of the project it came from",
        details: [
          "Jarvis's Feed holds every project's own cards, not only Jarvis's own and the open questions.",
          "Question cards from every project show up on Jarvis again.",
          "A question card's chips lead with the asking chat's project icon instead of the chat icon.",
          "A question you answered by typing in the chat comes off the Feed, and no longer counts as waiting on you.",
        ],
      },
      {
        icon: "ph-paper-plane-tilt",
        title: "New chats go to Jarvis",
        caption: "A project's new-chat box sends your ask to Jarvis, which starts the chat in that project.",
        image: newChatToJarvis,
        alt: "A project's new-chat box with the line Goes to Jarvis, for alpha above the message field and a Plain chat instead switch",
        details: [
          "The line above the box reads Goes to Jarvis, for the project; Plain chat instead starts an ordinary chat.",
          "While no Jarvis runs, the box still sends to the project's own main chat.",
          "Jarvis starts every ask as a chat in the project it was for, with no hidden helpers.",
          "Jarvis's limit of ten started chats now counts per project, so many projects no longer slow it down.",
        ],
      },
      {
        icon: "ph-shield-check",
        title: "Add allow rules yourself",
        caption: "Permissions can add a tool Claude may use without asking, for all projects or one.",
        image: allowRules,
        alt: "The Allow rules section of Permissions: a rule field, a project picker, an Add rule button and the rules already allowed",
        details: [
          "Allow rules lists what Claude already may use without asking, for all projects and for each project.",
          "Type a tool name or a pattern like Bash(git status*), pick where it applies and press Add rule.",
          "Each rule has a bin to take it away again.",
          "The /permissions command opens this page instead of the Settings index.",
        ],
      },
      {
        icon: "ph-text-aa",
        title: "Chat names stay",
        caption: "A chat you start with a name keeps it as its title.",
        details: [
          "A chat started with a name keeps that name in the hover list, the sidebar and the Chats pane.",
          "Only a chat with no name gets a title made from its first message.",
        ],
      },
    ],
  },
  {
    version: "0.2.185",
    date: "2026-12-27",
    items: [
      {
        icon: "ph-house",
        title: "Jarvis is home",
        caption: "Jarvis is the way into every chat, with your projects and usage right on its screen.",
        image: jarvisHome,
        alt: "Jarvis's right column: a Usage card with one dial per account above the Projects card",
        details: [
          "The chat heads are gone: you open a chat from Jarvis, and the separate Jarvis window is gone too.",
          "A Usage card leads Jarvis's right column, and the Projects card has a row per project.",
          "Every chat but Jarvis starts its header with one back arrow that goes up a level.",
          "Jarvis has no bars across the top; project and sub chats keep theirs.",
          "The menu is Jarvis, Schedule and Settings, and the phone bar is the recorder, Jarvis and Settings.",
          "An armed sleep or shutdown shows its time at the foot of the right rail.",
        ],
      },
      {
        icon: "ph-newspaper",
        title: "Feed fixes",
        caption: "Put-aside drafts show on Jarvis's Feed, and old cards tidy themselves away.",
        details: [
          "Every put-aside new-chat draft is a Feed card: click it to reopen the draft, or its x to delete it.",
          "Feed cards older than two days move to History by themselves.",
          "Putting a line back from History keeps it out of History.",
          "Each Feed card of another project starts with that project's face.",
        ],
      },
      {
        icon: "ph-device-mobile",
        title: "Steadier phone link",
        caption: "The phone asks for less over a slow link, and redials when the app comes back.",
        details: [
          "The phone redials the moment the app comes back from the background.",
          "A slow relay gets a longer first dial attempt.",
          "The phone does far fewer reads over a slow link, and none while the page is hidden.",
          "A question card whose answer never reached its chat comes back.",
          "A new-chat draft opened from Jarvis on the phone hides the bottom bar.",
        ],
      },
      {
        icon: "ph-lightning",
        title: "Quicker chats",
        caption: "A chat you reopen loads faster, and its cost and turns stay right.",
        details: [
          "A reopened busy chat draws only its newest events instead of every one it kept.",
          "A reopened chat's cost, turns and usage count every cached event, and a reload no longer adds them twice.",
          "An answered question card stops counting on its chat within a few seconds.",
        ],
      },
    ],
  },
  {
    version: "0.2.184",
    date: "2026-12-25",
    items: [
      {
        icon: "ph-gear",
        title: "Settings, full screen",
        caption: "Settings is a full-screen page with a search field and its sections on the left, and opens on the one you used last.",
        image: settingsPage,
        alt: "Settings as a full-screen page: search and the section list on the left, the Accounts list on the right",
        details: [
          "Accounts are one flat list, and every account wears its own icon and colour, which you pick when you add it.",
          "Models and effort is one table: a row per chat kind and job, with its account, model and effort set right in the row.",
          "On the phone, Settings is still a list that opens each section.",
        ],
      },
      {
        icon: "ph-circle-notch",
        title: "Never a blank screen",
        caption: "While something loads you see quiet shimmer rows instead of an empty screen.",
        image: needsYouLoading,
        alt: "The Feed card of a chat with three quiet shimmer rows while it loads",
        details: [
          "The phone shows a quiet ring while the app comes over a slow link.",
          "Needs you shows shimmer rows until it knows what is there, and says nothing needs you only after that.",
          "A slow Settings section shows its title and quiet rows.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "Your main chat's reports reach the Feed even while it runs subs.",
        details: [
          "A message held for a hidden sub is delivered once, even across a restart.",
          "Google and Codex chats follow your hook rules for every app tool they call.",
        ],
      },
    ],
  },
  {
    version: "0.2.183",
    date: "2026-12-24",
    items: [
      {
        icon: "ph-open-ai-logo",
        title: "ChatGPT plan limits",
        caption: "A ChatGPT account shows its 5 hour and weekly limits beside Claude's, and a chat stops at the limit like any other.",
        image: chatgptLimits,
        alt: "The dashboard with a Claude card and a ChatGPT card, each with a 5h and a 7d ring",
        details: [
          "The limits also show in the tray and the Settings usage line.",
          "ChatGPT chats run inside the app now. Signing in to ChatGPT is still not hooked up, so no account can be added yet.",
        ],
      },
      {
        icon: "ph-list-checks",
        title: "Chats can use your todo list",
        caption: "A chat can list, file, claim, release and complete the todos of its project without any setup on your PC.",
        details: [
          "Two chats cannot claim the same todo, and a claim ends when its chat does.",
          "The app also ships the todo workflow prompts, so a chat outside any repo can read them.",
        ],
      },
      {
        icon: "ph-brain",
        title: "A daily brain digest",
        caption: "An optional run that sums up the day's notes. It is off by default and has its own switch in the chat settings.",
        image: brainDigest,
        alt: "Chat settings brain switches, with Brain writes a daily summary of your notes turned off",
        details: [
          "Once a day it writes a short summary per topic, so a later chat reads a few lines instead of every note.",
          "Summaries are recall only, never rules, and stay on this PC.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "Stopping a chat now also ends the programs it started after its main process had already exited.",
        details: [
          "A ChatGPT account can no longer start a Google chat by mistake.",
          "The release card shows the published version number.",
        ],
      },
    ],
  },
  {
    version: "0.2.182",
    date: "2026-12-24",
    items: [
      {
        icon: "ph-stack",
        title: "Set every job's model at once",
        caption: "Each payment group on Who does what has an Every job strip: pick a model and an effort, press Set all 11.",
        image: everyJobStrip,
        alt: "The Who does what tab with the Every job strip above the role cards, set to Opus and High with Reset all and Set all 11 buttons",
        details: [
          "Only the model and effort change: each job keeps its account, limit and flexible range.",
          "Reset all puts the group's jobs back to their defaults, and the toast after either button has an Undo.",
          "The Jarvis chat can set the same thing for you when you ask it to.",
        ],
      },
      {
        icon: "ph-play-circle",
        title: "Commands and sounds on question cards",
        caption: "A question can show a command with a copy button, and an option can have a play chip to hear it first.",
        image: questionCopySound,
        alt: "A question card with a command to copy under the question and two options that each have a play chip",
        details: [
          "Pressing a play chip never picks the row, and starting another one stops the first.",
          "On a phone the chips are finger sized.",
        ],
      },
      {
        icon: "ph-folders",
        title: "Project folders stay tidy",
        caption: "A project keeps at most 4 working folders for its subs, and Clean up now in its settings removes the old ones.",
        details: [
          "The oldest finished and merged folders go first, and one that finished under an hour ago stays.",
          "Clean up now tells you how much space it freed. The limit of 4 can be changed.",
          "A finished sub's build cache is freed on its own, while its compiled parts stay so a continued sub rebuilds quickly.",
        ],
      },
      {
        icon: "ph-chats-circle",
        title: "A place for ChatGPT accounts",
        caption: "A ChatGPT account shows with the OpenAI mark and green in the chip, pickers, Settings and usage dials.",
        details: [
          "Settings has an Add ChatGPT account card. Signing in is not hooked up yet, so it cannot add one today.",
        ],
      },
      {
        icon: "ph-google-logo",
        title: "Google chats run on the new engine",
        caption: "A new Google chat now runs on the same engine as the rest of the app, with the same replies and commands as before.",
        image: googleCoreChat,
        alt: "A Google chat named Write the migration with the Google mark on its model chip, a user message and Gemini's reply",
        details: [
          "In our test runs it matched the old way on every check.",
          "A Google chat you started before this update and reopen keeps running the old way until you start a new one.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "The phone's Todos tile shows how many open todos a project has.",
        details: [
          "The count sits in a small corner square, is hidden at zero and shows 99+ past 99.",
          "A sub waiting behind an ended job wakes its main chat first, and you only get a start-anyway question after 30 minutes if nobody acted.",
        ],
      },
    ],
  },
  {
    version: "0.2.181",
    date: "2026-12-23",
    items: [
      {
        icon: "ph-compass",
        title: "A Jarvis screen",
        caption: "The Jarvis chat shows what needs you at the top and a row per project underneath, with a small mark per chat.",
        image: jarvisScreen,
        alt: "The Jarvis screen with a Needs you list of four questions above a Projects card that has a row per project and a small mark for each of its chats",
        details: [
          "A click on a project opens its chats, and a click anywhere else closes them.",
          "Settings picks between three looks for the Projects card, or project tiles.",
          "On a phone the Needs you list says it cannot read the queue yet.",
        ],
      },
      {
        icon: "ph-broom",
        title: "Old leftovers clean themselves up",
        caption: "A question you missed lapses after a week, and a finished sub's folder is removed once it has sat idle.",
        image: missedQuestionDismiss,
        alt: "A chat's Plan card with one missed question line and its Dismiss cross showing on hover",
        details: [
          "A missed question a day old has a Dismiss button that clears it.",
          "A finished sub's folder is removed after 12 hours idle while its main chat is open, and it comes back at the same path if you continue.",
          "The cleanup of closed subs' folders keeps any folder that still holds work no remote has.",
        ],
      },
      {
        icon: "ph-engine",
        title: "Claude chats run on a shared core",
        caption: "Claude chats now run through the app's own chat core, and they should look and behave exactly as before.",
        details: [
          "Nothing in a chat is meant to look different: this is groundwork for supporting more providers the same way.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "The nightly chat review handles more kinds of repository without reading client chats.",
        details: [
          "A repository with no remote is reviewed only if you list it in personal-repos.txt beside the client list.",
          "A chat in a client repository is skipped when git is slow, instead of being read.",
        ],
      },
    ],
  },
  {
    version: "0.2.180",
    date: "2026-12-23",
    items: [
      {
        icon: "ph-moon",
        title: "Modes: Normal, Gaming and Sleep",
        caption: "Pick a mode from the command palette and see which chats it will pause before you apply it.",
        image: modePopup,
        alt: "The Mode popup with Normal, Gaming and Sleep cards, Sleep picked, and its Details open on a Will pause tab listing two projects with a small icon per chat",
        details: [
          "Details has two tabs, Will pause and Keeps going, each with a chat count and a small icon per chat showing running, waiting or idle.",
          "Settings has a Modes page, and Sleep can be scheduled for a time each day.",
          "Sleep only takes the final steps you allowed per project, holds everything else, and leaves a summary card in the morning.",
        ],
      },
      {
        icon: "ph-speaker-high",
        title: "Pick a voice for spoken asks",
        caption: "Settings has a Spoken asks page that lists dozens of voices, each with a short sample you hear when you press it.",
        image: spokenAsksVoices,
        alt: "The Settings page Spoken asks with a search box, a voice filter and a scrolling list of voices, each with a Hear it button and its pros and cons, one voice picked",
        details: [
          "No voice is chosen until you choose one, and only the chosen voice gets set up on your PC.",
          "The list and the samples come from one hosted file, and nothing about you is sent when you listen.",
          "A question can be read aloud in the order it arrived, with a stop square while a line is read.",
        ],
      },
      {
        icon: "ph-google-logo",
        title: "Google chats get closer to Claude chats",
        caption: "A Google chat takes pasted pictures, wears Google's mark and shows its own slash commands.",
        details: [
          "A picture pasted into a Google chat is sent to Gemini with your message.",
          "The model chip and the phone header carry Google's mark.",
          "Typing a slash lists Google's own commands, with the other provider's commands dimmed.",
        ],
      },
      {
        icon: "ph-warning-circle",
        title: "Google sign-in and client projects",
        caption: "An expired Google sign-in raises one card, and a Google chat in a client project tells you once where the code goes.",
        details: [
          "The notice says the code goes to your Google plan, and it shows once per chat.",
          "One expired sign-in raises one card, and a later good turn takes it back.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "Chats in client projects are never read for your notes.",
        details: [
          "The nightly review of your chats skips any chat in a client repository.",
        ],
      },
    ],
  },
  {
    version: "0.2.179",
    date: "2026-12-22",
    items: [
      {
        icon: "ph-star",
        title: "Best picks show on picture options",
        caption: "A question with pictures now shows Recommended, Long-term best and Short-term best as chips on each option.",
        image: optionBadges,
        alt: "A question card on the phone with option B picked, its Long-term best and Short-term best chips under the name and small marks on the thumbnails",
        details: [
          "The chips sit under the option's name beside the picture, and on a phone each thumbnail carries a small mark.",
          "An option with no badge looks the same as before.",
        ],
      },
      {
        icon: "ph-google-logo",
        title: "Claude chats can start a Google sub",
        caption: "A Claude main chat can hand a job to a Gemini sub, and a Google chat can be a main chat.",
        details: [
          "A Google chat never compacts, and a gate or a fork still refuses Google.",
          "A sub started from a main chat on another machine runs on that machine's own first Google account.",
        ],
      },
      {
        icon: "ph-magnifying-glass",
        title: "A risky Google sub gets a review first",
        caption: "A Google sub with a risky change cannot finish until a read-only reviewer has looked at it.",
        details: [
          "The app starts the reviewer itself, up to three times per sub.",
          "A review with findings keeps the sub open, and the next finish reviews again.",
        ],
      },
      {
        icon: "ph-folders",
        title: "Groups open in VS Code, Backlog lenses",
        caption: "A project group opens in VS Code as one saved workspace.",
        details: [
          "The Backlog gets Needs input, Rated low and Archived lenses.",
        ],
      },
      {
        icon: "ph-envelope",
        title: "Mail deep dives in Settings",
        caption: "Settings has a Mail deep dives page with a switch for the link and for the dives, and lookups and minutes per dive.",
        image: mailDeepDives,
        alt: "The Settings page Mail deep dives with a switch for urgent mail looked up in rodge on, a switch for deep dives on approved mail off, and two limits, 30 lookups and 10 minutes per dive",
        details: [
          "On the phone the page is read-only.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "Hooks import on Windows paths with a tilde, and waiting blockers stay in the Feed.",
        details: [
          "A blocker waiting on a sub or a ticket stays a Feed card until you pick a place for notes.",
          "Undo of Stop showing cards like this no longer writes this project's place into the all-projects setting.",
          "A stopped sub that already answered no longer raises a red Stopped card.",
        ],
      },
    ],
  },
  {
    version: "0.2.178",
    date: "2026-12-22",
    items: [
      {
        icon: "ph-rocket-launch",
        title: "An icon for every kind of card",
        caption: "Each Feed card kind has its own icon, and hovering it says what the kind means with a real example.",
        image: feedKindIcons,
        alt: "The Feed with a hover tip open on the rocket icon of a release card, reading A release that shipped with an example",
        details: [
          "Questions, answers, finished work, releases, problems and notes each draw a different mark, so the grey chat bubble no longer stands for everything.",
          "A release that shipped is always a rocket card, even when its finish lists caveats.",
          "Settings, Feed shows the same icons, names and tips beside each choice.",
          "Notes from a chat go to History by default instead of the Feed.",
        ],
      },
      {
        icon: "ph-eye-slash",
        title: "Stop showing cards like this",
        caption: "Right-click a card to send its kind to History in every project or only in this one.",
        image: stopShowingCards,
        alt: "A Feed card's right-click menu with Stop showing finished-with-notes cards in every project and in this project only, and the toast saying where they go now",
        details: [
          "A toast says where those cards go now and has an Undo.",
          "Change it any time in Settings, Feed, where a project's own choice can be cleared.",
          "A kind that always needs you, such as a question, never offers it.",
        ],
      },
      {
        icon: "ph-note",
        title: "Quiet finish notes",
        caption: "A finish that only lists work left no longer fills the Feed.",
        details: [
          "Built, committed and not pushed now lands in History as its own kind, A chat finished with notes.",
          "A finish with a real problem or a move for you stays a card in the Feed.",
          "Finished work a chat reports is split from Notes from a chat, so each can be placed on its own.",
        ],
      },
      {
        icon: "ph-gauge",
        title: "Claude limits in about a second",
        caption: "Claude's plan limits are read through the CLI instead of the slow poll.",
        details: [
          "The tray, the dials and the account cards get your Claude figures in about a second, where the old poll took 42 seconds.",
          "No Claude.ai cookie login is needed for the limits any more.",
          "Each account is read on its own and the figures are kept for five minutes.",
        ],
      },
      {
        icon: "ph-microphone",
        title: "Recorder uploads read themselves",
        caption: "An uploaded recorder note is read after it is transcribed and reported as one card in the Feed.",
        details: [
          "A read-only helper summarizes the note and raises one confirm card, so you no longer open the upload to see what it said.",
        ],
      },
      {
        icon: "ph-google-logo",
        title: "Google chats follow your rules",
        caption: "A Google chat now keeps your hook rules, the commit path and the no-push guard.",
        details: [
          "Your hook list is imported once and shared with Google chats, which also get their own versions of the plain, sub and main chat prompts.",
          "A Google chat cannot push, the same as a Claude one.",
        ],
      },
      {
        icon: "ph-hourglass",
        title: "Idle subs let go of the slot",
        caption: "A sub that sits idle for 10 minutes frees the one writing slot for the next one.",
        details: [
          "Only a clean worktree is let go; one with unsaved edits keeps the slot and the main chat is told once.",
          "The main chat can end a sub or start a queued one itself.",
          "A hold card says how many subs wait behind it.",
          "A finish that is only partly done no longer blocks the subs queued after it.",
        ],
      },
      {
        icon: "ph-hand-swipe-right",
        title: "Smaller fixes",
        caption: "Phone swipes and new chats behave.",
        details: [
          "A phone swipe that fails midway still lets go of both screens.",
          "A chat started in the app, or turned into a project, now reads the project's routing rules.",
        ],
      },
    ],
  },
  {
    version: "0.2.177",
    date: "2026-12-21",
    items: [
      {
        icon: "ph-gauge",
        title: "Google plan limits",
        caption: "Your Google plan's 5 hour and weekly limits now sit next to Claude's, grouped by provider.",
        image: geminiLimits,
        alt: "The dashboard account cards under a Claude and a Gemini heading, the Google card showing 5h and weekly rings for Gemini models and for Claude and GPT models",
        details: [
          "The dashboard cards and Settings, Accounts show your Google plan's limits, one card per subscription under its provider.",
          "A Google chat stops at its limit instead of failing halfway through a turn.",
          "The figures refresh about every five minutes.",
        ],
      },
      {
        icon: "ph-chart-donut",
        title: "Limits in the tray and on the phone",
        caption: "Each subscription is its own dial, with a hairline between Claude and Gemini.",
        image: limitsTray,
        alt: "The tray with a Claude dial, a hairline, and a Gemini dial, each with its provider name under it",
        details: [
          "Hover a dial in the tray for the used and safe-pace percents and the reset countdown.",
          "The phone header shows the same dials split by a hairline, and a tap opens the card.",
        ],
      },
      {
        icon: "ph-git-branch",
        title: "A group's commits in one window",
        caption: "The git popover of a project group lists its repos on the left and the picked repo's commits on the right.",
        details: [
          "It opens on the repo you were last in, and Escape or a click outside closes it for good.",
        ],
      },
      {
        icon: "ph-question",
        title: "Question card fixes",
        caption: "Questions that ask for a page or a yes or no got easier to answer.",
        details: [
          "A question card gets an Open preview button in its header when its chat has a page to show.",
          "A question with no options that ends in a question mark shows Yes and No above the typed box.",
        ],
      },
      {
        icon: "ph-hand-pointing",
        title: "Feed fixes",
        caption: "A chat's own finish that leaves a move for you now reads as yours to do.",
        details: [
          "A finish that lists a move for you or work left undone is an amber card with the hand mark, not a green check, and its one line reads \"Done. Your move: ...\".",
          "Held messages you wrote before a reload are no longer lost while the PC is being asked.",
          "A closed Feed line keeps a bold label apart with a colon on Windows too.",
        ],
      },
    ],
  },
  {
    version: "0.2.176",
    date: "2026-12-20",
    items: [
      {
        icon: "ph-google-logo",
        title: "Chat with Gemini",
        caption: "Add your Google account and talk to Gemini like any other chat. Experimental.",
        image: googleAccount,
        alt: "Settings, Accounts, showing a Google account signed in through agy with its models",
        details: [
          "Settings, Accounts has a Google section once Antigravity (agy) is installed and signed in; one click adds your Google account.",
          "A Gemini chat reads and edits files, runs commands and asks questions, and each of those asks you first, like a Claude chat.",
          "The model and effort pickers list only what your Google plan offers.",
          "The context meter measures a Gemini chat against its own window, not a Claude one.",
          "A Gemini chat runs on your Google plan only and never on a paid key.",
        ],
      },
      {
        icon: "ph-note-pencil",
        title: "A draft and its note, one card",
        caption: "A draft and the note Claude sent with it are now one Feed card with a Draft and a Note tab.",
        image: draftNoteTabs,
        alt: "An open Feed draft card with a Draft tab and a Note tab, the Note tab marked unread",
        details: [
          "Open the card to see the Draft and Note tabs; a closed card is the plain draft.",
          "A small dot on Note means you have not read it yet.",
          "Draft keeps Send, Check, Copy and editing; Note shows only Claude's words.",
        ],
      },
      {
        icon: "ph-warning",
        title: "Gemini: not there yet",
        caption: "Gemini chats are a first version, so some things are still missing.",
        details: [
          "Gemini chats cannot start sub-chats, and cannot be a main chat or a gate.",
          "Your hook rules do not apply to a Gemini chat, so it can run a git commit on its own.",
          "No usage numbers, no images, no skills in the slash list and no changing the model in the middle of a chat.",
          "Only one Google account per PC, and it is added on the desktop, not the phone.",
        ],
      },
    ],
  },
  {
    version: "0.2.175",
    date: "2026-12-18",
    items: [
      {
        icon: "ph-note-pencil",
        title: "Drafts: Copy only when open",
        caption: "A closed draft card has no Copy, and a Copy that fails now tells you.",
        image: draftClosed,
        alt: "A closed Feed draft card showing its topic and recipient with no Copy button",
        details: [
          "A closed draft card has no Copy until you open the draft.",
          "A click on Copy is no longer lost when the card redraws between pressing and letting go.",
          "If the copy is refused, a message says so and the draft is not marked as sent.",
        ],
      },
      {
        icon: "ph-browser",
        title: "Previews now show on the Mac",
        caption: "Preview pages were blank on the Mac; update the Mac to this version.",
        details: [
          "Pages a chat shows in the preview panel now paint on the Mac instead of staying blank.",
          "Pictures a page loads from a file show on the Mac too, and an unreadable picture no longer leaves a broken tile.",
        ],
      },
      {
        icon: "ph-folder",
        title: "Smaller fixes",
        caption: "The chat header keeps its project icon.",
        details: [
          "A project's main chat header shows the project's own icon again after the projects are re-read, instead of a bare folder.",
        ],
      },
    ],
  },
  {
    version: "0.2.174",
    date: "2026-12-18",
    items: [
      {
        icon: "ph-rows",
        title: "Plan card: new look, open a sub your way",
        caption: "One calm list, the same on the Mac, and a sub opens in a window or under its line.",
        image: planOneList,
        alt: "The Plan card as one list with Running, Queued and Today lines, and a sub's steps open in a box under its line",
        details: [
          "The Plan card is one fixed-height list with no tabs, no visible scrollbar and a soft fade at the foot. Section lines stick as you scroll.",
          "The Mac groups Plan lines the same way the PC does.",
          "A sub that finished but stayed open no longer holds its line in Running: it moves to Today. A group line says what its chats do when you point at it.",
          {
            text: "Click a Plan line to open its sub as a movable window, or as one box straight under the line.",
            more: "Pick it in Settings, Chat defaults, Open a sub as. Window is the default.",
            image: planOneList,
            alt: "The Plan card as one list with Running, Queued and Today lines, and a sub's steps open in a box under its line",
          },
          "A sub that has not started shows its planned steps, its first message, and a Starts after button that opens the chat it waits for.",
        ],
      },
      {
        icon: "ph-paper-plane-tilt",
        title: "Drafts: Send after Claude checks",
        caption: "Edit a draft, then let Claude check it before it posts.",
        image: sendAfterCheck,
        alt: "An open draft card with Send's small menu open, listing Send now and Send after Claude checks, and a Check button beside it",
        details: [
          "After you edit an open draft card, Send has a small menu: Send now, or Send after Claude checks.",
          "A Check button next to it asks Claude to look at your wording first.",
          "Send after a check posts only the exact words Claude approved. If Claude has a note instead, the note shows on the card and nothing posts.",
          "A late check never posts a draft you archived, marked copied or already sent.",
        ],
      },
      {
        icon: "ph-browser",
        title: "Preview: Reload, files and the Mac",
        caption: "Fullscreen preview refreshes itself, and the menu opens the page's file.",
        image: previewFileMenu,
        alt: "The preview panel's three-dots menu open, with Open in editor, Show in folder, Copy path and Copy file under their own line",
        details: [
          "The fullscreen preview reads its pictures again when it opens and when you leave it, tries a refused read once more after 3 seconds, and has a Reload button.",
          "The preview menu has a File group: Open in editor (VS Code), Show in folder, Copy path and Copy file. It is not on the phone.",
          "Pictures a PC chat's question card or page shows now open on the Mac and the phone too. Update the Mac to this version.",
        ],
      },
      {
        icon: "ph-arrows-in-line-horizontal",
        title: "Question card in a narrow window",
        caption: "The Send button is no longer cut off when the window is narrow.",
        image: narrowQuestion,
        alt: "A question card in a narrow window ending where the right icon rail starts, with its Send button whole at the bottom right",
        details: [
          "In a narrow desktop window the fullscreen question page now ends where the right icon rail starts, so its Send button stays visible.",
          "A small desktop window keeps the desktop's button, chip and menu sizes instead of switching to finger sizes.",
          "A Preview panel that covers a narrow chat hides the chat's floating status icon and heads.",
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "Quieter drops, a calmer yes/no card, a better viewer bar.",
        details: [
          "Dropping a queued sub no longer asks you \"Start it anyway, or drop it?\" once per chat waiting on it.",
          "The yes/no Feed card has no inline reply field: Reply selects the card and the message box answers it.",
          "A day's Clear in the Feed shows only while you point at that day's bar, and stays shown on touch screens.",
          "A fullscreen picture viewer starts below the Windows title bar, so you can still drag the window by it.",
        ],
      },
    ],
  },
  {
    version: "0.2.173",
    date: "2026-12-17",
    items: [
      {
        icon: "ph-browser",
        title: "Previews of a PC chat show on the Mac",
        caption: "A page a PC chat shows now opens on your Mac too. Update the Mac to this version.",
        details: [
          {
            text: "Pages that a chat on the PC shows in its preview panel now appear on the Mac as well.",
            more: "Their live updates reach the Mac too, so a page that changes keeps changing there.",
          },
          "The Mac needs this version too: an older Mac still cannot place those pages.",
        ],
      },
      {
        icon: "ph-cards",
        title: "Feed fixes",
        caption: "Closing one answer no longer hides the next, and quiet cards move to History by themselves.",
        details: [
          "Closing an answer card no longer sends every later answer straight to History: a newer answer opens the chat's card again.",
          "A card you have seen and that needs nothing from you moves to History when the day changes. A card that needs you, a pinned one or a live one never does.",
          "A new Feed page in Settings lists the kinds that always stay in the Feed, and gives each quiet kind a dropdown for where it goes.",
          "Every problem the app notices (a stuck or died chat, a held or refused merge, retries that ran out) now shows as a Feed row first.",
          "The PC and the Mac read the same Feed: reminders, Done, Snooze and the draft actions behave the same on both.",
          "A card restored from its small bar no longer cuts off its last option.",
        ],
      },
      {
        icon: "ph-device-mobile",
        title: "The phone app feels faster",
        caption: "Screens stay loaded, slide in and swipe, and the recorder lives inside the app.",
        details: [
          "Chats and Dashboard stay loaded behind the bar, so switching between them shows the screen at once, with no loading flash.",
          "The app paints from your last saved settings when it opens, and the connecting screen only shows the very first time.",
          "While idle, the phone loads the neighbouring screens ahead of time, so they open ready.",
          "Moving between the bar screens slides: from the right when the next one is further along the bar, from the left when it is back.",
          "Swipe sideways anywhere, the bottom bar included, to go to the next screen. The screen follows your finger and lets go if you stop short.",
          "The voice recorder is a screen of the app: the bar and the mic open it without leaving the page, and the tile and the Record notification open it too.",
        ],
      },
      {
        icon: "ph-envelope-simple",
        title: "Drafts: click the words, then Send",
        caption: "Click a draft's words to edit them, and Send posts the comment straight to Shortcut or Linear.",
        details: [
          "Click the words of a draft card to edit them. The Open button, the version chip and the Mark sent button are gone, so the card has one calm button.",
          "A draft can carry the Shortcut or Linear ticket it belongs to, and Claude keeps that ticket on every new wording.",
          "Send posts the words you see as a comment on that ticket, only when you click it, from the PC or the phone.",
          "A draft is marked sent only once the comment has landed, and an edit you make while it posts stays unsent.",
        ],
      },
      {
        icon: "ph-list-numbers",
        title: "The Plan card is one ordered list",
        caption: "Running, Queued and Done in one list, with no tabs.",
        details: [
          "The Plan card now draws one ordered list: Running first, then Queued, then Done grouped by day, each with a section line and a count.",
          "The tabs and the Queued fold are gone.",
        ],
      },
      {
        icon: "ph-wifi-high",
        title: "A failed network call tries again",
        caption: "A chat that hits a network or server error is sent again by itself.",
        details: [
          {
            text: "A chat whose turn ends on a network or server error is sent again by itself.",
            more: "The wait is 5 seconds, 20 seconds, 1 minute, then every 5 minutes for about half an hour. A quiet Reconnecting marker shows meanwhile.",
          },
          "When the tries run out you get one card to start again or drop it.",
        ],
      },
    ],
  },
  {
    version: "0.2.172",
    date: "2026-12-16",
    items: [
      {
        icon: "ph-cards",
        title: "One Feed card per job",
        caption: "Updates fold into the card of their job, and a Close stays closed.",
        details: [
          {
            text: "Sub finishes and the chat's report for one ticket now fold into a single card.",
            more: "A newer finish replaces an older one, so a ticket that went through three subs is one card instead of three.",
          },
          "Close on a card stays closed: it does not come back on the next load or when you switch project.",
          "A report that only repeats what the Plan card already says goes straight to History.",
          "A sub's clean finish is a History line, never an unread card. Only a finish that needs you stays in the Feed.",
          "Hover a sub's icon on the Plan card or a Feed card to see its name, model, state and what kind of job it is.",
          "A Plan line that gaming mode paused shows a pause mark where its age was, so it no longer reads like a queued line.",
        ],
      },
      {
        icon: "ph-arrow-bend-up-left",
        title: "Reply, Close and Clear in the Feed",
        caption: "Reply and Close are back on the card, R replies, and a day clears in one press.",
        image: feedReplyClose,
        alt: "A Feed card pointed at, with a reply arrow and a close cross where its time was",
        details: [
          {
            text: "Every Feed card has Reply and Close buttons again.",
            more: "On a PC they appear where the time was when you point at the card. On the phone they are always there.",
            image: feedReplyClose,
            alt: "A Feed card pointed at, with a reply arrow and a close cross where its time was",
          },
          "Press R over a card, or with it focused, to reply to it.",
          "Each day header has a Clear that takes only the cards drawn under it, even when the header was left over from yesterday.",
          "Swiping a card holds one action per side: Pin from the left edge, Dismiss from the right.",
          "A press on a card that is still sliding back picks it up where it is, instead of jumping to your finger.",
          "On the phone, tapping or focusing a card can no longer scroll History out of place.",
        ],
      },
      {
        icon: "ph-envelope-simple",
        title: "Drafts: Ask again and the mail preview",
        caption: "Ask Claude to rewrite a draft, and see a rodge mail as it will look.",
        details: [
          {
            text: "A draft card has an Ask again button, also in its right-click menu, that opens a one-line note for Claude.",
            more: "Write what to change, send it, and the draft is rewritten as a new version on the same card.",
          },
          "An opened rodge draft shows the mail as it will read: paragraphs, clickable links and addresses, quoted lines and the signature.",
          "Pressing the mail edits it as plain text, and Escape or Save goes back to the preview.",
          "From, To and Cc fold into one quiet line that opens to three rows, and the attached file names sit under the mail.",
          "Save and Send sit bottom right under the mail, and Send looks and behaves like the Open button on the other cards.",
          "Both Feeds, on a PC and on a paired machine, now show the same draft cards for a chat they share.",
        ],
      },
      {
        icon: "ph-clock-counter-clockwise",
        title: "History is calmer",
        caption: "Pages of ten, and no flash of old cards when you change project.",
        image: historyCalmer,
        alt: "The Feed's History tab with three lines in small type and the filter at the right",
        details: [
          "History shows ten lines at a time and loads the next ten as you scroll.",
          "Switching project no longer flashes cleared cards for a moment before they disappear.",
          "A reply that lands after you switched chat is still remembered for the chat it belonged to.",
          "Cards you had already seen when the new Feed came in start in History, so the Feed opens with only what is new.",
          "History lines use a smaller type size, and the filter sits at the right end of the Feed and History header.",
          "A finish that lists work left undone, or a chat that stopped on an error, stays a Feed card instead of going straight to History.",
        ],
      },
      {
        icon: "ph-chat-circle-dots",
        title: "Questions and cards",
        caption: "The first slide is back, and a question can no longer show raw HTML.",
        details: [
          "A question card's first slide with the general reply is back, and a one or two line reply is merged above question 1.",
          "A question whose text carries a raw image or HTML tag is refused with the right place to put a picture, instead of showing the tag as words.",
          "A message that is only a local image line is drawn as the picture.",
          "A held message keeps its place and a reply strip survives a cancelled edit.",
        ],
      },
      {
        icon: "ph-caret-circle-down",
        title: "One dropdown everywhere",
        caption: "Settings, the project rail and the pickers share the app's own dropdown.",
        image: dropdownShot,
        alt: "A Settings row with its dropdown open, the picked model checked and bold",
        details: [
          {
            text: "A boxed trigger with a list that checks and bolds the picked row. On the phone it is a bottom sheet.",
            more: "Escape closes only the list. The list is exactly as wide as its trigger, hangs under it, and flips above only when there is no room below.",
          },
          "Settings, the project rail, the schedule picker's Repeat and the Turn into main chat project now use it instead of the browser's select.",
          "What's new has a quiet version picker and opens a card's changes in a side pane beside the cards.",
        ],
      },
      {
        icon: "ph-sparkle",
        title: "Small polish",
        caption: "Message box motion, centred icons and a steadier dictation bar.",
        image: statusTip,
        alt: "The activity tip over the message box: Editing a file with its time, then the file path",
        details: [
          "Removing an attached file narrows its chip away in its old slot, and the message box grows and shrinks smoothly with its text.",
          "The chat sheet's status icon sits bare inside an empty message box and gets its circle when it lifts onto the box's edge.",
          "The red Stop square on the chat sheet lines up with the elapsed time.",
          "The activity icon beside the message box lights its circle when you point at it, like the plus and Send buttons.",
          "Its tip shows two fixed rows: the action with its time, then the file or command, or a plain note when Claude is only thinking.",
        ],
      },
      {
        icon: "ph-wifi-high",
        title: "Network errors fix themselves",
        caption: "A chat that hits a network or server error is resent automatically.",
        details: [
          "When a turn ends on a network or server error, the chat is resent after 5 seconds, 20 seconds, 1 minute, then every 5 minutes for about half an hour.",
          "A quiet Reconnecting marker shows while it retries.",
          "If the tries run out you get one card to start again or drop the chat.",
        ],
      },
      {
        icon: "ph-device-mobile",
        title: "Phone link keeps your place",
        caption: "A session survives half an hour, and a lost one starts fresh quietly.",
        details: [
          "The phone link keeps a session for 30 minutes after the phone goes away, so a long hide no longer breaks the resume.",
          "When a resume is refused the page starts fresh with no error banner and no Waiting for your PC strip.",
          "Turning the phone link session off closes the connections already attached at once.",
        ],
      },
      {
        icon: "ph-desktop-tower",
        title: "More than one machine",
        caption: "No project on every platform, and chats can see an idle Mac.",
        details: [
          "Every install has a built-in No project row, on Windows, macOS and Linux, not only the PC that had the notes folder.",
          "A chat can list every paired machine even when it has no chat running, and an idle online Mac shows up.",
          "A chat can start a chat on a paired machine, and one aimed at an offline machine says it is offline.",
          "A chat can end a chat it started on another machine.",
        ],
      },
    ],
  },
  {
    version: "0.2.171",
    date: "2026-12-14",
    items: [
      {
        icon: "ph-cards",
        title: "The Feed is one card per topic",
        caption: "News on a topic rewrites its card instead of piling up. Cleared cards wait in History.",
        image: feedCards,
        alt: "The Feed showing three cards, each with a kind icon, a title and one line, and a Feed and History switch above",
        details: [
          {
            text: "News on a topic rewrites that topic's card in place, so a busy sub or ticket stays one card.",
            more: "Before, every update was a new row and a busy sub buried everything else. Now the card keeps its place and shows the newest news.",
          },
          {
            text: "Every card is one of ten kinds, each with its own mark.",
            more: "Draft, only you can do, look, stuck, done, answer, waiting, question, yes/no and reminder. The colour stripe and the small icon on the left say which one at a glance.",
          },
          {
            text: "Feed and History are two tabs. History keeps one quiet line per cleared topic.",
            more: "A line is teal when you answered it and pink when it was pinned. Tap a line to read it, nothing in History fades.",
          },
          {
            text: "History has a Filter row: kind, answered, pinned, muted, and written by the chat or by a sub.",
            more: "Open it from the Filter button. Several choices narrow the list together, and the button shows how many are on.",
            image: feedHistoryFilter,
            alt: "The History tab with its Filter row open, listing kinds, status and who wrote the card",
          },
          {
            text: "Right-click a card (long-press or swipe on the phone) for Reply, Pin, Mute this topic and Dismiss.",
            more: "There is no dots button on the card: the menu comes from the right click and replaces the usual chat menu.",
            image: feedMenu,
            alt: "A Feed card's menu with Reply, Pin to top, Mute this topic and Dismiss",
          },
          {
            text: "Pinned cards sit under a PINNED header and never fade. A muted topic leaves only the Feed.",
            more: "Muting hides a topic's ordinary news. A question or a blocker from it still comes through, because those need you.",
            image: feedPinned,
            alt: "The Feed with one card pinned under its own PINNED header above the rest",
          },
          {
            text: "Clear all sends one batch that Ctrl+Z, or the toast at the bottom right, brings back.",
            more: "Nothing is deleted on the spot: the batch waits behind the toast, so a mistaken clear costs one key press.",
          },
          {
            text: "A card you opened fades, with its colour kept. Questions, blockers, drafts and only-you-can-do cards never fade.",
            more: "Fading only means seen. Anything that still waits on you stays at full strength until you deal with it.",
          },
          {
            text: "Cards clear by clear rules: a sent reply clears as Answered, a blocker waiting on subs clears once they finish.",
            more: "Numbered steps in a card draw as a checklist, and ticking the last step clears the card.",
          },
          {
            text: "A small chart sits on the right of a card and opens under the text when tapped.",
            more: "Bars are one accent colour plus grey, a share is one split bar rather than a pie, and a line has a soft fill.",
            image: feedChart,
            alt: "A Feed card with its bar chart opened under the text, one bar picked out in the accent colour",
          },
        ],
      },
      {
        icon: "ph-envelope-simple",
        title: "Drafts and quick questions in the Feed",
        caption: "A draft is a card you edit in place. A yes/no is a tiny card with one tap to answer.",
        details: [
          {
            text: "The Drafts side panel is gone. Every draft is a Feed card, and a sent or old one is a line in History.",
            more: "One place to look instead of two: what needs writing and what needs answering both live in the Feed.",
          },
          {
            text: "A draft card says who it is for in three lines. Open turns the wording into an editor right in the card.",
            more: "You edit where you read it, without a side panel opening over the chat.",
          },
          {
            text: "Edits save by themselves, one version per edit, and a version list lets you pick any earlier wording.",
            more: "Nothing to save by hand, and a rewrite you regret is one pick away.",
          },
          "Copy and Mark sent show the sent look, with one undo arrow before the card goes to History.",
          {
            text: "On a waiting mail draft, Send shows the whole mail, holds it 30 seconds with Undo, then sends it.",
            more: "The hold is the safety: a mail that left cannot be called back, so you get half a minute to change your mind.",
          },
          {
            text: "A tiny yes/no has Yes, No and a reply box. It raises no pop-up, push or sound.",
            more: "It is for small questions that can wait until you look at the Feed.",
          },
          {
            text: "Your answer clears the card at once and is held 6 seconds, so Ctrl+Z or the toast takes it back.",
            more: "The answer is only sent after the hold, so an accidental tap does not reach the chat.",
          },
          "A question that repeats an open card, or an answer you gave in the last 14 days, is refused with that earlier answer instead of asked twice.",
          "Off by default, in Settings: an approved urgent-mail brief starts a locked-down deep-dive worker.",
        ],
      },
      {
        icon: "ph-bell",
        title: "Ask for a reminder in words",
        caption: "Tell a chat when to remind you. It turns into a Feed card at that time.",
        details: [
          {
            text: "There is no button: just say it in a chat, like \"remind me at 5 to call back\".",
            more: "The chat sets it up for you. Nothing to find in a menu, and nothing to learn.",
          },
          "The app's own clock raises the card when it is due, with no Claude turn and no cost.",
          "A reminder that came due while the app was closed shows up as soon as it opens.",
          {
            text: "The card has Done and Snooze, and both can be undone.",
            more: "Snooze brings it back later. Done clears it, and Ctrl+Z puts it back if that was a slip.",
          },
        ],
      },
      {
        icon: "ph-chats-teardrop",
        title: "Open the chat from its message box",
        caption: "One icon shows what Claude is doing. Click it to read the chat and Stop a turn.",
        image: chatSheet,
        alt: "The chat open above its message box, with the last messages and the status line",
        details: [
          "Every chat that is not a sub draws this way now: the setting for it is gone.",
          {
            text: "The icon inside the message box is the chat icon when idle, and the running step's icon with a circling light while Claude works.",
            more: "Glance at it to know whether Claude is reading, editing or running something, without opening anything.",
          },
          {
            text: "Hover the icon for the running step and how long it has run.",
            more: "The line names the file or command, so you can tell a quick edit from a long build.",
            image: statusIcon,
            alt: "The message box icon with its hover line naming the file Claude is editing",
          },
          {
            text: "Click it and the chat opens as a sheet above the box, with the live transcript.",
            more: "You read and answer in the same place, and the page behind keeps its layout.",
            image: chatSheet,
            alt: "The chat open above its message box, with the last messages and the status line",
          },
          "The sheet's foot holds the status line: the step, how long, and a red Stop. At rest it says Idle since.",
          "Click a Started sub row in the sheet to open that sub in a pane beside it, with its own transcript, status line and message box.",
          "A sub's plan shows as one line, Step N of M and the step's name. Click it for the full list, Escape closes it.",
        ],
      },
      {
        icon: "ph-device-mobile",
        title: "A cleaner chat on your phone",
        caption: "The message bar is gone from Needs you and Progress. The icon in the message box opens the chat.",
        image: phoneNoStrip,
        alt: "The phone's Needs you page starting straight at the Feed, with no message bar above it",
        details: [
          "The chat is a sheet that the icon in the message box opens. Android Back closes it.",
          "The Chat tab is gone: two pages are left, Needs you and Progress.",
          {
            text: "The latest-message strip and the earlier-messages list are gone.",
            more: "The page now starts straight at the Feed, so the first thing you see is what needs you.",
            image: phoneNoStrip,
            alt: "The phone's Needs you page starting straight at the Feed, with no message bar above it",
          },
          "The bottom bar is the one way around: it stands on the Chats list, Dashboard and Settings, and slides away on every other screen.",
          "The burger and the side menu are gone on the phone.",
          "The phone header's Chats by project button is gone. The desktop shutdown pill keeps its list.",
          "Long-press a link in the page for Copy link or Open, which Android's own web view never drew.",
          "A question card that arrives while the chat stack is fanned open folds the fan once, so the card is fully visible.",
        ],
      },
      {
        icon: "ph-microphone",
        title: "A calmer voice recorder",
        caption: "The recorder is one screen with the bottom bar, and the recordings list is its own screen.",
        details: [
          "Home and Record are merged into one recorder screen, with the five-place bottom bar and the recorder lit.",
          "The recordings list is a separate screen with no bar. It slides away and comes back.",
          "The always-on PC chip, the Edit connection button and the idle hint are gone.",
          {
            text: "The connection shows only as a closable pill above the bar while the PC is offline.",
            more: "When all is well nothing about the connection is on screen. It speaks up only when it is broken.",
          },
          "While the PC is offline or unpaired, the bar is replaced by one with the state, Retry and Edit connection.",
          "The page wears the app's own theme with the violet accent, and the big button and timer are smaller.",
          "A missing speech engine parks recordings with the reason, instead of retrying every five minutes.",
        ],
      },
      {
        icon: "ph-question",
        title: "Question cards, smoother",
        caption: "Arrow keys work at once, Next works on any question, and a short reply sits above question 1.",
        details: [
          "The arrow keys step through questions as soon as no text field has focus, and while the answer box is empty.",
          "Next works on an unanswered question. Only the last position stops it.",
          "The last option ends with room under it, and the bottom edge fades while more waits below.",
          "A short plain reply sits above question 1 instead of being a slide of its own.",
          "A question shows a preview only from its own page, never the newest page of its chat. A preview that is only text is refused.",
          "A reply with no finding, or off its shape, is refused with the shape it takes.",
        ],
      },
      {
        icon: "ph-signature",
        title: "The app is called Sir",
        caption: "The name you see is Sir now. Installs and settings carry on as before.",
        details: [
          "Sir shows in the tray, the window title, the side menu, About, the boot screen and notifications.",
          "It also shows in the settings hints, the browser extension, the Android app's name and the README.",
          {
            text: "The install folder and every hidden id keep the name Claude Conductor, so nothing moves or resets.",
            more: "Your settings, chats and updates carry on as before. Only the words on screen changed.",
          },
        ],
      },
      {
        icon: "ph-wrench",
        title: "Smaller fixes",
        caption: "Sticky chat heads, double sends, the ghost banner, token costs and more.",
        details: [
          "A bare file name like CLAUDE.md or run.sh stays plain text in chat. Real links and domains still link.",
          "A chat head drag always ends, so a head no longer sticks to the mouse after a lost release.",
          "A held message is never delivered twice.",
          "A failed pair of quick model or effort picks goes back to the last choice that held.",
          "A question you already answered no longer leaves a Waiting on your answer banner behind.",
          "The token drain counts each reply once, and prices every model from its own row.",
          "A mail send with no clear answer says it may have left and to check Sent, instead of Not sent.",
          "A group main chat's Your Todos lists every member repo's cards, and ticking one writes to its own repo.",
          "Sleep when done: the nightly arm follows a changed setting, and an ignored pick says so in a toast.",
          "A browser profile name two browsers share asks which browser, and Settings' browser page refreshes when you return to it.",
          "A chat whose folder is missing at start keeps its row instead of being dropped.",
          "On the phone, the plus in the message box keeps the field focused, then closes the keyboard under the sheet.",
        ],
      },
    ],
  },
  {
    version: "0.2.170",
    date: "2026-12-08",
    items: [
      {
        icon: "ph-moon-stars",
        title: "Sleep when done",
        caption: "The pill counts down and opens a card to add 30 minutes, pick a time or call it off.",
        image: sleepCountdown,
        alt: "The header pill counting down to sleep, with its card to postpone or cancel",
      },
      {
        icon: "ph-list-numbers",
        title: "Find your way in questions",
        caption: "The card names its type, 3/12 opens the list, and tabs show when several chats ask.",
        image: questionTop,
        alt: "A question card with three chat tabs, question 3 of 12 and the list of questions open",
      },
      {
        icon: "ph-folders",
        title: "Open chats by project",
        caption: "Click the chat count on the shutdown pill, or the new header button on the phone.",
        image: chatsByProject,
        alt: "A list of open chats under their two projects, opened from the shutdown pill",
      },
      {
        icon: "ph-image",
        title: "Answer from the preview",
        caption: "Tick your pick and type your answer while the preview fills the screen.",
        image: previewAnswer,
        alt: "A full screen preview with a ticked thumbnail and the answer box under it",
      },
      {
        icon: "ph-browsers",
        title: "A browser per project",
        caption: "Name your browser profiles, pick the default, and choose another one in a project's settings.",
        image: browserProfiles,
        alt: "Claude's browser settings with two named browser profiles and a default browser choice",
      },
    ],
  },
  {
    version: "0.2.169",
    date: "2026-12-07",
    items: [
      {
        icon: "ph-list-checks",
        title: "Recap & dismiss",
        caption: "Clearing the Feed first shows what still needs you and sums up what you already handled.",
        image: feedRecap,
        alt: "The Recap window with two messages still to read above three already dealt with",
      },
      {
        icon: "ph-chat-teardrop-text",
        title: "Read, then answer",
        caption: "A chat's reply can be the first slide of its question card, with the questions right after.",
        image: replySlide,
        alt: "A question card on its first slide, showing the chat's reply and a Next button",
      },
      {
        icon: "ph-device-mobile",
        title: "New phone menus",
        caption: "Chat actions pull up from the bottom, places sit in a bottom bar, and the Backlog is hidden.",
        image: phoneSheetBar,
        alt: "Two phone screens: the chat's bottom sheet, and the open chat heads above a bottom bar",
      },
      {
        icon: "ph-sliders-horizontal",
        title: "Pick model and effort",
        caption: "One row of equal buttons for each, from a chip in the status line or a popup on the phone.",
        image: modelEffort,
        alt: "The model and effort chip with its popover of two rows of buttons",
      },
      {
        icon: "ph-chats",
        title: "Chats read like chats",
        caption: "Replies are small plain bubbles, and Chat defaults offers a Detailed or a Normal view.",
        image: plainChat,
        alt: "A chat of small message bubbles ending in one card asking you to send a test order",
      },
      {
        icon: "ph-tree-structure",
        title: "Subchats start themselves",
        caption: "A main chat hands off every job, a subchat can start another if you say so, restarts keep them.",
        image: subsByThemselves,
        alt: "A main chat where one message with three jobs became three lines on the Plan card",
      },
      {
        icon: "ph-hourglass",
        title: "See what waits on what",
        caption: "Queued jobs fold under the running ones, and pointing at one lights what it waits for.",
        image: planWaits,
        alt: "The Plan card with its Queued section open and the line another one waits for lit up",
      },
      {
        icon: "ph-paper-plane-tilt",
        title: "Steadier on the phone",
        caption: "Waiting questions open at once, even after a restart, and nothing is sent or answered twice.",
        image: phoneQuestion,
        alt: "A phone showing a waiting question with its picture and two choices",
      },
      {
        icon: "ph-archive",
        title: "Put away asks first",
        caption: "No main chat leaves by a stray close, and Turn into main chat now takes effect at once.",
        image: putAwayAsks,
        alt: "A dialog asking whether to put away the project's main chat",
      },
    ],
  },
  {
    version: "0.2.168",
    date: "2026-12-04",
    items: [
      {
        icon: "ph-device-mobile",
        title: "Swipe the main chat on your phone",
        caption: "Three pages, Chat, Needs you and Progress, with your latest message on top.",
        image: phonePages,
        alt: "Three phone screens of one main chat: the transcript, the Feed that needs you and the Plan card",
      },
      {
        icon: "ph-chats-teardrop",
        title: "Resolved messages stay put",
        caption: "A subchat's red message stays in the Feed, dimmed and marked Resolved, until you dismiss it.",
        image: feedResolved,
        alt: "The Feed with one red subchat message standing above two dimmed rows marked Resolved",
      },
      {
        icon: "ph-tree-structure",
        title: "Turn a chat into a main chat",
        caption: "When a project has no main chat, any of its chats can become one, fresh or in place.",
        image: turnIntoMain,
        alt: "The Turn into main chat dialog with its Start fresh with a hand-off switch on",
      },
      {
        icon: "ph-identification-card",
        title: "Chats go by their name",
        caption: "Type icons replace the portraits, and hovering a card's name shows that chat.",
        image: chatByName,
        alt: "A question card headed by the asking chat's name, with that chat's card open under it",
      },
      {
        icon: "ph-arrow-clockwise",
        title: "Phone sends hold up",
        caption: "Messages stay in order, failed ones offer Retry, and voice notes retry by themselves.",
        image: phoneRetry,
        alt: "Two messages on the phone marked Failed to send, each with its own Retry button",
      },
      {
        icon: "ph-check-circle",
        title: "Plan card opens on Done",
        caption: "Finished work shows when Doing is empty, and a chat with no steps opens as a plain chat.",
        image: planOpensDone,
        alt: "The Plan card with Done selected, a dimmed empty Doing and three finished lines",
      },
      {
        icon: "ph-brain",
        title: "Paste, then Learn & archive",
        caption: "Rich pastes stay readable, and one press learns from your edit and puts the draft away.",
        image: draftLearn,
        alt: "A draft with pasted bold text, bullets and a link, above it the Learn & archive button",
      },
      {
        icon: "ph-desktop-tower",
        title: "Send test work to another machine",
        caption: "Switch it on in Chat defaults and a paired computer can take research and tests.",
        image: offloadSwitch,
        alt: "Chat defaults with the Offload research and test subs switch, off",
      },
    ],
  },
  {
    version: "0.2.167",
    date: "2026-12-03",
    items: [
      {
        icon: "ph-kanban",
        title: "Plan and Done in one card",
        caption: "Switch between Doing and Done, and click a line to see that chat's steps under it.",
        image: planCard,
        alt: "The Plan card with a Doing and Done switch, one line open and a chat's steps and message box below",
      },
      {
        icon: "ph-chat-text",
        title: "One message box everywhere",
        caption: "Attachments sit inside the box, extras live behind the plus, and Send just sends.",
        image: messageBox,
        alt: "The message box holding two pictures and a text file, with its plus menu open above the Send button",
      },
      {
        icon: "ph-pause-circle",
        title: "Pause a Plan line",
        caption: "Right-click a line to pause or resume it, or to open its latest preview.",
        image: planLineMenu,
        alt: "A Plan line's right-click menu with Latest preview and Pause",
      },
      {
        icon: "ph-copy",
        title: "Copy any picture",
        caption: "Right-click a picture to copy or open it.",
        image: copyImage,
        alt: "A picture in a chat with a right-click menu offering Copy image and Open image",
      },
    ],
  },
  {
    version: "0.2.166",
    date: "2026-12-01",
    items: [
      {
        icon: "ph-sidebar-simple",
        title: "Details open beside the Feed",
        caption: "A row's underlined link opens its detail as a card left of the Feed, and each row has a curved coloured edge.",
        image: feedRail,
        alt: "The Feed with a detail card open on its left, beside the row whose link was pressed",
      },
      {
        icon: "ph-stack",
        title: "Repos grouped into one project",
        caption: "Ctrl+N lists a repo group as one row with its repos, and picking it opens the group's main chat.",
        image: projectGroup,
        alt: "The project picker with a Zirtue group row tagged GROUP above its three repos",
      },
      {
        icon: "ph-monitor-play",
        title: "Open a question's preview",
        caption: "A question card shows a Preview button for its chat's page, and a Chat defaults switch can open it by itself.",
        image: questionPreview,
        alt: "A question card with a Preview button in its header",
      },
    ],
  },
  {
    version: "0.2.165",
    date: "2026-11-29",
    items: [
      {
        icon: "ph-chats-circle",
        title: "One Feed for Claude's messages",
        caption: "Answers, to-dos and reports now sit in one list of colour-edged rows. Dismiss one with x and bring it back with Ctrl+Z.",
        image: feedRows,
        alt: "The Feed card with three rows: a green report, an orange to-do and a purple answer",
      },
      {
        icon: "ph-arrow-bend-up-left",
        title: "Reply to a row",
        caption: "Press Reply or R on a row and it is quoted above the message box, so Claude knows what you answer.",
        image: feedReply,
        alt: "A Feed row quoted in a strip above the message box with a reply typed in",
      },
      {
        icon: "ph-clock-counter-clockwise",
        title: "See what led to a row",
        caption: "Open a row and its Context fold shows the message that started it and what Claude said before.",
        image: feedContext,
        alt: "An opened Feed row with its Context fold showing what Claude and Joe said before",
      },
    ],
  },
  {
    version: "0.2.163",
    date: "2026-11-28",
    items: [
      {
        icon: "ph-kanban",
        title: "Busy Plan lines stay short",
        caption: "A Plan line with more than five chats folds the finished ones into a green +N, so it never overflows.",
        image: planFold,
        alt: "The Plan card with a Bridge line showing a green +3 and four chat icons",
      },
      {
        icon: "ph-check-circle",
        title: "Done shows the latest three",
        caption: "A Done line with many chats shows the three that finished last, with +N for the rest.",
        image: doneMore,
        alt: "The Done card with a Bridge line showing +4 and three chat icons",
      },
    ],
  },
  {
    version: "0.2.162",
    date: "2026-11-26",
    items: [
      {
        icon: "ph-browsers",
        title: "Claude keeps its tabs",
        caption: "Claude keeps its own browser tabs between steps and can take one of your open tabs, which it only lets go of.",
        image: ownTabs,
        alt: "A chat where Claude says it took the open Orders tab and will only let go of it, never close it",
      },
      {
        icon: "ph-hand-palm",
        title: "Claude says when it needs you",
        caption: "When a page waits for a sign-in, a CAPTCHA or a code, Claude stops and tells you instead of retrying.",
        image: blockedOnJoe,
        alt: "A chat where Claude says it is blocked on a verification code and waits for you",
      },
      {
        icon: "ph-kanban",
        title: "One Plan line per job",
        caption: "The chats of one job, like Bridge sub 1 to 4, are one line in the Plan card instead of one line each.",
        image: planOneLine,
        alt: "The Plan card with one Bridge line holding four chats and a separate Footer line",
      },
      {
        icon: "ph-question",
        title: "A missed question is in Plan",
        caption: "The dashboard has no question card now. A question you missed is a line in the Plan card that reopens it.",
        image: missedQuestion,
        alt: "The Plan card with a line asking Delete the wedding_dj folder now",
      },
      {
        icon: "ph-arrows-out",
        title: "What's new cards open big",
        caption: "Click a card to see its picture fullscreen and step through the other cards of the release.",
        image: cardsFullscreen,
        alt: "A What's new picture open fullscreen with its title, caption and a 3 of 5 counter",
      },
    ],
  },
  {
    version: "0.2.161",
    date: "2026-11-25",
    items: [
      {
        icon: "ph-user-circle",
        title: "One Accounts and models page",
        caption: "Accounts and Who does what share one page, with a section per company and a billing label on every account.",
        image: accountsModels,
        alt: "Settings, Accounts and models: the Accounts tab with a section per company and a billing label on each account",
      },
      {
        icon: "ph-gauge",
        title: "What is left on provider accounts",
        caption: "A DeepSeek row shows its balance and a Kimi row its plan usage once switched on, plus the tokens Conductor ran.",
        image: providerUsage,
        alt: "Kimi Code and DeepSeek account rows with a 5h usage figure, a dollar balance and tokens used this week",
      },
      {
        icon: "ph-sliders-horizontal",
        title: "Who does what shows each limit",
        caption: "Each job row shows its model level, what happens at the limit and whether the main chat may adjust it.",
        image: whoDoesWhat,
        alt: "Who does what role cards with model level bars, Waits at limit and Main chat can adjust chips",
      },
      {
        icon: "ph-check-circle",
        title: "Long titles stay in the Done card",
        caption: "A long chat title is cut with an ellipsis, so the icon and the age stay inside the card.",
        image: doneLongTitle,
        alt: "The Done card with one long title cut short and every row's icon and age inside the card",
      },
    ],
  },
  {
    version: "0.2.160",
    date: "2026-11-24",
    items: [
      {
        icon: "ph-device-mobile",
        title: "Smaller first open on the phone",
        caption: "After a PC update the phone downloads about a third of the bytes of the app's files on its first open.",
        image: phoneFirstOpen,
        alt: "The phone's chat page with a chat open: header, a message and the message box",
      },
      {
        icon: "ph-kanban",
        title: "The Plan card is always there",
        caption: "A main chat always shows its Plan card, only feature lines in it, and says so when no chats are in progress.",
        image: planAlways,
        alt: "The Plan card of a main chat with no feature lines, saying No chats in progress",
      },
      {
        icon: "ph-check-circle",
        title: "Done stays open",
        caption: "The Done card is always unfolded and its rows are slimmer. A line with one chat opens with its steps showing.",
        image: doneOpen,
        alt: "The Done card open with three finished features, each with a green icon and how long ago it finished",
      },
    ],
  },
  {
    version: "0.2.159",
    date: "2026-11-24",
    items: [
      {
        icon: "ph-kanban",
        title: "One Plan card per project",
        caption: "A main chat's Plan card replaces Subchats and Attachments: a line per feature, a chat icon each, todo and ticket ids.",
        image: planFeatures,
        alt: "The Plan card with feature lines, a row of coloured chat icons on each and a time or Queued at the right edge",
      },
      {
        icon: "ph-check-circle",
        title: "Done has its own card",
        caption: "The newest three finished features sit in the Done card, in the Plan card's own rows. The rest are a click away.",
        image: doneCard159,
        alt: "The Done card unfolded with three finished features, each with its chat icons and how long ago it finished",
      },
      {
        icon: "ph-chats-circle",
        title: "No project chats stand alone",
        caption: "A chat in No project stays plain until you switch on Make this a main chat, and then it is a main chat of its own.",
        image: noProjectMain,
        alt: "A new chat's message box with the Make this a main chat switch on and the line A main chat of its own",
      },
      {
        icon: "ph-archive",
        title: "Put away means gone from the lists",
        caption: "A put-away chat and its paused subs show in no chat list, on the PC or the phone. Open main chat reopens it.",
        image: putAwayClosed,
        alt: "Two open chats in the heads column, with no Hidden head for the put-away chat",
      },
      {
        icon: "ph-microphone",
        title: "Dictation keeps up",
        caption: "Your words land in the box when you stop talking, and a cleaned-up version swaps in behind them within seconds.",
        image: dictation,
        alt: "A message box holding dictated words, with the microphone beside the send button",
      },
      {
        icon: "ph-plugs-connected",
        title: "Models and providers",
        caption: "Every account, Claude, Kimi Code, DeepSeek or your own, is listed, and each kind of job picks which one runs it.",
        image: modelsProviders,
        alt: "The Models and providers page with four accounts, each with a badge, and the Who does what tabs below",
      },
      {
        icon: "ph-wallet",
        title: "A payment group per project",
        caption: "A project picks its payment group and can change the account, model or effort for single roles.",
        image: paymentGroup,
        alt: "A project's Payment group block with the group select, two role overrides and a Change a role button",
      },
      {
        icon: "ph-gauge",
        title: "Only numbers that are right",
        caption: "The token tracker widgets, chat drain chips and Usage card are gone. The claude.ai usage percent stays.",
        image: usagePercentOnly,
        alt: "The home dashboard with two account cards showing their 5 hour and 7 day usage rings",
      },
      {
        icon: "ph-prohibit",
        title: "The private ask chat is off",
        caption: "The Answers card no longer has Reply, plus or New question buttons, and a question card has no Ask.",
        image: privateAskOff,
        alt: "The Answers card with an answer and a Read more link, and no Reply or New question buttons",
      },
    ],
  },
  {
    version: "0.2.158",
    date: "2026-11-22",
    items: [
      {
        icon: "ph-list-checks",
        title: "Run plans start themselves",
        caption: "The main chat holds a run plan, its steps start on their own, and the Plan card shows the lanes and what comes after.",
        image: runPlan,
        alt: "The Plan card with the chat's own steps on top and a run under them: lane chips, a Running tag and a Then row",
      },
      {
        icon: "ph-play-circle",
        title: "Put away, then pick up",
        caption: "A project's main chat is put away instead of closed, and reopening it asks whether to continue the plan.",
        image: continuePlan,
        alt: "A small Continue the plan card above the message box with Yes, resume them and No buttons",
      },
      {
        icon: "ph-folder-plus",
        title: "Turn a chat into a project",
        caption: "A chat in no project can become a project: pick a folder and see what moves with it and what stays.",
        image: turnIntoProject,
        alt: "The Turn into a project dialog with a chosen folder and the lists of what moves and what stays behind",
      },
      {
        icon: "ph-browsers",
        title: "Look inside a sub",
        caption: "An opened sub has a Plan tab and an Attachments tab with that sub's previews, images, files and links.",
        image: subTabs,
        alt: "An opened sub card on its Attachments tab with three image rows and a message box",
      },
      {
        icon: "ph-paperclip",
        title: "Attachments in a fixed size",
        caption: "Previews, Images, Files and Links keep one size on every tab, and files show only their names.",
        image: attachmentsCard,
        alt: "The Attachments card on its Files tab with four file names and the Previews, Images, Files and Links tabs",
      },
      {
        icon: "ph-eye-slash",
        title: "Idle chats tuck themselves away",
        caption: "After 10 minutes of nothing, a chat whose result you saw moves into Hidden. A chat with a question or a wait stays.",
        image: idleHidden,
        alt: "The chat heads column with the Hidden eye head showing a 2 for two chats that hid by themselves",
      },
      {
        icon: "ph-bell",
        title: "Waiting on you stays current",
        caption: "A question you answered, skipped or that can no longer be answered leaves the list.",
        image: waitingOnYou,
        alt: "The Waiting on you card holding one open question, with no answered or skipped ones",
      },
      {
        icon: "ph-note",
        title: "Notes keep to the point",
        caption: "The Notes card shows only Claude's calls and corrections.",
        image: notesCard,
        alt: "The Notes card with a correction and a call",
      },
      {
        icon: "ph-arrows-in-line-vertical",
        title: "Suggestions stay whole",
        caption: "Quick-reply chips are no longer cut off above the message box, and the dashboard fades into it.",
        image: chipsWhole,
        alt: "Three quick-reply chips sitting whole above the message box",
      },
    ],
  },
  {
    version: "0.2.157",
    date: "2026-11-20",
    items: [
      {
        icon: "ph-images",
        title: "Flip through images",
        caption: "Left and Right, the arrows or a swipe step through a group of images, with a counter.",
        image: lightboxGallery,
        alt: "An image open in the viewer with previous and next arrows and a 2 / 4 counter",
      },
      {
        icon: "ph-arrow-line-down",
        title: "Questions keep your place",
        caption: "Picking an answer no longer throws the card back to the top.",
        image: questionKeepsPlace,
        alt: "A scrolled question card with two options ticked part way down the list",
      },
      {
        icon: "ph-clock",
        title: "See what is queued",
        caption: "The Subchats card counts waiting chats, and the count lists them in the order they will start.",
        image: queuedSubs,
        alt: "The Subchats card with a 3 queued count and a popup listing each waiting chat",
      },
      {
        icon: "ph-number-circle-one",
        title: "One clear number per chat",
        caption: "A chat head shows a single number for what waits on you, the same open or not, and hidden chats show none.",
        image: headBadge,
        alt: "Side column of heads, a folder head and a chat head each with a red 1, and a third chat head with none",
      },
      {
        icon: "ph-lock-key",
        title: "Secret requests wait in line",
        caption: "A secret request joins the other questions in a picker, so it no longer hides them.",
        image: secretCard,
        alt: "A Secret requested card with a masked value field and a picker tab for another chat's question",
      },
      {
        icon: "ph-check-circle",
        title: "Tidier Done list",
        caption: "Finished tasks are plain rows that say how long ago they finished, like 20 min ago.",
        image: doneCard,
        alt: "The Done card with three rows ending in 20 min ago, 3 hr ago and 1 d ago",
      },
      {
        icon: "ph-paperclip",
        title: "Attachments in one card",
        caption: "Links, Files, Previews and Images each get a tab, and an image opens in the gallery.",
        image: attachmentsTabs,
        alt: "The Attachments card with Links, Files, Previews and Images tabs and two image rows",
      },
    ],
  },
  {
    version: "0.2.154",
    date: "2026-11-16",
    items: [
      {
        icon: "ph-users",
        title: "A cleaner account picker",
        caption: "Accounts sit in tidy rows, hover one for its numbers, and a limited account gets a red tag.",
        image: accountPicker,
        alt: "The Change account picker with Subscriptions and API credit sections and a red limit tag on one account",
      },
      {
        icon: "ph-clock-countdown",
        title: "Close the missed items panel",
        caption: "A Close button hides it until the next launch, and your missed items stay put.",
        image: missedItems,
        alt: "The missed scheduled items panel with its new Close button",
      },
    ],
  },
  {
    version: "0.2.153",
    date: "2026-11-15",
    items: [
      {
        icon: "ph-list-numbers",
        title: "Answer a question in order",
        caption: "Tap the options in the order you want and Claude gets them numbered.",
        image: orderedQuestion,
        alt: "A question card with options numbered 1, 2 and 3 in the order they were tapped",
      },
    ],
  },
  {
    version: "0.2.152",
    date: "2026-11-14",
    items: [
      {
        icon: "ph-check-circle",
        title: "The result stays in view",
        caption: "A chat's final result is a green card on the left with a Got it button.",
        image: resultCard,
        alt: "The chat dashboard with a green Result card and a Got it button",
      },
    ],
  },
];
