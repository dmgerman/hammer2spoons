// Tests of each setting with a value other than its default, as the readme describes them under
// "Configuration". albumListPath is tested by protection.test.js and albums.test.js, and
// answerTimeout by playback.test.js.
//
// Nothing reaches Music, the network or Music's Accessibility tree: the tests answer AppleScript
// sent to Music, requests to the iTunes API, and the search for the Play button themselves.

const { musicRunning, musicAnswer, musicKeep } = require("./music.js")

// Replaces object[name] with fn until the test ends.
function replace(t, object, name, fn) {
    const original = object[name]
    const own = Object.prototype.hasOwnProperty.call(object, name)
    object[name] = fn
    t.cleanup(() => { if (own) object[name] = original; else delete object[name] })
}

// Sets t.spoon.config[name] to value until the test ends.
function setting(t, name, value) {
    const config = t.spoon.config
    const original = config[name]
    config[name] = value
    t.cleanup(() => { config[name] = original })
}

// Answers the iTunes API with `answer(url)`, an object to send as the body, and records each
// address asked for.
function itunesAnswer(t, answer) {
    const urls = []
    replace(t, hs.http, "get", (url) => {
        urls.push(String(url))
        return Promise.resolve({ status: 200, body: JSON.stringify(answer(String(url))), headers: {} })
    })
    return urls
}

// The answer Music's scripting would give for a track, as currentTrack() asks for it.
const trackLine = (name, artist, album, duration) => `${name}\t${artist}\t${album}\t${duration}`

async function until(t, test, seconds) {
    const started = Date.now()
    while (!test() && Date.now() - started < seconds * 1000) await t.wait(0.05)
    return test()
}

