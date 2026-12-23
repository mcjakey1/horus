# Horus artist update: ledger

Plan: `docs/superpowers/plans/2026-12-23-horus-artist-update.md` (decisions A1 to A18 are there).

## Finding to test

The real-app column comes from runs of the Windows release build: "passed" is a scripted check, "looked at" is a screenshot or a measured picture, "tests only" was not seen in the app.

| Finding | What changed | Automated test | Real app |
|---|---|---|---|
| s1 repeated frame | Both names shown, Add anyway | intake "names both pictures...", `a_repeat_is_its_own_reference_on_the_same_file` | passed |
| s2 focus after undo | Focus follows the picture | windowed "with a key, focus follows...", boards "Alt+arrow twice..." | passed |
| s3 keys after search | Search box is left on a choice | reference "choosing a result leaves the search box" | passed |
| s4 GIFs | Badge, play, pause | reference, compare, lightbox and present "s4" tests | passed |
| s5 many at once | Selection and bulk actions | inbox/library "selecting", "bulk actions"; `tags_go_to_several_pictures_in_one_step` | passed |
| s6 shot names | Names on tiles, end kept | inbox/library and boards "s6" | passed |
| s7 mixed exports | Dated subfolder | boards "Show in folder reveals the new dated folder", export tests | passed |
| s8 drop at the end | Nearest slot and a line | windowed and boards "s8" | passed |
| s9 number order | Natural order, Sort by name | boards and inbox/library "s9"; `natural_order_in_folders_and_of_loose_files` | passed |
| s10 four results | Show all | search "Show all row", `every_match_is_listed_and_only_four_are_hits` | passed |
| s11 step through a board | Present | present/view tests | passed |
| p1 wide photos cut | Card column fits | real app only (layout) | looked at |
| p2 RAW thumbnails | Embedded preview | `raw_shows_the_large_preview_upright`, `raw_with_only_a_small_preview_is_skipped`, `a_raw_beside_its_jpeg_is_left_out` | passed |
| p3 delete | Trash | inbox/library "the Trash", edit/trash tests | passed |
| p4 file credits | Read at import | `exif_of_a_photograph`, `xmp_wins_and_damaged_metadata_is_ignored`, `metadata_fills_the_empty_fields_at_the_fields_lengths` | passed |
| p5 value view tones | True luminance | value "gives each colour its true lightness" | passed |
| p6 value view places | Every view | value and u1.css "p6" | looked at |
| p7 100% over 8192 px | Percent of the original | lightbox "p7 p14"; `lightbox_source_preview_for_tiff` and the reduced-size test | looked at |
| p8 grey and CMYK tones | One decoder | `grey_profile_is_used_and_kept_from_the_webview`, `cmyk_jpeg_by_its_profile`, `cmyk_and_ycck_jpeg_without_a_profile_are_approximate` | looked at |
| p9 100% with scaling | One pixel per screen pixel | lightbox "p9" | passed |
| p10 RAW and HEIC wording | Grouped, with advice | importer "e12 p10"; `heic_is_named_and_avif_is_not_heic`, `raw_types_by_content` | passed |
| p11 credit several | Bulk Details | inbox/library "Details... shows several values" | passed |
| p12 near-duplicates | Find duplicates, Merge | duplicates (UI and Rust), `same_pixels_in_another_file_are_added_and_named` | looked at |
| p13 rotated WebP | Upright | `a_turned_webp_or_png_is_upright_and_kept_from_the_webview` | looked at |
| p14 TIFF note | Note matches what is shown | lightbox "p7 p14" | looked at |
| p15 light words | Synonyms | `the_words_the_testers_typed_find_a_technique` | passed |
| t1 dark window | Class renamed | reference "d1 e1 t1" | passed |
| t2 white line art | Grey card | `alpha_only_when_something_is_transparent`, `transparent_png_on_the_card` | looked at |
| t3 delete | as p3 | as p3 | passed |
| t4 tags on a sheet | Numbers, lit regions | reference, picker and lightbox "t4" | looked at |
| t5 K types k | Shortcut is spent | reference "t5" | passed |
| t6 search under Tag panel | Panel closes | reference "t6" | passed |
| t7 mouse tagging | Click selects, Apply in view | picker "t7" | passed |
| t8 exact spelling | Tolerant search | search "t8", `endings_and_spacing_are_ignored`, `close_spelling_only_when_nothing_matched_and_it_says_so` | passed |
| t9 note | Shown and editable | reference and details "t9 d10" | passed |
| t10 show a client | Present | present/view tests | looked at |
| t11 one design | Use on its own | reference and lightbox "t11", `a_region_becomes_its_own_linked_picture` | passed |
| t12 words | Plain labels first | picker, search and tree "t12" | passed |
| t13 outlines on white | Two-tone outline | tile "discAt (t13)"; outline in a browser | looked at |
| d1 dark window | as t1 | as t1 | passed |
| d2 CMYK | One decoder | `cmyk_jpeg_by_its_profile`, `cmyk_tiff_by_its_profile_and_without` | looked at |
| d3 board scope in search | Whole board searched | search "d3", `a_board_is_searched_before_the_list_is_cut` | passed |
| d4 white logos | Grey card, backdrop switch | lightbox "backdrop switch"; `transparent_png_on_the_card` | looked at |
| d5 SVG and PDF | Supported, advice for the rest | importer "d5"; `svg_*`, `pdf_first_page_on_white` | passed |
| d6 typography, grids, colour | New techniques | `the_words_the_testers_typed_find_a_technique` | passed |
| d7 New board | Always in view | boards "d7" | passed |
| d8 tall pictures | Full width, scroll | lightbox "d8" | passed |
| d9 artist names | Every field searched | search "d9", `every_detail_finds_the_picture` | passed |
| d10 source | Shown and editable | reference and details "t9 d10" | passed |
| d11 Tree and board scope | Tree follows the board | tree and data "d11" | passed |
| d12 Tree in a pitch | Branch zoom | tree "d12" | passed |
| d13 short words | Match at word start | `a_match_starts_at_a_word` | passed |
| e1 dark window | as t1 | as t1 | passed |
| e2 crash recovery | Pending list | `an_unfinished_import_is_offered_back_whole_with_its_names` | passed |
| e3 names after a crash | Pending list | as e2 | passed |
| e4 delete | as p3 | as p3 | passed |
| e5 many at once | as s5 | as s5 | passed |
| e6 folders | Stored, shown, searched | inbox/library "s6 e6"; `each_file_keeps_its_folder` | passed |
| e7 four results | as s10 | as s10 | passed |
| e8 EXR, HDR, PSD, TGA, BMP | Supported | `bmp_and_tga`, `hdr_and_exr_keep_the_exposure`, `exr_shows_the_finished_layer_not_the_first`, `psd_*` | EXR and HDR passed; PSD, TGA and BMP by tests only |
| e9 depth and atmosphere | New techniques | `the_words_the_testers_typed_find_a_technique` | passed |
| e10 cut JPEGs | Warning | importer "e10 p8"; `a_cut_off_jpeg_is_shown_with_a_warning`, `a_whole_jpeg_gives_no_false_alarm` | passed |
| e11 Dismiss hides Cancel | Progress stays | inbox/library "d5 ... (e11)" | tests only |
| e12 long summary | Grouped, folded | importer, intake and u1.css "e12" | passed |
| e13 closer look | L or double-click | inbox/library "e13" | passed |
| e14 arrow after a technique | Focus on the row | picker "e14" | tests only |
| e15 fog, tile | Match at word start | `a_match_starts_at_a_word` | passed |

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

