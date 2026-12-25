# Three first-look fixes, 2026-12-25

Making the promo videos showed three small things that a first-time user meets. Decisions, with the reason for each:

## "Library 0" beside "50 references"

- The number counts the pictures without a tag, so it now says so: "12 untagged". At zero it is gone, because nothing waits.
- It does not count the whole library. The status bar does that already, and the number is there to say how much is left to tag.
- The tab stays "Library". Its first page is called "Inbox", and that name is unchanged.

## Scores such as 0.52

- One line explains them: "Score: how much two pictures share. 1.00 means all the same techniques, and rare ones count more." It stands at the first scores of the Tags and Related tabs, in Compare and in the Galaxy.
- The number stays as it is. A percentage or a word such as "strong" would promise more than the number says.

## One spelling

- American, not British: the technique names, 30 search words and the README had it already. The names come from the source on purpose (`taxonomy/README.md`), and the demo set finds techniques by name.
- Everything visible follows, and so do 14 technique descriptions, three notes of the demo set and our own sentences in the third-party notices. Search words, book titles, ids and the internal documents stay as they are. Search still treats both spellings as one.
- The technique list is version 4. An older library gets the new descriptions when it is opened, but a description that the artist changed keeps their words. An older Horus does not open a library with a newer list; that rule is not new.

## Left as it is

- Tagging thousands of pictures by hand. This needs a decision about the product, not a fix.

## The independent review

A reviewer who had not written the change read it and found seven small things. All are fixed: three British notes in the demo set; no score line when a linked picture had the only number under a filter; the top bar a few pixels too wide just above 1100 px with a five-digit count (now measured at 13 widths); four rules without a test that notices when they break; and a guard, so that the new spelling is only given once, on the way to version 4.
