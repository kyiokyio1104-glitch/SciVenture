/* =========================================================
   SciVenture - Google sign-in (Firebase Authentication)
   ---------------------------------------------------------
   Reuses the Firebase app that firebase-leaderboard.js already
   initialised, so no second config is needed. This file must
   load AFTER firebase-leaderboard.js (see index.html).

   IMPORTANT: keep FIREBASE_VERSION identical to the version in
   the import URLs at the top of firebase-leaderboard.js.
   ========================================================= */

const FIREBASE_VERSION = "10.12.2";
const CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;

const { getApps, getApp } = await import(`${CDN}/firebase-app.js`);
const {
    getAuth,
    GoogleAuthProvider,
    signInWithPopup,
    linkWithPopup,
    signInWithCredential,
    signOut,
    onAuthStateChanged
} = await import(`${CDN}/firebase-auth.js`);

function friendlyError(error) {

    const code = (error && error.code) || "";

    if (code === "auth/popup-closed-by-user" ||
        code === "auth/cancelled-popup-request") {
        return "";   /* player just closed the window - say nothing */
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

if (!getApps().length) {

    console.warn("google-auth.js: no Firebase app found. " +
        "Make sure firebase-leaderboard.js initialises Firebase first.");

} else {

    const auth = getAuth(getApp());
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    window.signInWithGoogle = async function () {

        try {

            const current = auth.currentUser;

            /* If the player is currently an anonymous Firebase user,
               upgrade that account so their uid (and saved progress)
               is kept. */
            if (current && current.isAnonymous) {
                try {
                    await linkWithPopup(current, provider);
                    return;
                } catch (error) {
                    if (error.code === "auth/credential-already-in-use") {
                        /* This Google account already exists - sign
                           into it instead. */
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

            const wrapped = new Error(error.message);
            wrapped.userMessage = friendlyError(error);
            throw wrapped;

        }

    };

    window.signOutOfGoogle = function () {
        return signOut(auth);
    };

    onAuthStateChanged(auth, (user) => {

        /* Anonymous users count as "not signed in" for the menu. */
        const shown = user && !user.isAnonymous ? user : null;

        if (typeof window.renderGoogleAuth === "function") {
            window.renderGoogleAuth(shown);
        }

    });

}
