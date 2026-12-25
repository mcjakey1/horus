<p align="center">
  <img src="docs/images/icon.png" alt="The Horus app icon: four colored dots in a white frame on a dark tile" width="128">
</p>

<h1 align="center">Horus</h1>

<p align="center">
  <strong>A reference library for artists that connects images by the technique they use.</strong><br>
  Horus keeps your reference images in a local folder. You tag each image with the visual technique it uses. Horus then shows which references are related and why.
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#run-it-locally">Run it locally</a>
</p>

<p align="center">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB">
  <img alt="Rust core" src="https://img.shields.io/badge/core-Rust-B7410E">
  <img alt="TypeScript UI" src="https://img.shields.io/badge/UI-TypeScript-3178C6">
  <img alt="Platforms: Windows, macOS (Apple Silicon), Linux" src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-0078D6">
  <img alt="Release: 1.1 beta, unsigned" src="https://img.shields.io/badge/release-1.1%20beta%20(unsigned)-777776">
  <img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-3DA639">
</p>

<p align="center">
  <img src="docs/images/reference-view.png" alt="The Reference view shows a poster on a gray card, numbered region callouts, and a list of related references" width="860">
</p>

## The problem

An artist collects hundreds of reference images for a project. Folders and mood boards sort these images by subject or by style. They do not show why an image works.

For example, a film still and a poster can use the same silhouette against a light background. A folder keeps them apart. Horus connects them through the technique "Silhouette".

Horus is for illustrators, concept artists, photographers, and designers who keep their own reference collections.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/intro.png" alt="The intro card: the title Horus, the line Your references, and why they connect, and a gray card with four numbered region boxes in the operation colors">
      <br><sub><strong>Intro.</strong> At the first start, a short card shows the main idea: regions of an image, each with a technique. Press a key to skip it.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/details.png" alt="The Details dialog for Divan Japonais, with the fields Title, Creator, Year, Credit, Note, and Source, and the buttons Save and Cancel">
      <br><sub><strong>Details.</strong> Edit the title, creator, year, credit, note, and source of a reference. One save is one undo step.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/images/about.png" alt="The About dialog: the version, the offline statement, the license and source link, the fonts, Third-party notices, and the credits of the demo set" width="640">
      <br><sub><strong>About.</strong> The version, the license with a link to the source code, the fonts, the third-party notices, and the credit of each demo image.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/library-view.png" alt="The Library with eight posters selected, and the commands Tag, Same tags as last, Add to board, Details, and Move to Trash above the grid">
      <br><sub><strong>Library.</strong> Select many images, then tag them, add them to a board, or edit their details in one step.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/present-view.png" alt="Present: one poster of a board on a black screen, with its title, 3 of 8, its credit, and the buttons Previous, Next, Backdrop, Hide text, and Close">
      <br><sub><strong>Present.</strong> Show the images of a board one at a time on the full window. Change the backdrop or hide the text.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/first-run.png" alt="The first-run screen with the library, demo set, and Find similar steps. The Find similar step shows Download: 213 MB and the RAM of the computer">
      <br><sub><strong>First run.</strong> Make a library folder, add the demo set, and decide about Find similar. This step shows the download size and the RAM of your computer.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/value-view.png" alt="The Reference view with Value view on, which shows the poster in grayscale">
      <br><sub><strong>Value view.</strong> Show all images in grayscale to compare light and dark values.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/import-summary.png" alt="A notice that tells how many references Horus added, which file looks cut off, and which file is a picture that the library already has">
      <br><sub><strong>Import summary.</strong> Horus tells you what it added, what it skipped, and why.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/reference-view.png" alt="The Tags tab, with callouts for Silhouette and Crop at the edge, with related thumbnails and scores">
      <br><sub><strong>Tags.</strong> Each numbered callout names a technique and shows related references with a score.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/tree-view.png" alt="The Tree view with one branch, Stand out and Feature, its techniques in a row, their references below them, and Rim light in the inspector on the right">
      <br><sub><strong>Tree view.</strong> Choose a branch to see its techniques with their references. The inspector shows its definition, synonyms, branches, and references.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/tree-edit.png" alt="The dialog 4 references use Rim light, with a list of other techniques and the option to keep the tags with no technique chosen yet">
      <br><sub><strong>Safe delete.</strong> Before Horus deletes a technique, you move its tags to a different technique or keep them with no technique chosen yet.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/galaxy-view.png" alt="The Galaxy with a theater poster selected, edges to its neighbors, and a list of related references with scores">
      <br><sub><strong>Galaxy.</strong> Edges show for the selected reference. The inspector lists related references with a score and a shared technique.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/radial-view.png" alt="The Radial view with Stand out at the center, its domains and techniques on rings, operation tabs at the top, and the operation list on the right">
      <br><sub><strong>Radial.</strong> "Stand out" at the center, with its domains and techniques on rings. Use the tabs to change the operation.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/boards-view.png" alt="The Boards view: the board Harbor light with 8 references as tiles, and a line at the bottom that shows the board and Show all">
      <br><sub><strong>Boards.</strong> The board "Harbor light" has 8 references. Only this board shows in the other views, and the line at the bottom tells you this.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/compare-view.png" alt="Compare: Divan Japonais and Zodiaque (La Plume) side by side, with a score of 0.40 and one shared technique in the middle">
      <br><sub><strong>Compare.</strong> Divan Japonais and Zodiaque ("La Plume"), with a score of 0.40. The shared technique, "Genre quotation", is in the middle. The unique techniques are on each side.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/looks-similar.png" alt="The Reference view for Divan Japonais with the Looks similar tab open. The list shows Jane Avril, Zodiaque (La Plume), Moulin Rouge, La Goulue, and other posters, with no scores">
      <br><sub><strong>Looks similar.</strong> For Divan Japonais, the tab shows posters that look alike, for example Jane Avril. The tab does not show a score or a technique.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/search-similar.png" alt="The search list for silhouette: the techniques Silhouette and Repoussoir, then a Looks similar group with three references and the line Works best in English">
      <br><sub><strong>Search with Find similar.</strong> The technique results are first. Below them, the "Looks similar" group shows references that look like your words. English words give the best results.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/images/settings-find-similar.png" alt="Settings with Find similar on: the switch, Ready · 50 references indexed, Disk space used: 214 MB, Remove model, and the model credit" width="640">
      <br><sub><strong>Settings → Find similar.</strong> The switch turns Find similar on or off. The panel shows the index status, the disk space that the model uses, and Remove model.</sub>
    </td>
  </tr>
