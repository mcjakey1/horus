# Horus: fifty user stories

Tested on 2026-12-24 on the real app for Windows 11 (1.1.0, commit 644cc8a). Five testers each played one artist and carried out ten stories: real clicks and keys, a library of 2,002 real artworks or a new one, and files that were damaged on purpose. An issue counted only when it was seen twice, the second time from a fresh start, and when its cause was found in the source.

**Before:** 4 stories passed and 46 had issues, 124 in all: 6 high, 58 medium and 60 low.

**After:** all 124 are fixed. Each one had a small script that failed while the issue was there. The scripts ran again on the build that GitHub made from the fixed code (commit c60f8f0), one after the other, and all 124 pass.

**The reviews:** five reviewers who had not written the fixes read them, three first and two after the corrections. What they found is fixed too. Seven more scripts check it in the app, and pass.

Six of these 131 scripts needed a second run. Other programs had overloaded the computer during the first, and Horus did not start in time.

**With 10,000 pictures,** the build with the fixes was compared with the one before them, on the same library and the same busy computer. Opening, scrolling, saving, Related and the Galaxy take as long as before, and Horus needs the same memory. A search takes 0.04 to 0.07 seconds instead of 0.03 to 0.05. Find duplicates had become slower: 3.5 seconds instead of 1. That is corrected (commits 1d3395f and fab0170): it takes 1.5 to 1.9 seconds now, where the old build takes 0.7 to 1.1. The first of the two was slow with many shots of one motif, which another review found; 2,000 of them take 0.9 seconds with the second. The answers did not change with the correction, on three libraries, and the checks that touch it passed again on the build of fab0170.

The time that is left pays for right answers. In those 10,000 museum pictures the old build named 972 groups of duplicates, and all of them were wrong, most of them pages of one book. The new one names none. In a folder with 400 pictures and 420 copies of them, the old build found 401 copies and put different pictures together in 47 groups. The new one finds 412 and puts no different pictures together. The eight that it misses are small copies: six at a quarter of the size and two at half.

What was decided on the way is in [`ledgers/2026-12-24-horus-user-stories.md`](../ledgers/2026-12-24-horus-user-stories.md). Many ids below also stand in a comment beside the code or the test that belongs to them.

## S. Getting started and bringing pictures in

**Ines, 22, illustration student.** Never used a reference library. Impatient, clicks before she reads, has a messy Downloads folder.

### S1. First start.

As a newcomer I want to get from the first window to a picture I can explore in under two minutes, so that I don't give up.

- **S1-1** (low) Begin stays grey and I can't see why. Fixed, checked in the app.
- **S1-2** (low) I close the window while the demo set is being made, and for twelve seconds nothing happens. Fixed, checked in the app.

### S2. A folder that already has my files.

As a student with one big "Art" folder I want to put my library there, so that everything is in one place.

- **S2-1** (low) 'New library in Art', but it is made in a folder 'Horus Library' inside it (decided) and no sentence says so. Fixed, checked in the app.

### S3. Starting empty.

As someone who skips the demo I want every screen to tell me what to do next, so that I don't face blank panels.

- **S3-1** (low) In an empty library six buttons do nothing and say nothing, and the right side can be blank. Fixed, checked in the app.

### S4. A first folder, and a change of mind.

As a user with 150 mixed pictures I want to stop an import and carry on later, so that a wrong click costs nothing.

- **S4-3** (medium) I paste a picture while a folder is being added, and never learn which files were left out. Fixed, checked in the app.
- **S4-2** (low) After Cancel Horus does not say how many files are left out. Fixed, checked in the app.
- **S4-1** (low) In my empty new library Horus says '6 files were already in the library'. Fixed, checked in the app.

### S5. Collecting from the web.

As a student who collects from the browser I want to paste pictures as I find them, so that I keep my flow.

- **S5-1** (medium) I paste three pictures quickly and write one note for them: only the last one gets it. Fixed, checked in the app.
- **S5-2** (medium) I am typing a note, the next picture arrives, and my words are gone. Fixed, checked in the app.
- **S5-3** (low) Every picture that I paste is called 'image'. Fixed, checked in the app.

