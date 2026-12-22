# Question card: option badges on a picture question

Joe (2026-12-22, a phone question card with picture options): "Lets make sure that we show me the chips here to. Like recommended or whatever. I wonder if myb we do it on the mini preview on bottom or name or both".

The picture layout (the stage: one big picture, a name line `1/3 A: name`, and on a phone a strip of thumbnails) drew no badge, although the asker sets `badges` on its options. Only the option rows below it did.

## Decided (both, as Joe floated)

- **Name line:** the shown option's chips, the same `.prompt-badge` chips the option rows use (same colours, icons and words), on a row of their own under the name. A name, a Choose button and two chips do not fit one line at 390 px. The row is present for every option once any option has a badge, so stepping between options never moves the card. A question whose options carry no badges draws no row at all.
- **Thumbnail:** an icon-only 14 px dot per badge, top-left corner (the picture's least busy corner), in the chip's own colour and icon over an opaque surface so it reads on a picture. Named by `title` and `aria-label`, and the thumbnail's own label ends with the badge names ("Preview A, Recommended"). Two badges sit side by side.
- Desktop with 1-3 picture options draws tiles, whose option rows already wear the chips; desktop with 4 or more uses the stage, which now wears the chips on the name line (no thumbnail strip there).

## Pictures

`intent-phone-one|two|none.png` are the intended look: the real card with the real classes, the chip row and the dots placed by hand. The built result matches them state for state (checked side by side). `built-desktop-none.png` is the desktop stage on an option without a badge, keeping its row.

The built phone and desktop states are asserted by `e2e/view-harness/auq-stage-badges.view.spec.ts` (phone through `mountViewPhone` with real taps) and the derive functions by `tests/auq-badge-chips.test.mjs`.
