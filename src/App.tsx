import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import BingoBoard from "./components/BingoBoard";
import { callNextNumber } from "./services/bingoService";
import type { BingoCall } from "./types/bingoTypes";
import type { SavedBingoCard } from "./services/bingoCardStorage";
import { clearBingoCardLibrary, createBingoCardBackup, getSavedBingoCards, restoreBingoCardBackup } from "./services/bingoCardStorage";
import { findBingoWinners } from "./services/bingoWinnerService";
import BingoWinners from "./components/BingoWinners";
import { cancelWinnerChimeCallback, playWinnerChime, stopWinnerChime, unlockWinnerChime } from "./services/bingoWinnerChime";
import {
    announceBingoCall,
    announceBingoWinners,
    isRecordedVoiceSupported,
    isVoiceSupported,
    testRecordedBingoVoice,
    stopBingoAnnouncement
} from "./services/bingoSpeechService";
import type { BingoVoiceSource } from "./services/bingoSpeechService";
import "./styles/bingo.css";
import PrintableCards from "./components/PrintableCards";
import ActiveCards from "./components/ActiveCards";
import AboutBingo from "./components/AboutBingo";

const STORAGE_KEY = "54321-bingo-called-numbers";
const VOICE_STORAGE_KEY = "54321-bingo-voice-enabled";
const VOICE_SOURCE_STORAGE_KEY = "54321-bingo-voice-source";
const ACTIVE_CARDS_STORAGE_KEY = "54321-bingo-active-card-ids";
const WINNER_BELL_KEY = "54321-bingo-winner-bell-enabled";
const WINNER_LIMIT_ENABLED_KEY = "54321-bingo-winner-limit-enabled";
const WINNER_LIMIT_COUNT_KEY = "54321-bingo-winner-limit-count";
const KEEP_AWAKE_KEY = "54321-bingo-keep-screen-awake";
const MAX_CARD_COUNT = 25974;

function loadActiveCardIds(): string[] {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(ACTIVE_CARDS_STORAGE_KEY) ?? "[]");
        return Array.isArray(value) ? [...new Set(value.filter(
            (id): id is string => typeof id === "string" && /^[A-Z](?:00[1-9]|0[1-9]\d|[1-9]\d{2})$/.test(id)
        ))] : [];
    } catch {
        return [];
    }
}

function loadWinnerBellPreference(): boolean {
    try {
        return localStorage.getItem(WINNER_BELL_KEY) !== "false";
    } catch {
        return true;
    }
}

function loadWinnerLimitEnabled(): boolean {
    try {
        return localStorage.getItem(WINNER_LIMIT_ENABLED_KEY) === "true";
    } catch {
        return false;
    }
}

function loadWinnerLimitCount(): number {
    try {
        const value = localStorage.getItem(WINNER_LIMIT_COUNT_KEY);
        if (value !== null) {
            const count = Number(value);
            if (Number.isSafeInteger(count) && count >= 1 && count <= MAX_CARD_COUNT) {
                return count;
            }
        }
    } catch {
        // The default is still usable without local storage.
    }
    return 5;
}

function loadVoiceSource(): BingoVoiceSource {
    try {
        const saved = localStorage.getItem(VOICE_SOURCE_STORAGE_KEY);
        if (saved === "browser" || saved === "recorded") return saved;
    } catch {
        // Preferences remain usable when local storage is blocked.
    }
    return isVoiceSupported() ? "browser" : "recorded";
}

function loadKeepAwakePreference(): boolean {
    try {
        return localStorage.getItem(KEEP_AWAKE_KEY) === "true";
    } catch {
        return false;
    }
}

function isWakeLockSupported(): boolean {
    return typeof navigator !== "undefined" && "wakeLock" in navigator &&
        typeof navigator.wakeLock?.request === "function";
}

function loadVoicePreference(): boolean {
    try {
        const saved = sessionStorage.getItem(VOICE_STORAGE_KEY);
        return saved === null ? true : saved !== "false";
    } catch {
        return true;
    }
}

function loadSavedNumbers(): BingoCall[] {
    try {
        const saved = sessionStorage.getItem(STORAGE_KEY);

        if (!saved) {
            return [];
        }

        const parsed: unknown = JSON.parse(saved);

        if (
            !Array.isArray(parsed) ||
            parsed.length > 75
        ) {
            return [];
        }

        const seen = new Set<number>();

        for (const call of parsed) {
            if (
                typeof call !== "object" ||
                call === null ||
                !("number" in call) ||
                !("letter" in call) ||
                !("display" in call) ||
                typeof call.number !== "number" ||
                !Number.isInteger(call.number) ||
                call.number < 1 ||
                call.number > 75 ||
                typeof call.letter !== "string" ||
                typeof call.display !== "string" ||
                seen.has(call.number)
            ) {
                return [];
            }

            const expectedLetter =
                "BINGO"[Math.floor((call.number - 1) / 15)];

            if (
                call.letter !== expectedLetter ||
                call.display !== `${expectedLetter}-${call.number}`
            ) {
                return [];
            }

            seen.add(call.number);
        }

        return parsed as BingoCall[];
    } catch {
        return [];
    }
}

// Browser history tracks Bingo screens without changing the hosting path.
// Keeping routing in the hash also works when Vite is hosted in a subdirectory.
type BingoPage =
    | "game" | "options" | "about-game" | "about-options"
    | "cards-generate" | "cards-saved" | "cards-preview" | "register";

