# What's new: visual changes up, plain changes below

Joe, 2026-12-20, on the v0.2.175 What's new (three equal cards, two of them an empty placeholder tile): "lets update this so that we separate visual changes from non visual changes and non visual changes dont have a preview they should be in 2 different sections, visual up, non visual down".

## The pictures

Drawn on the real What's new panel (real component, real CSS, real entries 0.2.175, 0.2.176, 0.2.173, 0.2.169, desktop 1280 wide and phone 390 wide through `mountViewPhone` with real touch) by rewriting the panel's DOM into the plan. The plain rows use a scratch style written from the plan's numbers, not from the built CSS, so the build can be compared against them.

| File | State |
| --- | --- |
| `d-0-2-175.png` | Desktop, 1 picture card and 2 plain rows: both sections, with their labels |
| `d-0-2-176.png` | Desktop, 2 picture cards and 1 plain row |
| `d-0-2-173-no-visual.png` | Desktop, an entry with no picture card: only the plain list, no label |
| `d-0-2-169-no-plain.png` | Desktop, an entry with only picture cards: the grid as before, no label |
| `p-0-2-175.png` | Phone, both sections |
| `p-0-2-173-no-visual.png` | Phone, plain list only |

## Decided

- The split comes from the entry data: a card with a `image` is visual, a card without one is plain. No title guessing, no change to the entry data shape, so every old entry splits the same way.
- Visual cards keep today's preview tiles in the three-column grid, in the entry's own order. They sit on top.
- Plain cards are a quiet compact list under them: Phosphor icon, title, the one-line caption, and the "N changes >" expand on the right. No preview tile and no empty placeholder. Each row opens the same side pane as a card does.
- A section with nothing in it is not drawn. Order inside a section is the entry's order.
- Section labels, only when both sections exist: "You can see these" and "Also in this version". A lone section has no label: with one section there is nothing to tell apart.
- Rows are the same width as the grid, one row per change group, never in columns.

## Limits

- The plain rows are not a screenshot of the finished build: the build is compared to these pictures after it exists.
- The side pane open beside the list is not pictured; it is the existing pane and is checked on the built panel.
