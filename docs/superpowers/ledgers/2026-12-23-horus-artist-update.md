# Horus artist update: ledger

Plan: `docs/superpowers/plans/2026-12-23-horus-artist-update.md` (decisions A1 to A18 are there).

## Finding to test

"open" means the check does not exist or has not been run yet. The real-app column is filled only from a run of the release build.

| Finding | What changed | Automated test | Real app |
|---|---|---|---|
| s1 repeated frame | Both names shown, Add anyway | intake "names both pictures...", `a_repeat_is_its_own_reference_on_the_same_file` | open |
| s2 focus after undo | Focus follows the picture | windowed "with a key, focus follows...", boards "Alt+arrow twice..." | open |
| s3 keys after search | Search box is left on a choice | reference "choosing a result leaves the search box" | open |
| s4 GIFs | Badge, play, pause | reference, compare, lightbox and present "s4" tests | open |
| s5 many at once | Selection and bulk actions | inbox/library "selecting", "bulk actions"; `tags_go_to_several_pictures_in_one_step` | open |
| s6 shot names | Names on tiles, end kept | inbox/library and boards "s6" | open |
| s7 mixed exports | Dated subfolder | boards "Show in folder reveals the new dated folder", export tests | open |
| s8 drop at the end | Nearest slot and a line | windowed and boards "s8" | open |
| s9 number order | Natural order, Sort by name | boards and inbox/library "s9"; import order open | open |
| s10 four results | Show all | search "Show all row", `every_match_is_listed_and_only_four_are_hits` | open |
| s11 step through a board | Present | present/view tests | open |
| p1 wide photos cut | Card column fits | open (layout, needs a browser) | open |
| p2 RAW thumbnails | Embedded preview | open | open |
| p3 delete | Trash | inbox/library "the Trash", edit/trash tests | open |
| p4 file credits | Read at import | open | open |
| p5 value view tones | True luminance | value "gives each colour its true lightness" | open |
| p6 value view places | Every view | value and u1.css "p6" | open |
| p7 100% over 8192 px | Percent of the original | lightbox "p7 p14"; Rust side open | open |
| p8 grey and CMYK tones | One decoder | open | open |
| p9 100% with scaling | One pixel per screen pixel | lightbox "p9" | open |
| p10 RAW and HEIC wording | Grouped, with advice | importer "e12 p10"; Rust side open | open |
| p11 credit several | Bulk Details | inbox/library "Details... shows several values" | open |
| p12 near-duplicates | Find duplicates, Merge | duplicates (UI and Rust) | open |
| p13 rotated WebP | Upright | open | open |
| p14 TIFF note | Note matches what is shown | lightbox "p7 p14" | open |
| p15 light words | Synonyms | `the_words_the_testers_typed_find_a_technique` | open |
| t1 dark window | Class renamed | reference "d1 e1 t1" | open |
| t2 white line art | Grey card | open | open |
| t3 delete | as p3 | as p3 | open |
| t4 tags on a sheet | Numbers, lit regions | reference, picker and lightbox "t4" | open |
| t5 K types k | Shortcut is spent | reference "t5" | open |
| t6 search under Tag panel | Panel closes | reference "t6" | open |
| t7 mouse tagging | Click selects, Apply in view | picker "t7" | open |
| t8 exact spelling | Tolerant search | search "t8", `endings_and_spacing_are_ignored`, `close_spelling_only_when_nothing_matched_and_it_says_so` | open |
| t9 note | Shown and editable | reference and details "t9 d10" | open |
| t10 show a client | Present | present/view tests | open |
| t11 one design | Use on its own | reference and lightbox "t11", `a_region_becomes_its_own_linked_picture` | open |
| t12 words | Plain labels first | picker, search and tree "t12" | open |
| t13 outlines on white | Two-tone outline | open (drawing, needs a browser) | open |
| d1 dark window | as t1 | as t1 | open |
| d2 CMYK | One decoder | open | open |
| d3 board scope in search | Whole board searched | search "d3", `a_board_is_searched_before_the_list_is_cut` | open |
| d4 white logos | Grey card, backdrop switch | lightbox "backdrop switch"; Rust side open | open |
| d5 SVG and PDF | Supported, advice for the rest | importer "d5"; Rust side open | open |
| d6 typography, grids, colour | New techniques | `the_words_the_testers_typed_find_a_technique` | open |
| d7 New board | Always in view | boards "d7" | open |
| d8 tall pictures | Full width, scroll | lightbox "d8" | open |
| d9 artist names | Every field searched | search "d9", `every_detail_finds_the_picture` | open |
| d10 source | Shown and editable | reference and details "t9 d10" | open |
| d11 Tree and board scope | Tree follows the board | tree and data "d11" | open |
| d12 Tree in a pitch | Branch zoom | tree "d12" | open |
| d13 short words | Match at word start | `a_match_starts_at_a_word` | open |
| e1 dark window | as t1 | as t1 | open |
| e2 crash recovery | Pending list | `an_unfinished_import_is_offered_back_whole_with_its_names` | open |
| e3 names after a crash | Pending list | as e2 | open |
| e4 delete | as p3 | as p3 | open |
| e5 many at once | as s5 | as s5 | open |
| e6 folders | Stored, shown, searched | inbox/library "s6 e6"; import side open | open |
| e7 four results | as s10 | as s10 | open |
| e8 EXR, HDR, PSD, TGA, BMP | Supported | open | open |
| e9 depth and atmosphere | New techniques | `the_words_the_testers_typed_find_a_technique` | open |
| e10 cut JPEGs | Warning | importer "e10 p8"; Rust side open | open |
| e11 Dismiss hides Cancel | Progress stays | inbox/library "d5 ... (e11)" | open |
| e12 long summary | Grouped, folded | importer, intake and u1.css "e12" | open |
| e13 closer look | L or double-click | inbox/library "e13" | open |
| e14 arrow after a technique | Focus on the row | picker "e14" | open |
| e15 fog, tile | Match at word start | `a_match_starts_at_a_word` | open |

## Decisions made while building

Interface
- The top bar's "Library" button is now "Switch library", because the Inbox tab became "Library".
- Moving to the Trash asks first only when a picture is on a board or more than 20 are selected. Undo in the notice restores exactly those pictures.
- T opens tags; Shift+T gives the same tags as last time.
- Present: Space next, P pause, H hide the text, B backdrop.
- "Keep all" in Find duplicates lasts while the panel is open.
- A branch zoomed in the Tree shows that branch alone, with up to four pictures per technique.
- A tall picture opens at its full width; the wheel scrolls it, Ctrl and the wheel zoom, F switches the fit.
- Changing one tag to several techniques is two undo steps.
- A source can be copied, and only an http or https address is accepted. Horus does not open it.

Library
- 11 new techniques (59 in all) and 67 links between them. They reuse existing glyphs until their own are drawn.
- Emptying the Trash also deletes those pictures' lightbox previews, and saves a second time so that the backup no longer lists them.
- Files that could not be deleted are listed in `trash.deleting.json` and tried again at the next open.
- Merge fills empty fields and joins notes. A repeat keeps creator and credit but starts without tags and note.
- Close spelling needs five letters or more and the same first letter.
- A crash list that can be read but is not valid is kept as `imports.pending.json.damaged`.

## Reviews

- Trash, merge and import safety (subagent, not AGY: paused by the user): 9 findings, all fixed in 7efdf72.