### S6. A messy folder.

As someone who never cleans up I want Horus to cope with anything, so that one bad file doesn't spoil the rest.

- **S6-1** (medium) Arabic names are scrambled in the Library. Fixed, checked in the app.
- **S6-2** (medium) Search does not find a name with an accent when I type it without. Fixed, checked in the app.
- **S6-3** (low) Search for one Japanese or Chinese character finds nothing. Fixed, checked in the app.
- **S6-4** (low) '2 JPG are not a type Horus reads ... Horus reads JPEG'. Fixed, checked in the app.

### S7. A power cut during an import.

As a laptop user I want my pictures back after a crash, so that I can trust the app.

- **S7-1** (low) After a power cut some thumbnails of pictures that I don't have stay in the library. Fixed, checked in the app.

### S8. Something is wrong on the disk.

As a non-technical user I want clear words and a way out, so that I don't lose my library by clicking the wrong thing.

- **S8-1** (high) Horus writes over my damaged library file, and what could still be read in it is gone. Fixed, checked in the app.
- **S8-2** (medium) When the library file and its backup are both damaged, Horus sends me in a circle. Fixed, checked in the app.
- **S8-3** (medium) When the technique list is damaged or gone, I can never add a technique again. Fixed, checked in the app.
- **S8-4** (medium) I rename the library folder while Horus is open, and Horus goes on in a hollow copy without my pictures. Fixed, checked in the app.
- **S8-5** (medium) The image file of a picture is gone, and the lightbox says 'this format can't be shown at full size here'. Fixed, checked in the app.

### S9. Two libraries.

As someone with a study library and a work library I want to switch between them, so that they don't mix.

- **S9-1** (high) A picture I paste while an import runs can land in the other library. Fixed, checked in the app.
- **S9-4** (medium) New library with the demo set: ten seconds without a word, and Cancel does not cancel. Fixed, checked in the app.
- **S9-2** (medium) I choose another library during an import and nothing seems to happen. Fixed, checked in the app.
- **S9-3** (medium) After a switch the search list still shows the names of my other library. Fixed, checked in the app.

### S10. Is everything still fine?

As a careful user I want to check my files, so that I notice damage early.

- **S10-1** (medium) 'Show them' does nothing when I am in the Library tab. Fixed, checked in the app.
- **S10-2** (medium) Verify tells me that a picture's file has changed, but not which one or what to do, and the good original does not repair it. Fixed, checked in the app.
- **S10-3** (medium) An image file is gone and Verify says 'All 16 image files match the library'. Fixed, checked in the app.

## O. Keeping order

**Tomás, 41, lead concept artist.** 2,000 pictures, works fast, hates repeating himself, expects everything to be undoable.

### O1. Empty the Inbox with the keyboard.

As a lead I want to tag a dozen pictures without touching the mouse, so that I do it every evening.

- **O1-2** (medium) "Same tags as last" gives the next picture the wrong tag that I have just taken off. Fixed, checked in the app.
- **O1-1** (low) Decided: after a tag the next picture of the Inbox does not come by itself. Fixed, checked in the app.

### O2. Hundreds at once.

As a lead I want to work on a whole shoot in one go, so that sorting takes minutes.

- **O2-1** (medium) "Show only this board" is on, and the Library still shows and selects every picture. Fixed, checked in the app.

### O3. Tag a part of a picture.

As an artist I want to mark where the technique is, so that I remember what I meant.

- **O3-1** (low) A region that I drew a little off can't be moved or resized. Fixed, checked in the app.

### O4. Describe my pictures.

As a lead I want my notes to stay as I typed them, so that the team can rely on them.

- **O4-1** (medium) Escape, or closing the window, throws away a note that I typed, without a word. Fixed, checked in the app.
- **O4-2** (low) A long year, credit or title is cut off and Horus does not say so. Fixed, checked in the app.

### O5. Throw away and get back.

As a tidy person I want to delete without fear, so that I actually do it.

- **O5-1** (medium) Pictures restored one by one come back at the wrong places on their board. Fixed, checked in the app.
- **O5-2** (medium) A picture that comes back from the Trash stands at the very end of the grid, not at its place. Fixed, checked in the app.
- **O5-3** (low) Move to Trash in the Reference view takes a picture off its boards without asking; the Library asks. Fixed, checked in the app.

