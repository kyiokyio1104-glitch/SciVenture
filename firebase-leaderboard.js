import { initializeApp } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-app.js";
import {
    getAuth,
    signInAnonymously,
    onAuthStateChanged,
    browserLocalPersistence,
    setPersistence
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

import {
    getFirestore,
    collection,
    doc,
    getDoc,
    setDoc,
    getDocs,
    query,
    orderBy,
    limit,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-firestore.js";

import {
    getDatabase,
    ref,
    get,
    set
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";

import { firebaseConfig } from "./firebase-config.js";

const status = () => document.getElementById("leaderboardStatus");
const list = () => document.getElementById("leaderboardList");

const configured =
    !!firebaseConfig?.apiKey &&
    !!firebaseConfig?.projectId &&
    !firebaseConfig.apiKey.startsWith("PASTE_") &&
    !firebaseConfig.projectId.startsWith("PASTE_");

const databaseConfigured =
    configured &&
    !!firebaseConfig?.databaseURL &&
    !firebaseConfig.databaseURL.startsWith("PASTE_");

let db = null;
let realtimeDb = null;
let auth = null;
let currentUser = null;
let readyPromise = null;

// Let google-auth.js wait until this module has created Firebase Auth.
let resolveFirebaseAuthReady;
let rejectFirebaseAuthReady;
window.firebaseAuthReady = new Promise((resolve, reject) => {
    resolveFirebaseAuthReady = resolve;
    rejectFirebaseAuthReady = reject;
});
let authReadyPromise = null;
let authStateUnsubscribe = null;
let cloudSaveTimer = null;
let lastSavePromise = Promise.resolve();

function escapeHTML(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function ensureAuthReady() {
    if (authReadyPromise) return authReadyPromise;

    authReadyPromise = new Promise(resolve => {
        const unsubscribe = onAuthStateChanged(auth, user => {
            currentUser = user;
            unsubscribe();
            resolve(user);
        });
    });

    return authReadyPromise;
}

async function initFirebase() {
    if (!configured) {
        const error = new Error("Firebase Web App configuration is missing.");
        rejectFirebaseAuthReady(error);
        throw error;
    }

    if (readyPromise) {
        return readyPromise;
    }

    readyPromise = (async () => {
        console.log("🔥 Initializing SciVenture Firebase...");

        const app = initializeApp(firebaseConfig);

        auth = getAuth(app);
        resolveFirebaseAuthReady(auth);
        db = getFirestore(app);

        if (databaseConfigured) {
            realtimeDb = getDatabase(app);
        }

        try {
            await setPersistence(auth, browserLocalPersistence);
        } catch (persistenceError) {
            console.warn(
                "⚠️ Firebase browser persistence could not be enabled:",
                persistenceError
            );
        }

        await ensureAuthReady();

        if (!currentUser) {
            console.log("🔥 Signing in anonymously...");
            await signInAnonymously(auth);
        }

        currentUser = auth.currentUser;

        if (!currentUser) {
            throw new Error("Firebase authentication failed.");
        }

        // Keep the shared user reference updated after Google sign-in,
        // account linking, or switching to another Google account.
        if (!authStateUnsubscribe) {
            authStateUnsubscribe = onAuthStateChanged(auth, async user => {
                const previousUid = currentUser?.uid || null;
                currentUser = user;
                const nextUid = user?.uid || null;

                // The first callback is the same user we just initialized.
                if (!nextUid || nextUid === previousUid) return;

                console.log("🔄 Firebase account changed. Syncing progress for UID:", nextUid);

                if (databaseConfigured) {
                    try {
                        await syncCloudProgress(nextUid);
                    } catch (syncError) {
                        console.warn("⚠️ Progress sync after account change skipped:", syncError);
                    }
                }
            });
        }

        console.log(
            "✅ Firebase connected. UID:",
            currentUser.uid,
            currentUser.isAnonymous ? "(anonymous)" : "(signed in)"
        );

        if (databaseConfigured) {
            try {
                await syncCloudProgress();
            } catch (syncError) {
                console.warn(
                    "⚠️ Initial cloud progress sync skipped:",
                    syncError
                );
            }
        }

        return currentUser;
    })().catch(error => {
        // Inform google-auth.js if Firebase failed before Auth was created.
        rejectFirebaseAuthReady(error);
        readyPromise = null;
        throw error;
    });

    return readyPromise;
}

function getProgressRef(uid = currentUser?.uid) {
    if (!realtimeDb || !uid) return null;
    return ref(realtimeDb, `users/${uid}/progress`);
}

async function readCloudProgress(uid = currentUser?.uid) {
    const progressRef = getProgressRef(uid);
    if (!progressRef) return null;

    const snapshot = await get(progressRef);
    return snapshot.exists() ? snapshot.val() : null;
}

function cleanNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

/*
 * Cloud data is merged with local data instead of blindly replacing it.
 * This prevents an offline session from being lost when the player signs
 * in on a device that already has older cloud progress.
 */
function mergeProgress(localData = {}, cloudData = {}) {
    const merged = {
        playerName:
            String(localData.playerName || cloudData.playerName || "").slice(0, 16),

        walletCoins: Math.max(
            0,
            Math.floor(
                Math.max(
                    cleanNumber(localData.walletCoins),
                    cleanNumber(cloudData.walletCoins)
                )
            )
        ),

        totalScore: Math.max(
            0,
            Math.floor(
                Math.max(
                    cleanNumber(localData.totalScore),
                    cleanNumber(cloudData.totalScore)
                )
            )
        ),

        unlockedLevel: Math.max(
            1,
            Math.floor(
                Math.max(
                    cleanNumber(localData.unlockedLevel, 1),
                    cleanNumber(cloudData.unlockedLevel, 1)
                )
            )
        ),

        selectedCharacter:
            localData.selectedCharacter ||
            cloudData.selectedCharacter ||
            "default",

        playerHue:
            localData.playerHue ??
            cloudData.playerHue ??
            "",

        prizeUnlocked:
            localData.prizeUnlocked === true ||
            cloudData.prizeUnlocked === true,

        owned: {},
        counts: {},
        savedAt: Date.now()
    };

    const ownedKeys = new Set([
        ...Object.keys(localData.owned || {}),
        ...Object.keys(cloudData.owned || {})
    ]);

    ownedKeys.forEach(key => {
        merged.owned[key] =
            localData.owned?.[key] === true ||
            cloudData.owned?.[key] === true;
    });

    const countKeys = new Set([
        ...Object.keys(localData.counts || {}),
        ...Object.keys(cloudData.counts || {})
    ]);

    countKeys.forEach(key => {
        merged.counts[key] = Math.max(
            0,
            Math.floor(
                Math.max(
                    cleanNumber(localData.counts?.[key]),
                    cleanNumber(cloudData.counts?.[key])
                )
            )
        );
    });

    return merged;
}

async function writeCloudProgress(data, uid = currentUser?.uid) {
    const progressRef = getProgressRef(uid);

    if (!progressRef) return;

    await set(progressRef, data);
    console.log("☁️ SciVenture progress saved:", uid);
}

async function syncCloudProgress(uid = currentUser?.uid) {
    if (!databaseConfigured || !uid) return;

    const localData =
        typeof window.getLocalProgressSnapshot === "function"
            ? window.getLocalProgressSnapshot()
            : {};

    const cloudData = await readCloudProgress(uid);
    const merged = mergeProgress(localData, cloudData || {});

    if (typeof window.applyCloudProgress === "function") {
        window.applyCloudProgress(merged);
    }

    await writeCloudProgress(merged, uid);
}

async function saveGameProgressToCloud() {
    const uid = currentUser?.uid;
    if (!databaseConfigured || !uid) return;

    const localData =
        typeof window.getLocalProgressSnapshot === "function"
            ? window.getLocalProgressSnapshot()
            : null;

    if (!localData) return;

    /* Anonymous Firebase accounts are allowed to save progress. */
    const currentCloud = await readCloudProgress(uid);
    const merged = mergeProgress(localData, currentCloud || {});

    /*
     * When local state was intentionally reset, the local snapshot is
     * treated as authoritative. script.js uses the optional reset flag.
     */
    if (window.__sciventureForceCloudReplace === true) {
        window.__sciventureForceCloudReplace = false;
        await writeCloudProgress({
            ...localData,
            savedAt: Date.now()
        }, uid);
        return;
    }

    if (typeof window.applyCloudProgress === "function") {
        window.applyCloudProgress(merged);
    }

    await writeCloudProgress(merged, uid);
}

function scheduleCloudSave() {
    if (!databaseConfigured || !currentUser) return;

    clearTimeout(cloudSaveTimer);

    cloudSaveTimer = setTimeout(() => {
        lastSavePromise = saveGameProgressToCloud()
            .catch(error => {
                console.warn(
                    "⚠️ Cloud progress save skipped:",
                    error
                );
            });
    }, 350);
}

async function flushCloudSave() {
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = null;

    if (!databaseConfigured || !currentUser) return;

    lastSavePromise = saveGameProgressToCloud().catch(error => {
        console.warn("⚠️ Cloud progress save skipped:", error);
    });

    await lastSavePromise;
}

async function loadLeaderboard() {
    if (!list() || !status()) return;

    list().innerHTML = "";
    status().textContent = "Connecting to Firebase...";

    try {
        await initFirebase();

        status().textContent = "Loading online leaderboard...";

        const q = query(
            collection(db, "leaderboard"),
            orderBy("score", "desc"),
            limit(50)
        );

        const snapshot = await getDocs(q);

        if (snapshot.empty) {
            list().innerHTML =
                '<p class="leaderboard-empty">No scores yet. Be the first Explorer!</p>';
            status().textContent = "Online • 0 players";
            return;
        }

        let rank = 1;

        snapshot.forEach((entry) => {
            const data = entry.data();

            const row = document.createElement("div");
            row.className = "leaderboard-row";

            row.innerHTML = `
                <span class="leaderboard-rank">#${rank}</span>
                <span class="leaderboard-name">${escapeHTML(data.name || "Explorer")}</span>
                <span class="leaderboard-score">
                    ⭐ ${Number(data.score || 0).toLocaleString()}
                </span>
            `;

            list().appendChild(row);
            rank++;
        });

        status().textContent =
            `Online • ${snapshot.size} player${snapshot.size === 1 ? "" : "s"}`;

    } catch (error) {
        console.error("❌ Firebase leaderboard error:", error);

        list().innerHTML =
            `<p class="leaderboard-empty">
                ${configured
                    ? "Could not connect to the leaderboard. Check Firebase Authentication, Firestore, Rules, and your internet connection."
                    : "Firebase is not connected yet. Check firebase-config.js."}
             </p>`;

        status().textContent =
            configured ? "Firebase connection error" : "Firebase setup required";
    }
}

async function submitScoreToLeaderboard() {
    try {
        await initFirebase();

        const score =
            typeof window.getScore === "function"
                ? Number(window.getScore())
                : Number(localStorage.getItem("totalScore") || 0);

        const name =
            typeof window.getPlayerName === "function"
                ? window.getPlayerName()
                : (localStorage.getItem("playerName") || "Explorer");

        if (!Number.isFinite(score) || score < 0 || !currentUser) {
            return;
        }

        const playerRef = doc(db, "leaderboard", currentUser.uid);
        const existing = await getDoc(playerRef);

        const oldScore =
            existing.exists()
                ? Number(existing.data().score || 0)
                : -1;

        // Never replace a player's high score with a lower score.
        if (score <= oldScore) {
            return;
        }

        await setDoc(playerRef, {
            uid: currentUser.uid,
            name: String(name || "Explorer").slice(0, 16),
            score: Math.floor(score),
            updatedAt: serverTimestamp()
        });

        console.log("🏆 SciVenture score uploaded:", score);

    } catch (error) {
        // Firebase should never stop the game from being played offline.
        console.warn("⚠️ Leaderboard submission skipped:", error);
    }
}

/* Public bridges used by script.js. */
window.loadFirebaseLeaderboard = loadLeaderboard;
window.submitScoreToLeaderboard = submitScoreToLeaderboard;
window.saveGameProgressToCloud = saveGameProgressToCloud;
window.scheduleCloudSave = scheduleCloudSave;
window.flushCloudSave = flushCloudSave;
window.getFirebaseCurrentUser = () => currentUser;

/* Start Firebase in the background, but never block the game. */
if (configured) {
    initFirebase().catch(error => {
        console.warn("⚠️ Firebase background initialization failed:", error);
    });
}

window.addEventListener("beforeunload", () => {
    /* Fire-and-forget final save. Browser shutdown may still cancel network work. */
    flushCloudSave().catch(() => {});
});
