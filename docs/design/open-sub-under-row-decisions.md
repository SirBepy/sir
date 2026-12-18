# Open sub under its row: decisions

Approved by Joe on 2026-12-18 at round 6 of sub `open-sub-panel-under-row-variants` (windows E and F). The agreed picture is `docs/design/open-sub-under-row.html`, with a picture of every state in `docs/design/open-sub-under-row/` (see its README). The full log is `C:\Users\tecno\AppData\Roaming\claude-conductor\subchats\e31fdaec-d291-4085-a307-5fb21f44486e.decisions.md`.

## Decided

- Both ways ship behind a setting: Settings > Dashboard > Open a sub as: Window (E) / Under its line (F) (D2761)
- E desktop: several windows; one under its line follows clicks; a moved one stays; same line again closes (D2762)
- E bar: Deep, icon+name, X top right; tabs under it; no grip, no resize, no chat switcher; phone = one 400px sheet (D2763)
- Drag: fast flick snaps silently to free spot (top left, down left, under Plan card); slow drag stays; no outline (D2764)
- F: one box in the list, view dropdown, no X, line or Esc closes, .pf-card motion; card 338 closed / 660 open (D2765)
- Opened box has one height in every state (E 312, sheet 400, F 660); blank space OK; all motion animated (D2766)
- Queued sub: Steps = plan main chat writes at spawn; Chat = first message; foot 'Starts after X' button opens that chat (D2767)
- replaces D2741 detail: Plan list shows 9 full lines, 324 px (card 338), follow-up to the 296 px build (D2768)

## Ruled out

- Variants A to D (inline panel, strip, popover, row grows) (D2769)
- Snap ghost outline (purple, then grey): Joe wants no outline at all (D2770)
- One window only on desktop E (kept only for phone sheet and F) (D2771)
- Resizing, six-dot grip, chat-name dropdown in the bar, purple tint bar (D2772)
- Tabs and X in F (D2773)
- Snap spots on the Feed/next card first; snap to the next dashboard card (D2774)
- Queued plan from the brief's done-when lines (Joe picked main chat writes steps at spawn) (D2775)
- Queued/finished box shrinking to its content (D2776)

## Joe's card answers, word for word

### D2739 (round 1: variants A to D)

> Actually I don't like any of these. Today's I already explained that I don't like because it's too far away from where I'm clicking, so I wouldn't think that I need to scroll to see what I clicked on. The inline panel is the best, but it's kind of unfortunate that it it's never easily viewable. Maybe we make it so that it also expands the card itself, I don't know. Or maybe we just always make the card bigger to begin with. I see that these cards are not seven lines long. Or not nine lines long as we agreed. And then for the one line strip, I absolutely hate that. It's probably the dumbest approach we had. The anchored popover is probably the closest to what I would want. But I think I would want to be able to move it around. Like maybe we add a top bar. That lets us click and drag it around and then maybe even close it or something and then maybe even open multiple at the same time. And then D is basically A but with less content. So no. I need all the capabilities that we have right now with the tabs and everything.

### D2740 (round 2: E and F)

> Honestly, let's support both variants, but first off, for the F idea, let's make it so that it actually animates the resizing so that it feels a lot better. Secondly, for the E variant, I like that on mobile it's a bottom sheet. I definitely think that's the way to go. And obviously in this case it would only be one box. You wouldn't have more than one box running. This goes both for E and F. There's only one box, only one bottom sheet, and that's it. And then for E for desktop, I like this approach of sub windows that you can move. However, I would change one thing. I would make it so that you can no longer Click on the plan click on the name to choose a different chat I think just because at the moment it feels a bit loud that there's so many things that you can click on the top. What do you think? There's obviously the close button there's the steps which I'm even again thinking about turning back into tabs If we do E variant, then I should be able to see that, show that to me. But then for being able to change the chats, I definitely think it's very handy and valuable, but I think it's gonna be, it's gonna feel very quiet, very loud. I do think that a bar that should be movable should have a specific background color, and we should apply this wherever else a bar can be movable. It could also be nice if we made a bit of a grid where if you're moving it around quickly, it tries to follow a logical step like being right under another one. But if you're doing it slowly, then it, you know, it doesn't do that. And to be clear, that logic of moving it slowly or fast, that shouldn't be tied just to this, that should be tied to a new component that can be reused everywhere else so that we reuse the same functionality of we always have a X on the top right. We no longer have the six little dots on the top left. It's not necessary because the background color of the bar is going to be different to indicate that it's one of those kind of windows that you can grab and move around. And then for now at least, we will not offer resizing. I don't think it's necessary. I see that you already do, but I don't think that's necessary. I think that might add unnecessary complexity. And then, yeah, obviously the slow and fast moving that I mentioned, that should be in the component as well.