### O6. The same picture twice.

As a collector I want to find duplicates, so that my library stays small.

- **O6-1** (medium) Find duplicates calls different pages of a book "Very likely the same picture" and ticks them all for a merge. Fixed, checked in the app.

### O7. My own words.

As a teacher of my team I want to shape the vocabulary, so that it is ours.

- **O7-1** (medium) When I delete a technique and give its tags to another one, pictures that had both get that one twice. Fixed, checked in the app.

### O8. Undo I can trust.

As a fast worker I want undo to be exact, so that I can try things.

- **O8-1** (medium) Ctrl+Z changes something on another tab and says nothing. Fixed, checked in the app.

### O9. Sorted my way.

As a lead I want to see my pictures by date, name or folder, so that I find a shoot again.

- **O9-1** (medium) The Inbox forgets where I was. Fixed, checked in the app.
- **O9-2** (medium) In All the picture that I opened is out of sight when I come back, and my place is lost. Fixed, checked in the app.

### O10. A power cut while I work.

As anyone I want to lose at most the last moment.

- **O10-1** (medium) When I tag fast, a power cut takes the whole stretch, not only the last picture. Fixed, checked in the app.
- **O10-2** (medium) While a sync, backup or virus program reads the library file, the save fails, and Horus waits for my next edit to try again. Fixed, checked in the app.
- **O10-3** (low) Decided: after a power cut at a bad moment 82 pictures keep the tag of a technique that I deleted, and Horus doesn't tell me. Fixed, checked in the app.

## F. Finding and understanding

**Priya, 52, art history lecturer.** Prepares classes. English is her second language. Thinks in ideas, not in file names.

### F1. In my own words.

As a lecturer I want to type the word that I would say in class, so that I don't have to learn Horus's vocabulary.

- **F1-1** (medium) 'complementary colours' and 'warm colors' find nothing: Horus knows only one spelling of each. Fixed, checked in the app.
- **F1-2** (medium) 17 of 40 words that I use in class find nothing, among them focal point, rule of thirds and all but three foreign art words. Fixed, checked in the app.

### F2. A picture I know.

As a lecturer I want to find "the Hokusai with the wave", so that I can show it now.

- **F2-1** (medium) Names with accents are not found when I type them without: Edouard Manet, Gerome, Rene Lalique, cafe. Fixed, checked in the app.
- **F2-2** (medium) 'the Hokusai with the wave' finds nothing; 'Hokusai wave' does. Fixed, checked in the app.
- **F2-3** (medium) Searching an artist lists other people's pictures first, only because my note mentions him, and does not say why. Fixed, checked in the app.

### F3. Typing fast.

As someone who types ahead I want the list to keep up, so that I never open the wrong thing.

- **F3-1** (medium) When I leave the search box with Tab, its list stays open over the page; Escape does not close it, and after opening another library it still shows the old pictures. Fixed, checked in the app.
- **F3-2** (low) After a click beside the search list, the word stays in the box but the list does not come back: not with a click, not with the down arrow, not with Enter. Fixed, checked in the app.
- **F3-3** (low) After I tick 'Value view' with the mouse, no key works any more in the Reference view. Fixed, checked in the app.
- **F3-4** (low) The first letter of every search is answered with 'Nothing matches'. Fixed, checked in the app.

### F4. All the matches.

As a lecturer I want to work with everything that was found, so that I can make a class board from it.

- **F4-1** (low) 'Show all 71 pictures' opens a page that never says what I searched for. Fixed, checked in the app.
- **F4-2** (low) I scroll down the matches, look at my boards for a moment, come back and am at the top again. Fixed, checked in the app.
- **F4-3** (low) I choose the technique 'Leading lines' in the search, and 76 of the 78 pictures in the list carry the number 0.00. Fixed, checked in the app.

### F5. Why are these related?

As a teacher I want to trust the reasons, so that I can repeat them to students.

