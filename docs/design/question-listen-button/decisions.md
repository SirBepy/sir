# Listen button on a question card: mockup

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
