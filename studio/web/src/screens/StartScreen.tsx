import { ArrowLeft, AudioLines, FileAudio, FileMusic, Upload } from "lucide-react";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { api, type ModelSize, type ModelsState } from "../api";
import { availableModel, ModelPicker } from "../components/ModelPicker";
import { parseTrackFile } from "../editor/trackFile";
import { Button } from "../components/ui";

export function StartScreen() {
  const [models, setModels] = useState<ModelsState | null>(null);
  const [hasProjects, setHasProjects] = useState(false);
  const [size, setSize] = useState<ModelSize>("medium");
  const [file, setFile] = useState<File | null>(null);
  const [projectName, setProjectName] = useState("");
  const [scoreName, setScoreName] = useState("Untitled score");
  const [musicXmlFile, setMusicXmlFile] = useState<File | null>(null);
  const [musicXmlName, setMusicXmlName] = useState("Imported score");
  const [trackFile, setTrackFile] = useState<File | null>(null);
  const [trackProjectName, setTrackProjectName] = useState("");
  const [projectArchive, setProjectArchive] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [trackDragging, setTrackDragging] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  function chooseAudio(next: File | null) {
    setFile(next);
    if (next) setProjectName(next.name.replace(/\.[^.]+$/, ""));
  }

  function chooseTrackFile(next: File | null) {
    setTrackFile(next);
    if (next) setTrackProjectName(next.name.replace(/\.mustrack$/i, ""));
  }

  useEffect(() => {
    api
      .models()
      .then((state) => {
        setModels(state);
        // Not everyone installs every model.
        setSize((wanted) => availableModel(state.models, wanted) ?? wanted);
      })
      .catch(() => setError("The MuScriptor server isn't responding. Start it with start-studio.bat."));
    api.projects().then((projects) => setHasProjects(projects.length > 0), () => {});
  }, []);

  async function start() {
    if (!file) return;
    setError(null);
    try {
      setStatus("Uploading");
      const doc = await api.createProject(file, size, projectName.trim() || file.name.replace(/\.[^.]+$/, ""));
      // Every next step needs the model, so don't wait to be asked. If this
      // fails, ensureModel tries again and shows the reason.
      api.chooseModel(size).catch(() => {});
      window.location.hash = `#/p/${doc.id}`;
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function startScoreOnly() {
    setError(null);
    try {
      setStatus("Creating score");
      const doc = await api.createScoreOnlyProject(scoreName);
      window.location.hash = `#/p/${doc.id}`;
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function startFromMusicXml() {
    if (!musicXmlFile) return;
    setError(null);
    try {
      setStatus("Importing score");
      const doc = await api.createMusicXmlProject(musicXmlFile, musicXmlName);
      window.location.hash = `#/p/${doc.id}`;
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function startFromTrackFile() {
    if (!trackFile) return;
    setError(null);
    try {
      setStatus("Importing tracks");
      if (trackFile.size > 32 * 1024 * 1024) throw new Error("Track files must be 32 MB or smaller.");
      const native = parseTrackFile(JSON.parse(await trackFile.text()));
      const doc = await api.createTrackProject(native, trackProjectName.trim() || trackFile.name.replace(/\.mustrack$/i, ""));
      window.location.hash = `#/p/${doc.id}`;
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function startFromProjectArchive() {
    if (!projectArchive) return;
    setError(null);
    try {
      setStatus("Importing project");
      const doc = await api.importProjectArchive(projectArchive);
      await api.restoreProjectSoundFonts(doc);
      window.location.hash = `#/p/${doc.id}`;
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <main className="mx-auto grid min-h-full max-w-2xl content-center px-6 py-10">
      <section>
        {hasProjects && (
          <a href="#/" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-content">
            <ArrowLeft size={14} />
            Library
          </a>
        )}
        <h1 className="flex items-center gap-2.5 text-[26px] leading-tight font-semibold text-content">
          <AudioLines size={26} className="text-accent" />
          MuScriptor Studio Remix
        </h1>
        <p className="mt-1.5 text-[15px] text-muted">Turn a recording into notes you can edit, hear and export.</p>

        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            chooseAudio(e.dataTransfer.files[0] ?? null);
          }}
          className={clsx(
            "mt-6 flex h-64 w-full flex-col items-center justify-center rounded-panel border-2 border-dashed px-6 text-center transition-colors",
            dragging ? "border-accent bg-accent-soft" : "border-line-strong hover:border-faint hover:bg-panel",
          )}
        >
          {file ? (
            <FileAudio size={36} className="text-accent" />
          ) : (
            <Upload size={36} className={dragging ? "text-accent" : "text-muted"} />
          )}
          <span className="mt-3 max-w-full truncate text-lg font-medium text-content">
            {file ? file.name : "Drop an audio file here"}
          </span>
          <span className="mt-1 text-[13px] text-muted">
            {file ? "Click to choose a different file" : "or click to browse"}
          </span>
          {!file && <span className="mt-3 text-xs text-faint">MP3, WAV, FLAC, OGG or M4A</span>}
        </button>
        <input
          ref={input}
          type="file"
          aria-label="Audio file"
          accept="audio/*,.mp3,.wav,.flac,.ogg,.m4a"
          hidden
          onChange={(e) => chooseAudio(e.target.files?.[0] ?? null)}
        />

        <label className="mt-4 block text-[13px] font-medium text-content">
          Project name
          <input
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            maxLength={160}
            placeholder={file ? file.name.replace(/\.[^.]+$/, "") : "Name your project"}
            className="mt-1 h-9 w-full rounded-control border border-line-strong bg-ink px-3 text-[13px] text-content"
          />
        </label>

        {models && !models.models.some((m) => m.available) && (
          <p role="alert" className="mt-5 text-[13px] text-danger">
            No models are installed yet. Run install.bat, or see Models in the README.
          </p>
        )}

        {models?.models.some((m) => m.available) && (
          <div className="mt-5">
            <ModelPicker models={models.models} value={size} onChange={setSize} />
            <div className="mt-4 flex justify-end">
              <Button variant="primary" disabled={!file || status !== null} onClick={start}>
                {status ?? "Continue"}
              </Button>
            </div>
          </div>
        )}

        <div className="mt-6 border-t border-line pt-4">
          <label className="block text-[13px] font-medium text-content">
            Or start with a blank score
            <input
              value={scoreName}
              onChange={(event) => setScoreName(event.target.value)}
              maxLength={160}
              className="mt-1 h-9 w-full rounded-control border border-line-strong bg-ink px-3 text-[13px] text-content"
            />
          </label>
          <div className="mt-2 flex justify-end">
            <Button disabled={status !== null} onClick={startScoreOnly}>
              Create score-only project
            </Button>
          </div>
        </div>

        <div className="mt-5 border-t border-line pt-4">
          <label className="block text-[13px] font-medium text-content">
            Or create a project from MusicXML
            <input
              value={musicXmlName}
              onChange={(event) => setMusicXmlName(event.target.value)}
              maxLength={160}
              className="mt-1 h-9 w-full rounded-control border border-line-strong bg-ink px-3 text-[13px] text-content"
            />
            <input
              type="file"
              accept=".musicxml,.xml,.mxl,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml"
              onChange={(event) => setMusicXmlFile(event.target.files?.[0] ?? null)}
              className="mt-2 block w-full text-[13px] text-muted file:mr-3 file:rounded-control file:border-0 file:bg-raised file:px-3 file:py-1.5 file:text-content"
            />
          </label>
          <div className="mt-2 flex justify-end">
            <Button disabled={!musicXmlFile || status !== null} onClick={startFromMusicXml}>
              <FileMusic size={14} />
              Create from MusicXML
            </Button>
          </div>
        </div>

        <div className="mt-5 border-t border-line pt-4">
          <label className="block text-[13px] font-medium text-content">
            Import exported .mustrack as a new project
            <input
              type="text"
              value={trackProjectName}
              onChange={(event) => setTrackProjectName(event.target.value)}
              maxLength={160}
              placeholder="Project name"
              className="mt-1 h-9 w-full rounded-control border border-line-strong bg-ink px-3 text-[13px] text-content"
            />
          </label>
          <button
            type="button"
            onClick={() => document.getElementById("mustrack-import")?.click()}
            onDragOver={(event) => {
              event.preventDefault();
              setTrackDragging(true);
            }}
            onDragLeave={() => setTrackDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setTrackDragging(false);
              chooseTrackFile(event.dataTransfer.files[0] ?? null);
            }}
            className={clsx(
              "mt-2 flex min-h-16 w-full items-center justify-center rounded-panel border-2 border-dashed px-4 py-3 text-[13px] text-muted",
              trackDragging ? "border-accent bg-accent-soft" : "border-line-strong hover:bg-panel",
            )}
          >
            {trackFile ? trackFile.name : "Drop a .mustrack file here, or click to browse"}
          </button>
          <input
            id="mustrack-import"
            type="file"
            accept=".mustrack,application/json"
            hidden
            onChange={(event) => chooseTrackFile(event.target.files?.[0] ?? null)}
          />
          <div className="mt-2 flex justify-end">
            <Button disabled={!trackFile || status !== null} onClick={startFromTrackFile}>
              Import .mustrack
            </Button>
          </div>
        </div>

        <div className="mt-5 border-t border-line pt-4">
          <label className="block text-[13px] font-medium text-content">
            Import a complete .muscrmxprj project
            <input
              type="file"
              accept=".muscrmxprj,application/zip"
              onChange={(event) => setProjectArchive(event.target.files?.[0] ?? null)}
              className="mt-2 block w-full text-[13px] text-muted file:mr-3 file:rounded-control file:border-0 file:bg-raised file:px-3 file:py-1.5 file:text-content"
            />
          </label>
          <div className="mt-2 flex justify-end">
            <Button disabled={!projectArchive || status !== null} onClick={startFromProjectArchive}>
              Import project
            </Button>
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-4 text-[13px] text-danger">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
