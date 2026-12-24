import { useState, type ReactNode } from "react";
import { Download, Eye, EyeOff, Loader2, Mic, Trash2, Volume2 } from "lucide-react";
import {
  type DictationMode,
  type KaizflowPreferences,
  type PillSize,
  type PillTheme,
  type RetentionDays,
  type WaveformStyle,
} from "./features";
import {
  WAVEFORM_STYLES,
  resolveEffectivePillTone,
  type AudioInputDevice,
  type EngineStatus,
} from "./native";
import { playChime } from "./sound";
import WaveformVisualizer from "./WaveformVisualizer";

type SettingsSection = "general" | "flowbar" | "audio" | "privacy";

const SILENCE_PRESETS = [0, 2, 3, 4, 5, 8, 10];

export function ToggleSwitch({
  checked,
  onToggle,
  label,
}: {
  checked: boolean;
  onToggle: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
        checked ? "border-[#1C1B18] bg-[#1C1B18]" : "border-[#D8D1C4] bg-[#EFECE5]"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
}

function SettingCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-[#E7E2D8] bg-white p-5">
      <h3 className="mb-4 text-[11px] font-semibold uppercase tracking-wider text-[#8C877D]">{title}</h3>
      {children}
    </section>
  );
}

function SwitchRow({
  title,
  description,
  checked,
  onToggle,
}: {
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#1C1B18]">{title}</p>
        <p className="text-xs text-[#6E6A61]">{description}</p>
      </div>
      <ToggleSwitch checked={checked} onToggle={onToggle} label={title} />
    </div>
  );
}

function ActionRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#1C1B18]">{title}</p>
        <p className="text-xs text-[#6E6A61]">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SliderField({
  label,
  valueLabel,
  min,
  max,
  step,
  value,
  disabled = false,
  onChange,
  ariaLabel,
}: {
  label: string;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  ariaLabel: string;
}) {
  return (
    <div className={`space-y-2 ${disabled ? "opacity-50" : ""}`}>
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-[#1C1B18]">{label}</span>
        <span className="font-medium tabular-nums text-[#6E6A61]">{valueLabel}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#1C1B18] disabled:cursor-not-allowed"
        aria-label={ariaLabel}
      />
    </div>
  );
}

function SegmentedField<T extends string>({
  label,
  value,
  options,
  onChange,
  ariaLabel,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  const colsClass =
    options.length === 4 ? "grid-cols-4" : options.length === 3 ? "grid-cols-3" : "grid-cols-2";
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-[#1C1B18]">{label}</p>
      <div
        className={`grid h-10 gap-1 rounded-xl border border-[#E7E2D8] bg-[#F3F0EA] p-1 ${colsClass}`}
        role="radiogroup"
        aria-label={ariaLabel}
      >
        {options.map((opt) => {
          const selected = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(opt.id)}
              className={`rounded-lg px-2 text-xs font-medium transition-colors ${
                selected ? "bg-white text-[#1C1B18] shadow-sm" : "text-[#6E6A61] hover:text-[#1C1B18]"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type SettingsPanelProps = {
  prefs: KaizflowPreferences;
  updatePrefs: (patch: Partial<KaizflowPreferences>) => void;
  updateCleanup: (patch: Partial<KaizflowPreferences["cleanup"]>) => void;
  devices: AudioInputDevice[];
  selectedMic: { index: number | null; name: string | null };
  onSelectDevice: (index: number | null, name: string | null) => void;
  micTestActive: boolean;
  micTestLevel: number;
  micTestPeak: number;
  micTestError: string | null;
  onToggleMicTest: () => void;
  overlayVisible: boolean;
  onToggleOverlay: () => void;
  closeToTray: boolean;
  onToggleCloseToTray: () => void;
  engineStatus: EngineStatus;
  downloadingModel: boolean;
  onDownloadModel: () => void;
  previewLevel: number;
  cleanupSample: string;
  onCleanupSampleChange: (value: string) => void;
  cleanupPreviewOutput: string;
  transcriptCount: number;
  onRetentionChange: (days: RetentionDays) => void;
  onClearAllHistory: () => void;
  statusBanner: ReactNode;
};

export default function SettingsPanel({
  prefs,
  updatePrefs,
  updateCleanup,
  devices,
  selectedMic,
  onSelectDevice,
  micTestActive,
  micTestLevel,
  micTestPeak,
  micTestError,
  onToggleMicTest,
  overlayVisible,
  onToggleOverlay,
  closeToTray,
  onToggleCloseToTray,
  engineStatus,
  downloadingModel,
  onDownloadModel,
  previewLevel,
  cleanupSample,
  onCleanupSampleChange,
  cleanupPreviewOutput,
  transcriptCount,
  onRetentionChange,
  onClearAllHistory,
  statusBanner,
}: SettingsPanelProps) {
  const [section, setSection] = useState<SettingsSection>("general");
  const [confirmClear, setConfirmClear] = useState(false);

  const previewTone = resolveEffectivePillTone(prefs.pillTheme);
  const previewIsLight = previewTone === "dark";
  const previewSizeClass =
    prefs.pillSize === "compact"
      ? "h-8 px-3 gap-2 min-w-[144px]"
      : prefs.pillSize === "spacious"
        ? "h-12 px-5 gap-3 min-w-[208px]"
        : "h-10 px-4 gap-2.5 min-w-[172px]";

  const silenceOptions = SILENCE_PRESETS.includes(prefs.silenceTimeoutSec)
    ? SILENCE_PRESETS
    : [...SILENCE_PRESETS, prefs.silenceTimeoutSec].sort((a, b) => a - b);

  const actionBtnClass =
    "inline-flex h-9 min-w-[144px] items-center justify-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3.5 text-xs font-medium text-[#1C1B18] transition-colors hover:bg-[#F3F0EA] disabled:opacity-40";

  return (
    <div className="flex-1 overflow-y-auto px-8 py-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="space-y-4">
          <div>
            <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">Settings</h2>
            <p className="mt-1 text-xs text-[#6E6A61]">
              Organize input, Flow Bar appearance, audio cues, text cleanup, and privacy.
            </p>
          </div>

          <div
            className="grid grid-cols-4 gap-1 rounded-xl border border-[#E7E2D8] bg-[#F3F0EA] p-1"
            role="tablist"
            aria-label="Settings sections"
          >
            {(
              [
                { id: "general", label: "General" },
                { id: "flowbar", label: "Flow Bar" },
                { id: "audio", label: "Audio & Cleanup" },
                { id: "privacy", label: "Privacy" },
              ] as const
            ).map((tab) => {
              const active = section === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setConfirmClear(false);
                    setSection(tab.id);
                  }}
                  className={`h-9 rounded-lg px-3 text-xs font-medium transition-colors ${
                    active ? "bg-white text-[#1C1B18] shadow-sm" : "text-[#6E6A61] hover:text-[#1C1B18]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {statusBanner}

        {section === "general" && (
          <div className="space-y-5">
            <SettingCard title="Input & Dictation">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <label htmlFor="mic-select" className="block text-xs font-medium text-[#1C1B18]">
                    Input Microphone
                  </label>
                  <select
                    id="mic-select"
                    value={selectedMic.index === null ? "" : String(selectedMic.index)}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "") onSelectDevice(null, null);
                      else {
                        const idx = Number(val);
                        const dev = devices.find((d) => d.index === idx);
                        onSelectDevice(idx, dev?.name ?? null);
                      }
                    }}
                    className="h-10 w-full rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 text-sm text-[#1C1B18] focus:border-[#1C1B18] focus:outline-none"
                  >
                    <option value="">System Default</option>
                    {devices.map((d) => (
                      <option key={d.index} value={d.index}>
                        {d.name} {d.is_default ? "(Default)" : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <SegmentedField<DictationMode>
                  label="Hotkey Mode"
                  value={prefs.dictationMode}
                  ariaLabel="Hotkey dictation mode"
                  options={[
                    { id: "push_to_talk", label: "Push-to-Talk" },
                    { id: "toggle", label: "Toggle" },
                  ]}
                  onChange={(dictationMode) => updatePrefs({ dictationMode })}
                />

                <div className="space-y-2">
                  <label htmlFor="silence-timeout" className="block text-xs font-medium text-[#1C1B18]">
                    Silence Auto-Stop
                  </label>
                  <select
                    id="silence-timeout"
                    value={String(prefs.silenceTimeoutSec)}
                    onChange={(e) => updatePrefs({ silenceTimeoutSec: Number(e.target.value) })}
                    className="h-10 w-full rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 text-xs font-medium text-[#1C1B18] focus:border-[#1C1B18] focus:outline-none"
                  >
                    {silenceOptions.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec === 0 ? "Off (manual stop)" : `${sec} seconds`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </SettingCard>

            <SettingCard title="Behavior">
              <div className="divide-y divide-[#E7E2D8]">
                <SwitchRow
                  title="Cancel with Escape"
                  description="Press Esc while listening to discard a recording without transcribing."
                  checked={prefs.cancelKeyEnabled}
                  onToggle={() => updatePrefs({ cancelKeyEnabled: !prefs.cancelKeyEnabled })}
                />
                <SwitchRow
                  title="Auto-Pause Media"
                  description="Pause active audio/video while recording (native OS focus hook on desktop/mobile)."
                  checked={prefs.autoPauseMedia}
                  onToggle={() => updatePrefs({ autoPauseMedia: !prefs.autoPauseMedia })}
                />
                <SwitchRow
                  title="Close to System Tray"
                  description="Keep the Flow Bar running when the dashboard window is closed."
                  checked={closeToTray}
                  onToggle={onToggleCloseToTray}
                />
              </div>
            </SettingCard>

            <SettingCard title="Diagnostics & Engine">
              <div className="divide-y divide-[#E7E2D8]">
                <div className="space-y-3 pb-3.5">
                  <ActionRow
                    title="Microphone Check"
                    description="Confirm input signal and peak level before dictating."
                  >
                    <button
                      type="button"
                      onClick={onToggleMicTest}
                      className={`inline-flex h-9 min-w-[144px] items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium transition-colors ${
                        micTestActive
                          ? "border-[#D97757] bg-[#D97757] text-white"
                          : "border-[#E7E2D8] bg-[#FAF8F5] text-[#1C1B18] hover:bg-[#F3F0EA]"
                      }`}
                    >
                      <Mic className="h-3.5 w-3.5" />
                      {micTestActive ? "Stop Test" : "Test Mic"}
                    </button>
                  </ActionRow>
                  <div className="relative h-2 w-full overflow-hidden rounded-full bg-[#EFECE5]">
                    <div
                      style={{ width: `${Math.round(micTestLevel * 100)}%` }}
                      className={`h-full rounded-full transition-all duration-75 ${
                        micTestLevel > 0.85 ? "bg-rose-500" : "bg-[#1C1B18]"
                      }`}
                    />
                    {micTestPeak > 0.02 && (
                      <span
                        style={{ left: `${Math.min(99, Math.round(micTestPeak * 100))}%` }}
                        className="absolute inset-y-0 w-0.5 bg-[#D97757]"
                      />
                    )}
                  </div>
                  {micTestError && <p className="text-xs text-rose-700">{micTestError}</p>}
                </div>

                <div className="pt-3.5">
                  <ActionRow
                    title="Local Whisper Engine"
                    description={`Status: ${engineStatus.state}${engineStatus.message ? ` — ${engineStatus.message}` : ""}`}
                  >
                    <button
                      type="button"
                      disabled={downloadingModel}
                      onClick={onDownloadModel}
                      className={actionBtnClass}
                    >
                      {downloadingModel ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {engineStatus.state === "ready" ? "Verify Model" : "Download Model"}
                    </button>
                  </ActionRow>
                </div>
              </div>
            </SettingCard>
          </div>
        )}

        {section === "flowbar" && (
          <div className="space-y-5">
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[#E7E2D8] bg-[#F5F2EB] px-6 py-8">
              <div
                style={{ opacity: prefs.pillOpacity }}
                className={`flex items-center justify-center rounded-full border transition-all duration-200 ${previewSizeClass} ${
                  previewIsLight
                    ? "border-[#D8D1C4] bg-[#FAF8F5] text-[#1C1B18] shadow-sm"
                    : "border-black/15 bg-[#121216] text-zinc-200 shadow-md"
                }`}
                aria-label={`Preview: ${prefs.waveformStyle} waveform`}
              >
                <WaveformVisualizer style={prefs.waveformStyle} level={previewLevel} tone={previewTone} />
                {prefs.showLiveTimer && (
                  <span className="text-[10px] font-medium tabular-nums opacity-80">0:14</span>
                )}
              </div>
              <p className="text-[11px] text-[#6E6A61]">
                Live Flow Bar preview · {prefs.pillTheme} theme · {prefs.pillSize} · {Math.round(prefs.pillOpacity * 100)}% opacity
              </p>
            </div>

            <SettingCard title="Appearance">
              <div className="space-y-5">
                <SegmentedField<WaveformStyle>
                  label="Visualizer Style"
                  value={prefs.waveformStyle}
                  ariaLabel="Flow Bar visualizer style"
                  options={WAVEFORM_STYLES}
                  onChange={(waveformStyle) => updatePrefs({ waveformStyle })}
                />

                <div className="grid gap-4 sm:grid-cols-2">
                  <SegmentedField<PillTheme>
                    label="Pill Theme"
                    value={prefs.pillTheme}
                    ariaLabel="Flow Bar theme"
                    options={[
                      { id: "dark", label: "Dark" },
                      { id: "light", label: "Light" },
                      { id: "system", label: "System" },
                    ]}
                    onChange={(pillTheme) => updatePrefs({ pillTheme })}
                  />
                  <SegmentedField<PillSize>
                    label="Pill Size"
                    value={prefs.pillSize}
                    ariaLabel="Flow Bar size"
                    options={[
                      { id: "compact", label: "Compact" },
                      { id: "standard", label: "Standard" },
                      { id: "spacious", label: "Spacious" },
                    ]}
                    onChange={(pillSize) => updatePrefs({ pillSize })}
                  />
                </div>

                <div className="border-t border-[#E7E2D8] pt-4">
                  <SliderField
                    label="Pill Opacity"
                    valueLabel={`${Math.round(prefs.pillOpacity * 100)}%`}
                    min={0.55}
                    max={1}
                    step={0.05}
                    value={prefs.pillOpacity}
                    onChange={(pillOpacity) => updatePrefs({ pillOpacity })}
                    ariaLabel="Flow Bar opacity"
                  />
                </div>
              </div>
            </SettingCard>

            <SettingCard title="Display & Visibility">
              <div className="divide-y divide-[#E7E2D8]">
                <SwitchRow
                  title="Show Live Timer"
                  description="Display elapsed recording time beside the waveform."
                  checked={prefs.showLiveTimer}
                  onToggle={() => updatePrefs({ showLiveTimer: !prefs.showLiveTimer })}
                />
                <SwitchRow
                  title="Show Live Word Count"
                  description="Display running word count on the live preview toast."
                  checked={prefs.showLiveWordCount}
                  onToggle={() => updatePrefs({ showLiveWordCount: !prefs.showLiveWordCount })}
                />
                <ActionRow
                  title="Overlay Visibility"
                  description="Show or hide the always-on-top Flow Bar pill."
                >
                  <button type="button" onClick={onToggleOverlay} className={actionBtnClass}>
                    {overlayVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {overlayVisible ? "Hide Flow Bar" : "Show Flow Bar"}
                  </button>
                </ActionRow>
              </div>
            </SettingCard>
          </div>
        )}

        {section === "audio" && (
          <div className="space-y-5">
            <SettingCard title="Levels & Feedback">
              <div className="space-y-5">
                <div className="grid gap-5 sm:grid-cols-2">
                  <SliderField
                    label="Waveform & Silence Sensitivity"
                    valueLabel={`${prefs.inputGain.toFixed(1)}×`}
                    min={0.5}
                    max={2}
                    step={0.1}
                    value={prefs.inputGain}
                    onChange={(inputGain) => updatePrefs({ inputGain })}
                    ariaLabel="Input sensitivity gain"
                  />
                  <SliderField
                    label="Chime Volume"
                    valueLabel={`${Math.round(prefs.chimeVolume * 100)}%`}
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={prefs.chimeVolume}
                    disabled={!prefs.chimesEnabled}
                    onChange={(chimeVolume) => updatePrefs({ chimeVolume })}
                    ariaLabel="Chime volume"
                  />
                </div>

                <div className="divide-y divide-[#E7E2D8] border-t border-[#E7E2D8] pt-3.5">
                  <SwitchRow
                    title="Recording Chimes"
                    description="Play subtle synthesized start, stop, cancel, and complete cues."
                    checked={prefs.chimesEnabled}
                    onToggle={() => updatePrefs({ chimesEnabled: !prefs.chimesEnabled })}
                  />
                  <ActionRow
                    title="Preview Sound Cue"
                    description="Test the completion chime at the selected volume."
                  >
                    <button
                      type="button"
                      onClick={() => playChime("complete", prefs.chimeVolume)}
                      className={actionBtnClass}
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      Test Chime
                    </button>
                  </ActionRow>
                </div>
              </div>
            </SettingCard>

            <SettingCard title="Smart Text Cleanup">
              <div className="divide-y divide-[#E7E2D8]">
                <SwitchRow
                  title="Strip Filler Words"
                  description="Remove standalone “um”, “uh”, “hmm”, and “, like,”."
                  checked={prefs.cleanup.stripFillers}
                  onToggle={() => updateCleanup({ stripFillers: !prefs.cleanup.stripFillers })}
                />
                <SwitchRow
                  title="Auto-Capitalize"
                  description="Capitalize sentence starts and standalone “I” while preserving “i.e.”."
                  checked={prefs.cleanup.autoCapitalize}
                  onToggle={() => updateCleanup({ autoCapitalize: !prefs.cleanup.autoCapitalize })}
                />
                <SwitchRow
                  title="Format Spoken Lists"
                  description="Convert “bullet … bullet …” and “first, … second, …” into lines."
                  checked={prefs.cleanup.formatLists}
                  onToggle={() => updateCleanup({ formatLists: !prefs.cleanup.formatLists })}
                />
                <SwitchRow
                  title="Smart Spacing"
                  description="Collapse extra spaces and tighten punctuation spacing."
                  checked={prefs.cleanup.smartSpacing}
                  onToggle={() => updateCleanup({ smartSpacing: !prefs.cleanup.smartSpacing })}
                />
              </div>

              <div className="mt-4 space-y-2 rounded-xl border border-[#E7E2D8] bg-[#F5F2EB] p-3.5">
                <label htmlFor="cleanup-sample" className="block text-[11px] font-medium text-[#6E6A61]">
                  Live Cleanup & Snippet Preview
                </label>
                <input
                  id="cleanup-sample"
                  type="text"
                  value={cleanupSample}
                  onChange={(e) => onCleanupSampleChange(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[#E7E2D8] bg-white px-3 text-xs text-[#1C1B18] focus:border-[#1C1B18] focus:outline-none"
                />
                <pre className="whitespace-pre-wrap rounded-lg bg-white/80 px-3 py-2 font-sans text-xs text-[#1C1B18] select-text">
                  {cleanupPreviewOutput}
                </pre>
              </div>
            </SettingCard>
          </div>
        )}

        {section === "privacy" && (
          <SettingCard title="History & Privacy">
            <div className="divide-y divide-[#E7E2D8]">
              <SwitchRow
                title="Incognito Mode"
                description="Transcribe and copy/paste without saving transcripts to history."
                checked={prefs.incognitoMode}
                onToggle={() => updatePrefs({ incognitoMode: !prefs.incognitoMode })}
              />

              <ActionRow
                title="Auto-Delete After"
                description="Automatically prune saved transcripts older than the chosen window."
              >
                <select
                  value={String(prefs.retentionDays)}
                  onChange={(e) => onRetentionChange(Number(e.target.value) as RetentionDays)}
                  className="h-9 w-[144px] rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 text-xs font-medium text-[#1C1B18] focus:border-[#1C1B18] focus:outline-none"
                  aria-label="History retention"
                >
                  <option value="0">Never</option>
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                </select>
              </ActionRow>

              <ActionRow
                title="Clear All History"
                description={`Permanently delete all saved transcripts (${transcriptCount}).`}
              >
                {confirmClear ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClear(false);
                        onClearAllHistory();
                      }}
                      className="h-9 rounded-xl bg-rose-600 px-3 text-xs font-medium text-white hover:bg-rose-700"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="h-9 rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={transcriptCount === 0}
                    onClick={() => setConfirmClear(true)}
                    className="inline-flex h-9 min-w-[144px] items-center justify-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3.5 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear All
                  </button>
                )}
              </ActionRow>
            </div>
          </SettingCard>
        )}
      </div>
    </div>
  );
}