</table>

## Features

- **Library view.** The Library shows your images as a grid. **Inbox** has the images without a tag, **All** has each image, and **Trash** has the images that you removed. You can sort by date, name, or folder. The Library keeps your place when you go to another view.
- **Work with many images at once.** Click, `Ctrl`+click, `Shift`+click, or press `Ctrl+A` to select images. Then tag them, give them the tags that you used last, add them to a board, or edit their details. Each command is one undo step. In the Inbox, `Ctrl+Enter` adds the tags and goes to the next image.
- **Undo and redo.** Press `Ctrl+Z` to undo a change and `Ctrl+Y` to do it again. A line tells you what changed, also if the change was in a different view.
- **Trash.** Press `Delete` in the Library to move images to the Trash. **Restore** brings back the tags, the notes, the links, and the position in the Library and on each board. Only **Empty Trash…** deletes the copies that Horus made. Horus never deletes your source files.
- **Find duplicates.** This command finds the same image in different files, and images that look almost the same. You choose what to keep. A merge keeps all tags, notes, links, and boards.
- **Technique tags in four levels.** Each tag has an operation, a domain, a technique, and a reference. An example is "Differentiate → Feature → Silhouette".
- **Region tags.** You can tag one part of an image. The callout box shows the region on the image. **Use this region on its own** makes a new image from the region and links it to the source image. To correct a region, click it in the lightbox. Then drag it or one of its edges, or use the arrow keys and press `Enter`.
- **Related references with a score.** Horus compares the tags of two references. Rare techniques count more than common techniques. A score of 1.00 means that the two references have the same techniques. The score uses cosine similarity with IDF weights.
- **Search by idea.** Type a plain word, for example "moody" or "backlit". Horus finds the techniques that match, through their names, synonyms, and descriptions. It also finds references by title, artist, note, folder, credit, and year. You can type a name without its accents, and in British or American spelling. Some techniques also have their German, French, Spanish, and Italian names. If there is no exact match, Horus looks for a close spelling and tells you which word it used. **Show all** opens all matches in the Library.
- **Find similar (optional).** Horus can also find references that look alike. It uses a local image model, Google SigLIP, on ONNX Runtime. You turn it on in the first run or in Settings. Horus then downloads the 213 MB model one time.
- **"Looks similar" tab.** In the Reference view, this tab shows the references that look like the current reference. The results are about the look of the image, not about technique. While the index runs, the tab tells you how many images Horus looked at.
- **"Looks similar" in search.** When Find similar is on, the search list has a "Looks similar" group below the technique results. Horus does not show a score for these results.
- **Drop an image to search.** Drag an image file onto the drop target next to the search box. Horus shows the references that look like it. Horus does not import this image.
- **Settings.** Select the gear to open Settings. There, you turn Find similar on or off and see the download and index progress. You can also pause the index or remove the model. A paused index stays paused when you start Horus again.
- **Tree view.** The Tree shows the taxonomy in four bands, from top to bottom: operations, domains, techniques, and references. The inspector on the right shows the selected item. A breadcrumb at the top of the inspector shows its path. For a technique under more than one branch, this is the branch that you came through.
- **Taxonomy editing.** In the Tree inspector, you can rename an item, write its definition, and add or remove synonyms. Each edit is one undo step. Press `Ctrl+Z` to undo it.
- **Safe delete.** When you delete a technique, Horus shows how many references use it. You move its tags to a different technique, or you keep them with no technique chosen yet.
- **Operations and domains.** A library can have 1 to 9 operations. Each operation has its own ink color. Each domain has an icon.
- **Drag to link.** Drag a technique onto a different branch in the Tree. The technique then also occurs under that branch. Without a mouse, use **Also use under…** in the inspector.
- **Galaxy.** The Galaxy shows all references as points. A force layout puts references with high correlation scores near each other. The layout runs in a Web Worker.
- **Galaxy edges.** The Galaxy draws edges only for the hovered or selected reference. Each edge goes to one of its 8 strongest neighbors.
- **Radial view.** The Radial shows one operation at a time. The operation is at the center. Its domains, techniques, and references are on three rings. Press `1` to `9` to show a different operation.
- **Keyboard control.** In the graph views, `+` and `-` zoom, `0` fits the full graph, and the arrow keys pan. With a selection, the arrow keys move the selection. `Enter` opens the selected reference in the Reference view.
- **Boards.** A board is a named group of references for a project. Press `b` on a reference to open the board menu, then tick or clear a board. You can also make a new board there. In the Boards view, the arrow keys move from tile to tile. Drag a tile, or press `Alt+←` and `Alt+→`, to change the order.
- **Show only this board.** Use this command when a client looks at your screen. It limits the Library, the Related list, Looks similar, Find duplicates, the tag examples, and the search results to the references on the board. The board list shows only this board, and the graph views dim the other references. If a link goes to an image that is not on the board, Horus shows only the number of these links. Only the Trash still shows all its images. A line at the bottom shows the board (and its count in a wide window), with a **Show all** command. The limit stays on when you start Horus again.
- **Present a board.** Select **Present** or press `F5` to show the board on the full screen, one image at a time. The show starts at the image that you selected. Use the arrow keys or `Space` to move, `H` to hide the text, `B` to change the background, `V` for the value view, and `Esc` to stop. A very tall image fills the width, and `↓` scrolls through it. A small image shows at four times its size or less.
- **Export a board.** Horus copies the original files of a board into a new folder, for example `Harbor light 2026-12-23`, inside the folder that you select. The files have numbers in board order, for example `1 - Title.jpg` and `2 - Title.jpg`. It also writes `credits.txt`. Each export makes its own folder: a name that exists gets ` (2)`. Horus tells you which image files are missing or changed. **Show in folder** opens the parent folder in the file manager, with the export folder selected.
- **Links that you draw.** Link two references and write why they are connected. Press `k`, or drag the link handle onto a different reference. The link panel finds a reference by its title, artist, or note. It keeps a reason that you did not save, until you come back to that image. Two references can have only one link. Your links show first, under "Linked by you". They never change a score.
- **Lightbox.** Press `l` to see the image at full size. Zoom with the mouse wheel or `+`, `-`, `0`, and `1` (100%). Pan with `Space`+drag or the middle mouse button. Region tags show as outlines; move the pointer over one, or press `Tab`, to see its name. Press `o` to hide the outlines. If you open it from the Library or from a board, the left and right arrow keys show the previous and next image.
- **Lightbox preview.** The lightbox shows JPEG, PNG, WebP, and GIF files at full size, up to 16,384 px and 120 megapixels. For other file types, larger images, and CMYK images, Horus makes a preview one time and keeps it in the app's cache folder. A note tells you what you see. At 100%, one image pixel is one screen pixel.
- **Compare.** Shift-click a different reference in the Reference view, in the Galaxy, or in the list of the Galaxy. Compare shows the two references side by side. The shared techniques are in the middle. The unique techniques are on each side. Press `v` for the value view, `x` to change the sides, and `Esc` to close.
- **Value view.** Press `v` in any view to show all images in grayscale. The status bar, the lightbox, and Present also have a control for it. The gray of each color is its real brightness (luminance).
- **Animated images.** A GIF has a badge in the grid. It plays in the Reference view, Compare, Present, and the lightbox. Press `p` to stop it or start it.
- **Transparent images.** Transparent images show on the neutral gray card. In the lightbox, you can change the background to white, black, or a checkerboard.
- **Safe import.** Horus copies each image into the library and does not change the original. It finds duplicates through a BLAKE3 hash. If a file is the same as an image that you have, Horus names the two files, and **Add anyway** keeps the second one as its own reference. It makes 256 px and 1024 px thumbnails.
- **Many small imports.** Images that you add less than 15 seconds apart share one notice and one note. A pasted image gets its name from the web page. If you start to type a note and add more images, Horus saves the note with the first images.
- **Many file types.** Horus reads JPEG, PNG, WebP, GIF, TIFF, BMP, TGA, HDR, EXR, PSD, PSB, SVG, PDF (first page), and camera RAW. For a RAW file, Horus shows the preview that the camera put in the file. If a RAW file and a JPEG file have the same name, Horus adds only the JPEG.
- **Data from the file.** Horus reads the creator and the credit from the file, and the year of camera photos. It keeps the name of the source folder. It sorts numbers in file names as numbers.
- **Correct color and orientation.** Horus converts RGB, CMYK, and grayscale color profiles to sRGB. It applies the EXIF orientation of phone photos.
- **Safe saves.** Horus writes each save to a temporary file first. It keeps a backup copy of the last good library file. It can open a library from its backup. If a save fails, Horus tries again every 5 seconds. If the library file is damaged, Horus keeps it as `library.damaged.json` before it writes a new one.
- **Safe close.** If you close the window while a text is not saved, Horus asks you first. If an export is not complete, Horus waits for it. If the wait is too long, close the window again.
- **Demo set.** The app includes 50 public-domain works with suggested tags. Use them to learn the app before you add your own images.
- **Local and offline.** Horus does not use a server or an account. The library is a folder that you own. The only network use is the one model download for Find similar.
- **Intro card.** At the first start, a short animation shows the main idea of Horus. Press a key or click to skip it. **Help → Play intro** shows it again. With reduced motion, Horus shows the last frame only.
- **App menu and About.** The menu has **Open library folder**, **Play intro**, **About Horus**, and **Verify image files…**. About shows the version, the license, the fonts, the third-party notices, and the credit of each demo image.
- **Details.** Select **Details…** on a reference to edit its title, creator, year, credit, note, and source link. The title cannot be empty. Each save is one undo step. If you press `Esc` with changes in a field, Horus asks you first.
- **Library checks at the start.** Horus deletes temporary files that a stopped save left. It finds images that are in `images/` but not in `library.json`, and it can add them back. After an import that stopped, it adds them back with their names. It makes thumbnails again if they are missing.
- **Verify image files.** **Help → Verify image files…** compares each image with its BLAKE3 hash. It shows progress, and you can cancel it. It names the images whose file is missing or changed.
- **Repair.** If an image file in the library is missing or damaged, add the original again. Horus puts it back in its place. It keeps a changed file next to the correct one, with `-changed` in its name.
- **One instance.** If you start Horus a second time, the open window comes to the front. A second copy does not open.
- **Import progress.** A long import shows its progress and a **Cancel** button. After a cancel, Horus tells you how many files it did not add.
- **Window position.** Horus opens with the size and the position that its window had before.
- **Technique glyphs.** Each technique has a small line drawing. The drawings show in the tag picker and the inspector.
- **Narrow windows.** At a width of 760 px or less, the views stack: the canvas is above the inspector, and the view tabs have their own row.
- **Light and dark themes.** Horus follows the theme of your system until you select a theme. The image card stays the same neutral gray in both themes. This keeps the colors of your references accurate.