- Tabs "Callouts" and "Ranked" are now "Tags" and "Related"; "partial tag" is "no technique chosen yet".
- A new technique needs only a name. It goes under the operation used last and can be moved in the Tree.
- In a group of pictures that may be alike, nothing is ticked at the start; in a group that is the same, everything is.
- The version is 1.1.0 and the label "1.1 beta".

Pictures
- The card grey is #777776, the colour the app already used.
- The year is filled only when the file names a camera and an exposure. A museum's photograph of an old print can therefore get the year of the photograph.
- A RAW file's size is that of its preview. A RAW with only a small preview (640 x 424 in the tested Ricoh DNG) is skipped with advice.
- Drawings (SVG, PDF) are given up after 60 seconds; while two of those still run, new ones are refused.

Library
- 11 new techniques (59 in all) and 67 links between them. They reuse existing glyphs until their own are drawn.
- Emptying the Trash also deletes those pictures' lightbox previews, and saves a second time so that the backup no longer lists them.
- Files that could not be deleted are listed in `trash.deleting.json` and tried again at the next open.
- Merge fills empty fields and joins notes. A repeat keeps creator and credit but starts without tags and note.
- Close spelling needs five letters or more and the same first letter.
- A crash list that can be read but is not valid is kept as `imports.pending.json.damaged`.

## Reviews

All by subagents that did not write the code. AGY was not used: paused by the user.

- Trash, merge and import safety: 9 findings, all fixed in 7efdf72.
- Picture decoding, import and rebuild: 12 findings, all fixed (652e1a2, 4fedddd, 80164eb, 267650d). The worst: "Add them to the Inbox" found nothing after any save.
- Interface: 15 defects and 6 findings that were only partly fixed, all fixed. The worst: Delete in the tagging panel could move the picture to the Trash.

- The fixes themselves: 6 small findings, nothing that loses or mixes up pictures, all fixed in 9043a46. The worst: Escape closed the whole lightbox although the message said it only lets go of the drawn region.

## Found only in the real app

- The tagging panel's search showed nothing until an operation was chosen. Typing a name is now enough.
- After a crash, "Add them to the Inbox" worked for 25 seconds without a sign of it. It now says so.
- The lightbox showed the region actions with no region selected, in release builds only: the CSS minifier folds a list with `:has()` into `:is()`, which outweighed the rule for `[hidden]`. One global rule now always wins.
- A still and an animation with the same first frame were called the same picture. They no longer are.
- Two files with one name and different types were told apart by nothing. The notice now adds the type.
- In a zoomed Tree branch with many techniques the pictures covered the lower names. The gap now grows with the branch, and at the normal window size every technique shows its name; at 960 px wide a few still hide for lack of room.

## Found only by the Linux build

- Text in an SVG vanished on a computer without Arial or Times. Horus now takes a font that is there, and its own font as the last choice.

## Final check

- Windows, the build of GitHub run 51390831447 (ad7d28c), unpacked from its installer: every scripted check passed.
- Tests on GitHub in the same run: Windows, Linux and macOS pass. The app itself was opened on Windows only.
- Not checked with a real file: PSD, TGA and BMP pictures, and the RAW types CR3, RAF, ORF, RW2, PEF and SRW. Speed with 10,000 pictures was not measured.
