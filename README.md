# MuScriptor Studio Remix

Turn a recording into notes you can edit, hear and export. Drop in an audio file, and Studio writes out what each instrument plays, as MIDI, sheet music, guitar or ukulele tablature, and PDFs. It all runs on your own computer.

![The piano roll, with chords, instruments and playback](media/ddimage40.jpg)

| Sheet music | Editing notes |
|---|---|
| ![The Score tab, with chord names and a playhead](media/ddimage41.jpg) | ![Editing one instrument's notes on the roll](media/ddimage42.jpg) |

**Platform status:** Remix has been developed and tested on Windows. The original Studio provides an [Apple Silicon macOS installation](#install-on-a-mac-not-tested) and Linux is expected to work, but Remix has not been verified on those platforms. The screenshots above are inherited from upstream Studio and may not show the latest Remix controls.

## What Remix adds

Remix is an independent fork of [MuScriptor Studio by FartyPants](https://github.com/FartyPants/muscriptor-studio), built around the [MuScriptor transcription engine](https://github.com/muscriptor/muscriptor) by Kyutai and Mirelo. The AI transcription engine and model weights are unchanged. Remix focuses on editing, arranging and combining the resulting music locally.

| Capability | MuScriptor engine | Original Studio | Remix |
|---|---|---|---|
| Audio transcription and MIDI | Yes | Yes | Yes |
| Project library, editable roll, undo, synced score | — | Yes | Yes |
| Guitar/ukulele tabs and chord diagrams | Export tools | Yes | Yes |
| Independent track volume and note velocity | — | — | Yes |
| Move/copy selected notes between tracks | — | Limited | Yes |
| Merge/split notes and octave/key transposition | — | Basic editing | Yes |
| Range, polyphony and fingering validation | — | — | Yes |
| Assisted voice separation | — | Solo splitting | Expanded |
| Custom SF2 instruments and ukulele playback definition | — | — | Yes |
| Native track transfer and score-only projects | — | — | Yes |
| MusicXML/MXL import | — | — | Yes |

### Editing and arrangement

- **Enable Edit mode first** in the piano roll. Select an instrument and click **Edit** before dragging, drawing a selection rectangle or right-clicking notes. Outside Edit mode the roll is used for navigation and playback.
- Select individual notes, Shift-click to extend a selection, or drag a marquee. Right-click selected notes for editing commands.
- Move or copy selected notes to an existing track, extract them into a new track, copy them to a new track, or drag the selection onto a destination track in the sidebar.
- Add blank instrument tracks or delete a track and its part from the instrument pane. Deletions can be undone.
- Adjust independent track volume, mute and solo; edit note velocity separately. Multiple tracks can use the same instrument. Changing a track to an instrument already in use creates a separate numbered track (for example, **Violin 2**) instead of merging the parts.
- Create a **Song Chords** accompaniment from the chord analysis of the entire arrangement, not just the selected instrument. It uses simple guitar-register chord tones and keeps detected sevenths or other common qualities when the full harmony supports them; the new acoustic-guitar track starts at low volume and can be edited or used for guitar/ukulele tablature.
- Transpose selected notes by semitones or octaves (Shift+Up/Down), or transpose the entire song into another key without changing its rhythm. Unpitched percussion is excluded from pitch transposition.
- Merge same-pitch fragments (Ctrl+J), split sustained notes at a snapped position or playhead, and preview cleanup of short, quiet or duplicated notes. Quantization can align selected onsets to the grid.
- Set project tempo and meter, including for score-only projects. Changing the grid does not move existing note timestamps; setting BPM replaces a variable grid with a fixed one.
- Hover over notes that overlap in the piano roll to see their note names and instruments. The tooltip lists up to five notes and indicates when more are present.
- Right-click menus stay inside the browser window even when opened near an edge; longer menus group commands into collapsible sections.
- Adjust the imported recording's level independently from the Recording/Notes balance in the transport. Source audio starts at 40% so it does not overpower the synthesized notes; the slider can be raised or lowered as needed.
- Undo/redo compound note edits and save projects automatically. Right-click a score measure to select its corresponding piano-roll region; direct individual-note editing in the score is not implemented.

### Instrument validation and voice separation

Use the instrument analysis controls to select out-of-range notes, excessive simultaneous notes or unplayable string chords. Configure pitch bounds and maximum polyphony per track, and preview octave folding before applying it.

Split a combined track into independent melodic voices, upper/lower lines, likely melody and harmony, or parts constrained by polyphony and string/fret feasibility. Preview and audition the proposed tracks, assign names and instruments, and optionally retain a muted backup. Separation uses deterministic musical heuristics, not a new AI model; ambiguous assignments may require manual correction.

### Custom instruments and ukulele

Import a local `.sf2` SoundFont and choose a bank/program preset using the custom instrument controls. The existing SpessaSynth engine handles playback and offline rendering. Custom instrument names are retained in MusicXML; ordinary MIDI exports use a configurable General MIDI fallback.

Ukulele has standard G4–C4–E4–A4 and low-G G3–C4–E4–A4 tunings, configurable fret count and pitch range, and four-string tablature. Without a dedicated SoundFont, playback uses nylon-string guitar as a fallback. Custom SoundFont files are stored in browser IndexedDB, not embedded in project or track files; reimport them when moving to another browser or computer. Use samples whose licences permit your intended use.

### Combine recordings into a composition

1. Record or hum each part separately using your preferred recorder, ideally against the same metronome and meter.
2. Transcribe each recording in Studio and correct its notes in Edit mode.
3. Create or open a master project. Use Track Transfer to import directly from saved Studio projects or portable `.mustrack` files. Export selected tracks or selected notes through the Export panel.
4. Choose source parts, destination instruments/names, transposition and placement (original position, measure, cursor or composition end). Align to the destination beat grid or preserve source elapsed timing.
5. Play, edit and export the combined arrangement.

Native transfer preserves exact note data and relevant mixer/instrument metadata without a notation conversion. It does not contain original audio, model weights or SoundFont bytes. Integrated microphone recording and overdubbing are not part of Remix.

### Name, copy and move complete projects

When creating an audio project, edit its name on the start page; the audio filename is only the default. In the project library, **Copy** makes an independent local copy, including the project data, tracks, source audio and revision history.

Use **Export** in the project library to save a complete project as `.muscrmxprj`. This portable archive includes the project's saved files, audio, revision history and referenced SoundFonts. On another computer, choose **Import a complete .muscrmxprj project** on the start page. This is different from `.mustrack`, which transfers tracks without the source audio or project history.

### MuseScore interoperability and printing

Import `.musicxml`, `.xml` or compressed `.mxl` into an existing project or create a score-only project without audio. Select parts, adjust instruments and transpose or align them on import. Native MuseScore files (`.mscz`/`.mscx`) should first be exported as MusicXML from MuseScore.

Remix MusicXML exports include optional native metadata to restore exact editor data when the score content still matches. If another editor changes the score or strips that metadata, import falls back to standard MusicXML. This is not a lossless engraving round trip: tuplet spelling, enharmonic spelling and other notation-only details may change.

Export the edited arrangement as MIDI, MusicXML, rendered audio or a paginated PDF ZIP with full score and individual parts. MuseScore provides engraving; A4 and Letter are supported. Advanced page layout controls are not implemented. Unplayable tablature notes may be omitted from the tab with a `tablature-warning.txt` in the PDF ZIP; they remain in standard notation.

## Requirements

| Component | Purpose |
|---|---|
| Windows installation scripts / uv / Python 3.13 | Standard isolated runtime; Python 3.14 was used during Remix development |
| PyTorch and existing Python dependencies | Installed by the existing installer; no additional Remix Python package is documented |
| NVIDIA GPU (optional) | Faster transcription; CPU mode is available |
| Hugging Face account and accepted model terms | Required to download gated transcription models |
| MuseScore 4 | Sheet music engraving and PDF/MusicXML export |
| Modern browser | Local interface and MIDI synthesis |
| Node.js and npm (developers only) | Rebuild/test the Studio frontend; Node 24 and npm 11 were used during development |
| Custom SF2 SoundFont (optional) | Authentic custom instrument playback |

The repository includes compiled Studio frontend assets. Ordinary users do not need Node.js, npm, pnpm, a separate MIDI synthesizer or a paid API. Initial installation and model/SoundFont downloads require internet access; processing is local after required assets are available.

## Installation for beginners

No programming knowledge needed. You'll click through four steps. Allow **10 to 30 minutes** and **about 7 GB of free disk space**, more if you choose the Large model.

### Step 1: Get permission to download the models

The models are free for non-commercial use, but their makers ask you to accept the licence on Hugging Face.

1. Create a free account at <https://huggingface.co/join> if you don't already have one, and log in.
2. Open the page of each transcription model you want and accept its terms. It says "You need to agree to share your Hugging Face information to access this model": click the button below that text. If you're not sure which to get, use Medium:
   - Medium (highly recommended): <https://huggingface.co/MuScriptor/muscriptor-medium> recommended for most GPU-equipped computers.
   - Small, for computers without an NVIDIA graphics card: <https://huggingface.co/MuScriptor/muscriptor-small>
   - Large, recommended for GPUs with at least 12 GB of graphics memory: <https://huggingface.co/MuScriptor/muscriptor-large> 
3. Open <https://huggingface.co/settings/tokens> and click **Create new token**. Choose the type **Read**, give it any name, and click **Create token**.
4. Click **Copy**, and keep that page open. You'll paste this token in Step 3.

Would rather not make a token? Do items 1 and 2 only, then follow [Download the models without a token](#download-the-models-without-a-token).

### Step 2: Download Studio

1. Open <https://github.com/swiftlineapps/muscriptor-studio-remix>.
2. Select the `feature/advanced-score-editor` branch (if it is not already the default), click the green **Code** button, then **Download ZIP**.
3. Open your Downloads folder, right-click `muscriptor-studio-remix-feature-advanced-score-editor.zip`, and choose **Extract All...**
4. In the box that asks where to extract, it is best to use root of your drive, for example:

   ```
   C:\
   ```

5. Click **Extract**. You now have the folder `C:\muscriptor-studio-remix-feature-advanced-score-editor`.

Tip: Use that folder, not your Desktop or Documents. Those are often synced to OneDrive, and the install is too large for that. A very long folder path also makes the install fail.

### Step 3: Install

1. Open `C:\muscriptor-studio-remix-feature-advanced-score-editor` and double-click **install.bat**.
2. If Windows says "Windows protected your PC", click **More info**, then **Run anyway**.
3. A black window opens. It asks:

   ```
   Models to download [medium tagger]:
   ```

   Press **Enter** to get the recommended ones. Or type the names you want from the table below, with spaces between them, and press **Enter**.
4. It then asks for your token:

   ```
   Paste your token and press Enter (leave empty to skip):
   ```

   Right-click in the black window to paste the token from Step 1, then press **Enter**.
5. Leave the window open while it downloads everything. You can do other things meanwhile. When it says `Done. Start MuScriptor Studio Remix with start-studio.bat`, press any key to close it.

| Type this | Model | Download | Graphics memory (GPU) | Good for |
|---|---|---|---|---|
| `small` | Small | 0.4 GB | 1.5 GB | Computers without an NVIDIA graphics card |
| `medium` | Medium (recommended) | 1.2 GB | 3 GB | Most computers |
| `large` | Large | 5.5 GB | 12 GB | Most accurate, needs a powerful graphics card |
| `tagger` | Instrument detection | 0.3 GB | | The **Detect instruments** button |

Not sure about your graphics card? Press **Ctrl + Shift + Esc**, click **Performance**, then **GPU**: its name is at the top right. Studio finds an NVIDIA card by itself. Without one it uses the processor, which is much slower, so choose `small`.

### Step 4: Start Studio

Double-click **start-studio.bat** in the same folder. Your browser opens Studio by itself. The first start can take a minute.

Keep the black window open while you use Studio. Closing it stops Studio.

### Download the models without a token

You can skip the token and download the model files in your browser instead. You still need the free account and the accepted terms, so do items 1 and 2 of Step 1 and stay logged in to Hugging Face.

1. Do Step 2 and Step 3. When Step 3 asks `Models to download`, type `tagger` and press **Enter**. It won't ask for a token, and it still installs everything else.
2. Open `C:\muscriptor-studio-remix-feature-advanced-score-editor\models`. For Medium or Small, right-click an empty space, choose **New**, then **Folder**, and name it `medium` or `small`. Large needs no new folder.
3. In the browser where you're logged in, click both links for your model. Then move the two files from your Downloads folder to the place shown:

   | Model | Download | Move it to |
   |---|---|---|
   | Medium | [model.safetensors](https://huggingface.co/MuScriptor/muscriptor-medium/resolve/main/model.safetensors?download=true) and [config.json](https://huggingface.co/MuScriptor/muscriptor-medium/resolve/main/config.json?download=true) | `models\medium\` |
   | Small | [model.safetensors](https://huggingface.co/MuScriptor/muscriptor-small/resolve/main/model.safetensors?download=true) and [config.json](https://huggingface.co/MuScriptor/muscriptor-small/resolve/main/config.json?download=true) | `models\small\` |
   | Large | [model.safetensors](https://huggingface.co/MuScriptor/muscriptor-large/resolve/main/model.safetensors?download=true) | `models\`, then rename it to `muscriptor-large.safetensors` |
   | Large | [config.json](https://huggingface.co/MuScriptor/muscriptor-large/resolve/main/config.json?download=true) | `models\` |

4. Want more than one model? Move the first model's files before downloading the next, because every model's files have the same names.
5. Double-click **start-studio.bat**, as in Step 4.

If a link shows an error instead of downloading, you aren't logged in, or you haven't accepted that model's terms yet.

## Install on a Mac (not tested)

**Nobody has run this on a Mac yet**, so expect rough edges. It needs a Mac with Apple Silicon (M1 or later). Intel Macs won't work.

1. Do Step 1 above, to accept the licence and make a token. Or follow [Download the models without a token](#download-the-models-without-a-token): type `tagger` when asked which models you want, and use the folder you extract here in place of `C:\muscriptor-studio-remix-feature-advanced-score-editor`.
2. Open <https://github.com/swiftlineapps/muscriptor-studio-remix>, select the `feature/advanced-score-editor` branch, click the green **Code** button, then **Download ZIP**. Your Mac extracts it into your Downloads folder, or double-click it. Move the folder `muscriptor-studio-remix-feature-advanced-score-editor` somewhere that isn't synced to iCloud, such as your home folder.
3. Open **Terminal**. Type `cd`, then a space, then drag the `muscriptor-studio-remix-feature-advanced-score-editor` folder into the Terminal window, and press **Return**.
4. Install:

   ```bash
   bash install.sh
   ```

   It asks the same two questions as Step 3 above. Paste your token with **Command + V**. When it says `Done`, go on.
5. Start Studio. Your browser opens it by itself:

   ```bash
   bash start-studio.sh
   ```

   Keep the Terminal window open while you use Studio. Next time, repeat item 3, then this item.

Everything stays in the folder, except that MuseScore keeps its settings in your home folder. A MuseScore 4 already in Applications is used if there is one.

## If something goes wrong

Most problems are fixed by running **install.bat** again: it skips what's already done.

| You see | What to do |
|---|---|
| `Install stopped while ...` | Check your internet connection, then double-click install.bat again. |
| `MuseScore could not be unpacked` | The folder path is too long. Move the folder to `C:\` as in Step 2, and run install.bat again. |
| `not allowed yet. Accept its licence at ...` | Open the link it shows, accept the terms as in Step 1, and run install.bat again. |
| `Some downloads are unfinished` | Fix what's listed above that line, and run install.bat again. |
| `No models are installed yet` (in the browser) | Run install.bat and choose at least one model. |
| `Another MuScriptor server is using port 8222` | Close the other black window, then start Studio again. |
| `The MuScriptor server isn't responding` (in the browser) | Double-click start-studio.bat, and keep its window open. |

## Moving to another computer

1. Do Step 2 on the new computer, then Step 3, and type `none` when it asks for models.
2. Copy the `models` folder from the old computer into the new `C:\muscriptor-studio-remix-feature-advanced-score-editor`, replacing what's there.
3. To bring your songs too, copy `studio\data` the same way.

Alternatively, export a complete project as `.muscrmxprj` from the project library and import it on the new computer from the start page. This carries the individual project's saved files, audio, revision history and referenced SoundFonts.

## Updating

Download the new ZIP as in Step 2, and extract it to a new folder. Copy `models` and `studio\data` into it from the old folder, and run install.bat there. Verify the new installation and your projects before deleting the old folder. Custom SoundFonts may need to be reimported if the browser profile or local URL changes.

## Uninstalling

Back up your songs first, then delete the folder. This removes the local application, bundled tools, models and projects. Browser-stored custom SoundFonts and settings may remain; clear site data separately if desired.

## Where things are kept

Most application files stay in this one folder. Imported custom SoundFonts are stored in the browser profile. Nothing is added to the Windows app list or to Program Files.

| Folder | What's in it |
|---|---|
| `.tools` | The tools Studio needs, including MuseScore and your Hugging Face login |
| `.venv` | Python's packages |
| `models` | The models |
| `studio\data` | Your songs |

If MuseScore 4 was already installed on your computer, Studio uses that copy and leaves it as it is.

## Licences

The transcription models are [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/): **non-commercial use only**. The instrument detection model is BSD-3-Clause. The code is MIT licensed, and MuScriptor is by Kyutai and Mirelo.

## For developers: manual install

### Windows

Everything install.bat does, by hand. Open the folder in File Explorer, click the address bar, type `cmd` and press Enter. These commands are for Command Prompt, not PowerShell.

```bat
git clone --branch feature/advanced-score-editor https://github.com/swiftlineapps/muscriptor-studio-remix C:\MuScriptor
cd /d C:\MuScriptor
call .\env.bat
powershell -NoProfile -ExecutionPolicy Bypass -File install\uv.ps1
.tools\uv\uv.exe python install 3.13 --no-bin --no-registry
.tools\uv\uv.exe venv .venv --python 3.13 --managed-python
.tools\uv\uv.exe pip install --python .venv\Scripts\python.exe --torch-backend=cu128 -c install\constraints.txt -e . -r studio\requirements.txt
```

Without an NVIDIA GPU, use `--torch-backend=cpu`. Don't use `uv sync`: it replaces the GPU build of PyTorch with the CPU one.

MuseScore draws the Score tab and the PDFs. Unpack it into this folder, or install it from [musescore.org](https://musescore.org/en/download). Everything else works without it.

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File install\musescore.ps1 -Force
```

Download the models. It asks you to log in to Hugging Face if needed. Name any of `small`, `medium`, `large` and `tagger`:

```bat
call .\env.bat
.venv\Scripts\python.exe -m studio.install_models medium tagger
```

Then start it with **start-studio.bat**.

### Mac (not tested)

Everything install.sh does, by hand, for a Mac with Apple Silicon. Nobody has run these on a Mac yet. Paste them into Terminal:

```bash
git clone --branch feature/advanced-score-editor https://github.com/swiftlineapps/muscriptor-studio-remix ~/MuScriptor
cd ~/MuScriptor
source ./env.sh
curl -LsSf https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL="$PWD/.tools/uv" sh
.tools/uv/uv python install 3.13 --no-bin
.tools/uv/uv venv .venv --python 3.13 --managed-python
.tools/uv/uv pip install --python .venv/bin/python -c install/constraints.txt -e . -r studio/requirements.txt
```

MuseScore draws the Score tab and the PDFs. Install MuseScore 4 from [musescore.org](https://musescore.org/en/download) into Applications. Everything else works without it.

Download the models. It asks you to log in to Hugging Face if needed. Name any of `small`, `medium`, `large` and `tagger`:

```bash
.venv/bin/python -m studio.install_models medium tagger
```

Start Studio from the same folder, then open <http://127.0.0.1:8222/studio/>:

```bash
source ./env.sh
.venv/bin/python -m studio
```

### Downloading the models by hand

On either system, you can download the files from each model's *Files and versions* tab. On a Mac, the folders are the same with `/` in place of `\`.

| Model | File on its page | Goes to |
|---|---|---|
| Small | `model.safetensors`, `config.json` | `models\small\` |
| Medium | `model.safetensors`, `config.json` | `models\medium\` |
| Large | `model.safetensors` | `models\muscriptor-large.safetensors` (renamed) |
| Large | `config.json` | `models\config.json` |
| [Instrument detection](https://huggingface.co/MIT/ast-finetuned-audioset-10-10-0.4593) | `model.safetensors`, `config.json`, `preprocessor_config.json` | `models\tagger\` |

The soundfonts and the beat tracker download into `models\` the first time they're needed. 
### Building and testing Remix

From the repository root, with Node.js and npm installed:

```sh
npm --prefix studio/web ci
npm --prefix studio/web test
npm --prefix studio/web run build
```

On Windows, run backend tests with:

```bat
.venv\Scripts\python.exe -m pytest studio/tests -q
```

On macOS/Linux, use `.venv/bin/python -m pytest studio/tests -q`.

The Studio build runs TypeScript checking and Vite, generating `studio/web_dist`. Commit the regenerated assets with source changes; do not edit generated bundles manually. The separate root `web/` frontend belongs to the upstream engine and uses a different build workflow. pnpm is not required for Remix Studio development.

If Windows npm scripts encounter MSYS2 `uname` errors, check `where uname` and `where sh`; unrelated Unix toolchains on PATH can interfere with native dependency installation. Use a clean development shell rather than removing system tools permanently. Review npm audit findings before changing locked dependency versions.

### Current verification and limitations

The latest development report records 320 passing frontend tests, 340 passing backend tests and a successful production build. These are reported development results, not independent cross-platform certification. Browser-level track import/voice separation tests and separated-score export integration coverage remain outstanding. The ukulele tab part-lookup fix has regression tests, but actual MuseScore engraving was not exercised in that test environment. The report also notes unresolved MusicXML semantic/placement gaps; complex scores should be checked after import. An npm audit finding was reported during initial dependency installation and its resolution has not been verified.

### Credits

Remix extends the original [MuScriptor Studio](https://github.com/FartyPants/muscriptor-studio). The transcription engine is [MuScriptor](https://github.com/muscriptor/muscriptor) by Kyutai and Mirelo. Existing upstream documentation and citation follow below. The code licence and model licences remain distinct; the transcription weights are non-commercial only.


---

The rest of this page is MuScriptor's own documentation.

<p align="center">
  <img src="web/logo_muscriptor_final.png" alt="MuScriptor logo" width="300">
</p>

# MuScriptor

MuScriptor is a multi-instrument music transcription model developed by [Kyutai](https://kyutai.org) and [Mirelo](https://www.mirelo.ai).
It turns a recording into MIDI and into sheet music.
It's the most accurate open-source transcription model.
You can use the model [here](https://muscriptor.kyutai.org) or self-host it using this repository.


[Use it](https://muscriptor.kyutai.org) | [Paper](https://arxiv.org/abs/2607.08168v2) | [HuggingFace](https://huggingface.co/MuScriptor)

<!-- TODO: record the demo GIF (web UI piano roll), save it as assets/demo.gif,
     then uncomment:
<p align="center">
  <img src="assets/demo.gif" alt="MuScriptor web UI: live piano roll while transcribing" width="700">
</p>
-->

## HuggingFace login (required)

To use MuScriptor locally, you first need to log into [HuggingFace](https://huggingface.co/MuScriptor)
and accept the CC BY-NC 4.0 license.

1. Accept the model license on the model page for the [small](https://huggingface.co/MuScriptor/muscriptor-small),
   [medium](https://huggingface.co/MuScriptor/muscriptor-medium) or [large](https://huggingface.co/MuScriptor/muscriptor-large) model
   (access is granted automatically).
2. Authenticate on your machine:

   ```bash
   uvx hf auth login
   ```

   or set a token (create one at
   [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens)):

   ```bash
   export HF_TOKEN=hf_...
   ```

The weights are then automatically downloaded on first use and cached locally.

## Try it locally

After Hugging Face authentication, you can use MuScriptor with `uvx` without having to clone this repo.

Some platforms need an extra `uvx` flag, on every `uvx muscriptor` command:

| Platform | Command |
|---|---|
| Linux, macOS with Apple Silicon | `uvx muscriptor serve` |
| Windows (to use the GPU) | `uvx --torch-backend=cu128 muscriptor serve` |
| macOS with Intel | `uvx --python 3.12 muscriptor serve` |

On Windows the default PyTorch backend is `cpu`, so the GPU needs
`--torch-backend=cu128`. On Intel Macs, PyTorch stopped shipping x86_64 wheels
after torch 2.2.2, which supports Python ≤ 3.12, so the Python version has to
be pinned (if you install with pip/uv instead, use Python 3.10–3.12).

## Web UI

You can host the web UI locally with:

```bash
uvx muscriptor serve
```

This gives you the same UI as hosted on https://muscriptor.kyutai.org/, just with a different look.

The sheet music download needs **MuseScore 4 or newer** installed separately (see
[Sheet music](#sheet-music) below). Without it, everything except that download still works.

## Command-line interface (CLI)

```bash
uvx muscriptor transcribe path/to/audio_file.wav
```

See `--help` for all the options.

### Tempo and quantization

The beats, time signature and bar lines are detected from the audio and written into the MIDI.
When the tempo isn't steady (no metronome), the MIDI gets a tempo map that follows the
performance, so the bar lines stay on the music; `--fixed-tempo` writes one average tempo instead.
When the detection is off, you can correct it, and tidy the notes up for notation software or a
DAW grid:

```bash
muscriptor transcribe audio.wav --bpm 96 --beats-per-bar 3 --first-downbeat 1.2 \
    --quantize --grid 4 --fill-gaps 0.25 --trim-leading-bars
```

- `--quantize` snaps notes onto the beat grid (`--grid 4` = sixteenths, `3` = eighth triplets;
  by default the one the notes sit on best), `--quantize-strength 0.5` only halfway.
- `--fill-gaps` holds notes until the next one across rests of up to that many beats, which
  notation software such as Guitar Pro would otherwise write out.
- `--trim-leading-bars` drops the empty bars before the first note.
- `--beat-scale 2` (or `0.5`) when the detected tempo is half (or double) what it should be.

The web UI has the same settings: the "Tempo & bars" panel and the MIDI download dialog.

### Sheet music

Using the CLI with `--format sheets` engraves the transcription as readable notation instead of
writing a single MIDI file.

```bash
muscriptor transcribe audio.wav --format sheets --output score/
```

The output structure looks like this:

```
score/
├── score.mid                       the transcription, as quantized MIDI
├── score.musicxml                  the engraved score, as MusicXML
├── full_score.pdf                  every instrument on one system
├── 01_electric_guitar.pdf          one PDF per instrument …
├── 01_electric_guitar_tab.pdf      … and a tablature PDF for fretted ones
├── 02_electric_bass.pdf
├── 02_electric_bass_tab.pdf
└── 03_drum_kit.pdf
```

This needs **MuseScore 4 or newer** installed separately. Downloads for every
platform are at [musescore.org/en/download](https://musescore.org/en/download).
Set `$MUSCRIPTOR_MUSESCORE` if it lives somewhere unusual.

It works best if there is a clear beat, because that allows us to quantize the notes (snap
them to a grid) for a cleaner transcription. Without a steady tempo the score follows the
performance's tempo changes; rubato recordings will still work noticeably worse.

## Using from Python

MuScriptor is also on PyPI, so you can install it with with uv (recommended) or with pip:

```bash
uv add muscriptor
```

```bash
pip install muscriptor
```

Ask your coding agent to show you around the codebase.

## Models

Three variants are published under the [MuScriptor](https://huggingface.co/MuScriptor)
HuggingFace organization. Everywhere a model is selected (`load_model()`, the
CLI's `--model`, `serve --model`) you can pass the bare size keyword and the
weights are downloaded and cached automatically. The architecture is a transformer decoder only. Here are the detailed model sizes:

| Variant | Parameters | Layers | Dim | HuggingFace repo |
|---|---|---|---|---|
| `small` | 103M | 14 | 768 | [muscriptor-small](https://huggingface.co/MuScriptor/muscriptor-small) |
| `medium` (default) | 307M | 24 | 1024 | [muscriptor-medium](https://huggingface.co/MuScriptor/muscriptor-medium) |
| `large` | 1.4B | 48 | 1536 | [muscriptor-large](https://huggingface.co/MuScriptor/muscriptor-large) |

`small` is the practical choice on CPU-only machines, `medium` is the default
speed/accuracy trade-off, and `large` is the most accurate but really wants a high memory GPU. On Apple Silicon the model runs on Metal (MPS) automatically.

## Developing

To set up for development, get [uv](https://docs.astral.sh/uv/getting-started/installation/),
clone this repo and run:
```bash
uv sync
```

For the web UI, you also need [pnpm](https://pnpm.io/installation) and Node
(can be installed [via pnpm](https://pnpm.io/cli/runtime)).
Then run:

```bash
cd web
pnpm install
pnpm run build
```

If you're not editing the frontend, you only need to do this once.
If you are, run `pnpm dev` instead for a hot-reloading dev server.
Start the backend alongside it with it using `uv run muscriptor serve --port 8222`
and then open the frontend on http://localhost:5173/.

### Run

After this setup, you can run Muscriptor from your local repository using
`uv` (note - not `uvx` like before):

```bash
uv run muscriptor serve
# or 
uv run muscriptor transcribe path/to/audio_file.wav
```

Again, see `--help` for more options.

## License

The code in this repository is released under the [MIT license](LICENSE).

The model weights, published on
[HuggingFace](https://huggingface.co/MuScriptor), are released under the
[CC BY-NC 4.0 license](https://creativecommons.org/licenses/by-nc/4.0/)
(non-commercial use).

The MuseScore General SoundFont downloaded for playback is
distributed under its own (MIT) license.

## Citation

```bibtex
@misc{rouard2026muscriptoropenmodelmultiinstrument,
      title={MuScriptor: An Open Model for Multi-Instrument Music Transcription}, 
      author={Simon Rouard and Michael Krause and Axel Roebel and Carl-Johann Simon-Gabriel and Alexandre Défossez},
      year={2026},
      eprint={2607.08168},
      archivePrefix={arXiv},
      primaryClass={cs.SD},
      url={https://arxiv.org/abs/2607.08168}, 
}
```
