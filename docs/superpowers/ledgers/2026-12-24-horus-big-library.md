# Horus with 10,000 pictures

Asked for on 2026-12-23: "make it better performance", for artists with 10,000 pictures or more.

## Measured

The real app on Windows, a library of 10,000 pictures, 1.1 (ad7d28c) and this branch (d33c5c4) run one after the other. The computer was busy with other programs, so times vary by a factor of two or more between runs. Ranges are over two or three runs.

| | 1.1 | Now |
|---|---|---|
| `open_library` | 11 to 13 s | 1.2 s (one run) |
| Galaxy, first pictures | 13 to 41 s | 1.4 to 2.8 s |
| Galaxy, settled | 71 s to over 100 s | 14 to 31 s |
| Processor use, Tree open and still | 68 to 73 % of a core | 0 to 4 % |
| Processor use, Galaxy open and still | 64 % (one run) | about 1 % |
| Adding a picture (150 at once, alternating, median of 3) | 110 ms | 45 ms |
| Memory after every view was opened | 1,060 MB | 925 to 1,260 MB |

Not improved in a way that shows: scrolling (already smooth), Find duplicates, the longest wait around a save (28 to 250 ms now, 220 to 260 ms before), and memory after Galaxy.

## Decisions

- Opening lists each picture folder once instead of asking about every file, in the integrity check and in the thumbnail rebuild. A name that is not listed as a plain file is still asked for by its path.
- library.json is written with the state lock free. `library::writer()` keeps writes in order; whoever holds it never waits for the state lock.
- An import makes up to 8 files ready on 4 threads and still adds them one by one, in order. Pictures over 50 megapixels wait for their own turn, to bound memory. Cancel waits for the round.
- The canvas draws only when something changed.
- Galaxy uses its own collision grid, so positions differ from 1.1 in libraries of any size. Over 2,000 pictures the layout is coarser and stops sooner.

## Review

By a subagent that did not write the code (AGY is paused by the user). No way to lose or reorder data was found. Five findings, all fixed in 3c2d042; the last two commits (a119ed1, d33c5c4) came after the review.

## Final check

- Build of GitHub run 51421678599: Windows and Linux pass. macOS got no machine from GitHub, twice; the first commit of the branch (720d70e) passed there.
- The scripted checks of 1.1 pass on the Windows build. Two were sensitive to the load: creating the demo library took over a minute once (10 of 10 repeats finished in 10 to 28 s), and pausing an animation is sometimes late, in 1.1 too.
- In one early run the app had not closed after 10 seconds, while the computer was short of memory. The cause was not found; every later close of a finished run took under half a second.
