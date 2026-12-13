// hammer2spoons-7fx: with fullscreenScreenSkip, choosing a window behind a fullscreen window on the
// main display moves it to the next screen and focuses it, and about 0.4 s later macOS shows the
// main display's desktop and gives the focus to the application at the front of it. The same
// choice with the fullscreen window on another screen, moving the chosen window to the main
// display, keeps the fullscreen window on screen and the focus on the chosen window.
//
// The windows belong to regular applications, not to the test's osascript processes, which macOS
// does not keep active: Chess is the fullscreen window and a TextEdit document the chosen window.
// Each is started here and quit at the end. The test is skipped when either is already running,
// so that it never quits one in use.
//
// It is kept out of make test, in tests/separate/, because the failure happens only here: the user
// chose a window behind a fullscreen window on the main display, both from the chooser and with
// windowPreviousSelect() on a key, with applications that had been running for days, and the
// focus stayed and the main display kept the fullscreen window (2026-12-13). What differs here is
// that Chess and TextEdit have just been started. Run it alone:
//
//     make test TESTS=tests/separate/main-display-fullscreen.test.js

const { focus, previousGuard } = require("../chooser.js")

const CHESS = "com.apple.Chess"
const TEXTEDIT = "com.apple.TextEdit"

// Waits until `found()` returns something, for at most `seconds`, and resolves to it, or to null.
async function waitFor(t, found, seconds) {
    const started = Date.now()
    let value = found()
    while (!value && Date.now() - started < seconds * 1000) {
        await t.wait(0.2)
        value = found()
    }
    return value || null
}

// Starts an application, without restoring the windows it had when last quit, and quits it at
// the end of the test, forcing it if it is still running 2 s later.
async function applicationStart(t, bundleID, name, files) {
    if (hs.application.matchingBundleID(bundleID)) t.skip(`${name} is running, and the test would quit it`)
    t.cleanup(() => {
        const application = hs.application.matchingBundleID(bundleID)
        if (!application) return
        application.allWindows.forEach((window) => window.close())
        application.kill()
        hs.timer.doAfter(2, () => {
            const still = hs.application.matchingBundleID(bundleID)
            if (still) still.kill9()
        })
    })
    await hs.task.runAsync("/usr/bin/open", ["-a", name, ...files, "--args", "-ApplePersistenceIgnoreState", "YES"])
}

// Places a window in the middle of a screen.
async function placeOn(t, window, screen) {
    const f = screen.frame
    window.frame = new HSRect(f.x + f.w * 0.3, f.y + f.h * 0.3, f.w * 0.35, f.h * 0.4)
    await t.wait(0.5)
}

const tests = [
    {
        name: "with fullscreenScreenSkip true, a window chosen behind a fullscreen window on the main display keeps the focus, and the main display stays on the fullscreen window",
        knownIssue: "hammer2spoons-7fx",
        timeout: 45,
        run: async (t) => {
            const main = hs.screen.primary()
            const original = t.spoon.config.fullscreenScreenSkip
            t.spoon.config.fullscreenScreenSkip = true
            t.cleanup(() => { t.spoon.config.fullscreenScreenSkip = original })

            await applicationStart(t, CHESS, "Chess", [])
            const chess = await waitFor(t, () => {
                const application = hs.application.matchingBundleID(CHESS)
                return application ? application.allWindows.find((w) => w.isStandard) : null
            }, 10)
            t.assert.ok(chess, "Chess's window did not open")
            await placeOn(t, chess, main)

            // Named with the test prefix, so that the switcher's guard takes it for a test window.
            const name = `${t.titlePrefix}TextEdit`
            const path = `${t.dir}/${name}.txt`
            hs.fs.touch(path)
            await applicationStart(t, TEXTEDIT, "TextEdit", [path])
            const chosen = await waitFor(t, () => {
                const application = hs.application.matchingBundleID(TEXTEDIT)
                return application ? application.allWindows.find((w) => (w.title || "").startsWith(name)) : null
            }, 10)
            t.assert.ok(chosen, "the TextEdit document did not open")
            await placeOn(t, chosen, main)
            const application = hs.application.matchingBundleID(TEXTEDIT)
            for (const other of application.allWindows) if (other.id !== chosen.id) other.close()

            // The document is used first, then Chess goes fullscreen over it.
            await focus(t, chosen)
            chess.focus()
            await t.wait(0.4)
            chess.toggleFullscreen()
            t.assert.ok(await waitFor(t, () => chess.isFullscreen, 5), "Chess did not enter fullscreen")
            await t.wait(1.5)

            previousGuard(t, chosen)
            t.assert.equal(t.spoon.windowPreviousSelect(), true, "windowPreviousSelect()")
            // fullscreenFocusDelay + chosenFocusDelay, and the 0.4 s after which macOS acted.
            await t.wait(3)

            t.assert.ok(chosen.screen && chosen.screen.id !== main.id, "the chosen window stayed on the main display")
            const focused = hs.window.focusedWindow()
            t.assert.equal(focused ? focused.id : null, chosen.id,
                `the focused window, ${focused ? `${focused.application.name}: ${focused.title}` : "none"}`)
            const shown = main.currentSpace
            t.assert.equal(shown ? shown.type : null, "fullscreen", "the main display's Space")
        }
    }
]

module.exports = { screens: 2, tests }