## How it works

```mermaid
flowchart LR
  A[Image files] --> B[Copy and hash]
  B --> C[Thumbnails and color]
  C --> D[library.json]
  D --> E[Technique tags]
  E --> F[Correlation index]
  F --> G[Related list]
```

1. **Import.** Select images or a folder. Horus copies each file into `images/` and gives it a hash name.
2. **Prepare.** Horus makes two thumbnails for each image. It converts the color to sRGB.
3. **Save.** Horus records each reference in `library.json`. It writes a backup before each save.
4. **Tag.** You tag each reference with techniques in the Library view or in the Reference view. The demo set comes with suggested tags.
5. **Index.** Horus counts how often each technique occurs. Rare techniques get a higher weight.
6. **Relate.** Horus compares the tag sets of two references. It shows the strongest matches first.

### Find similar

```mermaid
flowchart LR
  A[Turn on] --> B[Download and verify]
  B --> C[Load the model]
  C --> D[Index thumbnails]
  D --> E[embeddings.bin]
  E --> F[Looks similar]
```

1. **Turn on.** You select **Turn on now** in the first run, or you turn on the switch in Settings.
2. **Download.** Horus downloads the model files from Hugging Face, at one pinned revision. It checks the SHA-256 of each file. If you quit during the download, the download continues from the same point at the next start.
3. **Load.** Horus loads ONNX Runtime from the app folder, and then the model. The model uses the CPU only.
4. **Index.** Horus makes a list of 768 numbers (a vector) from the 1024 px thumbnail of each reference. It saves the vectors in `embeddings.bin` in the library folder. New imports go into the index automatically.
5. **Search.** Horus compares the vectors by cosine similarity. It shows only the results above a minimum value: 0.55 for image to image, and 0.05 for words to image.