type BingoHistoryEntry = {
    bingo54321: true;
    page: BingoPage;
    trail: BingoPage[];
};

const ROUTE_HASH: Record<BingoPage, string> = {
    game: "", options: "options", "about-game": "how-to-play",
    "about-options": "options/how-to-play", "cards-generate": "options/cards",
    "cards-saved": "options/cards/saved", "cards-preview": "options/cards/preview",
    register: "options/register"
};

function isBingoPage(value: unknown): value is BingoPage {
    return typeof value === "string" && Object.hasOwn(ROUTE_HASH, value);
}

function currentBingoHistory(): BingoHistoryEntry | null {
    const value: unknown = window.history.state;
    if (!value || typeof value !== "object" || !("bingo54321" in value) ||
        value.bingo54321 !== true || !("page" in value) ||
        !isBingoPage(value.page) || !("trail" in value) ||
        !Array.isArray(value.trail) || value.trail.length === 0 || !value.trail.every(isBingoPage)) {
        return null;
    }
    return value as BingoHistoryEntry;
}

function pageFromLocation(): BingoPage {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    return (Object.keys(ROUTE_HASH) as BingoPage[])
        .find(page => ROUTE_HASH[page] === hash) ?? "game";
}

function pageUrl(page: BingoPage): string {
    const { pathname, search } = window.location;
    return `${pathname}${search}${ROUTE_HASH[page] ? `#${ROUTE_HASH[page]}` : ""}`;
}

