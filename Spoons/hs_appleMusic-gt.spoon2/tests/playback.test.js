// Tests of playback, the track playing and the volume, as the readme describes them under
// "Playback", "The track playing" and "Volume". They control the user's Music application, which
// the user agreed to on 2026-11-23, on whatever Music has loaded: no album page is opened.
// musicKeep() puts back, after each test, the track Music was playing and the position in it,
// then its volume, and whether it was playing or paused (the user asked on 2026-11-30 that the
// tests leave Music as they found it).
//
// Music's volume is changed only while Music is paused, so that nothing plays loudly. The output
// device's volume is only set to the value it already has, so the user's speakers never change.
// currentTrackShow() copies to the clipboard, so that test pauses the user's hs_clipboard-gt and
// puts the clipboard back.

const { MUSIC_BUNDLE_ID, musicAsk, musicRunning, musicKeep, musicStateWait, musicAnswer } = require("./music.js")

// Skips the test unless Music is running, makes sure it has a track loaded, playing it when it
// has none, and keeps Music's state. A question about the current track fails while Music changes
// state, so it is asked again before the test gives up.
async function needTrack(t) {
    if (!musicRunning()) t.skip("Music is not running")
    await musicKeep(t, { track: true })
    if (await currentName() !== null) return
    await musicAsk("play")
    const started = Date.now()
    while (await currentName() === null) {
        if (Date.now() - started > 10000) t.skip("Music has no track loaded")
        await t.wait(0.3)
    }
}

const currentName = () => musicAsk("get name of current track")

// Resolves once the current track's name differs from `name`, or fails after `seconds`.
async function trackChange(t, name, seconds = 10) {
    const started = Date.now()
    while (true) {
        const now = await currentName()
        if (now !== null && now !== name) return now
        if (Date.now() - started > seconds * 1000) t.assert.fail(`the track stayed "${name}" for ${seconds} s`)
        await t.wait(0.2)
    }
}

// Sends trackNext() and resolves to the next track's name, or skips the test when the track does
// not change: Music then has nothing after this track, as when it plays a single track on its own.
// AppleScript cannot tell that apart from a playlist: for a catalogue playlist, `exists current
// playlist` is false and its name cannot be read (seen on 2026-12-01).
async function trackNextOrSkip(t, spoon, name, seconds = 10) {
    spoon.trackNext()
    const started = Date.now()
    while (Date.now() - started < seconds * 1000) {
        const now = await currentName()
        if (now !== null && now !== name) return now
        await t.wait(0.2)
    }
    t.skip(`Music has no track after "${name}"; start a playlist`)
}

async function playing(t) {
    await musicAsk("play")
    await musicStateWait(t, "playing")
}

async function paused(t) {
    await musicAsk("pause")
    await musicStateWait(t, "paused")
}

// Answers hs.application.matchingBundleID() for Music with null until the test ends, so that the
// copy takes Music to be not running. Every other call is passed on.
function musicHidden(t) {
    const original = hs.application.matchingBundleID
    const own = Object.prototype.hasOwnProperty.call(hs.application, "matchingBundleID")
    hs.application.matchingBundleID = function (bundle) {
        if (bundle === MUSIC_BUNDLE_ID) return null
        return original.apply(hs.application, arguments)
    }
    t.cleanup(() => { if (own) hs.application.matchingBundleID = original; else delete hs.application.matchingBundleID })
}

// Pauses the user's hs_clipboard-gt and saves the clipboard's text, and puts both back when the
// test ends, as hs_clipboard-gt's own tests do.
function clipboardProtect(t) {
    const text = hs.pasteboard.readString()
    const user = hs.spoons["hs_clipboard-gt"]
    let kept = null
    if (user) {
        kept = { honor: user.config.honorIgnoredIdentifiers, ids: user.config.ignoredIdentifiers }
        const everything = []
        everything.includes = () => true
        user.config.honorIgnoredIdentifiers = true
        user.config.ignoredIdentifiers = everything
    }
    t.cleanup(async () => {
        if (text !== null && text !== undefined) hs.pasteboard.writeString(text)
        // The user's Spoon reads the clipboard at its interval; waiting longer than that lets it
        // see the restored text while it is still paused.
        await t.wait((Number(hs.pasteboard.watcherInterval) || 0.8) * 2 + 0.5)
        if (user && kept) {
            user.config.honorIgnoredIdentifiers = kept.honor
            user.config.ignoredIdentifiers = kept.ids
        }
    })
}

