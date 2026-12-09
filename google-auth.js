/* =========================================================
   SciVenture - Google sign-in (Firebase Authentication)
   ---------------------------------------------------------
   Uses the Auth instance created by firebase-leaderboard.js
   (exposed as window.firebaseAuthReady), so it shares the same
   Firebase app, config and SDK version. Must load AFTER
   firebase-leaderboard.js (see index.html).

   Progress sync after an account change is already handled by
   firebase-leaderboard.js (it merges local + cloud progress).
   ========================================================= */

import {
    GoogleAuthProvider,
    signInWithPopup,
    linkWithPopup,
    signInWithCredential,
    signOut,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

let auth = null;   /* filled in once firebase-leaderboard.js is ready */

function friendlyError(error) {

    const code = (error && error.code) || "";

    if (code === "auth/popup-closed-by-user" ||
        code === "auth/cancelled-popup-request") {
        return "";   /* player closed the window - say nothing */
    }
    if (code === "auth/popup-blocked") {
        return "Your browser blocked the sign-in window. Allow pop-ups and try again.";
    }
    if (code === "auth/unauthorized-domain") {
        return "This website isn't authorised for Google sign-in yet.";
    }
    if (code === "auth/operation-not-allowed") {
        return "Google sign-in isn't enabled yet.";
    }
    if (code === "auth/network-request-failed") {
        return "No connection. Check your internet and try again.";
    }

    return "Couldn't sign in. Please try again.";

}

function fail(message, original) {
    const error = new Error(original?.message || message);
    error.userMessage = message;
    return error;
}

window.signInWithGoogle = async function () {

    /* Normally auth is already set, so the popup opens straight
       from the click (keeps pop-up blockers happy). */
    if (!auth) {
        try {
            auth = await Promise.race([
                window.firebaseAuthReady,
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error("timeout")), 8000))
            ]);
        } catch (error) {
            throw fail("Sign-in isn't ready yet. Check your connection and try again.", error);
        }
    }

    try {

        const current = auth.currentUser;

        /* Upgrade the anonymous account so uid + progress are kept. */
        if (current && current.isAnonymous) {
            try {
                await linkWithPopup(current, provider);
                notifyUi(auth.currentUser);
                return;
            } catch (error) {
                if (error.code === "auth/credential-already-in-use") {
                    /* That Google account already exists - sign into it. */
                    const credential =
                        GoogleAuthProvider.credentialFromError(error);
                    if (credential) {
                        await signInWithCredential(auth, credential);
                        return;
                    }
                }
                throw error;
            }
        }

        await signInWithPopup(auth, provider);

    } catch (error) {

        console.warn("Google sign-in failed:", error);
        throw fail(friendlyError(error), error);

    }

};

window.signOutOfGoogle = async function () {

    if (!auth) return;

    await signOut(auth);

    /* firebase-leaderboard.js only signs in anonymously on page
       load, so reload to get a fresh anonymous session. */
    window.location.reload();

};

function notifyUi(user) {

    /* Anonymous users count as "not signed in" on the menu. */
    const shown = user && !user.isAnonymous ? user : null;

    if (typeof window.renderGoogleAuth === "function") {
        window.renderGoogleAuth(shown);
    }

}

/* Hook up the menu once Firebase Auth exists. */
Promise.resolve(window.firebaseAuthReady)
    .then(readyAuth => {

        auth = readyAuth;

        onAuthStateChanged(auth, notifyUi);

    })
    .catch(error => {
        console.warn("google-auth.js: Firebase Auth not available:", error);
    });