module.exports = [
    {
        name: "each setting is also a property of the Spoon's object, which reads and writes config",
        run: (t) => {
            const config = t.spoon.config
            const names = Object.keys(config)
            t.assert.ok(names.length > 0, "config has no settings")
            for (const name of names) t.assert.equal(t.spoon[name], config[name], `${name} read from the Spoon's object`)
            setting(t, "alertDuration", config.alertDuration)
            t.spoon.alertDuration = 9
            t.assert.equal(config.alertDuration, 9, "config.alertDuration after setting the Spoon's property")
        }
    },
    {
        name: "storefront names the country of the store searched, in lower case, and without it the system's region is used",
        run: async (t) => {
            const urls = itunesAnswer(t, () => ({ results: [] }))
            setting(t, "storefront", "US")
            await t.spoon.albumResolve("Radiohead", "Kid A")
            t.assert.ok(/[?&]country=us(&|$)/.test(urls[0]), `the request: ${urls[0]}`)
            t.spoon.config.storefront = null
            await t.spoon.albumResolve("Radiohead", "Kid A")
            t.assert.ok(/[?&]country=[a-z]{2}(&|$)/.test(urls[1]), `the request without storefront: ${urls[1]}`)
        }
    },
    {
        name: "searchLimit is the number of results asked of the catalogue",
        run: async (t) => {
            const urls = itunesAnswer(t, () => ({ results: [] }))
            setting(t, "searchLimit", 7)
            await t.spoon.albumResolve("Radiohead", "Kid A")
            await t.spoon.albumURLResolve({ name: "Airbag", artist: "Radiohead", album: "OK Computer", duration: 284 })
            t.assert.equal(urls.length, 2, "requests")
            t.assert.ok(urls.every((u) => /[?&]limit=7(&|$)/.test(u)), `the requests: ${urls.join(" | ")}`)
        }
    },
    {
        name: "durationTolerance decides whether a recording of another length is taken as the same track",
        run: async (t) => {
            // The catalogue has the track on another album, 3 s longer than Music reports it.
            itunesAnswer(t, (url) => url.includes("/search?")
                ? { results: [{ trackName: "Song", artistName: "Band", collectionName: "Another album", trackTimeMillis: 103000, collectionId: 5 }] }
                : { results: [{ wrapperType: "collection", collectionViewUrl: "https://music.apple.com/ca/album/another-album/5?uo=4" }] })
            const track = { name: "Song", artist: "Band", album: "The album", duration: 100 }
            setting(t, "durationTolerance", 2)
            t.assert.equal(await t.spoon.albumURLResolve(track), null, "with a tolerance of 2 s")
            t.spoon.config.durationTolerance = 5
            t.assert.equal(await t.spoon.albumURLResolve(track), "https://music.apple.com/ca/album/another-album/5", "with a tolerance of 5 s")
        }
    },
    {
        name: "trackFormat describes a track whose album was not found, and trackURLFormat one whose album was",
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            await musicKeep(t, { track: true })
            musicAnswer(t, () => Promise.resolve({ success: true, result: trackLine("Song", "Band", "The album", 100), raw: "" }))
            let found = false
            itunesAnswer(t, (url) => {
                if (!found) return { results: [] }
                return url.includes("/search?")
                    ? { results: [{ trackName: "Song", artistName: "Band", collectionName: "The album", trackTimeMillis: 100000, collectionId: 9 }] }
                    : { results: [{ wrapperType: "collection", collectionViewUrl: "https://music.apple.com/ca/album/the-album/9" }] }
            })
            setting(t, "trackFormat", "{artist}: {name} ({album})")
            setting(t, "trackURLFormat", "{name} <{url}>")
            t.assert.equal(await t.spoon.currentTrackText(), "Band: Song (The album)", "without the album's address")
            found = true
            t.assert.equal(await t.spoon.currentTrackText(), "Song <https://music.apple.com/ca/album/the-album/9>", "with the album's address")
        }
    },
    {
        name: "alertDuration is the number of seconds an alert is displayed",
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            setting(t, "alertDuration", 7)
            const alerts = t.alertsCapture()
            await t.spoon.volumeSet("loud")
            const index = alerts.indexOf("Illegal volume [loud]")
            t.assert.ok(index >= 0, `alerts: ${alerts.join(" | ") || "none"}`)
            t.assert.equal(alerts.durations[index], 7, "the duration")
        }
    },
    {
        name: "maxAlbumSkipAttempts is the number of tracks albumNext() skips before it stops with an alert",
        timeout: 20,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            await musicKeep(t, { track: true })
            // Music is answered as if every track were on the same album, and posts no notification,
            // so each skip waits answerTimeout and then asks for the album.
            const skips = []
            musicAnswer(t, (script) => {
                if (/next track|previous track/.test(script)) skips.push(script)
                return Promise.resolve({ success: true, result: trackLine("Song", "Band", "The album", 100), raw: "" })
            })
            setting(t, "maxAlbumSkipAttempts", 3)
            setting(t, "answerTimeout", 0.3)
            t.cleanup(() => t.spoon.stop())
            const alerts = t.alertsCapture()
            t.spoon.albumNext()
            t.assert.ok(await until(t, () => alerts.includes("No other album within 3 tracks"), 10), `alerts: ${alerts.join(" | ") || "none"}`)
            t.assert.equal(skips.length, 3, "tracks skipped")
        }
    },
    {
        name: "playButtonTitle is the title of the button pressed on an album's page",
        timeout: 15,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            replace(t, hs.urlevent, "openURLWithBundle", () => true)
            const pressed = []
            const button = (title) => ({ title, performAction: () => pressed.push(title) })
            replace(t, hs.ax, "findByRole", () => [button("Play"), button("Lecture")])
            setting(t, "playButtonTitle", "Lecture")
            setting(t, "playButtonPollInterval", 0.1)
            t.cleanup(() => t.spoon.stop())
            t.spoon.entryPlay({ kind: "url", url: "https://music.apple.com/ca/album/test/1", label: "Test album" })
            t.assert.ok(await until(t, () => pressed.length > 0, 5), "no button was pressed")
            t.assert.equal(JSON.stringify(pressed), JSON.stringify(["Lecture"]), "the buttons pressed")
        }
    },
    {
        name: "playButtonPollInterval is the time between searches for the button, and playButtonTimeout when they stop, with an alert",
        timeout: 15,
        run: async (t) => {
            if (!musicRunning()) t.skip("Music is not running")
            replace(t, hs.urlevent, "openURLWithBundle", () => true)
            let searches = 0
            replace(t, hs.ax, "findByRole", () => { searches += 1; return [] })
            setting(t, "playButtonPollInterval", 0.25)
            setting(t, "playButtonTimeout", 1)
            t.cleanup(() => t.spoon.stop())
            const alerts = t.alertsCapture()
            const started = Date.now()
            t.spoon.entryPlay({ kind: "url", url: "https://music.apple.com/ca/album/test/1", label: "Test album" })
            t.assert.ok(await until(t, () => alerts.includes("Music did not offer a Play button for Test album"), 5), `alerts: ${alerts.join(" | ") || "none"}`)
            const waited = Date.now() - started
            t.assert.equal(searches, 4, "searches, one every 0.25 s for 1 s")
            t.assert.ok(waited >= 900 && waited < 2000, `the alert came after ${waited} ms`)
        }
    }
]
