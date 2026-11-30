import type { BingoCall } from "../types/bingoTypes";

export type BingoVoiceSource = "browser" | "recorded";

let activeRecording: HTMLAudioElement | null = null;
let playbackVersion = 0;
let cancelPendingAnnouncement: (() => void) | null = null;

export function isVoiceSupported(): boolean {
    return typeof window !== "undefined" &&
        "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

export function isRecordedVoiceSupported(): boolean {
    return typeof window !== "undefined" && typeof Audio !== "undefined";
}

function cancelSpeech(): void {
    if (isVoiceSupported()) window.speechSynthesis.cancel();
}

export function stopBingoAnnouncement(): void {
    playbackVersion++;
    // Cancel a pending completion callback, so an old announcement cannot
    // ring the winner bell after New Game, a new call, or navigation.
    cancelPendingAnnouncement?.();
    cancelPendingAnnouncement = null;
    cancelSpeech();
    if (activeRecording) {
        activeRecording.pause();
        activeRecording.removeAttribute("src");
        activeRecording.load();
        activeRecording = null;
    }
}

/**
 * Announce one Bingo number. onFinished runs once when speech/audio ends,
 * or when it fails/times out, but never after explicit cancellation.
 * The optional callback lets the winner bell start AFTER the winning number.
 */
export function announceBingoCall(
    call: BingoCall,
    source: BingoVoiceSource = "browser",
    onFinished?: () => void
): void {
    stopBingoAnnouncement();
    const version = playbackVersion;
    let finished = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined = undefined;
    let cleanupPlayer: (() => void) | undefined = undefined;

    const finish = (runCallback: boolean) => {
        if (finished) return;
        finished = true;
        if (watchdog !== undefined) clearTimeout(watchdog);
        cleanupPlayer?.();
        if (version === playbackVersion) {
            activeRecording = null;
            cancelPendingAnnouncement = null;
            if (runCallback) onFinished?.();
        }
    };
    cancelPendingAnnouncement = () => finish(false);

    // A missing recording, an unsupported speech engine, or a browser that
    // never fires 'ended' must not permanently suppress the winner bell.
    watchdog = setTimeout(() => finish(true), 8000);

    const speak = () => {
        if (!isVoiceSupported()) {
            finish(true);
            return;
        }
        try {
            const utterance = new SpeechSynthesisUtterance(`${call.letter}, ${call.number}`);
            utterance.lang = "en-US";
            utterance.rate = 0.85;
            utterance.pitch = 1;
            utterance.volume = 1;
            utterance.onend = () => finish(true);
            utterance.onerror = () => finish(true);
            window.speechSynthesis.speak(utterance);
        } catch (error) {
            console.warn("Bingo browser speech failed:", error);
            finish(true);
        }
    };

    if (source === "browser" || !isRecordedVoiceSupported()) {
        speak();
        return;
    }

    const recording = new Audio(`${import.meta.env.BASE_URL}audio/${call.letter}-${call.number}.mp3`);
    recording.preload = "auto";
    activeRecording = recording;
    let attemptedFallback = false;
    const fallback = () => {
        if (finished || attemptedFallback || version !== playbackVersion) return;
        attemptedFallback = true;
        recording.pause();
        recording.onerror = null;
        recording.onended = null;
        activeRecording = null;
        // On PCs, missing recordings can use browser speech. LG webOS may
        // lack speech synthesis; in that case finish and still ring the bell.
        speak();
    };
    recording.onerror = fallback;
    recording.onended = () => finish(true);
    cleanupPlayer = () => {
        recording.onerror = null;
        recording.onended = null;
    };
    void recording.play().catch(fallback);
}

/** Test B-1 without advancing the game. */
export function testRecordedBingoVoice(): Promise<void> {
    stopBingoAnnouncement();
    if (!isRecordedVoiceSupported()) {
        return Promise.reject(new Error("This browser cannot play recorded voice audio."));
    }
    const version = playbackVersion;
    const recording = new Audio(`${import.meta.env.BASE_URL}audio/B-1.mp3`);
    activeRecording = recording;
    return new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            if (version === playbackVersion) activeRecording = null;
            if (error) reject(error);
            else resolve();
        };
        recording.onended = () => finish();
        recording.onerror = () => finish(new Error("B-1.mp3 could not be loaded. Verify public/audio/B-1.mp3 exists and was deployed."));
        void recording.play().catch(() => finish(new Error("The browser blocked audio playback. Try selecting Test Recorded Voice again.")));
    });
}

/** Play the host's prerecorded winner call, even on TVs without speech synthesis.
 * One new winner uses the singular file; simultaneous winners use the plural.
 * stopBingoAnnouncement() cancels this clip on a new call or New Game.
 */
export function announceBingoWinners(newWinnerCount: number): void {
    if (newWinnerCount < 1 || !isRecordedVoiceSupported()) return;
    stopBingoAnnouncement();
    const version = playbackVersion;
    const filename = newWinnerCount === 1
        ? "We_Have_a_Winner.mp3"
        : "We_Have_Multiple_Winners.mp3";
    const recording = new Audio(`${import.meta.env.BASE_URL}audio/${filename}`);
    activeRecording = recording;
    recording.onended = () => {
        if (version === playbackVersion) activeRecording = null;
    };
    recording.onerror = () => {
        if (version === playbackVersion) activeRecording = null;
    };
    void recording.play().catch(() => {
        if (version === playbackVersion) activeRecording = null;
    });
}