The model files are in the app's local data folder, in `models/siglip-b16-224-q8/`, and all libraries use the same files. On Windows, this folder is in `%LOCALAPPDATA%`.

### The library folder

| Item | Contents |
|---|---|
| `library.json` | All references, tags, links, and boards, and the Trash |
| `library.bak.json` | The last good copy of `library.json` |
| `library.damaged.json` | A damaged `library.json` that Horus kept for you (only after a problem) |
| `taxonomy.json` | The operations, domains, and techniques for this library |
| `images/` | Copies of the original images, named by their BLAKE3 hash |
| `thumbs/256/`, `thumbs/1024/` | Thumbnails in two sizes |
| `imports.pending.json`, `trash.deleting.json` | Work that is not complete yet. Horus uses these files after a crash |
| `embeddings.bin` | The Find similar index (only when Find similar is on) |

If you select a folder that contains other files, Horus makes the library in a `Horus Library` subfolder. It does not change your other files.

Horus 1.1 changes the format of `library.json`. It opens a library from Horus 1.0 and changes it one time. After that, Horus 1.0 cannot open the library.

## The taxonomy

The seed taxonomy has 4 operations, 6 domains, and 60 techniques. The four operations are:

| Operation | Plain label |
|---|---|
| Differentiate | Stand out |
| Group | Hold together |
| Sequence | Lead the eye |
| Infer | Make them think |