- **F5-1** (low) A picture without tags does not tell me what to do: 'Nothing shares a technique with this reference yet'. Fixed, checked in the app.
- **F5-2** (medium) I scroll down in Related and open a picture: the list of the new picture starts in its middle, its strongest relatives are out of sight. Fixed, checked in the app.
- **F5-3** (low) For the same two pictures Related says 'not related by technique' and Compare says '0.00 related by technique'. Fixed, checked in the app.

### F6. Looks similar.

As a lecturer I want to find pictures that look alike, so that I notice what I had not tagged.

- **F6-1** (low) While Find similar is still working, Horus says 'Nothing in this library looks like it yet', and the list in the tab stays as it was although similar pictures have long been found. Fixed, checked in the app.
- **F6-2** (low) A search for similar pictures answers with titles only: I drop a picture and cannot see what looks like it. Fixed, checked in the app.
- **F6-3** (medium) A picture that I moved to the Trash stays in 'Looks similar', and a click on it does nothing. Fixed, checked in the app.
- **F6-4** (low) I pause Find similar and close Horus: at the next start it works again by itself, and begins almost from the beginning (the second half is decided: a quit may cost the last 128 pictures). Fixed, checked in the app.

### F7. Wandering through 2,000 pictures.

As a curious person I want to explore the Galaxy, so that I find connections by accident.

- **F7-1** (medium) 'Show only this board' changes nothing that I can see in the Galaxy of a big library: all 2,002 dots look the same, and a click on most of them does nothing. Fixed, checked in the app.

### F8. Teaching with the Tree and the Radial.

As a teacher I want to go from an idea to examples and back, so that a class can follow.

- **F8-1** (medium) The numbers inside a domain of the Tree are too high: 'Hold together, Social' has 66 pictures, but one technique in it has 86. Fixed, checked in the app.
- **F8-2** (medium) Radial with 2,002 pictures: the ring of pictures lies on top of the names of the techniques. Fixed, checked in the app.
- **F8-3** (low) I am in 'Make them think, Grouping' and choose Closure there: the path at the top jumps to 'Hold together, Grouping, Closure'. Fixed, checked in the app.

### F9. Two works side by side.

As a lecturer I want to compare two pictures, so that I can talk about what they share.

- **F9-1** (low) The Galaxy says 'Shift-click a second reference to compare the two', but Shift+click on a name in its list only selects that picture. Fixed, checked in the app.
- **F9-2** (low) In Compare the two pictures do not stand at the same height when one title has two lines. Fixed, checked in the app.

### F10. My own connections.

As a scholar I want to write down why two pictures belong together, so that the thought is not lost.

- **F10-1** (medium) When I link two pictures, the box 'Find a reference…' knows no artist, no name without its accents and no two facts, and says nothing when it finds nothing. Fixed, checked in the app.
- **F10-2** (medium) The reason that I am writing for a link is gone, without a question, when I click another picture to look at it. Fixed, checked in the app.
- **F10-3** (low) A linked picture that shares no technique has no room in the list Related: the title is cut to 'The Great…' and the reason stands in a column of one or two words. Fixed, checked in the app.

## P. Showing and delivering

**Marcus, 35, freelance art director.** Pitches in one hour. The client is watching his screen.

### P1. A board from everywhere.

As an art director I want to collect for one pitch from the whole library, so that the story is in one place.

- **P1-1** (low) A new board name is thrown away without a word when I press Rename again or pick another board. Fixed, checked in the app.

### P2. Present.

As a presenter I want no surprises on the big screen, so that I look prepared.

- **P2-1** (medium) The Present button starts at the first picture, not at the one I clicked. Fixed, checked in the app.
- **P2-2** (medium) The menu bar with File and Help stays on top of the full screen while I present. Fixed, checked in the app.
- **P2-4** (medium) A black logo without a background can't be seen in Present: the screen is just black. Fixed, checked in the app.
- **P2-3** (low) After a click on Backdrop or Previous, Space no longer goes to the next picture. Fixed, checked in the app.
- **P2-5** (low) On a board the arrow keys do nothing, and Tab needs three presses for each picture. Fixed, checked in the app.
- **P2-6** (low) A long web page is a thin strip in Present, with no way to make it larger. Fixed, checked in the app.
- **P2-7** (low) The mouse pointer stays on the picture for as long as I present. Fixed, checked in the app.