function App() {
    const [calledNumbers, setCalledNumbers] =
        useState<BingoCall[]>(loadSavedNumbers);
    const [page, setPage] = useState<BingoPage>(pageFromLocation);
    const isCardPage = page.startsWith("cards-");
    const isGamePage = page === "game";
    const [activeCardIds, setActiveCardIds] = useState<string[]>(loadActiveCardIds);
    const [cardLibrary, setCardLibrary] = useState<SavedBingoCard[]>([]);
    const [libraryLoading, setLibraryLoading] = useState(true);
    const [libraryError, setLibraryError] = useState("");
    const [backupBusy, setBackupBusy] = useState(false);
    const [backupMessage, setBackupMessage] = useState("");
    const [backupError, setBackupError] = useState("");
    const [libraryRevision, setLibraryRevision] = useState(0);
    const restoreFileRef = useRef<HTMLInputElement>(null);
    const [winnerNotice, setWinnerNotice] = useState("");
    const [celebratingIds, setCelebratingIds] = useState<string[]>([]);
    const [pendingWinnerIds, setPendingWinnerIds] = useState<string[]>([]);
    const [winnerBellEnabled, setWinnerBellEnabled] = useState(loadWinnerBellPreference);
    const [winnerLimitEnabled, setWinnerLimitEnabled] = useState(loadWinnerLimitEnabled);
    const [winnerLimitCount, setWinnerLimitCount] = useState(loadWinnerLimitCount);
    const [keepScreenAwake, setKeepScreenAwake] = useState(loadKeepAwakePreference);
    const [wakeLockMessage, setWakeLockMessage] = useState("");
    const wakeLockRef = useRef<WakeLockSentinel | null>(null);
    const wakeLockSupported = isWakeLockSupported();

    // A screen wake lock prevents normal idle dimming while the tab is visible.
    // Chrome/Android may still release it for power saving or when switching apps.
    useEffect(() => {
        try {
            localStorage.setItem(KEEP_AWAKE_KEY, String(keepScreenAwake));
        } catch {
            // Preference remains active for the current session.
        }

        let canceled = false;
        let requesting = false;

        async function acquire() {
            if (canceled || !keepScreenAwake || !isWakeLockSupported() ||
                document.visibilityState !== "visible" || wakeLockRef.current || requesting) return;
            requesting = true;
            try {
                const lock = await navigator.wakeLock.request("screen");
                if (canceled || !keepScreenAwake || document.visibilityState !== "visible") {
                    await lock.release();
                    return;
                }
                wakeLockRef.current = lock;
                setWakeLockMessage("Screen awake while Bingo is open.");
                lock.addEventListener("release", () => {
                    if (wakeLockRef.current === lock) {
                        wakeLockRef.current = null;
                        if (!canceled && document.visibilityState === "visible") {
                            setWakeLockMessage("Screen wake lock released by the device. It may be restored when you return to Bingo.");
                        }
                    }
                }, { once: true });
            } catch {
                if (!canceled) setWakeLockMessage("This device could not keep the screen awake. Check battery saver and screen settings.");
            } finally {
                requesting = false;
            }
        }

        function onVisibilityChange() {
            if (document.visibilityState === "visible") void acquire();
        }

        if (keepScreenAwake) {
            if (!isWakeLockSupported()) {
                // Promise microtask prevents a synchronous effect-driven state update.
                void Promise.resolve().then(() => {
                    if (!canceled) setWakeLockMessage("Screen Wake Lock is not supported by this browser.");
                });
            } else {
                void acquire();
            }
        }
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            canceled = true;
            document.removeEventListener("visibilitychange", onVisibilityChange);
            const lock = wakeLockRef.current;
            wakeLockRef.current = null;
            if (lock) void lock.release();
        };
    }, [keepScreenAwake]);

    useEffect(() => {
        try {
            localStorage.setItem(WINNER_BELL_KEY, String(winnerBellEnabled));
        } catch {
            // A bell preference can still work for the current page without storage.
        }
    }, [winnerBellEnabled]);

    useEffect(() => {
        try {
            localStorage.setItem(WINNER_LIMIT_ENABLED_KEY, String(winnerLimitEnabled));
            localStorage.setItem(WINNER_LIMIT_COUNT_KEY, String(winnerLimitCount));
        } catch {
            // The settings still work for the current page without storage.
        }
    }, [winnerLimitEnabled, winnerLimitCount]);

    const reloadCardLibrary = useCallback(async () => {
        try {
            const saved = await getSavedBingoCards();

            setCardLibrary(saved);
            setLibraryError("");
        } catch (error) {
            setLibraryError(
                error instanceof Error
                    ? error.message
                    : "Could not load saved Bingo cards."
            );
        } finally {
            setLibraryLoading(false);
        }
    }, []);

    useEffect(() => {
        let canceled = false;

        getSavedBingoCards()
            .then(saved => {
                if (canceled) return;

                setCardLibrary(saved);
                setLibraryError("");
            })
            .catch(error => {
                if (canceled) return;

                setLibraryError(
                    error instanceof Error
                        ? error.message
                        : "Could not load saved Bingo cards."
                );
            })
            .finally(() => {
                if (!canceled) {
                    setLibraryLoading(false);
                }
            });

        return () => {
            canceled = true;
        };
    }, []);

    const registeredCards = useMemo(() => {
        const active = new Set(activeCardIds);
        return cardLibrary.filter(card => active.has(card.id));
    }, [activeCardIds, cardLibrary]);
    const missingRegistration = registeredCards.length !== activeCardIds.length;
    // Don't call when a registration cannot be checked: it could hide a legitimate winner.
    const cardsUnavailable = backupBusy || (activeCardIds.length > 0 &&
        (libraryLoading || Boolean(libraryError) || missingRegistration));
    const winners = useMemo(
        () => findBingoWinners(registeredCards, calledNumbers),
        [registeredCards, calledNumbers]
    );

    useEffect(() => {
        try {
            localStorage.setItem(ACTIVE_CARDS_STORAGE_KEY, JSON.stringify(activeCardIds));
        } catch {
            // Keep registration active in memory when local storage is unavailable.
        }
    }, [activeCardIds]);

    const [voiceSource, setVoiceSource] = useState<BingoVoiceSource>(loadVoiceSource);
    const [voiceTestMessage, setVoiceTestMessage] = useState("");
    const [testingVoice, setTestingVoice] = useState(false);
    const voiceSupported = voiceSource === "recorded" ? isRecordedVoiceSupported() : isVoiceSupported();

    useEffect(() => {
        try {
            localStorage.setItem(VOICE_SOURCE_STORAGE_KEY, voiceSource);
        } catch {
            // Voice selection still works for this page.
        }
    }, [voiceSource]);

    const [voiceEnabled, setVoiceEnabled] =
        useState<boolean>(loadVoicePreference);

    useEffect(() => {
        try {
            sessionStorage.setItem(
                VOICE_STORAGE_KEY,
                String(voiceEnabled)
            );
        } catch {
            // Continue if browser storage is unavailable.
        }
    }, [voiceEnabled]);

    const [autoRunning, setAutoRunning] = useState(false);
    const [autoHasStarted, setAutoHasStarted] = useState(false);
    const [intervalSeconds, setIntervalSeconds] = useState(10);
    const [completionPhase, setCompletionPhase] = useState<"idle" | "final-number" | "message">("idle");


    useEffect(() => {
        try {
            sessionStorage.setItem(
                STORAGE_KEY,
                JSON.stringify(calledNumbers)
            );
        } catch {
            // Continue playing if browser storage is unavailable.
        }
    }, [calledNumbers]);

    const currentCall =
        calledNumbers.length > 0
            ? calledNumbers[calledNumbers.length - 1]
            : null;

    // A game also ends when every registered card has already won.
    // Keep registrations intact so New Game can use the same cards again.
    const allRegisteredCardsWon = activeCardIds.length > 0 &&
        !cardsUnavailable && winners.length === registeredCards.length;
    // A simultaneous winning call may legitimately exceed the chosen limit.
    // Count distinct winning cards, not the number of completed Bingo lines.
    const winnerLimitReached = winnerLimitEnabled &&
        winners.length >= winnerLimitCount;
    const isGameComplete = calledNumbers.length === 75 ||
        allRegisteredCardsWon || winnerLimitReached;
    const effectiveWinnerLimit = Math.min(winnerLimitCount, activeCardIds.length);
    // Winner detection remains immediate, but newly winning cards stay hidden
    // until the winning number has finished its voice announcement.
    const visibleWinners = useMemo(() => {
        const pending = new Set(pendingWinnerIds);
        return winners.filter(winner => !pending.has(winner.cardId));
    }, [winners, pendingWinnerIds]);
    const remainingWinners = Math.max(0, effectiveWinnerLimit - visibleWinners.length);

    useEffect(() => {
        if (completionPhase === "idle") {
            return;
        }

        const timerId = window.setTimeout(() => {
            if (completionPhase === "final-number") {
                setCompletionPhase("message");
            } else {
                setCompletionPhase("idle");
            }
        }, 5000);

        return () => {
            window.clearTimeout(timerId);
        };
    }, [completionPhase]);


    // Reveal the winners only after the announcement is over. The callback is
    // also used when voice is turned off or playback is explicitly interrupted.
    const revealWinners = useCallback((ids: string[], ringBell: boolean, announceWinner: boolean) => {
        setPendingWinnerIds([]);
        setCelebratingIds(ids);
        setWinnerNotice(`BINGO! ${ids.join(", ")}`);
        const speakWinner = announceWinner ? () => announceBingoWinners(ids.length) : undefined;
        if (ringBell) playWinnerChime(speakWinner);
        else speakWinner?.();
    }, []);

    // Detect winners synchronously on every call and stop Auto immediately.
    // Only the presentation waits for voice completion (or its watchdog).
    const applyCall = useCallback((nextCall: BingoCall): boolean => {
        const existingWinners = new Set(
            findBingoWinners(registeredCards, calledNumbers).map(winner => winner.cardId)
        );
        const newlyWinning = findBingoWinners(registeredCards, [...calledNumbers, nextCall])
            .filter(winner => !existingWinners.has(winner.cardId));
        const newWinnerIds = newlyWinning.map(winner => winner.cardId);

        setCalledNumbers(previous => [...previous, nextCall]);
        setPendingWinnerIds(voiceEnabled ? newWinnerIds : []);

        if (voiceEnabled) {
            announceBingoCall(
                nextCall,
                voiceSource,
                newWinnerIds.length > 0
                    ? () => revealWinners(newWinnerIds, winnerBellEnabled, true)
                    : undefined
            );
        }

        if (calledNumbers.length === 74) {
            setCompletionPhase("final-number");
            setAutoRunning(false);
        }
        if (newWinnerIds.length > 0) {
            if (!voiceEnabled) revealWinners(newWinnerIds, winnerBellEnabled, false);
            setAutoRunning(false);
            return true;
        }
        return false;
    }, [registeredCards, calledNumbers, voiceEnabled, voiceSource, winnerBellEnabled, revealWinners]);

    // Schedule one automatic call at a time.
    // A change to the game or interval resets the timer.
    useEffect(() => {
        if (!autoRunning || isGameComplete || cardsUnavailable) {
            return;
        }

        const timerId = window.setTimeout(() => {
            const nextCall = callNextNumber(calledNumbers);

            if (nextCall === null) {
                setAutoRunning(false);
                return;
            }

            applyCall(nextCall);
        }, intervalSeconds * 1000);

        return () => {
            window.clearTimeout(timerId);
        };
    }, [
        autoRunning,
        calledNumbers,
        intervalSeconds,
        isGameComplete,
        cardsUnavailable,
        applyCall
    ]);

    function handleNextNumber() {
        if (autoRunning || isGameComplete || cardsUnavailable) {
            return;
        }

        unlockWinnerChime();
        stopWinnerChime();
        setCelebratingIds([]);
        setWinnerNotice("");
        const nextCall = callNextNumber(calledNumbers);

        if (nextCall !== null) applyCall(nextCall);
    }

    function handleAutomaticToggle() {
        if (autoRunning) {
            setAutoRunning(false);
            return;
        }

        if (isGameComplete || cardsUnavailable) {
            return;
        }

        unlockWinnerChime();
        stopWinnerChime();
        setCelebratingIds([]);
        setWinnerNotice("");
        if (!autoHasStarted) {
            setAutoHasStarted(true);

            // Make the first automatic call immediately.
            const nextCall = callNextNumber(calledNumbers);

            if (nextCall !== null) {
                const won = applyCall(nextCall);
                if (won || calledNumbers.length === 74) return;
            }
        }

        setAutoRunning(true);
    }

    function handleNewGame() {
        if (
            calledNumbers.length > 0 &&
            !window.confirm(
                "Start a new game? All previously called numbers will be cleared."
            )
        ) {
            return;
        }

        setAutoRunning(false);
        setAutoHasStarted(false);
        setCompletionPhase("idle");
        stopBingoAnnouncement();
        stopWinnerChime();
        setCalledNumbers([]);
        setWinnerNotice("");
        setCelebratingIds([]);
        setPendingWinnerIds([]);
    }

    function handleToggleVoice() {
        if (voiceEnabled) {
            stopBingoAnnouncement();
            cancelWinnerChimeCallback(); // Keep the bell, but suppress its queued spoken winner.
            // Stopping speech must not leave a detected winner hidden.
            if (pendingWinnerIds.length > 0) revealWinners(pendingWinnerIds, winnerBellEnabled, false);
        }

        setVoiceEnabled(!voiceEnabled);
    }

    async function handleTestRecordedVoice() {
        if (testingVoice) return;
        setVoiceTestMessage("");
        setTestingVoice(true);
        try {
            await testRecordedBingoVoice();
            setVoiceTestMessage("B-1 recorded announcement played successfully.");
        } catch (error) {
            setVoiceTestMessage(error instanceof Error ? error.message : "Recorded voice test failed.");
        } finally {
            setTestingVoice(false);
        }
    }

    // Add one history entry per screen. Browser Back/Forward restores that screen.
    // A backward navigation through the app's own buttons reuses existing entries.
    function navigate(pageToOpen: BingoPage) {
        if (pageToOpen === page) return;
        const historyEntry = currentBingoHistory();
        const trail = historyEntry?.trail ?? [page];
        const nextEntry: BingoHistoryEntry = {
            bingo54321: true, page: pageToOpen, trail: [...trail, pageToOpen]
        };
        window.history.pushState(nextEntry, "", pageUrl(pageToOpen));
        setPage(pageToOpen);
        if (pageToOpen !== "game") {
            setAutoRunning(false);
            stopBingoAnnouncement();
            stopWinnerChime();
            if (pendingWinnerIds.length > 0) revealWinners(pendingWinnerIds, false, false);
        }
    }

    function navigateBackTo(destination: BingoPage) {
        const trail = currentBingoHistory()?.trail ?? [];
        const previousIndex = trail.lastIndexOf(destination, trail.length - 2);
        if (previousIndex >= 0) {
            window.history.go(previousIndex - (trail.length - 1));
        } else {
            // Direct links and refreshed pages may have no app navigation history.
            navigate(destination);
        }
    }

    useEffect(() => {
        const initialPage = pageFromLocation();
        if (!currentBingoHistory()) {
            window.history.replaceState(
                { bingo54321: true, page: initialPage, trail: [initialPage] } satisfies BingoHistoryEntry,
                "", pageUrl(initialPage)
            );
        }
    }, []);

    useEffect(() => {
        function onPopState() {
            const entry = currentBingoHistory();
            const requestedPage = entry?.page ?? pageFromLocation();
            // A history shortcut must not reopen pregame editors after calling starts.
            const nextPage = calledNumbers.length > 0 &&
                (requestedPage === "register" || requestedPage.startsWith("cards-"))
                ? "options" : requestedPage;
            if (nextPage !== requestedPage) {
                window.history.replaceState(
                    {
                        bingo54321: true, page: nextPage,
                        trail: [...(entry?.trail.slice(0, -1) ?? []), nextPage]
                    } satisfies BingoHistoryEntry,
                    "", pageUrl(nextPage)
                );
            }
            setPage(nextPage);
            // Never resume an automatic timer when returning via browser history.
            setAutoRunning(false);
            stopBingoAnnouncement();
            stopWinnerChime();
            if (pendingWinnerIds.length > 0) revealWinners(pendingWinnerIds, false, false);
        }
        window.addEventListener("popstate", onPopState);
        return () => window.removeEventListener("popstate", onPopState);
    }, [calledNumbers.length, pendingWinnerIds, revealWinners]);

    function handleOpenOptions() {
        // Avoid calling numbers while the host is reviewing the settings.
        if (autoRunning) {
            setAutoRunning(false);
            stopBingoAnnouncement();
            stopWinnerChime();
            if (pendingWinnerIds.length > 0) revealWinners(pendingWinnerIds, false, false);
        }
        navigate("options");
    }

    function handleOpenAbout(returnToOptions: boolean) {
        // The host should not miss a call while reading instructions.
        if (autoRunning) {
            setAutoRunning(false);
            stopBingoAnnouncement();
            stopWinnerChime();
            if (pendingWinnerIds.length > 0) revealWinners(pendingWinnerIds, false, false);
        }
        navigate(returnToOptions ? "about-options" : "about-game");
    }

    function handleCloseAbout() {
        navigateBackTo(page === "about-options" ? "options" : "game");
    }

    function handlePrintCards() {
        if (calledNumbers.length !== 0 || autoRunning) {
            return;
        }

        navigate("cards-generate");
    }

    async function handleBackupCards() {
        if (backupBusy) return;
        setBackupBusy(true);
        setBackupError("");
        setBackupMessage("");
        try {
            const backup = await createBingoCardBackup();
            const contents = JSON.stringify(backup, null, 2);
            const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `54321-BINGO-Cards-Backup-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 30000);
            setBackupMessage(`${backup.cards.length} saved card(s) included in the downloaded backup. Keep the file somewhere safe.`);
        } catch (error) {
            setBackupError(error instanceof Error ? error.message : "Unable to create a card backup.");
        } finally {
            setBackupBusy(false);
        }
    }

    async function handleRestoreFile(file: File | undefined) {
        if (!file || backupBusy || calledNumbers.length > 0) return;
        setBackupError("");
        setBackupMessage("");
        if (file.size > 20 * 1024 * 1024) {
            setBackupError("Backup file is too large (20 MB maximum). No cards were changed.");
            return;
        }
        if (!window.confirm(
            `Restore cards from ${file.name}? This will replace your entire saved-card library. Cards that are not in this backup will be removed. Active registrations for removed cards will also be removed. Continue?`
        )) return;
        setBackupBusy(true);
        try {
            const backupData: unknown = JSON.parse(await file.text());
            // The game may have started while the file was being read.
            if (calledNumbers.length > 0) throw new Error("Finish the current game before restoring cards.");
            const result = await restoreBingoCardBackup(backupData);
            await reloadCardLibrary();
            const restoredIds = new Set(result.cardIds);
            setActiveCardIds(current => current.filter(id => restoredIds.has(id)));
            setLibraryRevision(previous => previous + 1);
            setBackupMessage(`Restore complete: the saved-card library now contains exactly ${result.total} card(s) from the backup.`);
        } catch (error) {
            setBackupError(error instanceof Error ? error.message : "The backup could not be restored. No cards were changed.");
        } finally {
            setBackupBusy(false);
        }
    }

    async function handleClearCardLibrary() {
        if (backupBusy || calledNumbers.length > 0 || autoRunning) return;
        setBackupError("");
        setBackupMessage("");
        setBackupBusy(true);
        try {
            const cards = await getSavedBingoCards();
            if (cards.length === 0 && activeCardIds.length === 0) {
                setBackupMessage("The current card library is already empty.");
                return;
            }
            if (!window.confirm(
                `Clear the current card library? This removes all ${cards.length} card(s) stored in this browser and clears active registrations. Downloaded backup files will still be available.`
            )) return;
            await clearBingoCardLibrary();
            setCardLibrary([]);
            setLibraryError("");
            setActiveCardIds([]);
            setLibraryRevision(previous => previous + 1);
            setBackupMessage("Current card library and active registrations cleared.");
        } catch (error) {
            setBackupError(error instanceof Error ? error.message : "Could not clear the current card library.");
        } finally {
            setBackupBusy(false);
        }
    }

    const automaticButtonText = autoRunning
        ? "Pause Auto"
        : autoHasStarted
            ? "Resume Auto"
            : "Start Auto";


    return (
        <main className={`bingo-app${isGamePage ? " bingo-game-screen" : ""}`}>
            <nav className="bingo-site-nav" aria-label="Phil's Handy Apps navigation">
                <a href="https://philshandyapps.phillipgaley.com/" aria-label="Phil's Handy Apps Home">
                    <img src={`${import.meta.env.BASE_URL}pha-home-icon.png`} alt="" />
                    <span>Phil's Handy Apps</span>
                </a>
            </nav>
            {/* Stay mounted so Back/Forward preserves an unsaved card selection or preview. */}
            <div hidden={!isCardPage}>
                <PrintableCards
                    key={libraryRevision}
                    onBack={() => navigateBackTo("options")}
                    view={page === "cards-saved" ? "saved" : page === "cards-preview" ? "preview" : "generate"}
                    onViewChange={nextView => navigate(`cards-${nextView}`)}
                    onRegister={() => {
                        if (calledNumbers.length === 0 && !autoRunning) navigate("register");
                    }}
                />
            </div>
            {page === "register" ? (
                <ActiveCards
                    activeIds={activeCardIds}
                    onSave={ids => {
                        setActiveCardIds(ids);
                        void reloadCardLibrary();
                        navigateBackTo("game");
                    }}
                    onBack={() => {
                        const trail = currentBingoHistory()?.trail ?? [];
                        const previous = trail.length >= 2 ? trail[trail.length - 2] : "options";
                        navigateBackTo(previous === "register" ? "options" : previous);
                    }}
                    backLabel={currentBingoHistory()?.trail.at(-2) === "cards-preview"
                        ? "Back to Card Preview" : "Back to Options"}
                />
            ) : isCardPage ? null : page === "about-game" || page === "about-options" ? (
                <AboutBingo onBack={handleCloseAbout} backLabel={page === "about-options" ? "Back to Options" : "Return to Game"} />
            ) : page === "options" ? (
                <section className="bingo-options-view" aria-label="Bingo game options">
                    <header className="bingo-options-header">
                        <h1>54321-BINGO! — Options</h1>
                        <p>Set up your cards and winner limit before calling begins.</p>
                    </header>
                    <div className="bingo-options-actions">
                        <button type="button" className="bingo-help-button" onClick={() => handleOpenAbout(true)}>
                            About &amp; How to Play
                        </button>
                        <button
                            type="button"
                            className="print-cards-button"
                            onClick={handlePrintCards}
                            disabled={calledNumbers.length > 0}
                        >
                            Print Bingo Cards
                        </button>
                        <button
                            type="button"
                            className="register-cards-button"
                            onClick={() => navigate("register")}
                            disabled={calledNumbers.length > 0}
                        >
                            Register Active Cards
                        </button>
                    </div>
                    <section className="bingo-voice-settings" aria-labelledby="bingo-voice-settings-heading">
                        <h2 id="bingo-voice-settings-heading">Voice Announcements</h2>
                        <p>Choose the announcement source before playing. Recorded Voice is useful on TVs without built-in browser speech.</p>
                        <div className="bingo-voice-settings-controls">
                            <label htmlFor="bingo-voice-source">Voice source</label>
                            <select id="bingo-voice-source" value={voiceSource}
                                onChange={event => {
                                    stopBingoAnnouncement();
                                    setVoiceSource(event.target.value as BingoVoiceSource);
                                    setVoiceTestMessage("");
                                }}>
                                <option value="browser">Browser Speech</option>
                                <option value="recorded">Recorded Voice (MP3)</option>
                            </select>
                            <button type="button" onClick={() => void handleTestRecordedVoice()}
                                disabled={testingVoice || !isRecordedVoiceSupported()}>
                                {testingVoice ? "Testing..." : "Test Recorded Voice"}
                            </button>
                        </div>
                        <p className="bingo-voice-hint">The test plays B-1.mp3 without calling a game number. Recorded Voice includes announcements for all 75 Bingo numbers.</p>
                        {voiceSource === "browser" && !isVoiceSupported() &&
                            <p className="bingo-voice-warning">This browser does not support synthesized speech. Select Recorded Voice instead.</p>}
                        {voiceTestMessage && <p className="bingo-voice-feedback" role="status">{voiceTestMessage}</p>}
                    </section>
                    <section className="bingo-wake-settings" aria-labelledby="bingo-wake-heading">
                        <h2 id="bingo-wake-heading">Phone &amp; Tablet Display</h2>
                        <label className="bingo-wake-toggle">
                            <input type="checkbox" checked={keepScreenAwake}
                                onChange={event => {
                                    setWakeLockMessage("");
                                    setKeepScreenAwake(event.target.checked);
                                }} />
                            Keep Screen Awake During Bingo
                        </label>
                        <p>Helps keep the caller visible and announcements running on supported devices. Switch away or turn this off to allow normal screen timeout.</p>
                        {!wakeLockSupported && <p className="bingo-voice-warning">This browser does not offer screen wake lock.</p>}
                        {wakeLockMessage && <p className="bingo-wake-status" role="status">{wakeLockMessage}</p>}
                    </section>
                    <section className="bingo-backup-card" aria-labelledby="bingo-backup-heading">
                        <h2 id="bingo-backup-heading">Current Card Library</h2>
                        <p>Your current cards are stored in this browser. Use Backup Cards to download a separate copy you can restore later.</p>
                        <div className="bingo-backup-actions">
                            <button type="button" disabled={backupBusy} onClick={() => void handleBackupCards()}>
                                {backupBusy ? "Working..." : "Backup Cards"}
                            </button>
                            <button type="button" disabled={backupBusy || calledNumbers.length > 0}
                                onClick={() => restoreFileRef.current?.click()}>
                                Restore Cards
                            </button>
                            <button type="button" disabled={backupBusy || calledNumbers.length > 0 || autoRunning}
                                onClick={() => void handleClearCardLibrary()}>
                                Clear Current Library
                            </button>
                            <input ref={restoreFileRef} type="file" accept=".json,application/json"
                                aria-label="Choose a Bingo card backup file" className="bingo-backup-file"
                                onChange={event => {
                                    const file = event.target.files?.[0];
                                    event.target.value = "";
                                    void handleRestoreFile(file);
                                }} />
                        </div>
                        {calledNumbers.length > 0 && <p className="bingo-backup-note">Restoring is available before the first number is called. Backups can still be downloaded.</p>}
                        {backupMessage && <p className="bingo-backup-success" role="status">{backupMessage}</p>}
                        {backupError && <p className="bingo-storage-error" role="alert">{backupError}</p>}
                    </section>
                    {calledNumbers.length > 0 && (
                        <p className="bingo-options-locked" role="status">
                            Pregame options are locked after the first number is called.
                            Return to Game to continue, or start a New Game to change them.
                        </p>
                    )}
                    <div className="bingo-options-card">
                        <h2>Winner Limit</h2>
                        <div className="bingo-winner-limit-settings" role="group" aria-label="Winner limit settings">
                            <label className="bingo-winner-limit-toggle">
                                <input
                                    type="checkbox"
                                    checked={winnerLimitEnabled}
                                    disabled={calledNumbers.length > 0}
                                    onChange={event => setWinnerLimitEnabled(event.target.checked)}
                                />
                                Limit the number of winners
                            </label>
                            <label className="bingo-winner-limit-count-label">
                                Maximum winners
                                <input
                                    type="number"
                                    min={1}
                                    max={MAX_CARD_COUNT}
                                    step={1}
                                    value={winnerLimitCount}
                                    disabled={!winnerLimitEnabled || calledNumbers.length > 0}
                                    onChange={event => {
                                        const next = Number(event.target.value);
                                        if (Number.isSafeInteger(next) && next >= 1 && next <= MAX_CARD_COUNT) {
                                            setWinnerLimitCount(next);
                                        }
                                    }}
                                />
                            </label>
                            {!winnerLimitEnabled && (
                                <span className="bingo-winner-limit-off">No winner limit</span>
                            )}
                        </div>
                    </div>
                    <p className="bingo-options-registered">Active Cards: <strong>{activeCardIds.length}</strong></p>
                    <button
                        type="button"
                        className="bingo-return-button"
                        onClick={() => navigateBackTo("game")}
                    >
                        Return to Game
                    </button>
                    <footer className="bingo-info-footer">
                        <nav aria-label="Information links">
                            <button type="button" onClick={() => handleOpenAbout(true)}>About &amp; How to Play</button>
                            <span aria-hidden="true">|</span>
                            <a href="https://phillipgaley.com/contact-us">Contact Us</a>
                            <span aria-hidden="true">|</span>
                            <a href="https://phillipgaley.com/privacy-policy">Privacy Policy</a>
                        </nav>
                    </footer>
                </section>
            ) : (
                <>
                    <div className="bingo-play-area">
                        <header className="bingo-header">
                            <h1>54321-BINGO!</h1>
                            <p>Host a bingo game, print reusable cards, and check winners against the numbers called.</p>
                            <div className="bingo-game-header-actions">
                                <button type="button" className="bingo-options-button" onClick={handleOpenOptions}>
                                    Options
                                </button>
                                <button type="button" className="bingo-options-button bingo-about-shortcut" onClick={() => handleOpenAbout(false)}>
                                    How to Play
                                </button>
                            </div>
                        </header>
                        <p className="bingo-active-status" role="status">
                            <span>Active Cards: <strong>{activeCardIds.length}</strong></span>
                            {winnerLimitEnabled && (
                                <span>Remaining Winners: <strong>{remainingWinners} of {effectiveWinnerLimit}</strong></span>
                            )}
                        </p>
                        <section className="current-call-panel">
                            <h2>Current Number</h2>

                            <div className="current-call-number">
                                {completionPhase === "message"
                                    ? "GAME COMPLETE!"
                                    : currentCall
                                        ? currentCall.display
                                        : "READY!"}
                            </div>

                            <p>
                                {calledNumbers.length === 75
                                    ? "All 75 numbers have been called!"
                                    : `${calledNumbers.length} of 75 numbers called`}
                            </p>
                        </section>

                        {libraryError && activeCardIds.length > 0 && (
                            <p className="bingo-storage-error" role="alert">Winner detection unavailable: {libraryError}</p>
                        )}
                        {!libraryLoading && !libraryError && missingRegistration && (
                            <p className="bingo-storage-error" role="alert">
                                Some registered cards are missing from this browser's library. Restore them before calling numbers.
                            </p>
                        )}
                        {winnerNotice && calledNumbers.length > 0 && (
                            <p className="bingo-winner-notice" role="status">{winnerNotice}</p>
                        )}
                        {pendingWinnerIds.length > 0 ? null : allRegisteredCardsWon ? (
                            <p className="bingo-game-complete-notice" role="status">
                                All registered cards have won! Game complete.
                            </p>
                        ) : winnerLimitReached ? (
                            <p className="bingo-game-complete-notice" role="status">
                                Winner limit of {winnerLimitCount} reached!
                                {winners.length > winnerLimitCount &&
                                    ` ${winners.length} cards won because of simultaneous Bingo wins.`}
                                {" "}Game complete.
                            </p>
                        ) : null}


                        <section className="bingo-game-layout" aria-label="Bingo board and host controls">
                            <div className="bingo-board-container">
                                <BingoBoard calledNumbers={calledNumbers} />
                            </div>
                            <div className="bingo-host-panel">
                                <section className="bingo-controls">
                                    <button
                                        type="button"
                                        onClick={handleNextNumber}
                                        disabled={isGameComplete || autoRunning || cardsUnavailable}
                                    >
                                        Call Next Number
                                    </button>

                                    <button
                                        type="button"
                                        className="new-game-button"
                                        onClick={handleNewGame}
                                    >
                                        New Game
                                    </button>

                                    <button
                                        type="button"
                                        className="bingo-bell-button"
                                        onClick={() => {
                                            unlockWinnerChime();
                                            if (winnerBellEnabled) stopWinnerChime();
                                            setWinnerBellEnabled(enabled => !enabled);
                                        }}
                                        aria-pressed={winnerBellEnabled}
                                    >
                                        Bell: {winnerBellEnabled ? "On" : "Off"}
                                    </button>

                                    <button
                                        type="button"
                                        className="voice-button"
                                        onClick={handleToggleVoice}
                                        disabled={!voiceSupported}
                                        aria-pressed={voiceEnabled}
                                    >
                                        {voiceSupported
                                            ? `Voice: ${voiceEnabled ? "On" : "Off"}`
                                            : "Voice Unavailable"}
                                    </button>

                                    <label className="bingo-interval-label">
                                        Every
                                        <select
                                            value={intervalSeconds}
                                            onChange={event =>
                                                setIntervalSeconds(
                                                    Number(event.target.value)
                                                )
                                            }
                                            aria-label="Automatic calling interval"
                                        >
                                            <option value={5}>5 sec</option>
                                            <option value={10}>10 sec</option>
                                            <option value={15}>15 sec</option>
                                            <option value={20}>20 sec</option>
                                        </select>
                                    </label>

                                    <button
                                        type="button"
                                        className="auto-button"
                                        onClick={handleAutomaticToggle}
                                        disabled={isGameComplete || cardsUnavailable}
                                        aria-pressed={autoRunning}
                                    >
                                        {automaticButtonText}
                                    </button>
                                </section>
                                <BingoWinners
                                    winners={visibleWinners}
                                    celebratingIds={celebratingIds}
                                    registeredCount={activeCardIds.length}
                                />
                            </div>
                        </section>
                    </div>
                    <section
                        className="bingo-seo-description"
                        aria-label="About this Bingo caller"
                        style={{ maxWidth: "900px", margin: "24px auto 8px", padding: "0 12px", textAlign: "center" }}
                    >
                        <h2 style={{ fontSize: "1.05rem", margin: "0 0 8px" }}>
                            Free Online 75-Ball Bingo Caller &amp; Printable Cards
                        </h2>
                        <p style={{ margin: 0, lineHeight: 1.5 }}>
                            Host Bingo parties and small gatherings with 54321-BINGO!, a free online
                            Bingo caller for TVs, computers, and tablets. Generate and print reusable
                            Bingo cards, call numbers manually or automatically with voice announcements,
                            and automatically detect winning registered cards. Set a winner limit to help
                            match the number of available prizes.
                        </p>
                        <p style={{ margin: "10px 0 0", lineHeight: 1.5 }}>
                            <a href={`${import.meta.env.BASE_URL}how-to-play.html`}>
                                Read the complete Bingo instructions and hosting guide
                            </a>
                        </p>
                    </section>
                </>
            )}
        </main>
    );
}

export default App;