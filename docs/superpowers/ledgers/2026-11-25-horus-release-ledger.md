# SDD ledger — plan: docs/superpowers/plans/2026-11-25-horus-release.md
Branch plan6-release (worktree .worktrees/plan6-release), rebased on main 852b6ca (Plan 5 done). Cap 55% weekly (warn 53%). Start usage 43%.
Team: controller -02; -bb (preflight, amender, implementer), -4a implementer, -b5 QA (Mara + AGY #3). Reviews = controller subagents; AGY #2 per task (via agent-logs/agy-run.sh). Design advisor: Kimi K3 out of quota -> Claude + impeccable stand-in.
User limits: no WIP push / tags / releases without asking (asked: back up plan6-release?); T7 signing, T9 gates, T10 cut = user. Mac/Linux/clean-Windows checks NOT CHECKED here.

## Preflight
Scan (-bb): 4 BLOCK, 13 REWORK, 9 COS, 24 deferred. Rulings in docs/superpowers/plans/plan6-preflight-rulings.md (AGY #4 PASS WITH FIXES applied). Plan amended 6de40f1..9ae5af9; delta vs Plan 5 final + Plans 1-4 design review folded: 2b14236, ab2fb86 (AGY PASS WITH FIXES applied).
Controller accepts -bb's delta decisions: similar::retry for rebuilt thumbs; rebuild takes hold_gate per image; six-lock order; modal.ts holdModal shared by Settings/move dialog/About; G9 VC++ terms user gate.
Rulings (controller): T3 notes wireSimilar({search, openSettings}); Plan 5 deferrals into 3b: N1 raw text in firstrun.ts:239 -> copy; N2/N3/N5 cosmetics; split vision/text encoder locks (two mutexes inside the encoder) so text search doesn't wait on indexing. findSimilar stays off after a network error (ruled in Plan 5).
P6 T1 (-4a) rulings: checkBundle wholly T5 (R8 owned T5/T6); in-app CSP check cleared (-4a holds app dirs). T2 (-bb) unit-only until released.
Plan fold f8a419d (-bb). T1 -> -4a (p6-t1 from f8a419d). T2 -> -bb (p6-t2 from f8a419d), started.
T1 Step 4 in-app CSP check 32/32 + Tree texture (-4a); app dirs released. -bb may run app.
T2 committed (-bb) p6-t2 2a6b103: cargo 337/4 ign, clippy, tsc, vitest 666. -bb holds app dirs for single-instance check.
T1 DONE by -4a: p6-t1 3c8b654 (AGY #2 PASS r3; vitest 686, cargo 320; in-app CSP 32/32, 0 violations, Find similar on/off ok). Task review subagent in flight. T3 -> -4a (p6-t3 from p6-t1).
T1 task review: APPROVE WITH FIXES (4 low scanner holes: userinfo host, case-insensitive URL/style, remote/toml/inline capabilities, empty resource globs) -> -4a.
T1 review fixes 42a5fa2 (vitest 691). T1 MERGED into plan6-release 08237dd. T1 DONE.
T2 single-instance check PASS (-bb); app dirs released. AGY #2 next.
T3 DONE by -4a: p6-t3 16c8c11 (12 jsdom cases on real index.html incl Plan 5 surfaces; all fail with esc no-op; AGY #2 PASS r2; vitest 703). Accepted without separate task review (test-only + one aria-label; bite proven; AGY PASS). MERGED f1f63a4. T4 must add an About case.
T2 DONE by -bb: p6-t2 d7749b7 (AGY #2 PASS WITH FIXES, 5 fixed; cargo 339, vitest 668; single-instance PASS). Task review subagent in flight. Rulings: orphan copy change -> 3b; verify_hashes command -> T4; indexed overcount -> 3b; PIXI textures reload on next mount (T8 note); -bb left a Notepad open (tell user). T4 -> -bb after T2 merge.
T4 prep (-bb). Rulings: design pass Step 3 = Claude+impeccable stand-in proposes, -bb implements in tokens/CSS, PENDING USER APPROVAL (SPEC §8 "done with you"); branch p6-t4 after T2 merge; -4a commits modal.ts + D15 progress early for T4; D17 stays T4.
3b Step 3a DONE by -4a: p6-t3b 6481cf7 (F1-F12, tests red-first for F1-F11; vitest 711). Design review (Claude+impeccable) in flight. -4a continues 3b steps.
T2 task review: APPROVE WITH FIXES (undone import offered as orphan -> ruling (a) mtime newer than library.json, never delete; test rename/strengthen; early-buffer test; empty copy). T8 note: img re-fetch after 404 in WebView2/WebKit. -> -bb.
3b Step 3a design review (Claude+impeccable): APPROVE WITH FIXES, 10 items (P1 F5 label offsets world vs screen; F3 per-side Lightbox buttons = controller ruling). -> -4a, plus screenshot check for .lab-actions vs callout badges.
T2 review fixes a4a615c (-bb; cargo 341, vitest 669). T2 MERGED 7ddb0c8. T2 DONE. T4 -> -bb (p6-t4 from 7ddb0c8).
Combined tree 7ddb0c8 ALL GREEN (-bb): cargo 341/4, clippy, tsc, vitest 713 exit 0, build, release-check pass (gate-file warning only). T4 under way.
p6-modal ea34035 (-4a): holdModal + D15 import progress/cancel, early commit for T4 (vitest 721, cargo 342). Ruling: Galaxy uses a persistent aria-live line outside the re-rendered inspector.
USER: Kimi stopped. Design judge = session -0c (impeccable), judges whole app (Plans 1-6) after Plan 6 done; briefed, standing by.
3b Step 3a design fixes DONE (-4a): p6-t3b d6e917d (10 items + live line + orphan copy; badge check 0 overlaps in 20 views wide/760 after top:6px; vitest 730). Merged T2 + p6-modal. -4a continues 3b steps (Plan 5 leftovers, D-items, C8). 3b AGY + merge when whole task done.
T4 progress (-bb): p6-t4 41bd7ca, 8d137c6 (p6-modal merged), b2cb6b2 (menu, intro_seen, verify_image_files, scoped open-path grant, About on holdModal); cargo 347, vitest 746, release-check pass; clippy pending (shared target). Notes: About demo rights wording -> G3 user confirm; macOS menu untested (T6/T8); design pass stand-in in progress.
3b DONE by -4a: p6-t3b 9ca74ee (AGY #2 PASS r2; vitest 738, cargo 351). Focused Rust review subagent in flight (encoder split, indexed, N5, D13, D19). T8 manual rows: F5 labels, D2, N3, D9 position, real Ctrl+Z. Usage 49%.
T5 scope rulings: plumbing only w/ placeholder glyphs/icon (checkGlyphs fails only --final); notices generator script + test, CI installs cargo-about/license-checker; B4 clean-machine spike NOT CHECKED if Sandbox off (not enabling); budgets measured in T8 release build.
USER 2026-11-28: cap raised to 65% (warn 63%).
3b Rust review: APPROVE WITH FIXES (remove_model waits for encoder Arc holders, doc nit, export raw OS text, double save prefix) -> -4a.
T4 DONE by -bb: p6-t4 24847d7 (AGY #2 PASS WITH FIXES, 7 fixed; cargo 347, vitest 750). Design pass (intro "The first specimen", D17 #1E915C 4.53:1, drift fixes) PENDING USER APPROVAL; proposal to be committed as docs/superpowers/plans/plan6-design-proposal.md. Accepted without separate task review (AGY 7 fixes; QA exercises). T6 -> -bb (write only, no push).
T4 MERGED 85f17d9 (from p6-t4 4727b73).
T6 WRITTEN by -bb: p6-t6 148c8ff (AGY #2 PASS WITH FIXES, 7 fixed; YAML/bash/pwsh parsed; triggers dispatch + v* tags only). Deviations accepted: separate gh release job; job-packed macOS tar.gz; actions pinned by major tag (SHA pinning = follow-up). NOT RUN (needs user OK to push). MERGED 40be9a8.
3b review fixes 469d0c3; 3b merged plan6-release at 09fadd8 (vitest 767, cargo 357). 3b MERGED 8fcf029. 3b DONE. T5 -> -4a from 8fcf029.
T9 docs (-bb): p6-t9 41cc72b (AGY PASS WITH FIXES, 4 fixed). RELEASE-GATES.md G1-G9 all open (USER: G1,G2,G3,G8,G9); release-check --final = 9 problems (expected). INSTALL-UNSIGNED.md written. MERGED e094015. Open decisions (R27, T4 design approval) listed non-blocking.
USER 2026-11-28: R27 RESOLVED - "yes metadata editing should be implemented" (title/creator/year/credit editing in v1). New Plan 6 Task 3c -> -bb.
T3c plan 0a5f2e8 on p6-t3c (-bb). Accepted: reuse Edit::SetField + new Field variants (checks in edit::apply); year free text <=40 (demo has 38 year forms); caps title 1-200, creator 120, credit 400.
Correction: T3c plan commit is 1797f8b (not 0a5f2e8).
T5 DONE by -4a: p6-t5 f0ffc51 (AGY #2 PASS WITH FIXES, 2 fixed; vitest 786, cargo 359). Placeholder glyphs (glyphs.json, 60) - art + tauri icon pending design/user; budgets null until T8; B4 clean-machine NOT CHECKED (Sandbox shares host files). Ruling: accept webpki-roots CDLA-Permissive-2.0 in about.toml (permissive; flagged to user under G8). MERGED ef3eac2.
CI follow-ups (-4a) p6-ci 40797e7, AGY PASS. MERGED 925cd0e. Usage 54%.
T3c UI in (-bb): p6-t3c 216426a + merge e78b60c (cargo 367, vitest 795). Accepted: caps checked in set_field (not apply) so undo of an over-cap imported title works. Note: after T5, Rust needs npm run fetch:ort first (tauri.windows.conf names the VC++ DLLs); README dev step must say so. Design review + AGY next.
USER 2026-11-28: approved all four T4 design items ("yes approve all four"). Recorded in proposal + RELEASE-GATES.
USER wants to test native Explorer drag onto drop zone (T8 row 5a). -4a launching a visible debug app (plan6-release 94b5f37, demo library, Find similar Ready) for the user.
USER OK to push a branch for the GitHub build (T6), "after the build of the app is done". ci/** branch trigger added (local commit). Push held until the app build finishes.
USER: push ci branch option (b) = after all Plan 6 is built (T3c merged + fixes in). Then push ci/plan6-release to trigger the GitHub build.
USER native Explorer drag test (T8 row 5a) at 100% scaling: drop on zone = similar search PASS; drop elsewhere = import route PASS (duplicate reported "already in the library", correct). 125-150% scaling NOT CHECKED (user declined).
T3c DONE by -bb: p6-t3c 7392080 (design review 3 P1 fixed; AGY #2 PASS WITH FIXES, 6 fixed incl EmptyTitle undo panic; cargo 368, vitest 798). P2s (radius, Year 24ch hint, .settings backdrop margin bug) being applied before merge.
T3c P2s 724c09b. T3c MERGED 0009265 (conflict in RELEASE-GATES resolved). All Plan 6 build tasks merged. Pushed ci/plan6-release (user OK, option b) -> GitHub run 46057233814 in progress. Next: T8 QA (-b5) + design judge (-0c).
USER art: icon v2 (operation-ink dots in frame, transparent) + 60 glyphs (currentColor, valid) committed plan6-release 66f5692 (tsc, vitest 798 ok; --final no placeholder problems). User cancelled CI run 46057233814; re-pushed ci/plan6-release -> run 46059699838. Glyphs not yet wired into UI -> -4a p6-glyphs. Main checkout still has stale uncommitted icon edits (eye version) - ask user before discarding.
Glyph wiring (-4a) p6-glyphs 6c91009 (AGY PASS; vitest 799): picker cards + inspector domain icon choices draw glyphs, text kept as aria-label. MERGED aa57871. Cancelled run 46059699838 (pre-wiring), pushed -> run 46061681980. Observation for QA/judge: Tree view at fit still shows overlapping labels (Group/Grouping, Semantic) despite F5 overlap hiding.
CI run 46059699838 (cancelled by user) had failed: macOS compile E0308 similar.rs:115 (sysinfo os_version Result on macOS, cfg code never built locally); Linux 4 mock-IPC tests "not allowed. Plugin not found" (pre-existing tests, first Linux CI). -> -4a p6-cifix. Run 46061681980 will hit the same; let it run for Windows evidence.
CI fixes p6-cifix c829af3 (-4a, unbuilt, CI-verified) MERGED fdc6417; cancelled 46061681980; pushed new run.
T8 QA (-b5): PASS WITH FIXES on Windows release build aa57871 (AGY #3 PWF). F1 picker listbox empty role, F2 About credits focusable -> -4a; F3 Tree label crowding -> -0c judge. Installers NSIS 27,619,376 / MSI 31,784,960. Row 12 uninstall text -> INSTALL-UNSIGNED. Mac/Linux/Win10/clean VM NOT CHECKED. Report merged 0c91aee.
QA fixes p6-qafix f6673a9 (-4a; vitest 801) MERGED 1d6f848.
USER: whole-app design review moved before the build (T5b). Build fixes applied (merged) but no CI build until -0c review + its fixes are in. Cancelled run 46062287972.
Run 46062287972 (cancelled per user order) evidence: macOS compiles now; Linux cargo test PASS (IPC fix proven); Windows cargo test+npm test+build PASS. New: macOS menu test needs main thread (cfg-skip); cargo-about rejects target-lexicon Apache-2.0 WITH LLVM-exception (ruling: accept). -> -4a p6-cifix2, no build until design review done.
T5b design judgement (-0c): 27/40, no P0; P1 760 layout spill + Tree unreadable at fit (F3) -> -bb p6-design with cheap P2s 8,9,11,14 before build. User questions: scope beyond P1s; SPEC 5a "150-350 MB" -> "213 MB"; icon keep.
USER 2026-11-28: (1) design scope = only the 2 P1s before release (cheap P2s already dispatched to -bb proceed; "can wait" items after 1.0); (2) change "150-350 MB" -> "213 MB" (SPEC 5a + find-similar copy); (3) keep the icon; (4) LICENSE = AGPLv3 (controller default AGPL-3.0-or-later per FSF notice; flag). AGPL note: binaries distributed => source must be offered; repo is private -> new release gate.
cifix2 fb6140c (-4a; Windows cargo 368) MERGED 271b947. Not built.
USER: licence AGPL-3.0-only (not or-later) -> -4a. USER: fix ALL design "can wait" items before the build too -> -bb (after P1s). Usage 57%.
USER: cap raised to 70% (warn 68%).
p6-license 14f9b70 (-4a; AGPL-3.0-only LICENSE sha 0d96a4ff, About plain-text source line, G10 user gate, deps compatible; 213 MB copy; vitest 802, cargo 368; AGY PASS) MERGED; comment fix 35d1ca1.
Design #10 (8 small glyphs): needs user redraw (two rows, bigger dots, >=12px tall, no "123" digits); -4a measured, no code fix. #3,#6,#13 done by -bb on p6-design. -4a free.
USER: design reviewer (-0c) redraws the 8 small glyphs in the same style -> p6-glyphs2.
p6-design dc69433 (-bb; all judge findings #1-#9,#11,#13,#14 + refit fix; dropzone kept solid per Line rule; AGY PWF fixed; vitest 803) MERGED 35d1ca1.
p6-design MERGED 934b1f7 (untracked identical judgement file removed first). Shots checked: Tree 1280 no overlaps; Galaxy 760 stacks. Next: -0c glyph redraw -> -0c short re-judge -> -b5 re-check -> CI build.
USER approved glyph redraw. p6-glyphs2 c3bef3b (-0c) MERGED 40af415. Next: -0c short re-judge + -b5 re-check in parallel (no app conflict: -0c screenshots only), then CI build.
Re-check on 40af415 (-b5): no regressions; spot checks PASS (760 stacking, Tree fit, Boards, Compare, Lightbox, Details, glyphs, AGPL, 213 MB). F1/F2 already fixed in f6673a9 (asked -b5 to confirm axe). New F4 nested-interactive picker -> -4a p6-a11y. -0c final look on plan6-final shots.
b5 confirmed: F1/F2 axe-clean on 40af415 (carried over by mistake). Only F4 remains (-4a).
QA report correction commit = 210fa2c (p6-qa-report).
-0c final look: BUILD OK (all 15 findings resolved; dropzone solid agreed). After-build P2-low: Tree domain band 3rd stagger row busy; Compare Shared path wraps mid-name; Tree/Radial small at 760; Boards list column no stack at 760; drop zone covers 03 Technique key. MERGED 1c2afb6. Waiting -4a F4, then CI build.
USER: 5 P2-low items fixed BEFORE build -> -bb p6-design3.
USER away again. Plan: design items + F4 -> -0c look -> CI build to green; no merge to main, no tag/release.
F4 fixed (-4a p6-a11y 542baa0; axe 19->0; vitest 805). Remaining nested-interactive x1 (domain radios inside option) -> fix before build (radios as row under grid).
p6-a11y 564cce2 (-4a; domain row outside option; axe-core 4.10.2 devDependency for tests; vitest 806) MERGED fb7aac2.
Picker domain-row shot (-4a): C:\Users\JAKE\AppData\Local\Temp\claude\53c841e027131a00\93557f5c-19ef-4ac1-8558-2425fbd74a09\scratchpad\domainshot\picker-domainrow-light-1280.png (legend wraps in narrow panel; faint hairline). For -0c quick look together with -bb design3.
USER: fix picker domain-row legend wrap + faint hairline before build -> -4a p6-a11y2.
p6-design3 9240356 (-bb; AGY PWF fixed; vitest 804) MERGED e9bbe3f. Shots D:\Design Second Brain\qa-shots\plan6-design3. Waiting -4a p6-a11y2, then -0c quick look on both, then CI.
p6-a11y2 05165c3 (-4a; vitest 807) MERGED 4459883. -> -0c quick look.
-0c quick look 2: 3 must-fix (Tree 760 3rd-row labels on bar; picker/move-dialog search cancel glyph blue; New technique offered on exact match). Report merged feec136. #1 -> -bb, #2 #3 -> -4a.
p6-picker3 7c9b768 (-4a; name_key match; vitest 809) MERGED 752816b. Waiting -bb tree760.
p6-tree760 297514f (-bb; bars as rank obstacles; vitest 808) MERGED 0e21336. Label clipped at 760 right edge -> fix too (user wants all).
p6-tree760b 06d6b14 (-bb): root cause = PIXI text built before Source Serif 4 loaded; scene rebuilds on document.fonts.load. vitest 810. MERGED 579cf07. -> -0c quick look 3, then CI.
-0c quick look 3 (p6-judge4 3c203b6 merged): one must-fix, Sequence op hidden at 760 (ops staggered k%3). Controller: -0c one-liner breaks I1 clash test -> greedy op rows; -> -bb p6-oprows.
p6-oprows 28ecc5a (-bb; vitest 811) MERGED a54e17b; verified tree 760 shot. Design gate clear. Pushed ci/plan6-release for the build.
CI run 46078049599 ALL GREEN: windows, macos-arm64, linux success; release skipped (branch push). Artifacts: windows 59.2 MB, macos 71.4 MB, linux 145.8 MB (zips). Downloading sizes files.
Installer sizes (CI 46078049599): NSIS 27,664,977; MSI 31,846,400; DMG 36,436,429; app.tar.gz 35,238,729; AppImage 111,589,880; deb 34,919,792. Budgets (+10%) committed 81a4a1e. Installers copied to D:\Design Second Brain\builds\plan6-ci-46078049599\ for user manual Mac/Linux tries. Version still 0.1.0 -> T10 bumps to 1.0.0. STOP here per away plan.
USER: release later at home; repo is PUBLIC (verified) -> G10 pass; no certs yet, wants signing taught later; first release shows "1.0 beta" -> -4a p6-version.
p6-version deb6080 (-4a; 1.0.0, RELEASE_LABEL 1.0 beta, checkReleaseLabel, release title from tag, G10 PASSED; vitest 814; AGY PASS) MERGED 293e6e6. Plan 6 local work complete; waiting for user (gates, signing teach-in, tag v1.0.0-beta.1).
USER: cap 80% (warn 78%). Go: gates evidence (G1,G2 -bb; G3,G8,G9 -4a), signing guide page (-0c), then merge main + tag v1.0.0-beta.1 (draft release). User: skip Mac/Linux manual tries; signing guide covers Windows + Mac.
G1, G2 (-bb p6-gates-a 2cc1e9a): both MEDIUM, ticked as accepted on controller assessment under user delegation; not legal clearance. MERGED 474781e.
p6-subtitle 1ee50bf MERGED e8b091b.
Signing guide (-0c) live at http://127.0.0.1:8765/signing.html (server restarted). Notes: Azure Trusted Signing renamed Artifact Signing (artifact-signing-cli); new OV certs need HSM/cloud signing; Artifact Signing individuals US/Canada only.
G3 ticked (AIC 38 live; LoC 12 rest on 11-24 check: release by 12-24), G8 ticked low; G9 NOT ticked (MS distribution terms require end-user protective terms; probable unmet). MERGED 941e265. Ruling: G9 option 1 (ship no Microsoft DLLs; point to official vc_redist).
USER: no code signing yet (cannot pay); release notes now reassure users the unsigned warning is expected and the app is safe (checksum + open source + public CI build) 0b8f33c.
p6-g9 041e933 + QA report MERGED; G6, G7 accepted (row 1a on draft before Publish; row 9 mac/linux post-release). All gates closed: release-check --final PASS (tag v1.0.0-beta.1 simulated), vitest 814, tsc ok. d9afed7. Next: README (-bb), merge main, tag.
Plan 6 MERGED to main 0376de3 (tree == plan6-release; vitest 814, tsc, release-check --final pass; cargo 369 on p6-g9). Pushing main + tag v1.0.0-beta.1.