### P3. Hand it over.

As a freelancer I want to give the client clean files, so that nobody asks me again.

- **P3-1** (low) The note after an export cuts off the folder and gets a scroll bar. Fixed, checked in the app.

### P4. Look closely.

As an art director I want to inspect detail, so that I can judge quality.

- **P4-1** (medium) A photo from a 45-megapixel camera is soft for up to a minute in the lightbox, and nothing says that the sharp one is still coming. Fixed, checked in the app.

### P5. Judge the values.

As a painter by training I want to see light and dark only, so that I can check the composition.

- **P5-1** (medium) The key V does nothing in the Library, on a board, in Tree, Galaxy and Radial. Fixed, checked in the app.
- **P5-2** (low) In the lightbox and in Present nothing says that Value view is on. Fixed, checked in the app.
- **P5-3** (low) With Caps Lock on, V does nothing in Reference, the lightbox and Compare. Fixed, checked in the app.

### P6. One design from a sheet.

As a designer I want to use one part on its own, so that I can put it on a board.

- **P6-1** (medium) A part cut from a moving GIF is not the part I marked: it always comes from the first frame. Fixed, checked in the app.

### P7. Give credit.

As a professional I want the right name under every picture, so that I stay out of trouble.

Passed the first time.

### P8. Colour I can trust.

As a designer I want one picture to look the same everywhere, so that I can decide on colour.

Passed the first time.

### P9. Another computer.

As a freelancer I want to copy my library to a laptop, so that I can pitch on the road.

Passed the first time.

### P10. Only this board.

As a presenter I want to hide everything else, so that the client doesn't see other clients' work.

- **P10-1** (high) With Show only this board on, a reference still shows pictures of another client in the Tags pane. Fixed, checked in the app.
- **P10-2** (high) With Show only this board on, the Library shows everything, while the line at the bottom names one board. Fixed, checked in the app.
- **P10-5** (high) With Show only this board on, the windows Tag and Link still show the other clients' pictures. Fixed, checked in the app.
- **P10-3** (low) Show only this board ends by itself: after a restart without a word, and after I delete the board another client's board comes up at once (decided). Fixed, checked in the app.
- **P10-4** (low) The other client's picture that was open stays on the screen when I show only one board, and Back gives its name (partly decided). Fixed, checked in the app.
- **P10-6** (low) Related and Links still show the other client's picture that I once linked (decided). Fixed, checked in the app.

## E. Everyone, on every computer, all day

**Lena, 29, illustrator.** Pain in her wrist, weak eyesight, a small laptop. Keeps Horus open all day.

### E1. Without a mouse.

As someone with a bad wrist I want to do all my main work with the keyboard, so that I can work at all.

- **E1-1** (medium) After many steps with the keyboard nothing is chosen any more, and I have to find my place again. Fixed, checked in the app.
- **E1-6** (medium) On a board and in Related the keyboard has to stop at every picture, and the arrow keys do nothing. Fixed, checked in the app.
- **E1-4** (medium) In the search list I can hardly see which line is chosen. Fixed, checked in the app.
- **E1-2** (low) The Switch library menu stays open when I leave it with Tab, and Escape no longer closes it. Fixed, checked in the app.
- **E1-3** (low) Page Down and End in the Library scroll the pictures away from the keyboard. Fixed, checked in the app.
- **E1-7** (low) In the Tree the lists and forms ('Also use under…', 'Add a domain…', new technique) don't close with Escape, and after Cancel the keyboard is on nothing. Fixed, checked in the app.
- **E1-5** (low) In the tag panel the bar with Apply covers what the keyboard is on. Fixed, checked in the app.

### E2. With a screen reader.

As a blind colleague's helper I want every control to say what it is, so that we can work together.

