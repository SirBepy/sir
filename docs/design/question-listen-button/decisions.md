# Listen button on a question card: mockup

## Round 2 (current): play each option's sound, inline in the answer rows

Joe's correction of round 1: "audible" does not mean reading the question aloud. It means options that ARE sounds (a sound effect for a game or a video): he wants to hear what each option sounds like before choosing, reusing the picture-option functionality, with the buttons in line with the answer itself, a click plays and that is it, and pause or stop because a sound may be long. Round 1 (below) drew the wrong feature and is superseded; its pictures stay for the record.

Same method as round 1: the real question card from the view harness (`renderQuestionUI`, real `.prompt-*` classes and tokens), scratch controls injected into its live DOM, screenshotted. Phone is `mountViewPhone` at 390 px with real touch. No application code. Pictures: `sound-options/{A,B,C}-{desktop,phone}-{state}.png`. The generating spec is scratch and not committed. The brainstorm gate was skipped under the narrow exemption (Joe stated the content, every open question is visual).

Sample question: "Which pickup sound should the coin use?" with Chime (0:02), Blip (0:01), Sparkle (0:03, recommended) and Full jingle (1:24, the long one).

### Behaviour all three share

- One sound plays at a time: pressing another option stops the first.
- The play button toggles play and pause; where there is a Stop control it rewinds to the start.
- Pressing play never selects the option and never touches Send: choosing stays a separate click on the row, so Joe can audition all four and then choose.
- States drawn: idle, loading (spinner), playing (progress), paused, finished (replay arrow), failed (quiet orange mark plus "Could not play this sound. Try again." on press), a long sound mid-play (Full jingle at 0:31 / 1:24), keyboard focus ring, the clarify column open, and the phone.

### The three variants

- **A: one play/pause chip at the end of each row.** Row keeps its height; the chip sits on the right with the length beside it (0:02) that becomes "0:01 / 0:03" while playing; a 2 px progress line runs along the row's bottom edge and the playing row is tinted. Pause is the same chip; there is no separate Stop (pause then leave it, or press another row). Smallest footprint, reads as a plain list.
- **B: a mini player inside every row.** Play/pause chip, a waveform whose played part turns primary, the time, and a Stop square (dimmed when nothing plays, never hidden). Everything is visible for every option at once, the most direct for "listen to each", but each row is about 46 px taller (4 rows scroll inside the card at the desktop test height).
- **C: reuse the picture-option stage.** Each option's `preview` is a waveform with a playhead, drawn in the existing big stage. The stage bar gets play/pause, Stop and the time next to the option label (and Choose this on the phone, where the thumbnail strip also exists). On desktop the stage follows the row under the pointer (there is no thumbnail strip on desktop, verified in `option-previews.ts`), so Joe hovers a row and presses play in the bar. This is literally Joe's "reuse the same functionality as the visual questions", but only one control exists, so audition is hover then play, and the stage takes about 250 px.

### Pixel probes (`getBoundingClientRect`)

- Send moved 0 px (x, y, w, h) in every state of every variant, desktop and phone.
- Play buttons: 36 x 36 desktop, 44 x 44 phone. Every control is inside the card.
- A and B: row heights unchanged between idle, loading, playing, paused, finished, failed (delta 0; one 0.7 px phone wrap difference on A's recommended row).
- Phone: A's recommended row wraps its description to two lines (75 px vs 56 px), unrelated to the control.

### Trade-offs

| | Audition four sounds | Cost to the card | Long sound |
|---|---|---|---|
| A | One press per row, nothing else to find | None: no extra height | Pause only, time and a progress line |
| B | Everything visible at once, Stop included | About 46 px more per row, scrolls sooner | Full controls and waveform per row |
| C | Hover or tap a thumbnail, then press the bar | Big stage on top, option list squeezed | Waveform with playhead, one shared Stop |

### Recommendation

A for a short list of sounds: the same row, one chip, and the long sound is covered by the pause chip, the time and the progress line. B if Joe wants a dedicated Stop and a waveform on every row. C only if the options also carry pictures (then the stage already exists and the waveform is one more preview). Not drawn: picture options that also have a sound.

---

# Round 1 (superseded): Listen button that reads the question aloud

Mockup only. No application code changed. The real question card (`renderQuestionUI`, real `.prompt-*` classes and tokens) is drawn by the Playwright view harness and the Listen control is injected into its live DOM with scratch CSS, then screenshotted. Desktop is 1100 px wide; phone is `mountViewPhone` at 390 px with real touch (CDP `Input.dispatchTouchEvent`).

The brainstorm gate was skipped under the narrow exemption: Joe stated the content (a Listen button pressed from the answer area), every open question is visual, and the behaviour was already set by his voice picks (Piper first, push to talk, no wake word yet, Kokoro later; the spoken flow reads the question, then the options).

## The three variants

- **A: speaker button in the answer footer.** A 36 px chip (44 on phone) sits left of the text field, in the same row as Send. Playing: the speaker becomes a Stop square with a 3 px progress line along the chip's bottom edge.
- **B: speaker button on the question header line, plus a replay mark per option.** The header button reads the whole question and options; each option mark replays only that option. The option being read gets a tint, a waveform icon and a primary border.
- **C: player strip above the answer.** A full-width strip with play/stop, a progress track and `0:08 / 0:19`. Failure shows inside the strip.

## States drawn (each variant)

idle, preparing (spinner), playing (progress, Stop), finished (replay arrow), failed. Failed dims the control and shows "No voice installed yet. Pick one in Settings, under Voice." (A and B: popover on press; C: inside the strip). Also drawn: free-text question (the app gives an option-less question Yes/No plus the answer box), picture options as tiles and as stage with thumbnails, clarify column open, keyboard focus ring, and the phone.

## Pixel probes (`getBoundingClientRect`, not eyeballed)

- Send moved 0 px (x, y, w, h) in every state of every variant, desktop and phone.
- A: chip 36x36 desktop, 44x44 phone, bottom edge equals Send's bottom (delta 0).
- B: header button centre delta to the ask line 0 (to 0.008 px); mark centre delta 0. Marks are 32 px on desktop and 44 px on phone (a first run had 32 on phone, fixed).
- C: strip edges equal the answer bar's on desktop (0, 0); on phone the strip is inset 8 px each side of the docked composer.
- Phone targets all at least 44 px. Every control is inside the card.

## Trade-offs

| | Where Joe's thumb already is | Cost to the card | Picture options |
|---|---|---|---|
| A | Next to the typing box: one press from the answer | Steals 36 px (44 on phone) of the field's width; the field is always in the footer, so it is on every question | Clean, no collision |
| B | Header, plus per option | Per-option marks make a repeated icon on every row; header is far from the field | Tiles: marks float mid-tile; stage: fine |
| C | Above the field | Adds a 52 px row to the footer, shrinks the options list on picture cards | Works, but stage list loses a row |

Controls keep their size and place in every state (failed dims, never hides). No status words on the card itself; the one sentence appears only on failure and names Settings, never a setting key.

## Recommendation

A. It is the literal ask (pressed from the answer itself), moves nothing, needs no extra row, and the playing state is one icon swap plus a thin line. C is the pick if Joe wants visible progress for long questions. B is the richest but repeats an icon per row.

## Files

`{A,B,C}-{desktop,phone}-{multi,free,tiles,stage,clarify}-{state}.png`. The generating spec was scratch and is not committed.
