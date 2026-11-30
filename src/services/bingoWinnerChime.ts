const BELL_AUDIO_URL =
    `${import.meta.env.BASE_URL}audio/Winner_Dings_for_54321-Bingo.mp3`;

let winnerAudio: HTMLAudioElement | null = null;
let pendingBellCallback: (() => void) | null = null;
let bellWatchdog: ReturnType<typeof setTimeout> | null = null;
let bellVersion = 0;

export function cancelWinnerChimeCallback(): void {
    pendingBellCallback = null;
}

function clearBellWatchdog(): void {
    if (bellWatchdog !== null) clearTimeout(bellWatchdog);
    bellWatchdog = null;
}

function getWinnerAudio(): HTMLAudioElement | null {
    if (typeof window === "undefined") {
        return null;
    }

    if (!winnerAudio) {
        winnerAudio = new Audio(BELL_AUDIO_URL);
        winnerAudio.preload = "auto";
        winnerAudio.volume = 1.0;
    }

    return winnerAudio;
}

export function unlockWinnerChime(): void {
    try {
        const audio = getWinnerAudio();
        audio?.load();
    } catch {
        // Audio is optional and must not interfere with gameplay.
    }
}

export function stopWinnerChime(): void {
    bellVersion++;
    cancelWinnerChimeCallback();
    clearBellWatchdog();
    try {
        if (!winnerAudio) {
            return;
        }

        winnerAudio.onended = null;
        winnerAudio.onerror = null;
        winnerAudio.pause();
        winnerAudio.currentTime = 0;
    } catch {
        // Stopping the bell must not interfere with gameplay.
    }
}

export function playWinnerChime(onFinished?: () => void): void {
    try {
        const audio = getWinnerAudio();

        if (!audio) {
            onFinished?.();
            return;
        }

        stopWinnerChime();
        const version = bellVersion;
        pendingBellCallback = onFinished ?? null;
        let finished = false;
        const finish = () => {
            if (finished || version !== bellVersion) return;
            finished = true;
            clearBellWatchdog();
            audio.onended = null;
            audio.onerror = null;
            const callback = pendingBellCallback;
            pendingBellCallback = null;
            callback?.();
        };
        audio.onended = finish;
        audio.onerror = finish;
        // If a TV browser never reports an ending, don't lose the announcement.
        bellWatchdog = setTimeout(finish, 15000);
        void audio.play().catch(finish);
    } catch {
        // Audio is optional; announce the winner even when the bell fails.
        onFinished?.();
    }
}