- **E2-1** (medium) Undo and redo say nothing, so I don't know what changed. Fixed, checked in the app.
- **E2-2** (low) The arrow keys in the Tree and the Radial say nothing to a screen reader. Fixed, checked in the app.
- **E2-3** (low) A screen reader counts only the pictures that are drawn, not the whole library. Fixed, checked in the app.
- **E2-4** (low) Some buttons are read with other words than the ones on them. Fixed, checked in the app.
- **E2-5** (low) Five of the six views have no main region and no view has a first heading, so a reader can't jump to the content. Fixed, checked in the app.
- **E2-6** (low) After Ctrl+Z the message still says that the picture is in the Trash. Fixed, checked in the app.

### E3. Small screen, big text.

As a laptop user I want everything to fit, so that I can reach every button.

- **E3-1** (medium) On a small screen the search field is only a few letters wide and the results can't be read. Fixed, checked in the app.
- **E3-3** (low) In the Radial the ring of pictures cuts technique names in half. Fixed, checked in the app.
- **E3-2** (low) With Link… or Boards… open the panel runs over the bar at the bottom. Fixed, checked in the app.
- **E3-4** (low) On a small laptop with big text the picture in the Reference view is a stamp. Fixed, checked in the app.

### E4. Other eyes.

As someone who sees colours differently I want more than colour to go by, so that I don't guess.

- **E4-1** (medium) With a Windows contrast theme I can't see which tab, list line, board or size is chosen. Fixed, checked in the app.

### E5. Nothing jumps.

As someone who gets dizzy I want reduced motion respected, so that I can keep looking.

- **E5-1** (low) With less motion chosen the opening card stays for ever, and nothing says how to go on (decided). Fixed, checked in the app.

### E6. Day and night.

As someone who works late I want the dark theme to be complete, so that nothing blinds me.

- **E6-1** (medium) The Tree, Radial and Galaxy turn blurred when the window goes to a sharper screen. Fixed, checked in the app.
- **E6-3** (low) With the dark theme Horus starts with a white window for about a second, and its title bar and menu stay white. Fixed, checked in the app.
- **E6-2** (low) Horus takes the theme of Windows only at the start; when Windows changes to dark in the evening, Horus stays light. Fixed, checked in the app.

### E7. Open all day.

As an all-day user I want Horus as quick at six as at nine.

Passed the first time.

### E8. Close it now.

As someone who has to leave I want the window to close when I say so, so that I trust it with my work.

- **E8-1** (medium) What I am typing is gone when I close Horus, and nothing says so. Fixed, checked in the app.
- **E8-2** (medium) Closing Horus during a board export leaves half of the pictures, and nothing says so. Fixed, checked in the app.

### E9. Settings survive.

As a user I want my settings to last, so that I set them once.

- **E9-1** (medium) Horus forgets the size and place of its window, and opens partly under the taskbar. Fixed, checked in the app.
- **E9-2** (low) When the settings file is damaged, Horus starts as if it were new: my library seems to be gone, and nothing says why (decided). Fixed, checked in the app.

### E10. Fast hands.

As an impatient person I want nothing to happen twice.

- **E10-1** (high) Enter held on Move to Trash takes ten pictures, a double-click takes two, and the message names only the last one. Fixed, checked in the app.
- **E10-2** (medium) In Find duplicates a double-click on Merge merges the next group too, which I have not looked at. Fixed, checked in the app.
- **E10-4** (medium) On a board a double-click on Remove takes off the next picture too, and nothing says that anything was removed. Fixed, checked in the app.
- **E10-6** (low) Double-clicked, Settings and Switch library open and close at once, Present starts with the second picture, and Rename starts the presentation. Fixed, checked in the app.
- **E10-5** (low) A picture that I bring back from the Trash is at the end of the Library, not where it was. Fixed, checked in the app.
- **E10-3** (low) The buttons over the pictures move when I press one, and a second click presses another button. Fixed, checked in the app.

## Not checked

- Cancel while a very slow drawing (SVG) is being read. It can take up to 60 seconds, as decided earlier.
- The real clipboard: the pastes were made inside the page, because somebody was working on the computer.
- The finished Find similar index of all 2,002 pictures, and the download of the model.
- A screen with a wide range of colours. Screen scaling, the contrast theme and the dark theme of Windows were simulated.
- Times are rough: other programs were busy on the same computer.
- macOS and Linux run the same automatic tests on GitHub, but nobody clicked through the app there.
