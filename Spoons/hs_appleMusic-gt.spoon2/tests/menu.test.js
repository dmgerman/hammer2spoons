// Tests of the music menu, its key, start() and stop(), as the readme describes them under "The
// music menu", "The menu and its key" and "Starting and stopping".
//
// The menu is displayed with the user's hs_menu-gt, as this Spoon does, and keys are sent only
// while a test window has the focus. Music is not asked anything that changes it: its scripts are
// answered by the tests where an option would ask it.

const { musicAnswer, musicKeep } = require("./music.js")

// The options of the readme's table, in its order, with whether each closes the menu.
const OPTIONS = [
    ["p", "Play/Pause", true], ["b", "Prev track", false], ["n", "Next track", false],
    ["B", "Prev album", false], ["N", "Next album", false], ["i", "Now playing", true],
    ["v", "Volume", false], ["u", "Vol +20", false], ["d", "Vol −20", false],
    ["U", "Vol +5", false], ["D", "Vol −5", false], ["r", "Random album", true],
    ["a", "Add current", false], ["t", "Auto-play", true], ["c", "Choose album", true],
    ["m", "Music app", false]
]

const menuSpoon = () => hs.spoons["hs_menu-gt"]

function testWindowFocused(t) {
    const focused = hs.window.focusedWindow()
    return Boolean(focused) && String(focused.title).startsWith(t.titlePrefix)
}

// Sends a key to the menu, failing instead when the menu is not shown or a test window does not
// have the focus, so that a key cannot reach one of the user's windows.
async function keyPress(t, key) {
    if (!menuSpoon().onScreenIsShown()) t.assert.fail(`not pressing ${key}: the menu is not shown`)
    if (!testWindowFocused(t)) t.assert.fail(`not pressing ${key}: a test window does not have the focus`)
    hs.eventtap.keyStroke(key !== key.toLowerCase() ? ["shift"] : [], key.toLowerCase(), null)
    await t.wait(0.4)
}

// Shows the copy's menu with focus on a test window, and hides it when the test ends.
async function menuOpen(t) {
    const [window] = await t.windowsOpen(1)
    window.focus()
    await t.wait(0.4)
    t.cleanup(() => { menuSpoon().onScreenHide(); menuSpoon().onScreenPositionReset() })
    t.spoon.menuShow()
    await t.wait(0.3)
}

const bound = (mods, key) => hs.hotkey.getHotkeys()
    .some((h) => String(h.key).toLowerCase() === key && JSON.stringify([...h.mods].sort()) === JSON.stringify([...mods].sort()))