### D2741 (list height)

> 9 full lines (324 px)

### D2747 (round 3)

> It's almost good, but why aren't you primarily suggesting that it goes on top of the feed? Why do you keep suggesting that the next dashboard card goes to that place? I think primarily it should try and be from top left and then right underneath that and then right underneath that. Also, it takes too long for you to realize that I don't want to listen to your suggestion. So that script needs to be updated a little bit. Also, I think the purple is a bit too loud. Maybe if we had it a bit more like very, very light grey or something, that could be better. Also, help out. Primarily it goes on the left from top to bottom and eventually it starts going under the card. Under the plan card. I think that would look best.

### D2748 (tabs or dropdown)

> Tabs, But obviously these tabs are only in this place. In the F variant, I still prefer no tabs, but rather the drop down because it gets too loud. Also in the F variant we do not need a close button. Clicking the item again closes it. Obviously closes it even. In the previous in E. Actually, you know what? In E, clicking the same thing again, maybe I don't know if it should close or not. I think it should, I think it should. Also, I think it would be a great idea if we made it so that if I click on a cued task, it shows me what the plan is in advance. And in the chat I could maybe see what the message is going to be, the message that's scheduled. I think that could be a great idea. That's something else that we should work on.

### D2749 (bar colour)

> Deep

### D2756 (round 4)

> I'm trying to think that we don't even need to show the lines of where it's going to go if you drop it. Rather, it just happens and you need to hope that it's placed in a good spot. Also, one thing to keep in mind is that in order for this to look good, we should always make sure that the cards look good. That the cards always have the same size. Also, previously what I was saying about Clicking on a cued chat should show me the steps and maybe even the first message. And I still stand by that, but I would also add that it could be very handy if we made it so that it also then, just like now, shows us what it's queued up for, what it's like waiting for. We really shouldn't forget to animate things like animate the resizing of the window, like for the phone, for the one bottom sheet. clicking from one window to another, changing it, and then because of that the this all of that should be animated, basically. All of that should be animated. But also we should remember that again, as I said previously, the cards should always have the same height no matter if it's cued or waiting or done or whatever. Even if it means having some white space. Consistency is going to make it look better.

### D2758 (round 5)

> The only thing I don't like now is that for some reason in this version that you made, I can only have one window that I can move. Why is that? I thought we agreed that we should be able to have multiple windows. So I'm just a little confused about that. Also, we should probably make it so that if I click starts after plant card on the bottom on the phone section, actually even on desktop. It opens up that chat. Of course on desktop it would open up that chat as well, whereas on the phone it would open that chat instead of

### D2759 (where the queued plan comes from)

> Main chat writes it at spawn

### D2760 (round 6, approval)

> Good

## Build rounds filed from this design

- R1: `src/shared/float-window/` component (windows, Deep bar, X, flick snap, glide, motion, Esc; phone through `createSheetShell`).
- R2: E and F behind a `chat-defaults.ts` setting in the Plan card code; 324 px list; one box height in every state.
- R3: queued sub preview: `planned_steps` brief field written by the main chat at spawn, first message in Chat, "Starts after" button.
- R4: tauri_kit round, pane windows onto the float-window rules (todo pc-2015).
