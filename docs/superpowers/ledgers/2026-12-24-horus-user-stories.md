# Horus user stories: decisions

Asked for on 2026-12-24: "just do more QA with user stories and then check for issues and then fix those issues". Fifty stories, five artist roles, 124 issues, all fixed. The stories with their results are in [`qa/2026-12-24-horus-user-stories.md`](../qa/2026-12-24-horus-user-stories.md). This file keeps what was decided on the way, so that nobody has to guess later.

## Show only this board

- It is for a client's eyes. It now limits every view: Library (Inbox, All, Matches), Reference, Tags, Related, Links, the Link box, search, Looks similar, Boards, Tree, Galaxy and Radial.
- The Trash is the one exception: it shows all its pictures, because a picture there is on no board any more. It names only the board that shows and counts the others.
- Looks similar and the searches by words or by a dropped file ask for the board's own best list. Cutting the whole library's list down to the board left good matches out.
- Find duplicates compares only the board's pictures. Verify names only those and counts the rest.
- What a message says keeps to the board too: undo and redo say "a change outside this board", and a repeated import whose original is off the board does not name it.
- A link to a picture off the board is only counted: no title, no reason. This changes SPEC §4 ("always shown"), and the spec says so now.
- The list of boards shows only the one board, and the field for a new board is hidden, because a new board would leave the limit at once.
- The Reference view goes to the board's first picture when the open one is not on it. A picture off the board that somebody opens all the same (from the Trash, or from a link) says so.
- The limit stays on after a restart until Show all. It is kept for each library in the window's own storage, not in the library, so a copied library brings no limit with it. Undoing the deletion of a board brings its limit back.
- In the drawings, pictures off the board stand at 15 % strength and can't be chosen.

## Text that somebody types

- Details asks before it drops typed text (Escape, another picture, another view, closing the window).
- A reason typed for a link is kept in memory for that picture until Horus closes, and is offered again.
- A note typed under one import is saved with the pictures it was typed for, before the next import starts. Until then the words stay in their field, so a close asks about them.
- Too long is said, and nothing is cut.
- Closing the window asks about typed text, and waits for an export. A failed export ends the waiting.
- There is no "Close now" button. Closing the window again, five seconds or more after a close that still waits, goes ahead. It never goes past the question about typed text. "Try again", in the question about a failed save, waits for no copy either.
- A note typed for an import fills only empty notes. A picture that has a note keeps it, and Horus says how many did.
- Opening another library asks once about typed text. A note typed for an import is saved first, without a question. While the other library opens, the old one takes no clicks and no typing: whatever came in then would be lost.
- A held Enter answers no question.

## Saving and files

- A failed save is tried again every 5 seconds. Only the first failure is announced. It stays in sight, above other messages, until a save works or somebody dismisses it.
- A backup that can't be written no longer stops the save itself.
- A damaged `library.json` or `taxonomy.json` is kept as `….damaged.json` before a good one takes its place. The same bytes are kept once.
- A technique list that stands in for a lost one is marked with `standsIn` in the file, because tags may still name techniques that it lacks.
- Cleaning up never goes through a linked folder.
- An import never makes the folder of a vanished library anew. Horus says that the folder is gone.
- Adding the original again repairs a missing or changed image file. The changed file is kept beside it with `-changed` in its name, because somebody may have painted in it on purpose.
- An empty image file counts as missing. An export copies a changed file and names it.
- After something is removed for good, `library.json` is written first and the files go after it, so a power cut leaves a file too many and never an entry without its file.
- Thumbnails that belong to no picture go when a library opens.
- `settings.json` has a backup, and each value is read by itself: one bad value costs that value only. No file at all means a fresh start.

## Adding pictures

- Every way to add goes through one queue. While another library opens, pictures are refused with a sentence, never put into the wrong library.
- Pictures added within 15 seconds of each other share one notice and one note.
- A pasted picture is named after its `alt` text, or else the end of its address.

## Keys, clicks and undo

- A double click and a held Enter count once, also when something else is under the pointer by then.
- Undo and redo name what changed. The undo of a merge is named as a move to the Trash, which is what the artist saw.
- "Same tags as last" follows what was taken off or undone since.
- `Ctrl+Enter` in the Inbox tags and goes on. Going on by itself after every tag was decided against earlier, and stays so.
- `V` switches Value view in every view.
- Related, Looks similar and a board are one Tab stop each, with arrow keys inside.
- The Reference view asks before it moves a picture that is on a board to the Trash, as the Library does.

## Pictures on the screen

- The lightbox gives the web view the original up to 16,384 px and 120 megapixels. Anything larger gets a preview, and a line says when the sharp one is still coming.
- Moving a region moves every tag that has that very region.
- Present enlarges at most four times. A picture more than three times as high as wide fills the width and scrolls.
- In the Tree and the Radial a technique with several branches shows the path that the artist came by.
- Compare and Related use the same limit (0.05) for "not related by technique".
- Find duplicates also compares fine detail, so pages of one book are no longer "very likely the same picture". The limits were measured on 2,002 pictures and 1,164 copies of them; the numbers are in `duplicates.rs`.
- That makes the scan slower. With 10,000 pictures, a third of which look roughly like another one, it takes 1.5 to 1.9 seconds instead of 0.7 to 1.1. It stays so, because the quick answer was wrong 972 times there.
- In that scan a picture is compared with the first one of each group only, 256 pictures at a time on all threads. Comparing every pair was tried: 2,000 shots of one motif then took 4.2 seconds instead of 1.

## Window

- The place and size of the window are in `settings.json`, without a plugin. A place that is off every screen is corrected.
- The title bar, the menu and the ground before the first picture follow the chosen theme. The page stays hidden until the theme is known.
- The least height is 500 px, for small laptops with large text.

- On a Mac, "Quit Horus" is our own menu item, so that it asks about typed text as closing the window does.

## The technique list, version 3

- One new technique, Rule of thirds, under Differentiate, Space. Its citation is `null`; `taxonomy/README.md` says why.
- German, French, Spanish and Italian names are synonyms, not translations of the app.
- British and American spelling and accents make no difference in any search.

## The independent review

After the fixes, three reviewers who had not written them read the whole change. Everything they found is fixed, and the decisions above include it. Two more reviewers then read those corrections. They found 15 smaller faults, and one check in the running app found another: at some window widths the Close button of the lightbox was cut off. These are fixed too, each with a test that fails without its fix. The usual second tool for this check is paused, so subagents did it.

## Left as it is

- The notice at the bottom left stays until Dismiss.
- A picture that comes back from a Trash filled by the unpublished 1.1 beta gets an approximate place: that version kept none.
- Taking one tag off many pictures at once is not built. Nobody asked for it in the stories, but it is the next thing I would add.