module.exports = [
    // --- the menu ---
    {
        name: "menu holds the sixteen options of the readme, with their letters, and only five close the menu",
        run: (t) => {
            const menu = t.spoon.menu
            t.assert.equal(JSON.stringify(menu.map((b) => [b.key, b.label])),
                JSON.stringify(OPTIONS.map(([key, label]) => [key, label])), "the options")
            t.assert.equal(JSON.stringify(menu.filter((b) => !b.keepOpen).map((b) => b.key)),
                JSON.stringify(OPTIONS.filter((o) => o[2]).map((o) => o[0])), "the options that close the menu")
            t.assert.ok(menu.every((b) => b.navigate === "stay"), "an option leaves the menu")
            const app = menu.find((b) => b.key === "m")
            t.assert.equal(app.app, "com.apple.Music", "the Music app option")
        }
    },
    {
        name: "menuShow() displays the music menu with hs_menu-gt",
        run: async (t) => {
            if (!menuSpoon()) t.skip("hs_menu-gt is not loaded")
            await menuOpen(t)
            t.assert.ok(menuSpoon().onScreenIsShown(), "the menu is not shown")
        }
    },
    {
        name: "an option that stays open, Volume (v), runs and leaves the menu shown; one that closes, Auto-play (t), runs and hides it",
        timeout: 20,
        run: async (t) => {
            await musicKeep(t, { track: true })
            if (!menuSpoon()) t.skip("hs_menu-gt is not loaded")
            // Music's volume and state are answered here, so Music is asked nothing.
            musicAnswer(t, (script) => Promise.resolve({ success: true, result: /sound volume/.test(script) ? "42" : "paused", raw: "" }))
            const empty = `${t.dir}/empty.txt`
            hs.fs.write(empty, "", false)
            const config = t.spoon.config
            const list = config.albumListPath
            config.albumListPath = empty
            t.cleanup(() => { t.spoon.autoPlayStop(); config.albumListPath = list })
            const alerts = t.alertsCapture()
            await menuOpen(t)
            await keyPress(t, "v")
            t.assert.ok(alerts.includes("Volume 42"), `alerts after v: ${alerts.join(" | ") || "none"}`)
            t.assert.ok(menuSpoon().onScreenIsShown(), "the menu closed after Volume")
            await keyPress(t, "t")
            t.assert.equal(t.spoon.autoPlayIsEnabled(), true, "auto-play after t")
            t.assert.ok(alerts.includes("Auto-play on"), `alerts after t: ${alerts.join(" | ")}`)
            t.assert.ok(!menuSpoon().onScreenIsShown(), "the menu stayed open after Auto-play")
        }
    },
    // --- the key ---
    {
        name: "bindHotkeys() binds menuShow, a second call replaces the binding, and stop() releases it",
        run: (t) => {
            t.cleanup(() => t.spoon.stop())
            const first = [["ctrl", "alt", "shift"], "f17"]
            const second = [["ctrl", "alt", "shift"], "f18"]
            t.assert.ok(!bound(...first) && !bound(...second), "a key of the test is already bound")
            t.spoon.bindHotkeys({ menuShow: first })
            t.assert.ok(bound(...first), "the first key is not bound")
            t.spoon.bindHotkeys({ menuShow: second })
            t.assert.ok(!bound(...first), "the first key is still bound after the second call")
            t.assert.ok(bound(...second), "the second key is not bound")
            t.spoon.stop()
            t.assert.ok(!bound(...second), "stop() left the key bound")
        }
    },
    {
        name: "bindHotkeys() refuses any name but menuShow, and a malformed binding, and binds nothing then",
        run: (t) => {
            t.cleanup(() => t.spoon.stop())
            const key = [["ctrl", "alt", "shift"], "f17"]
            const throws = (fn) => { try { fn(); return null } catch (e) { return e.message } }
            const other = throws(() => t.spoon.bindHotkeys({ menuShow: key, playPauseToggle: key }))
            t.assert.ok(other && other.includes("only menuShow can be bound"), `the error: ${other}`)
            const malformed = throws(() => t.spoon.bindHotkeys({ menuShow: "ctrl-m" }))
            t.assert.ok(malformed && malformed.includes("needs [modifiers, key]"), `the error: ${malformed}`)
            t.assert.ok(!bound(...key), "a refused call bound the key")
        }
    },
    // --- starting and stopping ---
    {
        name: "start() returns the Spoon, and throws, naming hs_menu-gt, when hs_menu-gt is not loaded",
        run: (t) => {
            if (!menuSpoon()) t.skip("hs_menu-gt is not loaded")
            t.assert.equal(t.spoon.start(), t.spoon, "start() with both Spoons loaded")
            // hs_menu-gt is hidden from hs.spoons for this call only, and put back at once.
            const menu = menuSpoon()
            t.cleanup(() => { hs.spoons["hs_menu-gt"] = menu })
            hs.spoons["hs_menu-gt"] = undefined
            let message = null
            try { t.spoon.start() } catch (e) { message = e.message }
            hs.spoons["hs_menu-gt"] = menu
            t.assert.ok(message && message.includes("needs hs_menu-gt, which is not loaded"), `the error: ${message}`)
        }
    },
    {
        name: "stop() turns auto-play off",
        run: async (t) => {
            await musicKeep(t, { track: true })
            musicAnswer(t, () => Promise.resolve({ success: true, result: "paused", raw: "" }))
            t.cleanup(() => t.spoon.autoPlayStop())
            t.spoon.autoPlayStart()
            t.assert.equal(t.spoon.autoPlayIsEnabled(), true, "auto-play after autoPlayStart()")
            t.spoon.stop()
            t.assert.equal(t.spoon.autoPlayIsEnabled(), false, "auto-play after stop()")
        }
    }
]