module.exports = [
    // --- playback ---
    {
        name: "playerState(), isPlaying() and isRunning() report what Music is doing",
        timeout: 40,
        run: async (t) => {
            await needTrack(t)
            await playing(t)
            t.assert.equal(await t.spoon.playerState(), "playing", "playerState() while playing")
            t.assert.equal(await t.spoon.isPlaying(), true, "isPlaying() while playing")
            t.assert.equal(t.spoon.isRunning(), true, "isRunning()")
            await paused(t)
            t.assert.equal(await t.spoon.playerState(), "paused", "playerState() while paused")
            t.assert.equal(await t.spoon.isPlaying(), false, "isPlaying() while paused")
        }
    },
    {
        name: "playPauseToggle() pauses Music when it plays and plays it otherwise, and play() resumes after a pause",
        timeout: 40,
        run: async (t) => {
            await needTrack(t)
            await playing(t)
            t.spoon.playPauseToggle()
            await musicStateWait(t, "paused")
            t.spoon.playPauseToggle()
            await musicStateWait(t, "playing")
            await paused(t)
            t.spoon.play()
            await musicStateWait(t, "playing")
        }
    },
    {
        name: "trackNext() and trackPrevious() go to the next and the previous track",
        timeout: 40,
        run: async (t) => {
            // Music reports a track number of 0 for a track streamed from the catalogue, so
            // tracks are told apart by name.
            await needTrack(t)
            await playing(t)
            const start = await currentName()
            const next = await trackNextOrSkip(t, t.spoon, start)
            t.spoon.trackPrevious()
            const back = await trackChange(t, next)
            t.assert.equal(back, start, "the track after trackPrevious()")
        }
    },
    {
        name: "playbackStop() stops Music, and playing again starts the album from its first track",
        timeout: 40,
        run: async (t) => {
            // The first track's name cannot be asked of a streamed album, so the test moves past
            // the track playing, stops, and checks that playing again does not resume that track.
            await needTrack(t)
            await playing(t)
            const start = await currentName()
            const second = await trackNextOrSkip(t, t.spoon, start)
            t.spoon.playbackStop()
            await musicStateWait(t, "stopped")
            t.assert.equal(await t.spoon.playerState(), "stopped", "playerState() after playbackStop()")
            t.spoon.play()
            await musicStateWait(t, "playing")
            const now = await currentName()
            t.assert.ok(now !== second, `playing again resumed "${second}"`)
            t.assert.ok(Number(await musicAsk("get player position")) < 5, "playing again did not start at the beginning of a track")
        }
    },
    {
        name: "focus() makes Music the frontmost application",
        timeout: 20,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            t.spoon.focus()
            const started = Date.now()
            const front = () => { const app = hs.application.frontmost(); return app ? app.bundleID : null }
            while (front() !== MUSIC_BUNDLE_ID && Date.now() - started < 5000) await t.wait(0.1)
            t.assert.equal(front(), MUSIC_BUNDLE_ID, "the frontmost application")
        }
    },
    {
        // The MiniPlayer is opened from Music's Window menu if it is closed, and closed again
        // afterwards with its close button. Its frame is read through hs.ax, not hs.window: after
        // Music closed the MiniPlayer and showed it again under the same window id, hs.window gave
        // it a null title and frame until the configuration was reloaded (2026-12-01).
        // Music gives the focus to the window used last in it, which can be the MiniPlayer rather
        // than the main window (2026-12-01); the readme says so.
        name: "focus() makes Music the frontmost application, with the focus on one of its windows, and leaves the MiniPlayer's frame as it was",
        timeout: 30,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            const app = hs.application.matchingBundleID(MUSIC_BUNDLE_ID)
            const attr = (el, name) => { try { return el.attributeValue(name) } catch (e) { return null } }
            const miniElement = () => (hs.ax.applicationElement(app).children() || [])
                .find((el) => attr(el, "AXRole") === "AXWindow" && attr(el, "AXTitle") === "MiniPlayer")
            const frameOf = (el) => { const p = attr(el, "AXPosition"), z = attr(el, "AXSize"); return p && z ? { x: p.x, y: p.y, w: z.w, h: z.h } : null }
            let mini = miniElement()
            if (!mini) {
                app.selectMenuItemByPath(["Window", "MiniPlayer"])
                const started = Date.now()
                while (!(mini = miniElement()) && Date.now() - started < 5000) await t.wait(0.2)
                if (!mini) t.skip("the MiniPlayer did not open")
                t.cleanup(() => { const m = miniElement(); const close = m && attr(m, "AXCloseButton"); if (close) close.performAction("AXPress") })
            }
            const musicIds = hs.window.allWindows().filter((w) => w.application && w.application.bundleID === MUSIC_BUNDLE_ID).map((w) => w.id)
            const main = hs.window.allWindows().find((w) => w.application && w.application.bundleID === MUSIC_BUNDLE_ID && w.title === "Music")
            if (!main) t.skip("Music's main window is not open")
            const miniId = musicIds.find((id) => id !== main.id)
            const miniFrame = frameOf(mini)
            t.assert.ok(miniId && miniFrame, "the MiniPlayer's id or frame could not be read")
            const [cover] = await t.windowsOpen(1)
            await t.frameSet(cover, { x: miniFrame.x - 20, y: miniFrame.y - 20, w: miniFrame.w + 40, h: miniFrame.h + 40 })
            cover.focus()
            await t.wait(0.5)
            const order = () => {
                for (const screen of hs.screen.all()) {
                    const space = (screen.spaces || []).find((sp) => sp.isCurrent)
                    const ids = space ? space.windowIDs() : []
                    if (ids.includes(miniId)) return { cover: ids.indexOf(cover.id), mini: ids.indexOf(miniId) }
                }
                return { cover: -1, mini: -1 }
            }
            const before = order()
            t.assert.ok(before.cover >= 0 && before.cover < before.mini, `the test window is not in front of the MiniPlayer: ${JSON.stringify(before)}`)
            t.spoon.focus()
            const started = Date.now()
            const front = () => { const a = hs.application.frontmost(); return a ? a.bundleID : null }
            while (front() !== MUSIC_BUNDLE_ID && Date.now() - started < 5000) await t.wait(0.1)
            t.assert.equal(front(), MUSIC_BUNDLE_ID, "the frontmost application")
            await t.wait(0.5)
            const focused = hs.window.focusedWindow()
            t.assert.ok(focused && [main.id, miniId].includes(focused.id), `the focused window: ${focused ? focused.id : null}`)
            t.assert.frameEqual(frameOf(mini), miniFrame, "the MiniPlayer's frame")
        }
    },
    {
        name: "when Music is not running, the playback functions show \"Music is not running\" and do nothing else",
        run: async (t) => {
            musicHidden(t)
            const alerts = t.alertsCapture()
            const scripts = []
            const original = hs.osascript.applescript
            const own = Object.prototype.hasOwnProperty.call(hs.osascript, "applescript")
            hs.osascript.applescript = function (script) {
                if (String(script).startsWith('tell application "Music"')) scripts.push(script)
                return original.apply(hs.osascript, arguments)
            }
            t.cleanup(() => { if (own) hs.osascript.applescript = original; else delete hs.osascript.applescript })
            const names = ["playPauseToggle", "play", "playbackStop", "trackNext", "trackPrevious", "albumNext", "albumPrevious"]
            for (const name of names) t.spoon[name]()
            t.assert.equal(alerts.filter((m) => m === "Music is not running").length, names.length, `alerts: ${alerts.join(" | ")}`)
            t.assert.equal(scripts.length, 0, "scripts sent to Music")
            t.assert.equal(await t.spoon.playerState(), "not running", "playerState()")
            t.assert.equal(t.spoon.isRunning(), false, "isRunning()")
            t.assert.equal(await t.spoon.currentTrack(), null, "currentTrack()")
            t.assert.equal(await t.spoon.volumeGet(), null, "volumeGet()")
        }
    },
    {
        // Nothing is sent to Music: its scripts are answered by a promise that never settles.
        name: "when Music does not answer within answerTimeout, the Spoon gives up with an alert, and its functions give no answer",
        timeout: 20,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            await musicKeep(t, { track: true })
            const config = t.spoon.config
            const original = config.answerTimeout
            config.answerTimeout = 1
            t.cleanup(() => { config.answerTimeout = original })
            musicAnswer(t, () => new Promise(() => {}))
            const alerts = t.alertsCapture()
            const started = Date.now()
            t.assert.equal(await t.spoon.playerState(), "unknown", "playerState()")
            const waited = Date.now() - started
            t.assert.ok(waited >= 900 && waited < 2500, `playerState() answered after ${waited} ms`)
            t.assert.equal(await t.spoon.volumeGet(), null, "volumeGet()")
            t.assert.equal(await t.spoon.currentTrack(), null, "currentTrack()")
            t.assert.ok(alerts.includes("Apple Music did not answer within 1 s"), `alerts: ${alerts.join(" | ") || "none"}`)
        }
    },
    // --- the track playing ---
    {
        name: "currentTrack(), currentArtist() and currentAlbum() describe the track playing",
        timeout: 30,
        run: async (t) => {
            await needTrack(t)
            const name = await musicAsk("get name of current track")
            const artist = await musicAsk("get artist of current track")
            const album = await musicAsk("get album of current track")
            const duration = Number(await musicAsk("get duration of current track"))
            const track = await t.spoon.currentTrack()
            t.assert.ok(track, "currentTrack() returned null")
            t.assert.equal(`${track.name} | ${track.artist} | ${track.album}`, `${name} | ${artist} | ${album}`, "the names")
            t.assert.ok(Math.abs(track.duration - duration) < 1, `the duration: ${track.duration} against ${duration}`)
            t.assert.equal(await t.spoon.currentArtist(), artist, "currentArtist()")
            t.assert.equal(await t.spoon.currentAlbum(), album, "currentAlbum()")
        }
    },
    {
        name: "currentTrackText() and currentTrackShow() describe the track, with its album's address, and currentTrackShow() copies it",
        timeout: 40,
        run: async (t) => {
            await needTrack(t)
            clipboardProtect(t)
            const alerts = t.alertsCapture()
            const track = await t.spoon.currentTrack()
            const text = await t.spoon.currentTrackText()
            const first = `${track.name} - ${track.artist} [${track.album}]`
            t.assert.ok(text && text.startsWith(first), `the text: ${text}`)
            const url = await t.spoon.currentAlbumURL()
            if (url) {
                t.assert.ok(/^https:\/\/music\.apple\.com\/\S+\/album\/\S+\/\d+$/.test(url), `the address: ${url}`)
                t.assert.equal(text, `${first}\n${url}`, "the text with the address")
            } else {
                t.assert.equal(text, first, "the text without an address")
            }
            t.spoon.currentTrackShow()
            const started = Date.now()
            while (!alerts.includes(text)) {
                if (Date.now() - started > 15000) t.assert.fail(`no alert of the text; alerts: ${alerts.join(" | ") || "none"}`)
                await t.wait(0.2)
            }
            t.assert.equal(hs.pasteboard.readString(), text, "the clipboard")
        }
    },
    {
        // Music is asked nothing: its scripts are answered as if nothing were playing.
        name: "currentTrackShow() and currentAlbumAdd() show \"Nothing is playing\" when nothing is playing, and add nothing",
        timeout: 20,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            await musicKeep(t, { track: true })
            musicAnswer(t, () => Promise.resolve({ success: true, result: "", raw: "" }))
            const alerts = t.alertsCapture()
            const path = `${t.dir}/nothing.txt`
            t.spoon.currentTrackShow()
            t.spoon.currentAlbumAdd(path)
            const started = Date.now()
            while (alerts.filter((m) => m === "Nothing is playing").length < 2 && Date.now() - started < 5000) await t.wait(0.1)
            t.assert.equal(alerts.filter((m) => m === "Nothing is playing").length, 2, `alerts: ${alerts.join(" | ") || "none"}`)
            t.assert.ok(!hs.fs.exists(path), "currentAlbumAdd() wrote the list")
        }
    },
    {
        name: "albumURLResolve() gives null for a track the catalogue does not have",
        timeout: 20,
        run: async (t) => {
            const url = await t.spoon.albumURLResolve({ name: "No Such Track 7731", artist: "Zq Test Band 7731", album: "No Such Album 7731", duration: 100 })
            t.assert.equal(url, null)
        }
    },
    // --- volume ---
    {
        name: "volumeGet(), volumeSet(), volumeAdjust() and volumeShow() read and set Music's volume, from 0 to 100",
        timeout: 60,
        run: async (t) => {
            await needTrack(t)
            await paused(t)
            // Music drops a volume change that follows the previous one with no gap, and keeps the
            // old volume (measured on 2026-11-27: 14 of 16 changes lost with no gap, none lost with
            // 0.1 s). The test waits between changes, so that it tests this Spoon and not that.
            const settle = () => t.wait(3)
            const alerts = t.alertsCapture()
            t.assert.equal(await t.spoon.volumeGet(), Number(await musicAsk("get sound volume")), "volumeGet()")
            t.assert.equal(await t.spoon.volumeSet(30), 30, "volumeSet(30)")
            await settle()
            t.assert.equal(Number(await musicAsk("get sound volume")), 30, "Music's volume after volumeSet(30)")
            t.assert.equal(await t.spoon.volumeAdjust(5), 35, "volumeAdjust(5)")
            t.assert.ok(alerts.includes("Volume 35"), `alerts: ${alerts.join(" | ")}`)
            await settle()
            t.assert.equal(await t.spoon.volumeAdjust(-10), 25, "volumeAdjust(-10)")
            await settle()
            t.assert.equal(await t.spoon.volumeShow(), 25, "volumeShow()")
            t.assert.ok(alerts.filter((m) => m === "Volume 25").length >= 2, `alerts: ${alerts.join(" | ")}`)
            t.assert.equal(await t.spoon.volumeSet(-5), 0, "volumeSet(-5)")
            await settle()
            t.assert.equal(await t.spoon.volumeSet(150), 100, "volumeSet(150)")
            await settle()
            t.assert.equal(Number(await musicAsk("get sound volume")), 100, "Music's volume after volumeSet(150)")
        }
    },
    {
        // Nothing reaches Music or the output device: a volume that is not a number is refused first.
        name: "volumeSet() and systemVolumeSet() refuse a volume that is not a number, with an alert",
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            await musicKeep(t, { track: true })
            const scripts = []
            musicAnswer(t, (script) => { scripts.push(script); return Promise.resolve({ success: true, result: "", raw: "" }) })
            const alerts = t.alertsCapture()
            t.assert.equal(await t.spoon.volumeSet("loud"), null, "volumeSet(\"loud\")")
            t.assert.equal(scripts.length, 0, "scripts sent to Music")
            if (hs.audiodevice.defaultOutputDevice()) {
                t.assert.equal(t.spoon.systemVolumeSet("loud"), null, "systemVolumeSet(\"loud\")")
                t.assert.equal(alerts.filter((m) => m === "Illegal volume [loud]").length, 2, `alerts: ${alerts.join(" | ")}`)
            } else {
                t.assert.ok(alerts.includes("Illegal volume [loud]"), `alerts: ${alerts.join(" | ")}`)
            }
        }
    },
    {
        name: "systemVolume() reads the output device's volume, and systemVolumeSet() sets it, reads it back and shows it",
        run: (t) => {
            const device = hs.audiodevice.defaultOutputDevice()
            if (!device) t.skip("there is no output device")
            const alerts = t.alertsCapture()
            const now = t.spoon.systemVolume()
            if (now === null) t.skip(`${device.name} has no volume that can be set`)
            t.assert.equal(now, Math.round(Number(device.volume) * 100), "systemVolume()")
            // Set to the value it has, so that the user's speakers do not change.
            t.assert.equal(t.spoon.systemVolumeSet(now), now, "systemVolumeSet()")
            t.assert.ok(alerts.includes(`System volume ${now}`), `alerts: ${alerts.join(" | ")}`)
        }
    }
]