A technique can occur under more than one operation and domain. The full taxonomy is in [`taxonomy/taxonomy.json`](taxonomy/taxonomy.json), with a description and citation for each technique.

## The Find similar model

| Item | Value |
|---|---|
| Model | Google SigLIP base, patch 16, 224 px (Apache-2.0), 8-bit ONNX export `Xenova/siglip-base-patch16-224` |
| Download | 213,373,093 bytes (213 MB), one time, from Hugging Face |
| Runtime | Microsoft ONNX Runtime 1.31.1 (CPU), in the installer |
| Installer size | Windows: about 30.0 MiB (NSIS) and 35.3 MiB (MSI). The model is not in the installer. |

These values come from the Plan 5 checks on a Windows 11 computer with 16 GB of RAM:

| Check | Result |
|---|---|
| Index the 50 demo references | About 14 s (release build) |
| Index 2,500 references | About 12.3 minutes, at 0.295 s for each image (debug build) |
| Peak memory of `horus.exe` while it indexes | 363 MB |
| Search with words, when the index is complete | 68–110 ms |
| Search with words, while the index runs | 313–359 ms |
| Frame time in the Reference view while the index runs | 18.8 ms or less |

For all the measured values, read [`app/README.md`](app/README.md#find-similar-verification-numbers-plan-5-task-8).

## Install

The 1.1 installers are not published yet. Until then, build Horus from the source.

Get the installers from the [GitHub Releases page](https://github.com/mcjakey1/horus/releases). The release has a `SHA256SUMS` file. Use it to make sure that your download is correct.

| System | File |
|---|---|
| Windows 10 and 11 (x64) | `Horus_1.1.0_x64-setup.exe` or the `.msi` file |
| macOS 11 and later (Apple Silicon) | `Horus_1.1.0_aarch64.dmg` |
| Linux (x64) | The `.AppImage` file or the `.deb` file |

The 1.1 beta is not code-signed. When you open Horus for the first time, Windows and macOS show a warning. This warning does not mean that Horus is not safe. [`docs/release/INSTALL-UNSIGNED.md`](docs/release/INSTALL-UNSIGNED.md) tells you how to check the download and how to open Horus on each system.

## Run it locally

### Prerequisites

- Windows 10 or Windows 11
- [Rust](https://rustup.rs/) (stable, MSVC toolchain)
- Visual Studio Build Tools with the "Desktop development with C++" workload
- [Node.js](https://nodejs.org/) 24
- Microsoft Edge WebView2 (Windows 11 has it)

### Start the app in development mode

1. Open a terminal in the `app` folder.
2. Install the packages:

   ```bash
   cd app
   npm install
   ```

3. Get ONNX Runtime for Find similar. This command downloads the library one time, checks its SHA-256, and puts it in `src-tauri/ort/`:

   ```bash
   npm run fetch:ort
   ```

4. Start the app:

   ```bash
   npm run tauri dev
   ```

5. On the first-run screen, select **Create a new library…**.
6. Keep **Start with the demo set** selected.
7. For Find similar, select **Turn on now** or **Not now**.
8. Select **Begin**.

### Run the tests

```bash
cd app
npm test
cd src-tauri
cargo test
```

### Make the Windows installers

1. Open a terminal in the `app` folder.
2. If `src-tauri/ort/` is empty, run `npm run fetch:ort`. The installers include this ONNX Runtime library.
3. Make the release build:

   ```bash
   npm run tauri build
   ```

4. Find the installers in `app/src-tauri/target/release/bundle/`:
   - `msi/Horus_1.1.0_x64_en-US.msi`
   - `nsis/Horus_1.1.0_x64-setup.exe`

The installers are not signed. Windows SmartScreen can show "Windows protected your PC". To continue, select **More info**, then **Run anyway**.

## Project status

Horus is a beta. The project has seven plans in [`docs/superpowers/plans/`](docs/superpowers/plans/).

| Plan | Scope | Status |
|---|---|---|
| 1 | Foundation: library, import, related references, search, first run, Windows build | Done |
| 2 | Tagging, Inbox, undo and redo, drag and drop, library menu | Done |
| 3 | Tree, Galaxy, and Radial views; taxonomy editing | Done |
| 4 | Boards, Lightbox, Compare, and links between references | Done |
| 5 | Find similar (local SigLIP image model) and Settings | Done |
| 6 | Intro, app menu, About, Details, library checks, macOS and Linux builds, release checks | Done: released as 1.0 beta (unsigned) |
| Artist update | 67 findings from a test with five artist roles: Trash, selection of many images, Present, more file types, color, search, and crash recovery | Done: 1.1 |
| User stories | 124 findings from 50 user stories in five artist roles. The [report](docs/superpowers/qa/2026-12-24-horus-user-stories.md) lists each story with its result | Done: 1.1 |

## Architecture

| Path | Responsibility |
|---|---|
| `app/src-tauri/src/library.rs` | Library folder, safe save, and backup recovery |
| `app/src-tauri/src/import.rs`, `pending.rs` | Copy, hash, thumbnails, duplicate check, and the list for crash recovery |
| `app/src-tauri/src/decode/` | One decoder for each file type, color conversion, orientation, and the data in the file |
| `app/src-tauri/src/edit/trash.rs`, `duplicates.rs` | Trash, merge, and Find duplicates |
| `app/src-tauri/src/taxonomy.rs` | Load and validate the taxonomy |
| `app/src-tauri/src/correlate.rs` | Related-reference scores and the Galaxy edges (`graph_edges`) |
| `app/src-tauri/src/search.rs` | Search by idea |
| `app/src-tauri/src/edit.rs`, `history.rs` | Validated edits to tags and the taxonomy, with undo and redo |
| `app/src-tauri/src/commands.rs` | Tauri commands that the UI calls |
| `app/src-tauri/src/commands/taxonomy_edit.rs` | Tauri commands for taxonomy edits |
| `app/src-tauri/src/export.rs` | Board export to a folder, with `credits.txt` |
| `app/src-tauri/src/demo.rs` | Demo set seed |
| `app/src-tauri/src/integrity.rs` | Library checks at the start: temporary files, images not in the library, missing thumbnails, and hash verification |
| `app/src-tauri/src/menu.rs` | The native app menu (File, Edit, and Help) |
| `app/src-tauri/src/similar/` | Find similar: the model table, the download, the SigLIP encoder, the index store, the indexer, and the error text |
| `app/src-tauri/src/commands/similar.rs` | Tauri commands and status events for Find similar, and the index start and stop around a library change |
| `app/scripts/fetch-ort.mjs` | Downloads and checks the pinned ONNX Runtime library (`npm run fetch:ort`) |
| `app/src/` | TypeScript UI: Reference view, first run, and import |
| `app/src/graph/` | Graph engine: camera, culling, level of detail, texture cache, layouts, PixiJS scene, and the force-layout worker |
| `app/src/views/` | Tree, Galaxy, and Radial views, the inspector, the move-tags dialogs, and the technique form |
| `app/src/boards/` | Boards view, the board menu, the board scope line, and export |
| `app/src/inbox/`, `app/src/duplicates/` | Library view and the duplicates panel |
| `app/src/present/` | Present: one image at a time on the full screen |
| `app/src/links/` | Link editor |
| `app/src/compare/` | Compare view |
| `app/src/lightbox/` | Lightbox: zoom and pan (`zoom.ts`), and the tag picker docked in the lightbox (`dock.ts`) |
| `app/src/similar-ui.ts`, `app/src/settings/` | The "Looks similar" tab, the drop target, the status line, and the Settings panel |
| `app/src/modal.ts` | The shared dialog behavior: focus stays in the dialog, and `Esc` closes it |
| `app/src/glyphs/` | The technique glyphs (`glyphs.json`) and the code that shows them |
| `app/scripts/release-check.mjs` | Release checks: no remote URLs, no inline styles, no third-party marks, and the open release gates |
| `app/scripts/notices.mjs` | Makes `THIRD_PARTY_NOTICES.md` from the licenses of the Rust and npm packages |
| `.github/workflows/release.yml` | CI builds for Windows, macOS, and Linux, and a draft release for a `v*` tag |
| `taxonomy/` | Seed taxonomy and its check script |
| `demo/` | Demo images, manifest, and rights record |
| `prototype/` | HTML prototype of the Reference view |
| `scripts/make_perf_library.py` | Synthetic 2,500-reference library for the [performance check](app/README.md#performance-check) |

For the product design, read [`SPEC.md`](SPEC.md), [`PRODUCT.md`](PRODUCT.md), and [`DESIGN.md`](DESIGN.md).

## Limits

- The beta is not code-signed. Windows and macOS show a warning at the first start. Read [`docs/release/INSTALL-UNSIGNED.md`](docs/release/INSTALL-UNSIGNED.md).
- On macOS, Horus supports Apple Silicon only, on macOS 11 and later. Find similar needs macOS 14 or later. There is no build for Intel Macs.
- On Windows, Find similar needs the Microsoft Visual C++ Redistributable (x64). Most computers have it.
- Only CI builds and tests the macOS and Linux versions. We tested the Windows version by hand.
- Horus does not read HEIC files. Export these files as JPEG.
- Horus does not develop RAW files. It shows only the preview in the file. It skips a RAW file that has only a small preview.
- A CMYK file without a color profile shows approximate colors. Horus tells you this.
- For PSD files, Horus needs the flat image that Photoshop saves with "Maximize Compatibility".
- Compare opens from the Reference view and the Galaxy only. It does not open from the Tree or the Radial.
- **Show in folder** opens the parent folder and selects the export folder in it. It does not open the export folder.
- At the zoom that fits the full graph, the Tree and the Radial show only the names that have space. Zoom in to read the other names.
- In the Tree, **Show all references** draws the references of each technique as one thin column.
- On x86 computers, Find similar needs a processor with AVX2. Without AVX2, Settings tells you that the processor cannot run Find similar.
- Find similar search with words works best in English.
- While the index runs, a search with words can be slower (about 0.3 s).
- The first search with words after a start takes up to 0.9 s, because Horus loads the text part of the model at that time.
- Nobody has tested the installers on a computer without a network connection yet.

## Data and privacy

- Horus does not send your data over the network.
- Find similar downloads its model one time, from Hugging Face. It does not send your images or your search words. The model runs on your computer.
- Find similar is off until you turn it on. When you turn it off, the model stays on disk. **Remove model** in Settings deletes it.
- Horus does not change your original image files. It copies them into the library folder.
- All library data stays in the library folder on your computer.
- Horus uses `tauri-plugin-opener` only to show an export folder in the file manager.
- Lightbox previews stay in the app's cache folder on your computer.

## Credits

- **Demo images:** The Art Institute of Chicago (CC0) and the Library of Congress (no known restrictions on publication). Each item has its rights record in [`demo/README.md`](demo/README.md).
- **Fonts:** Source Serif 4 (Adobe) and Red Hat Mono (Red Hat), under the SIL Open Font License 1.1.
- **Taxonomy:** The seed technique names come from the Iris™ taxonomy by Modern Art Direction. The descriptions and links are original. [`SPEC.md`](SPEC.md) §7 records the IP position. [The G2 review](docs/release/evidence/g2-iris/review-2026-11-28.md) compares the shipped taxonomy with the reel. It is not legal advice.

## License

Horus is free software under the [GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`). If you give a copy of Horus to other persons, or let them use a changed version over a network, you must also give them its source code. The source code is at [github.com/mcjakey1/horus](https://github.com/mcjakey1/horus).

The third-party parts keep their own licenses. See `app/THIRD_PARTY_NOTICES.md`.
